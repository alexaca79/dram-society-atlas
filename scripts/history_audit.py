"""Audit the canonical whisky history and apply cited, reviewable cleaning decisions.

sources/history-decisions.json is the research ledger: one entry per whisky ID with the values found, the page
and quote behind each one, what could not be proven, and what the club had recorded. Applying it changes whisky
facts and cited tasting-note flavours only; ballots, scores, members, sample IDs and whisky IDs are pinned and never touched.
"""

import argparse
import collections
import concurrent.futures
import copy
import hashlib
import html
import ipaddress
import json
import re
import socket
import sys
import unicodedata
from datetime import date
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.archive import dumps, validate
from scripts.catalogue import title_key
from scripts.entities import BOTTLING_TYPES, CATEGORIES, normalize_distillery_catalog, tidy, uid
from scripts.refresh import FAMILIES

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "sources" / "archive.json"
DECISIONS = ROOT / "sources" / "history-decisions.json"
REVIEW = ROOT / "sources" / "history-review.json"
REPORT = ROOT / "docs" / "history-review.md"

GROUPS = ("abv", "age", "category", "bottlingType", "country", "region", "distillery")
FIELD_NAMES = {"age": ("ageStatement", "ageYears"), "distillery": ("distilleryId", "distilleryIds")}
EVIDENCE_NAMES = {"age": ("ageStatement", "ageYears"), "distillery": ("distillery",)}
DISTILLERY_KINDS = ("single", "multiple", "blend", "undisclosed")
DISTILLERY_ISSUES = ("Distillery unknown or undisclosed", "Multiple distilleries named")
STATUSES = ("verified", "corrected", "partial", "unresolved")
MISSING = object()
# The portal's vocabulary (portal/vocabulary.json), so a written-back tag always passes the Worker's validation.
FLAVOUR_WORDS = frozenset(word for words in FAMILIES.values() for word in words.split())
FLAVOUR_MATCHES = ("exact", "expression")
NEGATED = re.compile(r"\b(?:no|not|without|absence of|free of|lacks?|lacking|never|nor|neither|hardly|barely|\w+n't)\s+"
                     r"(?:any |overly |much |very |too |a trace of |a hint of |hint of |trace of )?\w+(?:\s+or\s+\w+)?")
NOT_AN_AGE =  r"(?:batch|no|number|cask|release|edition|vol|volume|series|lot|bottle|small|part|chapter)\.?\s*#?\s*$"


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")


def find_distillery(snapshot, name):
    key = title_key(name)
    for row in snapshot["distilleries"]:
        if key in {title_key(value) for value in (row["name"], *row.get("aliases", []))}:
            return row
    return None


def distillery_id(snapshot, name):
    row = find_distillery(snapshot, name)
    return row["id"] if row else uid("distillery", title_key(name))


def ensure_distillery(snapshot, name, source):
    if not find_distillery(snapshot, name):
        snapshot["distilleries"].append({"id": distillery_id(snapshot, name), "name": tidy(name), "aliases": [], "source": source})
    snapshot["distilleries"].sort(key=lambda row: row["name"].casefold())


def current(bottle, group):
    if group == "age":
        return (bottle.get("ageStatement", "unknown"), bottle.get("ageYears"))
    if group == "distillery":
        return tuple(sorted(bottle.get("distilleryIds") or ([bottle["distilleryId"]] if bottle.get("distilleryId") else [])))
    return bottle.get(group)


def blank(group, value):
    if group == "age":
        return value[0] == "unknown"
    if group == "distillery":
        return not value
    return value in (None, "", "unknown")


def same(group, left, right):
    if group == "abv":
        return left is not None and right is not None and abs(left - right) < 0.05
    return left == right


def wanted(snapshot, decision, group):
    fields = decision.get("fields", {})
    if group == "age":
        if "ageStatement" not in fields:
            return MISSING
        return (fields["ageStatement"], fields.get("ageYears") if fields["ageStatement"] == "years" else None)
    if group == "distillery":
        spec = fields.get("distillery")
        if not spec:
            return MISSING
        if spec["kind"] in ("blend", "undisclosed"):
            return ()
        return tuple(sorted(distillery_id(snapshot, name) for name in spec["names"]))
    return fields.get(group, MISSING)


def proof_for(decision, group):
    for name in EVIDENCE_NAMES.get(group, (group,)):
        if name in decision.get("evidence", {}):
            return decision["evidence"][name]
    return None


def assign(snapshot, bottle, decision, group, value, source):
    if group == "age":
        bottle["ageStatement"], bottle["ageYears"] = value
    elif group == "distillery":
        for name in decision["fields"]["distillery"].get("names", []) if value else []:
            ensure_distillery(snapshot, name, source)
        bottle["distilleryIds"] = list(value)
        bottle["distilleryId"] = value[0] if len(value) == 1 else None
    else:
        bottle[group] = value


