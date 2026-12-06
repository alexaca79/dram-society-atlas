"""Validate canonical meetings and build the public, versioned read models."""

import copy
import json
import math
from datetime import date
from urllib.parse import urlsplit

from scripts.blind import blind_flag, blind_metadata
from scripts.refresh import BACKFILL, EXPRESSIONS, FAMILIES, REPEAT_EXPRESSIONS, WORDS, profile
from scripts.entities import BOTTLING_TYPES, CATEGORIES, PRODUCT_FIELDS, TEXT_FIELDS, public_entities, public_evidence


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _text(value, label, blank=False):
    _require(isinstance(value, str) and len(value) <= 10000 and (blank or value.strip()), f"Invalid {label}")


def _number(value, minimum, maximum):
    return type(value) in (int, float) and math.isfinite(value) and minimum <= value <= maximum


def validate(snapshot):
    _require(isinstance(snapshot, dict) and snapshot.get("schema") == 2, "Expected archive schema 2")
    _text(snapshot.get("revision"), "publication revision")
    catalogs = {}
    for collection in ("members", "distilleries", "brands", "organizations"):
        rows = snapshot.get(collection, [] if collection in ("brands", "organizations") else None)
        _require(isinstance(rows, list), f"Expected {collection}")
        ids = set()
        for item in rows:
            _require(isinstance(item, dict), f"Invalid {collection} entry")
            _text(item.get("id"), f"{collection} ID")
            _text(item.get("name"), f"{collection} name")
            _require(item["id"] not in ids, f"Duplicate {collection} ID")
            _require(isinstance(item.get("aliases", []), list), "Aliases must be an array")
            for alias in item.get("aliases", []):
                _text(alias, "alias")
            ids.add(item["id"])
        catalogs[collection] = ids
    for collection in ("distilleries", "brands", "organizations"):
        for row in snapshot.get(collection, []):
            _require(row.get("ownerId") is None or row["ownerId"] in catalogs["organizations"], "Unknown owner")
            if row.get("source"):
                _url(row["source"])
    meetings = snapshot.get("meetings")
    _require(isinstance(meetings, list) and meetings, "Archive has no meetings")
    meeting_ids, sample_ids = set(), set()
    for meeting in meetings:
        _text(meeting.get("id"), "meeting ID")
        _require(meeting["id"] not in meeting_ids, "Duplicate meeting ID")
        meeting_ids.add(meeting["id"])
        raw_date = meeting.get("date")
        _require(isinstance(raw_date, str) and len(raw_date) == 10, "Invalid meeting date")
        _require(date.fromisoformat(raw_date).isoformat() == raw_date, "Invalid meeting date")
        _require(type(meeting.get("revision")) is int and meeting["revision"] >= 0, "Invalid meeting revision")
        _require(isinstance(meeting.get("samples"), list) and meeting["samples"], "Meeting has no samples")
        numbers = set()
        for sample in meeting["samples"]:
            _text(sample.get("id"), "sample ID")
            if "sourceLabel" in sample:
                _text(sample["sourceLabel"], "original whisky label")
            has_blind = "blind" in sample or "blindBasis" in sample
            if has_blind:
                _require("blind" in sample and "blindBasis" in sample, "Blind flag and basis must be supplied together")
                _require(type(sample["blind"]) is bool, "Invalid blind flag")
                expected_blind, expected_basis = blind_flag(
                    meeting["date"],
                    sample.get("sourceLabel", sample.get("bottle", {}).get("name", "")),
                )
                _require((sample["blind"], sample["blindBasis"]) == (expected_blind, expected_basis),
                         "Blind flag disagrees with the confirmed cutover")
            _require(sample["id"] not in sample_ids, "Duplicate sample ID")
            sample_ids.add(sample["id"])
            number = sample.get("number")
            _require(type(number) is int and number > 0 and number not in numbers, "Invalid/duplicate sample number")
            numbers.add(number)
            bottle = sample.get("bottle")
            _require(isinstance(bottle, dict), "Missing bottle")
            _text(bottle.get("id"), "bottle ID")
            _text(bottle.get("name"), "bottle name")
            _require(bottle.get("distilleryId") is None or bottle["distilleryId"] in catalogs["distilleries"], "Unknown distillery")
            validate_product(bottle, catalogs)
            age = bottle.get("ageStatement")
            years = bottle.get("ageYears")
            _require(age in ("unknown", "nas", "years"), "Invalid age statement")
            _require((type(years) is int and 0 < years <= 200) if age == "years" else years is None, "Invalid age years")
            abv = bottle.get("abv")
            _require(abv is None or (_number(abv, 0, 100) and abv > 0), "Invalid ABV")
            for field in ("origin", "bottler", "cask", "notes"):
                _text(bottle.get(field, ""), field, blank=True)
            _require(sample.get("averagePolicy", "ballots") in ("ballots", "legacy"), "Invalid average policy")
            legacy = sample.get("legacyAvg")
            _require(legacy is None or _number(legacy, 0, 100), "Invalid legacy average")
            ratings = sample.get("ratings")
            _require(isinstance(ratings, list), "Missing ratings")
            members = set()
            for rating in ratings:
                member = rating.get("memberId")
                _require(member in catalogs["members"] and member not in members, "Unknown/duplicate rating member")
                members.add(member)
                _require(_number(rating.get("score"), 0, 100), "Invalid rating")
    public_entities(snapshot, [sample["bottle"] for meeting in meetings for sample in meeting["samples"]])
    return snapshot


