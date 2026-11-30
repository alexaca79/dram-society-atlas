"""Reconcile frozen legacy/form exports; refuse publication until conflicts are reviewed."""

import argparse
import csv
import hashlib
import io
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.archive import dumps, validate
from scripts.entities import enrich_snapshot, entity_report
from scripts.refresh import ALIASES, DISTILLERIES, distillery, score, tasting_date


def key(value):
    return " ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold()))


def identifier(kind, value):
    return kind + "-" + hashlib.sha256(value.encode()).hexdigest()[:20]


def records(text):
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff"), newline=""), strict=True)
    if not reader.fieldnames or len(set(reader.fieldnames)) != len(reader.fieldnames):
        raise ValueError("Missing or duplicate CSV headers")
    rows = list(reader)
    if any(None in row or None in row.values() for row in rows):
        raise ValueError("Inconsistent CSV row width")
    return reader.fieldnames, rows


def bottle(name, distillery_id=None, raw=None):
    raw = raw or {}
    age_text = str(raw.get("ageYears", raw.get("AGE", ""))).strip()
    age = int(age_text) if re.fullmatch(r"[1-9]\d?", age_text) else None
    age_kind = "years" if age else "nas" if key(age_text) == "nas" else "unknown"
    abv_text = str(raw.get("abv", raw.get("ABV", ""))).strip().rstrip("%")
    abv = float(abv_text) if re.fullmatch(r"\d+(?:\.\d+)?", abv_text) else None
    if abv is not None and not 0 < abv <= 100:
        abv = None
    result = {
        "id": identifier("bottle", name), "name": name, "distilleryId": distillery_id,
        "ageStatement": age_kind, "ageYears": age, "abv": abv,
        "origin": raw.get("origin", raw.get("ORIGIN", "")),
        "bottler": raw.get("bottler", ""), "cask": raw.get("cask", ""),
        "notes": raw.get("NOTES", ""),
    }
    size = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(ml|cl|l)", str(raw.get("SIZE", "")).strip(), flags=re.I)
    if size:
        ml = float(size[1]) * {"ml": 1, "cl": 10, "l": 1000}[size[2].lower()]
        if ml.is_integer() and 0 < ml <= 100000:
            result["volumeMl"] = int(ml)
    if raw.get("source"):
        result["evidence"] = {"name": {"kind": "source-label", "value": name, "source": raw["source"]}}
    return result