def annotate(bottle, decision, group, value, source):
    sources = bottle.setdefault("fieldSources", {})
    names = FIELD_NAMES.get(group, (group,))
    if group == "age" and value[1] is None:
        sources.pop("ageYears", None)
        names = ("ageStatement",)
    for name in names:
        sources[name] = source
    if group == "distillery":
        spec = decision["fields"]["distillery"]
        bottle["identityIssues"] = [issue for issue in bottle.get("identityIssues", []) if not issue.startswith(DISTILLERY_ISSUES)]
        if spec["kind"] in ("blend", "undisclosed"):
            reason = tidy(spec.get("reason") or "No single distillery: " + spec["kind"])[:300]
            bottle.setdefault("evidence", {})["distilleryId"] = {"kind": "manual", "value": reason, "source": source}


def settle(snapshot, bottle, decision, group, keep=()):
    value = wanted(snapshot, decision, group)
    proof = proof_for(decision, group)
    names = FIELD_NAMES.get(group, (group,))
    if value is MISSING or not proof or set(names) & set(bottle.get("manualFields", [])):
        return None
    have = current(bottle, group)
    entry = {"whiskyId": bottle["id"], "name": bottle["name"], "group": group, "before": have, "after": value, "source": proof["source"]}
    if same(group, have, value):
        entry["outcome"] = "confirmed"
    elif blank(group, have):
        entry["outcome"] = "filled"
    elif group in keep:
        return {**entry, "outcome": "club-kept"}
    elif group in decision.get("accept", []):
        entry["outcome"] = "corrected"
    else:
        return {**entry, "outcome": "discrepancy"}
    if entry["outcome"] != "confirmed":
        assign(snapshot, bottle, decision, group, value, proof["source"])
    annotate(bottle, decision, group, value, proof["source"])
    return entry


def flavour_tags(quote):
    """Vocabulary words a cited tasting note names, in order of appearance; negated ones ("no peat") are skipped."""
    tags = []
    for word in re.findall(r"[a-z]+", NEGATED.sub(" ", normal(quote))):
        if word in FLAVOUR_WORDS and word not in tags:
            tags.append(word)
    return tags[:30]


def settle_flavour(bottle, decision):
    """Give a whisky with no sourced flavour the tags of its cited tasting note. Steve's own notes, his hand-picked tags,
    an existing sourced profile and the portal's live research all win; only tags this review put there may be refreshed."""
    note = decision.get("flavour") or {}
    if not note.get("tags") or bottle.get("notes", "").strip() or {"notes", "flavourTags"} & set(bottle.get("manualFields", [])):
        return None
    if bottle.get("profile") and bottle.get("sourceKind") != "Verified research":
        return None
    have = bottle.get("flavourTags") or []
    if have and "flavourTags" not in bottle.get("fieldSources", {}):
        return None
    unchanged = have == note["tags"] and bottle.get("flavourSources") == [note["source"]]
    entry = {"whiskyId": bottle["id"], "name": bottle["name"], "group": "flavour", "before": have, "after": note["tags"],
             "source": note["source"], "outcome": "confirmed" if unchanged else "corrected" if have else "filled"}
    bottle["flavourTags"], bottle["flavourSources"] = list(note["tags"]), [note["source"]]
    bottle.setdefault("fieldSources", {})["flavourTags"] = note["source"]
    return entry


# The club's "origin / style" vocabulary: a Scotch region (Islands written "Island"), "Blend" for a blended Scotch,
# "Bourbon" or "American" for US whiskey, otherwise the country.
ORIGIN_SPELLINGS = {"speyside": "Speyside", "highland": "Highland", "highlands": "Highland", "islay": "Islay", "island": "Island",
                    "islands": "Island", "campbeltown": "Campbeltown", "lowland": "Lowland", "lowlands": "Lowland", "blend": "Blend",
                    "blended": "Blend", "bourbon": "Bourbon", "american": "American", "amercian": "American", "irish": "Ireland",
                    "ireland": "Ireland", "canadian": "Canada", "canada": "Canada", "japanese": "Japan", "japan": "Japan"}
SCOTCH_LABELS = frozenset(("Speyside", "Highland", "Islay", "Island", "Campbeltown", "Lowland", "Blend"))
US_LABELS = frozenset(("Bourbon", "American"))


def origin_from_facts(bottle):
    country, region, category = bottle.get("country") or "", bottle.get("region") or "", bottle.get("category") or ""
    if country == "Scotland":
        if category.startswith("blended") and len(bottle.get("distilleryIds") or []) != 1:
            return "Blend"
        return {"Islands": "Island"}.get(region, region)
    if country == "United States":
        return "Bourbon" if category == "bourbon" else "American"
    return country


def tidy_origin(bottle):
    """The club's origin label in its own vocabulary. A blank is derived from the cleaned facts, and a Scotch region or
    US style label that the cited facts contradict follows them. Any other label the club chose (e.g. Spain) is kept."""
    label = " ".join(str(bottle.get("origin") or "").split())
    label = ORIGIN_SPELLINGS.get(label.casefold(), label)
    derived = origin_from_facts(bottle)
    if not label or (derived and (label in SCOTCH_LABELS and bottle.get("country") == "Scotland" or
                                  label in US_LABELS and bottle.get("country") == "United States")):
        return derived or label
    return label