def _url(value):
    _text(value, "source URL")
    parsed = urlsplit(value)
    _require(parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password, "Invalid source URL")


def validate_product(bottle, catalogs):
    for field, collection in (("brandId", "brands"), ("bottlerId", "organizations"), ("bottledForId", "organizations")):
        _require(bottle.get(field) is None or bottle[field] in catalogs[collection], f"Unknown {field}")
    ids = bottle.get("distilleryIds", [bottle["distilleryId"]] if bottle.get("distilleryId") else [])
    _require(isinstance(ids, list) and all(isinstance(value, str) and value in catalogs["distilleries"] for value in ids)
             and len(ids) == len(set(ids)), "Invalid contributing distilleries")
    _require(bottle.get("distilleryId") is None or bottle["distilleryId"] in ids, "Primary distillery missing from contributors")
    _require(bottle.get("bottlingType", "unknown") in BOTTLING_TYPES, "Invalid bottling type")
    _require(bottle.get("category", "unknown") in CATEGORIES, "Invalid whisky category")
    for field in TEXT_FIELDS:
        _text(bottle.get(field, ""), field, blank=True)
    for field, maximum in (("distilledYear", 2200), ("bottledYear", 2200), ("volumeMl", 100000)):
        value = bottle.get(field)
        _require(value is None or (type(value) is int and 0 < value <= maximum), f"Invalid {field}")
    if bottle.get("distilledYear") and bottle.get("bottledYear"):
        _require(bottle["distilledYear"] <= bottle["bottledYear"], "Bottled before distillation")
    for field in ("aliases", "identityIssues"):
        _require(isinstance(bottle.get(field, []), list), f"Invalid {field}")
        for value in bottle.get(field, []):
            _text(value, field)
    _require(isinstance(bottle.get("evidence", {}), dict), "Invalid evidence")
    for field, evidence in bottle.get("evidence", {}).items():
        _require(field in (*PRODUCT_FIELDS, "origin", "bottler") and isinstance(evidence, dict), "Invalid evidence field")
        _text(evidence.get("value"), "evidence value")
        _require(evidence.get("kind", "source-label") in ("source-label", "reviewed-alias", "verified-relationship", "manual"), "Invalid evidence kind")
        if evidence.get("source"):
            _url(evidence["source"])
    research_annotations(bottle)


def research_annotations(bottle):
    tags, sources = bottle.get("flavourTags", []), bottle.get("flavourSources", [])
    _require(isinstance(tags, list) and len(tags) <= 30, "Invalid researched flavour tags")
    _require(all(isinstance(tag, str) and tag in WORDS for tag in tags), "Unknown researched flavour tag")
    _require(len(tags) == len(set(tags)), "Duplicate researched flavour tag")
    _require(isinstance(sources, list) and len(sources) <= 10, "Invalid researched flavour sources")
    for source in sources:
        _url(source)
    _require(not tags or sources, "Researched flavour tags require attribution")
    fields = bottle.get("fieldSources", {})
    _require(isinstance(fields, dict), "Invalid automatic field sources")
    for field, source in fields.items():
        _require(field in (*PRODUCT_FIELDS, "origin", "flavourTags"), "Unknown automatic field source")
        _url(source)
    return tags, sources, fields