def reconcile(legacy_text, response_text, decisions):
    headers, legacy = records(legacy_text)
    required = ("WHISKY", "DATE", "AVG", "STD DEV")
    if not all(field in headers for field in required):
        raise ValueError("Invalid legacy worksheet headers")
    form_headers, responses = records(response_text)
    if form_headers != ["Timestamp", "Name", "Whiskey tasting sample number", "Rating"]:
        raise ValueError("Unexpected form response headers")
    names = headers[headers.index("STD DEV") + 1:]
    if not names or any(not name.strip() for name in names):
        raise ValueError("Missing legacy members")
    members = {name: {"id": identifier("member", key(name)), "name": name, "aliases": []} for name in names}
    normalized_names = {key(name): name for name in names}
    if len(normalized_names) != len(names):
        raise ValueError("Legacy member names collide after normalization")
    for alias, canonical in decisions.get("aliases", {}).items():
        if canonical not in members:
            raise ValueError(f"Unknown canonical alias member: {canonical}")
        normalized_names[key(alias)] = canonical
        if key(alias) != key(canonical):
            members[canonical]["aliases"].append(alias)
    distilleries, meetings, by_row = {}, {}, {}
    occurrences = Counter()

    def distillery_id(name):
        if not name:
            return None
        uid = identifier("distillery", key(name))
        distilleries[uid] = {"id": uid, "name": name, "aliases": []}
        return uid

    def meeting_for(day):
        return meetings.setdefault(day, {"id": identifier("meeting", day), "date": day, "revision": 1, "samples": []})

    for name in DISTILLERIES:
        distillery_id(name)
    for alias, name in ALIASES.items():
        distilleries[distillery_id(name)]["aliases"].append(alias)
    report = {"schema": 1, "approved": False, "unresolved": 0, "issues": [], "responses": [], "legacyBallots": [], "sampleMatches": [], "clearAliases": []}
    for row_number, row in enumerate(legacy, 2):
        name = row["WHISKY"].strip()
        if not name or name == "PERSONAL AVERAGE":
            continue
        day = tasting_date(row["DATE"].strip())
        meeting = meeting_for(day)
        occurrence_key = (day, name)
        occurrences[occurrence_key] += 1
        sample_id = identifier("sample", f"{day}|{name}|{occurrences[occurrence_key]}")
        sample = {
            "id": sample_id, "number": len(meeting["samples"]) + 1,
            "bottle": bottle(name, distillery_id(distillery(name)), row),
            "ratings": [{"memberId": members[member]["id"], "score": value} for member in names if (value := score(row[member])) is not None],
            "legacyAvg": score(row["AVG"]), "averagePolicy": "legacy",
            "legacyMetadata": {field.lower(): row.get(field, "") for field in ("AGE", "ABV", "PRICE", "SIZE", "ORIGIN")},
        }
        meeting["samples"].append(sample)
        by_row[row_number] = (day, sample, row)
        for rating in sample["ratings"]:
            report["legacyBallots"].append({"legacyRow": row_number, "sampleId": sample_id, **rating, "disposition": "retained-sheet-only"})
    baseline = {(row["sampleId"], row["memberId"]): row for row in report["legacyBallots"]}
    raw_entries, groups = [], defaultdict(list)
    response_decisions = decisions.get("responses", {})
    for row_number, row in enumerate(responses, 2):
        decision = response_decisions.get(str(row_number), {})
        if decision.get("action") not in (None, "exclude", "review", "use-form", "keep-legacy"):
            raise ValueError(f"Invalid response decision at row {row_number}")
        if decision.get("action") and not decision.get("reason", "").strip():
            raise ValueError(f"Decision requires a reason at row {row_number}")
        stamp = datetime.strptime(row["Timestamp"], "%m/%d/%Y %H:%M:%S")
        day = stamp.date().isoformat()
        if day in decisions.get("rolloverDates", []):
            day = (stamp - timedelta(days=1)).date().isoformat()
        day = decision.get("date", day)
        tasting_date(day)
        number = int(decision.get("sample", row["Whiskey tasting sample number"]))
        if number < 1:
            raise ValueError("Sample number must be positive")
        value = score(row["Rating"])
        raw_name = row["Name"].strip()
        member = decision.get("member", normalized_names.get(key(raw_name)))
        if member and member not in members:
            members[member] = {"id": identifier("member", key(member)), "name": member, "aliases": []}
        entry = {
            "row": row_number, "timestamp": row["Timestamp"], "date": day, "sample": number,
            "rawName": raw_name, "member": member, "score": value, "decision": decision,
        }
        raw_entries.append(entry)
        if decision.get("action") not in ("exclude", "review") and value is not None:
            groups[(day, number)].append(entry)

    new_samples = {}
    for item in decisions.get("newSamples", []):
        group = (item["date"], item["number"])
        if group in new_samples:
            raise ValueError("Duplicate new sample mapping")
        meeting = meeting_for(item["date"])
        if any(sample["number"] == item["number"] for sample in meeting["samples"]):
            raise ValueError("New sample collides with legacy meeting")
        sample = {
            "id": identifier("sample", f"{item['date']}|sample|{item['number']}"),
            "number": item["number"],
            "bottle": bottle(item["name"], distillery_id(item.get("distillery")), item),
            "ratings": [], "averagePolicy": "ballots",
        }
        meeting["samples"].append(sample)
        new_samples[group] = sample
    matched = dict(new_samples)
    for group, entries in sorted(groups.items()):
        if group in matched:
            continue
        day, number = group
        explicit = decisions.get("sampleRows", {}).get(f"{day}#{number}")
        candidates = []
        for legacy_row, (legacy_day, sample, raw) in by_row.items():
            if legacy_day != day:
                continue
            agreements = sum(entry["member"] in raw and score(raw[entry["member"]]) == entry["score"] for entry in entries if entry["member"])
            candidates.append((agreements, legacy_row))
        candidates.sort(reverse=True)
        if explicit is not None:
            if explicit not in by_row or by_row[explicit][0] != day:
                raise ValueError(f"Invalid sampleRows mapping: {day}#{number}")
            matched[group] = by_row[explicit][1]
        elif candidates and candidates[0][0] >= 3 and (len(candidates) == 1 or candidates[0][0] >= candidates[1][0] + 2):
            matched[group] = by_row[candidates[0][1]][1]
        report["sampleMatches"].append({
            "date": day, "sample": number,
            "matchedId": matched[group]["id"] if group in matched else None,
            "candidates": [{"legacyRow": row, "agreements": count} for count, row in candidates],
            "explicit": explicit is not None,
        })
    reused = Counter(sample["id"] for group, sample in matched.items() if group not in new_samples)
    for group, sample in list(matched.items()):
        if reused[sample["id"]] > 1:
            del matched[group]

    # Score agreement supports spelling evidence; it must not merge unrelated names.
    matching_entries = [entry for entries in groups.values() for entry in entries]
    suggestions = {}
    for raw in sorted({entry["rawName"] for entry in raw_entries if not entry["member"]}):
        candidates = []
        for member in names:
            similarity = SequenceMatcher(None, key(raw), key(member)).ratio()
            token_match = set(key(raw).split()) <= set(key(member).split()) or set(key(member).split()) <= set(key(raw).split())
            if similarity < .6 and key(raw)[:3] != key(member)[:3] and not token_match:
                continue
            agree = conflict = 0
            uid = members[member]["id"]
            for entry in matching_entries:
                sample = matched.get((entry["date"], entry["sample"]))
                if entry["rawName"] == raw and sample:
                    prior = baseline.get((sample["id"], uid))
                    if prior:
                        agree += prior["score"] == entry["score"]
                        conflict += prior["score"] != entry["score"]
            candidates.append({"member": member, "agreements": agree, "conflicts": conflict, "similarity": round(similarity, 3), "tokenMatch": token_match})
        suggestions[raw] = sorted(candidates, key=lambda item: (-item["agreements"], item["conflicts"], -item["similarity"]))[:3]
        ranked = suggestions[raw]
        if ranked and decisions.get("applyClearAliases", True):
            best = ranked[0]
            minimum = 2 if best["similarity"] >= .85 else 3
            related = best["similarity"] >= .7 or best["tokenMatch"] or key(raw)[:3] == key(best["member"])[:3]
            clear = (related and best["agreements"] >= minimum
                     and best["agreements"] >= 19 * best["conflicts"]
                     and (len(ranked) == 1 or best["agreements"] >= ranked[1]["agreements"] + 2))
            if clear:
                for entry in raw_entries:
                    if entry["rawName"] == raw and not entry["member"]:
                        entry["member"] = best["member"]
                members[best["member"]]["aliases"].append(raw)
                report["clearAliases"].append({"alias": raw, **best})
    accepted = defaultdict(list)
    for entry in raw_entries:
        result = {field: entry[field] for field in ("row", "timestamp", "date", "sample", "rawName", "member", "score")}
        report["responses"].append(result)
        action = entry["decision"].get("action")
        if action:
            result["reason"] = entry["decision"]["reason"]
        if action == "exclude":
            result["disposition"] = "excluded"
            continue
        if action == "review":
            result["disposition"] = "unresolved-review"
            report["issues"].append({"row": entry["row"], "type": "review", "reason": result["reason"]})
            continue
        if entry["score"] is None:
            result["disposition"] = "not-rated"
            continue
        sample = matched.get((entry["date"], entry["sample"]))
        if not entry["member"] or not sample:
            result.update(disposition="unresolved", candidates=suggestions.get(entry["rawName"], []))
            report["issues"].append({"row": entry["row"], "type": "identity" if not entry["member"] else "sample"})
            continue
        result["sampleId"] = sample["id"]
        accepted[(sample["id"], members[entry["member"]]["id"])].append((entry, result, sample))
    for ballot_key, candidates in accepted.items():
        if len(candidates) > 1:
            report["issues"].append({"rows": [entry["row"] for entry, _, _ in candidates], "type": "duplicate"})
            for _, result, _ in candidates:
                result["disposition"] = "unresolved-duplicate"
            continue
        entry, result, sample = candidates[0]
        prior = baseline.get(ballot_key)
        action = entry["decision"].get("action")
        if prior and prior["score"] != entry["score"] and action not in ("use-form", "keep-legacy"):
            result.update(disposition="unresolved-score", legacyScore=prior["score"])
            report["issues"].append({"row": entry["row"], "type": "score", "legacy": prior["score"], "form": entry["score"]})
            continue
        if action == "keep-legacy" and not prior:
            raise ValueError(f"Cannot keep missing legacy ballot at response {entry['row']}")
        value = prior["score"] if action == "keep-legacy" else entry["score"]
        if action != "keep-legacy":
            sample["averagePolicy"] = "ballots"
            sample["ratings"] = [rating for rating in sample["ratings"] if rating["memberId"] != ballot_key[1]]
            sample["ratings"].append({"memberId": ballot_key[1], "score": value})
        result["disposition"] = "kept-legacy" if action == "keep-legacy" else "linked" if prior and prior["score"] == value else "corrected" if prior else "added"
        if prior:
            prior["disposition"] = result["disposition"]
            prior["formRow"] = entry["row"]
            prior["acceptedScore"] = value
    snapshot = {
        "schema": 2, "revision": identifier("migration", legacy_text + response_text + dumps(decisions)),
        "members": sorted(members.values(), key=lambda item: item["name"].casefold()),
        "distilleries": sorted(distilleries.values(), key=lambda item: item["name"]),
        "meetings": sorted(meetings.values(), key=lambda item: item["date"]),
    }
    # Reorder historical sample numbers only when every matched mapping is unique.
    for day, meeting in meetings.items():
        assigned = {sample["id"]: number for (mapped_day, number), sample in matched.items() if mapped_day == day}
        used = set(assigned.values())
        for sample in meeting["samples"]:
            if sample["id"] in assigned:
                sample["number"] = assigned[sample["id"]]
            else:
                number = 1
                while number in used:
                    number += 1
                sample["number"] = number
                used.add(number)
    snapshot = enrich_snapshot(snapshot)
    snapshot["revision"] = identifier("migration", dumps(snapshot))
    validate(snapshot)
    report["entities"] = entity_report(snapshot)
    report["unresolved"] = len(report["issues"])
    report["approved"] = report["unresolved"] == 0
    report["revision"] = snapshot["revision"]
    report["snapshotSha256"] = hashlib.sha256(dumps(snapshot).encode()).hexdigest()
    report["counts"] = {
        "sourceResponses": len(responses), "legacyBallots": len(baseline),
        "acceptedBallots": sum(len(sample["ratings"]) for meeting in meetings.values() for sample in meeting["samples"]),
        "tastings": sum(len(meeting["samples"]) for meeting in meetings.values()),
    }
    return snapshot, report