def apply(snapshot, decisions):
    """Return (cleaned snapshot, one log entry per whisky field decided). The revision is kept, so a
    cleaned portal snapshot still names the publication it came from."""
    result = copy.deepcopy(snapshot)
    normalize_distillery_catalog(result)
    log, seen = [], set()
    keep = decisions.get("keepClub", [])
    for meeting in result["meetings"]:
        for sample in meeting["samples"]:
            bottle = sample["bottle"]
            decision = decisions.get("whiskies", {}).get(bottle["id"])
            if decision is not None and not decision.get("mergeInto"):
                for group in GROUPS:
                    entry = settle(result, bottle, decision, group, keep)
                    if entry and bottle["id"] not in seen:
                        log.append(entry)
                entry = settle_flavour(bottle, decision)
                if entry and bottle["id"] not in seen:
                    log.append(entry)
                for rule in decision.get("resolveIssues", []):
                    bottle["identityIssues"] = [issue for issue in bottle.get("identityIssues", []) if rule["match"] not in issue]
                if decision.get("rename"):
                    bottle["name"] = decision["rename"]["to"]
                seen.add(bottle["id"])
            bottle["origin"] = tidy_origin(bottle)
    survivors = {sample["bottle"]["id"]: sample["bottle"] for meeting in result["meetings"] for sample in meeting["samples"]}
    for meeting in result["meetings"]:
        for sample in meeting["samples"]:
            target = decisions.get("whiskies", {}).get(sample["bottle"]["id"], {}).get("mergeInto")
            if target and target["id"] in survivors:
                sample["bottle"] = copy.deepcopy(survivors[target["id"]])
    return validate(result), log