def read_models(snapshot):
    validate(snapshot)
    distilleries = {row["id"]: row["name"] for row in snapshot["distilleries"]}
    brands = {row["id"]: row["name"] for row in snapshot.get("brands", [])}
    organizations = {row["id"]: row["name"] for row in snapshot.get("organizations", [])}
    tastings, ratings = [], []
    for meeting in sorted(snapshot["meetings"], key=lambda item: (item["date"], item["id"])):
        for sample in sorted(meeting["samples"], key=lambda item: item["number"]):
            bottle = sample["bottle"]
            notes = bottle.get("notes", "")
            source_name = sample.get("sourceLabel", bottle["name"])
            if source_name != bottle["name"] and source_name not in bottle.get("aliases", []):
                source_name = bottle["name"]
            profile_name = source_name
            stored_profile = not notes.strip() and bool(bottle.get("profile"))
            tags, source = ({}, None) if stored_profile else profile(notes, source_name)
            if not tags and not stored_profile and source_name != bottle["name"]:
                tags, source = profile(notes, bottle["name"])
                profile_name = bottle["name"]
            if not tags and bottle.get("profile"):
                tags = bottle["profile"]
                _require(isinstance(tags, dict), "Invalid profile")
                for family, words in tags.items():
                    _require(family in FAMILIES and isinstance(words, list) and len(words) <= 20, "Invalid profile family")
                    _require(all(isinstance(word, str) and 0 < len(word) <= 50 for word in words), "Invalid profile descriptor")
                source = bottle.get("source")
            researched_tags, researched_sources, field_sources = research_annotations(bottle)
            use_research = bool(researched_tags) and not notes.strip() and (
                not bottle.get("profile") or bottle.get("sourceKind") == "Verified research")
            if use_research:
                tags = {}
                for word in researched_tags:
                    family = WORDS[word]
                    if len(tags.setdefault(family, [])) < 3:
                        tags[family].append(word)
                source = researched_sources[0]
            ballots = sample["ratings"]
            average = sum(row["score"] for row in ballots) / len(ballots) if ballots else None
            if sample.get("averagePolicy") == "legacy":
                average = sample.get("legacyAvg")
            blind, blind_basis = blind_flag(meeting["date"], sample.get("sourceLabel", bottle["name"]))
            tasting = {
                "id": sample["id"], "meetingId": meeting["id"], "sample": sample["number"],
                "name": bottle["name"], "date": meeting["date"], "origin": bottle.get("origin", ""),
                "distillery": distilleries.get(bottle.get("distilleryId")),
                "avg": average, "votes": len(ballots), "profile": tags,
                "blind": blind, "blindBasis": blind_basis,
                "ageStatement": bottle["ageStatement"], "ageYears": bottle["ageYears"],
                "abv": bottle.get("abv"),
                "whiskyId": bottle["id"], "sourceLabel": sample.get("sourceLabel", bottle["name"]),
                "brand": brands.get(bottle.get("brandId")), "bottler": organizations.get(bottle.get("bottlerId"), bottle.get("bottler", "")),
                "bottledFor": organizations.get(bottle.get("bottledForId")),
            }
            tasting.update({key: copy.deepcopy(bottle[key]) for key in PRODUCT_FIELDS if key in bottle and key not in ("name", "bottler")})
            tasting["distilleries"] = [distilleries[value] for value in bottle.get("distilleryIds", [])]
            tasting["identityIssues"] = bottle.get("identityIssues", [])
            if field_sources:
                tasting["fieldSources"] = copy.deepcopy(field_sources)
            if use_research:
                tasting["flavourTags"] = list(researched_tags)
                tasting["flavourSources"] = list(researched_sources)
            if source:
                _require(isinstance(source, str) and source.startswith("https://"), "Invalid attribution URL")
                default_kind = BACKFILL[profile_name][0] if profile_name in BACKFILL and profile_name not in EXPRESSIONS else "Producer"
                tasting.update(source=source, sourceKind="Verified research" if use_research else bottle.get("sourceKind", default_kind))
            elif bottle.get("sourceKind") and tags:
                tasting["sourceKind"] = bottle["sourceKind"]
            if bottle.get("sourceDate"):
                tasting["sourceDate"] = date.fromisoformat(bottle["sourceDate"]).isoformat()
            tastings.append(tasting)
            ratings.extend({"tastingId": sample["id"], **row} for row in ballots)
    donors = {row["name"]: row for row in tastings if row["name"] in REPEAT_EXPRESSIONS and row["profile"] and not row.get("sourceKind")}
    for row in tastings:
        if not row["profile"] and row["name"] in donors:
            donor = donors[row["name"]]
            row.update(profile=copy.deepcopy(donor["profile"]), sourceKind="Other club tasting", sourceDate=donor["date"])
    ledger = {"schema": 2, "revision": snapshot["revision"], "families": list(FAMILIES), "tastings": tastings}
    ledger["analytics"] = {"blind": blind_metadata()}
    ledger["entities"] = public_entities(snapshot, [sample["bottle"] for meeting in snapshot["meetings"] for sample in meeting["samples"]])
    member_data = {
        "schema": 1, "revision": snapshot["revision"],
        "members": [{"id": row["id"], "name": row["name"]} for row in snapshot["members"]],
        "ratings": ratings,
    }
    return ledger, member_data