def write_report(path, report):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(dumps(report), encoding="utf-8")
    with path.with_suffix(".csv").open("w", encoding="utf-8-sig", newline="") as handle:
        fields = ("row", "timestamp", "date", "sample", "rawName", "member", "score", "disposition", "reason", "legacyScore", "candidates")
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in report["responses"]:
            cells = {field: json.dumps(row[field], ensure_ascii=False) if field == "candidates" and field in row else row.get(field, "") for field in fields}
            for field, value in cells.items():
                if isinstance(value, str) and re.match(r"^\s*[=+@-]", value):
                    cells[field] = "'" + value
            writer.writerow(cells)
    if "entities" in report:
        with path.with_suffix(".entities.csv").open("w", encoding="utf-8-sig", newline="") as handle:
            fields = ("sampleId", "date", "whiskyId", "originalName", "name", "distilleries", "brand", "bottler", "bottledFor",
                      "bottlingType", "ageStatement", "ageYears", "abv", "country", "region", "category",
                      "cask", "finish", "batch", "release", "caskNumber", "distilledYear", "bottledYear", "volumeMl",
                      "sources", "issues")
            writer = csv.DictWriter(handle, fieldnames=fields)
            writer.writeheader()
            for row in report["entities"]:
                cells = {}
                for field in fields:
                    value = row.get(field, "")
                    if isinstance(value, list):
                        value = json.dumps(value, ensure_ascii=False)
                    if isinstance(value, str) and re.match(r"^\s*[=+@-]", value):
                        value = "'" + value
                    cells[field] = value
                writer.writerow(cells)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy", type=Path, required=True)
    parser.add_argument("--responses", type=Path, required=True)
    parser.add_argument("--decisions", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    decisions = json.loads(args.decisions.read_text(encoding="utf-8"))
    for name, path in (("legacy", args.legacy), ("responses", args.responses)):
        expected = decisions.get("sourceHashes", {}).get(name)
        if not expected or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"{name} export changed or is unpinned; review decisions against its SHA-256 before importing")
    snapshot, report = reconcile(args.legacy.read_text(encoding="utf-8-sig"), args.responses.read_text(encoding="utf-8-sig"), decisions)
    write_report(args.report, report)
    print(f"Reconciled {report['counts']['sourceResponses']} responses; {report['unresolved']} unresolved review items.")
    if report["unresolved"]:
        raise SystemExit("Migration blocked: review the report; no publishable snapshot was written.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(dumps(snapshot), encoding="utf-8")
    print("Approved canonical snapshot written.")


if __name__ == "__main__":
    main()