def merge_map(snapshot, decisions):
    """Which samples point at another whisky ID after the merge decisions, keyed by sample ID.
    Computed from the snapshot as the club recorded it; the ballot pins use it to see through the merge.
    An already-merged snapshot no longer shows the old IDs, so recorded merges that still match a decision are kept."""
    whiskies = decisions.get("whiskies", {})
    present = {sample["bottle"]["id"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    samples = {sample["id"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    merges = {sid: move for sid, move in decisions.get("merges", {}).items()
              if sid in samples and (whiskies.get(move["was"], {}).get("mergeInto") or {}).get("id") == move["into"]}
    for meeting in snapshot["meetings"]:
        for sample in meeting["samples"]:
            target = whiskies.get(sample["bottle"]["id"], {}).get("mergeInto")
            if target and target["id"] in present:
                merges[sample["id"]] = {"was": sample["bottle"]["id"], "into": target["id"]}
    return merges


def clean_published(snapshot, decisions):
    """Layer the reviewed decisions over any approved snapshot, whatever its source, so each publication stays clean.

    Whiskies the decisions do not mention (new ones Steve enters) only get their origin label tidied into the club's
    vocabulary. Meetings edited since the review are free to change; an unedited meeting whose ballots moved is a hard error."""
    drift = [problem for problem in ballot_drift(snapshot, decisions.get("ballots", {}), decisions.get("merges")) if not problem.endswith("was removed")]
    if drift:
        raise ValueError("Reviewed ballots changed: " + "; ".join(drift[:5]))
    return apply(snapshot, decisions)[0]


def ballot_digest(meeting, merges=None):
    """Hash of everything a ballot depends on. A sample merged into another whisky ID counts under the ID the club
    recorded, so a merge decision is visible here as a mapping and never as a silent change."""
    def bottle_id(sample):
        note = (merges or {}).get(sample["id"])
        return note["was"] if note and sample["bottle"]["id"] == note["into"] else sample["bottle"]["id"]
    rows = [[sample["id"], sample["number"], bottle_id(sample), sample.get("averagePolicy", "ballots"), sample.get("legacyAvg"),
             sorted([rating["memberId"], rating["score"]] for rating in sample["ratings"])]
            for sample in sorted(meeting["samples"], key=lambda item: item["id"])]
    return hashlib.sha256(json.dumps([meeting["id"], meeting["date"], rows], sort_keys=True).encode()).hexdigest()


def pin_ballots(snapshot):
    return {meeting["id"]: {"revision": meeting["revision"], "sha256": ballot_digest(meeting)} for meeting in snapshot["meetings"]}


def ballot_drift(snapshot, pinned, merges=None):
    meetings = {meeting["id"]: meeting for meeting in snapshot["meetings"]}
    problems = []
    for meeting_id, pin in sorted(pinned.items()):
        meeting = meetings.get(meeting_id)
        if meeting is None:
            problems.append(f"meeting {meeting_id} was removed")
        elif meeting["revision"] == pin["revision"] and ballot_digest(meeting, merges) != pin["sha256"]:
            problems.append(f"meeting {meeting_id} ({meeting['date']}) ballots or scores changed without a new revision")
    return problems


def age_candidates(name):
    candidates = set()
    for match in re.finditer(r"(?<![\w.#/'-])(\d{1,2})(?![\w.%/'-])", name):
        if 3 <= int(match[1]) <= 60 and not re.search(NOT_AN_AGE, name[:match.start()], re.I) and not name[match.end():].lstrip().lower().startswith(("proof", "north", "ml", "cl", "l ")):
            candidates.add(int(match[1]))
    return candidates


def unproven(decision):
    """Fields the research explicitly could not prove, under the names the checks use."""
    aliases = {"age": "ageStatement", "ageyears": "ageStatement", "distilleries": "distillery", "distilleryid": "distillery", "distilleryids": "distillery"}
    return {aliases.get(item["field"].lower(), item["field"]): item["why"] for item in decision.get("unresolved", [])}


def finding(severity, code, bottle, detail, key=None):
    return {"severity": severity, "code": code, "whiskyId": bottle["id"], "name": bottle["name"], "detail": detail, "key": key or code}


def findings(snapshot, decisions, log=None):
    """BLOCKER and unresearched GAP items make the review unresolved; everything else is information."""
    if log is None:
        log = apply(snapshot, decisions)[1]
    bottles, rated = {}, collections.defaultdict(int)
    for meeting in snapshot["meetings"]:
        for sample in meeting["samples"]:
            bottles.setdefault(sample["bottle"]["id"], sample["bottle"])
            rated[sample["bottle"]["id"]] += len(sample["ratings"])
    by_name = collections.defaultdict(list)
    # Whiskies entered after the review are researched live; they are outside this audit.
    scope = set(decisions["scope"]) if "scope" in decisions else None
    for bottle in bottles.values():
        if scope is None or bottle["id"] in scope:
            by_name[title_key(bottle["name"])].append(bottle)
    items = []
    for bottle in sorted(bottles.values(), key=lambda row: (row["name"].casefold(), row["id"])):
        if scope is not None and bottle["id"] not in scope:
            continue
        decision = decisions.get("whiskies", {}).get(bottle["id"])
        if decision is None:
            items.append(finding("BLOCKER", "unchecked", bottle, "No research decision recorded for this whisky."))
            continue
        if decision.get("name") is not None and bottle["name"] not in (decision["name"], (decision.get("rename") or {}).get("to")):
            items.append(finding("WARN", "stale-name", bottle, f"Decision was written for “{decision['name']}”."))
        for issue in bottle.get("identityIssues", []):
            items.append(finding("BLOCKER", "open-issue", bottle, issue, "open-issue"))
        researched = unproven(decision)
        # A blend draws on several distilleries and regions, so a single Scotch region does not apply to it.
        regional = bottle.get("country") == "Scotland" and not str(bottle.get("category", "")).startswith("blended")
        needs = {"abv": bottle.get("abv") is None, "ageStatement": bottle.get("ageStatement", "unknown") == "unknown",
                 "category": bottle.get("category", "unknown") == "unknown", "bottlingType": bottle.get("bottlingType", "unknown") == "unknown",
                 "country": not bottle.get("country"), "region": regional and not bottle.get("region"),
                 "distillery": not bottle.get("distilleryIds") and "distilleryId" not in bottle.get("evidence", {})}
        for field, missing in needs.items():
            if missing:
                reason = researched.get(field) or researched.get("all")
                items.append(finding("UNPROVABLE" if reason else "GAP", "missing-" + field, bottle, reason or "No verified value recorded."))
        abv, years = bottle.get("abv"), bottle.get("ageYears")
        if abv is not None and not 20 <= abv <= 80:
            items.append(finding("BLOCKER", "abv-range", bottle, f"ABV {abv} is outside 20–80."))
        if years is not None and years > 60:
            items.append(finding("BLOCKER", "age-range", bottle, f"{years} years is implausible."))
        named = age_candidates(bottle["name"])
        if named and (bottle.get("ageStatement") == "nas" or (years is not None and years not in named)):
            items.append(finding("BLOCKER", "age-name-mismatch", bottle, f"Name states {sorted(named)} but the record says {years if years else 'NAS'}."))
        if len(by_name[title_key(bottle["name"])]) > 1:
            others = [row["id"] for row in by_name[title_key(bottle["name"])] if row["id"] != bottle["id"]]
            items.append(finding("BLOCKER", "duplicate-name", bottle, "Same name under another whisky ID: " + ", ".join(others)))
        if not rated[bottle["id"]]:
            items.append(finding("INFO", "unrated", bottle, "No ballots recorded for this whisky."))
    for entry in log:
        if entry["outcome"] == "discrepancy":
            bottle = bottles[entry["whiskyId"]]
            items.append({**finding("BLOCKER", "discrepancy", bottle, f"Club recorded {entry['before']}; evidence says {entry['after']}.", "discrepancy:" + entry["group"]),
                          "source": entry["source"]})
    for item in items:
        decision = decisions.get("whiskies", {}).get(item["whiskyId"], {})
        if item["severity"] == "BLOCKER" and item["key"] in decision.get("acknowledge", {}):
            item["severity"], item["acknowledged"] = "ACKED", decision["acknowledge"][item["key"]]
    return items


def summarise(items):
    counts = collections.Counter(item["severity"] for item in items)
    return counts, counts["BLOCKER"] + counts["GAP"]


def decision_problems(decisions, snapshot):
    problems = []
    ids = {sample["bottle"]["id"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    merged_away = {note["was"] for note in decisions.get("merges", {}).values()}
    if decisions.get("schema") != 1:
        problems.append("decisions schema must be 1")
    if not set(decisions.get("keepClub", [])) <= set(GROUPS):
        problems.append("keepClub names an unknown field group")
    for wid, decision in decisions.get("whiskies", {}).items():
        if wid not in ids and wid not in merged_away:
            problems.append(f"{wid}: not in the archive")
        for key in ("rename", "mergeInto"):
            note = decision.get(key)
            if note is not None and (len(note.get("why", "")) < 8 or (key == "rename" and not note.get("to", "").strip())):
                problems.append(f"{wid}: {key} needs a reason" + (" and a new name" if key == "rename" else ""))
        target = (decision.get("mergeInto") or {}).get("id")
        if target and (target == wid or target not in decisions["whiskies"] or "mergeInto" in decisions["whiskies"][target]):
            problems.append(f"{wid}: mergeInto must name a different whisky that is kept")
        if decision.get("status") not in STATUSES:
            problems.append(f"{wid}: invalid status")
        for field, proof in decision.get("evidence", {}).items():
            parsed = urlsplit(proof.get("source", ""))
            if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
                problems.append(f"{wid}: {field} needs an HTTPS source")
            if len(proof.get("quote", "").strip()) < 8:
                problems.append(f"{wid}: {field} needs a quote")
        for field in decision.get("fields", {}):
            names = ("ageStatement", "ageYears") if field.startswith("age") else (field,)
            if not any(name in decision.get("evidence", {}) for name in names):
                problems.append(f"{wid}: {field} has no evidence")
        spec = decision.get("fields", {}).get("distillery")
        if spec and (spec.get("kind") not in DISTILLERY_KINDS or (spec["kind"] in ("single", "multiple") and not spec.get("names"))):
            problems.append(f"{wid}: invalid distillery decision")
        category, bottling = decision.get("fields", {}).get("category", "other"), decision.get("fields", {}).get("bottlingType", "official")
        if category not in CATEGORIES or bottling not in BOTTLING_TYPES:
            problems.append(f"{wid}: invalid category or bottling type")
        for rule in decision.get("resolveIssues", []):
            if not rule.get("match") or not rule.get("why"):
                problems.append(f"{wid}: resolveIssues needs match and why")
        for key, reason in decision.get("acknowledge", {}).items():
            if not isinstance(reason, str) or len(reason) < 8:
                problems.append(f"{wid}: acknowledge {key} needs a reason")
        problems += flavour_problems(wid, decision.get("flavour"))
    return problems


def flavour_problems(wid, note):
    if note is None:
        return []
    if not note.get("tags"):
        return [] if len(str(note.get("unresolved", "")).strip()) >= 8 else [f"{wid}: flavour needs cited tags or a reason none were found"]
    problems = []
    parsed = urlsplit(note.get("source", ""))
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        problems.append(f"{wid}: flavour needs an HTTPS source")
    tags, named = note["tags"], flavour_tags(note.get("quote", ""))
    if not isinstance(tags, list) or len(tags) > 30 or len(set(tags)) != len(tags) or not set(tags) <= set(named):
        problems.append(f"{wid}: flavour tags must be vocabulary words the quote names")
    if note.get("match") not in FLAVOUR_MATCHES:
        problems.append(f"{wid}: flavour match must be exact or expression")
    return problems


def import_research(snapshot, decisions, paths):
    """Fold agent batch results into the decisions. A follow-up batch that researched only the gaps adds its fields
    and evidence to what is already there; it never drops a fact an earlier batch proved. A field it filled or retried
    replaces that field's old unresolved note. Curation keys (accept, acknowledge, resolveIssues) are never overwritten."""
    bottles = {sample["bottle"]["id"]: sample["bottle"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    names = {row["id"]: row["name"] for row in snapshot["distilleries"]}
    whiskies = decisions.setdefault("whiskies", {})
    for path in paths:
        for row in read_json(path)["results"]:
            bottle = bottles[row["whiskyId"]]
            entry = whiskies.setdefault(row["whiskyId"], {})
            fields, evidence = row.get("fields", {}), row.get("evidence", {})
            settled = set(fields) | {item["field"] for item in row.get("unresolved", [])}
            entry["unresolved"] = [item for item in entry.get("unresolved", []) if item["field"] not in settled] + row.get("unresolved", [])
            entry.setdefault("fields", {}).update(fields)
            entry.setdefault("evidence", {}).update(evidence)
            if row.get("notes") and row["notes"] not in entry.get("notes", ""):
                entry["notes"] = (entry.get("notes", "") + " | " + row["notes"]).strip(" |")
            if row.get("status") == "corrected" or "status" not in entry:
                entry["status"] = row.get("status", "partial")
            if entry["status"] == "unresolved" and entry["fields"]:
                entry["status"] = "partial"
            entry["name"] = bottle["name"]
            entry.setdefault("club", {
                "abv": bottle.get("abv"), "ageStatement": bottle.get("ageStatement"), "ageYears": bottle.get("ageYears"),
                "category": bottle.get("category"), "bottlingType": bottle.get("bottlingType"), "country": bottle.get("country"),
                "region": bottle.get("region"), "distilleries": [names[value] for value in bottle.get("distilleryIds", [])],
                "origin": bottle.get("origin", ""),
            })
    return decisions


def import_flavour(snapshot, decisions, paths):
    """Merge tasting-note research rows {whiskyId, status, source, quote, match, why}. The tags are derived from the
    verbatim quote, never taken from the researcher, and nothing but the whisky's flavour entry changes."""
    present = {sample["bottle"]["id"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    whiskies = decisions.setdefault("whiskies", {})
    for path in paths:
        for row in read_json(path)["results"]:
            if row["whiskyId"] not in present or row["whiskyId"] not in whiskies:
                raise ValueError(f"{row['whiskyId']}: not a reviewed whisky in the archive")
            tags = flavour_tags(row.get("quote", "")) if row.get("status") == "found" else []
            if tags:
                note = {"tags": tags, "source": row["source"], "quote": row["quote"], "match": row.get("match")}
            else:
                note = {"unresolved": tidy(row.get("why") or "The cited text names no flavour from the vocabulary.")}
            whiskies[row["whiskyId"]]["flavour"] = note
    return decisions


def private_host(host):
    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(host, 443)}
    except OSError:
        return False
    return any(not ipaddress.ip_address(address).is_global for address in addresses)


def page_text(url):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or private_host(parsed.hostname):
        return None, "blocked"
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; DramSocietyHistoryAudit/1.0)", "Accept": "text/html,*/*"})
    try:
        with urlopen(request, timeout=25) as response:
            return response.read(3_000_000).decode("utf-8", errors="replace"), "ok"
    except HTTPError as error:
        return None, f"http-{error.code}"
    except Exception as error:
        return None, type(error).__name__.lower()


def normal(value):
    value = re.sub(r"(?is)<(script|style|noscript).*?</\1>", " ", value)
    value = html.unescape(re.sub(r"(?s)<[^>]+>", " ", value))
    value = unicodedata.normalize("NFKC", value).casefold().translate(str.maketrans({"\u2019": "'", "\u2018": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u00a0": " "}))
    return " ".join(value.split())


def quote_in_page(quote, text):
    pieces = [normal(piece) for piece in re.split(r"…|\.\.\.", quote) if len(normal(piece)) >= 8]
    return bool(pieces) and all(piece in text for piece in pieces)


def verify_sources(decisions, workers=8):
    pairs = {(wid, field): proof for wid, decision in decisions["whiskies"].items() for field, proof in decision.get("evidence", {}).items()}
    pairs.update({(wid, "flavour"): decision["flavour"] for wid, decision in decisions["whiskies"].items() if (decision.get("flavour") or {}).get("tags")})
    urls = sorted({proof["source"] for proof in pairs.values()})
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        pages = dict(zip(urls, pool.map(page_text, urls)))
    results = {}
    for (wid, field), proof in sorted(pairs.items()):
        body, state = pages[proof["source"]]
        results[f"{wid}:{field}"] = state if body is None else ("match" if quote_in_page(proof["quote"], normal(body)) else "quote-not-found")
    decisions["verification"] = {"checkedOn": date.today().isoformat(), "results": results}
    return collections.Counter(value if value in ("match", "quote-not-found") else "unreachable" for value in results.values())


def prune_unverified(decisions):
    """Move fields whose quote was not found on the re-fetched page back to unresolved; unreachable pages are kept."""
    dropped = []
    results = decisions.get("verification", {}).get("results", {})
    for key, state in list(results.items()):
        if state != "quote-not-found":
            continue
        wid, field = key.split(":", 1)
        decision = decisions["whiskies"].get(wid)
        if field == "flavour" and decision and (decision.get("flavour") or {}).get("tags"):
            results.pop(key)
            decision["flavour"] = {"unresolved": "The quoted tasting note was not found on the cited page when it was re-fetched."}
            dropped.append(key)
            continue
        if not decision or field not in decision.get("evidence", {}):
            continue
        results.pop(key)
        group = {"ageStatement", "ageYears"} if field in ("ageStatement", "ageYears") else {field}
        for name in group:
            results.pop(f"{wid}:{name}", None)
            if name in decision.get("fields", {}) or name in decision.get("evidence", {}):
                decision.get("fields", {}).pop(name, None)
                decision.get("evidence", {}).pop(name, None)
                decision.setdefault("unresolved", []).append({"field": name, "why": "The quoted text was not found on the cited page when it was re-fetched."})
                dropped.append(f"{wid}:{name}")
        if decision.get("status") in ("verified", "corrected") and not decision.get("fields"):
            decision["status"] = "partial"
    return dropped


def table(rows):
    lines = ["| " + " | ".join(str(cell).replace("|", "\\|").replace("\n", " ") for cell in row) + " |" for row in rows]
    return lines[:1] + ["|" + " --- |" * len(rows[0])] + lines[1:] + [""]


def show(value):
    if isinstance(value, (list, tuple)):
        return " / ".join(str(item) for item in value if item not in (None, "")) or "—"
    return "—" if value in (None, "") else str(value)


def club_changes(snapshot, decisions):
    """What the review changed, measured against the values the club originally recorded."""
    names = {row["id"]: row["name"] for row in snapshot["distilleries"]}
    seen, rows = set(), []
    for meeting in snapshot["meetings"]:
        for sample in meeting["samples"]:
            bottle = sample["bottle"]
            decision = decisions.get("whiskies", {}).get(bottle["id"])
            if not decision or "club" not in decision or bottle["id"] in seen:
                continue
            seen.add(bottle["id"])
            club = decision["club"]
            for group in GROUPS:
                if group == "age":
                    before = (club.get("ageStatement", "unknown"), club.get("ageYears"))
                elif group == "distillery":
                    before = tuple(sorted((find_distillery(snapshot, name) or {"id": name})["id"] for name in club.get("distilleries") or []))
                else:
                    before = club.get(group)
                after, proof = current(bottle, group), proof_for(decision, group)
                if proof and not blank(group, after) and not same(group, before, after):
                    rows.append({"whiskyId": bottle["id"], "name": bottle["name"], "group": group, "source": proof["source"],
                                 "kind": "filled" if blank(group, before) else "corrected",
                                 "before": [names.get(value, value) for value in before] if group == "distillery" else before,
                                 "after": [names.get(value, value) for value in after] if group == "distillery" else after})
    return rows


def report(snapshot, decisions, items, log):
    counts, unresolved = summarise(items)
    outcomes = collections.Counter(entry["outcome"] for entry in log if entry["group"] != "flavour")
    changes = club_changes(snapshot, decisions)
    filled = collections.Counter(row["group"] for row in changes if row["kind"] == "filled")
    corrected = [row for row in changes if row["kind"] == "corrected"]
    verification = collections.Counter(decisions.get("verification", {}).get("results", {}).values())
    present = {s["bottle"]["id"] for m in snapshot["meetings"] for s in m["samples"]}
    checked = sum(1 for wid in decisions["whiskies"] if wid in present)
    flavour = {wid: decision["flavour"] for wid, decision in decisions["whiskies"].items() if wid in present and decision.get("flavour")}
    cited = sum(1 for note in flavour.values() if note.get("tags"))
    lines = [
        "# Whisky history review", "",
        "Generated by `python scripts/history_audit.py report`; do not edit by hand. The research ledger is "
        "[`sources/history-decisions.json`](../sources/history-decisions.json).", "",
        f"- Whiskies checked: **{checked}** of {len(present)}",
        f"- Field values backed by a cited source: {outcomes['confirmed'] + outcomes['filled'] + outcomes['corrected']}; "
        f"blanks filled: {sum(filled.values())} ({', '.join(f'{group} {number}' for group, number in sorted(filled.items())) or 'none'}); "
        f"club values corrected: {len(corrected)}",
        f"- Items still needing a decision: **{unresolved}** ({counts['BLOCKER']} blocking, {counts['GAP']} unresearched gaps)",
        f"- Researched but unprovable: {counts['UNPROVABLE']}; acknowledged by the owner: {counts['ACKED']}",
        f"- Tasting notes researched for whiskies that had no sourced flavour: {cited} cited, {len(flavour) - cited} with no published note found",
        f"- Quotes re-checked against the live page: {verification['match']} found, {verification['quote-not-found']} not found, "
        f"{sum(verification.values()) - verification['match'] - verification['quote-not-found']} unreachable from the build machine", "",
    ]
    pending = [item for item in items if item["severity"] in ("BLOCKER", "GAP")]
    lines += ["## Needs the owner", ""]
    lines += table([("Whisky", "Issue", "Detail")] + [(item["name"], item["code"], item["detail"]) for item in pending]) if pending else ["Nothing is waiting.", ""]
    lines += ["## Corrections to what the club recorded", "",
              "The club's original label and every ballot are untouched. Each value below was replaced by a cited source.", ""]
    lines += table([("Whisky", "Field", "Club value", "Verified value", "Source")] + [
        (row["name"], row["group"], show(row["before"]), show(row["after"]), row["source"]) for row in corrected]) if corrected else ["None.", ""]
    lines += ["## Acknowledged by the owner", ""]
    acked = [item for item in items if item["severity"] == "ACKED"]
    lines += table([("Whisky", "Item", "Reason")] + list(dict.fromkeys((item["name"], item["key"], item["acknowledged"]) for item in acked))) if acked else ["None.", ""]
    kept = [entry for entry in log if entry["outcome"] == "club-kept"]
    lines += ["## Club values kept where a source differs", "",
              f"The owner keeps the club's recorded {', '.join(decisions.get('keepClub', [])) or 'values'}; sources only fill blanks. "
              "The differing source value is listed so it can be checked against the bottle.", ""]
    lines += table([("Whisky", "Field", "Club value (kept)", "Source says", "Source")] + [
        (entry["name"], entry["group"], show(entry["before"]), show(entry["after"]), entry["source"]) for entry in kept]) if kept else ["None.", ""]
    renamed = {wid: decision["rename"] for wid, decision in decisions["whiskies"].items() if decision.get("rename") and wid in present}
    merged = [decision for decision in decisions["whiskies"].values() if decision.get("mergeInto")]
    lines += ["## Names and duplicates fixed", "",
              "Ballots and scores are untouched; the club's original label stays on each tasting as its source label.", ""]
    rows = [(decisions["whiskies"][wid]["name"], note["to"], note["why"]) for wid, note in renamed.items()]
    rows += [(decision["name"], "merged into " + decisions["whiskies"][decision["mergeInto"]["id"]]["name"], decision["mergeInto"]["why"]) for decision in merged]
    lines += table([("Club name", "Now", "Why")] + rows) if rows else ["None.", ""]
    lines += ["## Researched but not provable", ""]
    unprovable = [item for item in items if item["severity"] == "UNPROVABLE"]
    lines += table([("Whisky", "Field", "Why")] + [(item["name"], item["code"].removeprefix("missing-"), item["detail"]) for item in unprovable]) if unprovable else ["None.", ""]
    lines += ["## No published tasting note found", "",
              "These whiskies keep the “no sourced flavour notes” label until a note for the same bottling is published.", ""]
    missing = sorted((decisions["whiskies"][wid]["name"], note["unresolved"]) for wid, note in flavour.items() if not note.get("tags"))
    lines += table([("Whisky", "Why")] + missing) if missing else ["None.", ""]
    return "\n".join(lines)


def load():
    snapshot = validate(read_json(ARCHIVE))
    decisions = read_json(DECISIONS) if DECISIONS.exists() else {"schema": 1, "whiskies": {}}
    return snapshot, decisions


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, help_text in (("check", "fail on unresolved items or changed ballots"),
                            ("report", "write docs/history-review.md and sources/history-review.json")):
        commands.add_parser(name, help=help_text).add_argument("--quiet", action="store_true", help="print counts only")
    commands.add_parser("apply", help="write the cleaned sources/archive.json from the decisions")
    verify = commands.add_parser("verify-sources", help="re-fetch every cited page and confirm the quote is on it")
    verify.add_argument("--prune", action="store_true", help="move fields whose quote is not on the page back to unresolved")
    merge = commands.add_parser("import-research", help="merge agent batch result files into the decisions")
    merge.add_argument("files", nargs="+", type=Path)
    notes = commands.add_parser("import-flavour", help="merge cited tasting-note result files into the decisions")
    notes.add_argument("files", nargs="+", type=Path)
    args = parser.parse_args(argv)
    snapshot, decisions = load()
    if args.command == "import-flavour":
        decisions = import_flavour(snapshot, decisions, args.files)
        write_json(DECISIONS, decisions)
        print(f"Tasting notes now cite {sum(1 for row in decisions['whiskies'].values() if (row.get('flavour') or {}).get('tags'))} whiskies.")
        return 0
    if args.command == "import-research":
        decisions = import_research(snapshot, decisions, args.files)
        write_json(DECISIONS, decisions)
        print(f"Decisions now cover {len(decisions['whiskies'])} whiskies.")
        return 0
    if args.command == "verify-sources":
        print(dict(verify_sources(decisions)))
        if args.prune:
            print(f"Moved {len(prune_unverified(decisions))} unverifiable fields back to unresolved.")
        write_json(DECISIONS, decisions)
        return 0
    problems = decision_problems(decisions, snapshot)
    if problems:
        print("\n".join(problems[:40]))
        return 1
    if args.command == "apply":
        decisions.setdefault("ballots", pin_ballots(snapshot))
        decisions.setdefault("scope", sorted({sample["bottle"]["id"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}))
        decisions["merges"] = merge_map(snapshot, decisions)
        cleaned, log = apply(snapshot, decisions)
        drift = ballot_drift(cleaned, decisions["ballots"], decisions["merges"])
        if drift:
            print("\n".join(drift))
            return 1
        write_json(DECISIONS, decisions)
        ARCHIVE.write_text(dumps(cleaned), encoding="utf-8")
        print(f"Applied to {len({entry['whiskyId'] for entry in log})} whiskies.")
        return 0
    cleaned, log = apply(snapshot, decisions)
    items = findings(cleaned, decisions, log)
    counts, unresolved = summarise(items)
    drift = ballot_drift(snapshot, decisions.get("ballots", {}), decisions.get("merges"))
    if args.command == "report":
        REPORT.write_text(report(cleaned, decisions, items, log), encoding="utf-8")
        write_json(REVIEW, {"schema": 1, "approved": unresolved == 0 and not drift, "unresolved": unresolved + len(drift), "revision": snapshot["revision"],
                            "snapshotSha256": hashlib.sha256(dumps(snapshot).encode()).hexdigest(), "counts": dict(counts)})
    print(dict(counts), "unresolved:", unresolved)
    for item in items:
        if item["severity"] in ("BLOCKER", "GAP") and not args.quiet:
            print(f"  {item['severity']:7} {item['code']:22} {item['name']}: {item['detail']}")
    print("\n".join(drift))
    return 1 if unresolved or drift else 0


if __name__ == "__main__":
    sys.exit(main())