def public_snapshot(snapshot):
    """Explicit allowlist: never persist raw notes, draft/session fields or imports."""
    ledger, _ = read_models(snapshot)
    profiles = {row["id"]: row for row in ledger["tastings"]}
    result = {
        "schema": 2, "revision": snapshot["revision"],
        "members": [{"id": row["id"], "name": row["name"], "aliases": []} for row in snapshot["members"]],
        **{collection: ledger["entities"][collection] for collection in ("distilleries", "brands", "organizations")},
        "meetings": [],
    }
    for meeting in snapshot["meetings"]:
        published = {key: meeting[key] for key in ("id", "date", "revision")}
        published["samples"] = []
        for sample in meeting["samples"]:
            bottle = sample["bottle"]
            clean = {key: bottle.get(key) for key in (
                "id", "name", "distilleryId", "ageStatement", "ageYears", "abv",
                "origin", "bottler", "cask",
            )}
            clean["notes"] = ""
            clean.update({key: copy.deepcopy(bottle[key]) for key in (*PRODUCT_FIELDS, "aliases", "evidence", "identityIssues") if key in bottle})
            if "evidence" in clean:
                clean["evidence"] = public_evidence(clean["evidence"])
            enriched = profiles[sample["id"]]
            for field in ("profile", "source", "sourceKind", "sourceDate", "flavourTags", "flavourSources", "fieldSources"):
                if field in enriched:
                    clean[field] = copy.deepcopy(enriched[field])
            published["samples"].append({
                "id": sample["id"], "number": sample["number"], "bottle": clean,
                "ratings": [{"memberId": row["memberId"], "score": row["score"]} for row in sample["ratings"]],
                "averagePolicy": sample.get("averagePolicy", "ballots"),
                "legacyAvg": sample.get("legacyAvg"),
                "blind": enriched["blind"], "blindBasis": enriched["blindBasis"],
            })
            if "sourceLabel" in sample:
                _text(sample["sourceLabel"], "source label")
                published["samples"][-1]["sourceLabel"] = sample["sourceLabel"]
            if "legacyMetadata" in sample:
                original = sample["legacyMetadata"]
                _require(isinstance(original, dict), "Invalid legacy metadata")
                for field in ("age", "abv", "price", "size", "origin"):
                    _text(original.get(field, ""), "legacy " + field, blank=True)
                published["samples"][-1]["legacyMetadata"] = {field: original.get(field, "") for field in ("age", "abv", "price", "size", "origin")}
        result["meetings"].append(published)
    validate(result)
    return result


def dumps(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n"
