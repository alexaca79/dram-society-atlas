"""Reproduce the owner-approved, offline historical archive without publishing it."""

import argparse
import csv
import hashlib
import io
import json
import re
import sys
import zipfile
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ZIP_TIMESTAMP = (1980, 1, 1, 0, 0, 0)
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))

from scripts import archive, entities, migrate, refresh


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return archive.dumps(value).encode("utf-8")


def document_bytes(data):
    return data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")


def require(condition, message):
    if not condition:
        raise ValueError(message)


@contextmanager
def reviewed_context(context):
    """Use frozen reviewed data, not later edits to live research caches."""
    backfill = {**context["catalogue"], **context["historical"]}
    matches = {**{name.lower(): name for name in context["distilleries"]}, **context["aliases"]}
    pattern = re.compile(r"\b(?:" + "|".join(map(re.escape, sorted(matches, key=len, reverse=True))) + r")\b")
    overrides = {
        refresh: {
            "FAMILIES": context["families"], "WORDS": context["words"],
            "EXPRESSIONS": context["expressions"], "HISTORY": context["historical"],
            "CATALOGUE": context["catalogue"], "BACKFILL": backfill,
            "REPEAT_EXPRESSIONS": set(context["repeatExpressions"]),
            "DISTILLERIES": context["distilleries"], "ALIASES": context["aliases"],
            "MATCHES": matches, "DISTILLERY_PATTERN": pattern,
        },
        archive: {
            "FAMILIES": context["families"], "EXPRESSIONS": context["expressions"],
            "BACKFILL": backfill, "REPEAT_EXPRESSIONS": set(context["repeatExpressions"]),
        },
        entities: {"RULES": context["entityRules"]},
        migrate: {"ALIASES": context["aliases"], "DISTILLERIES": context["distilleries"]},
    }
    previous = [(module, key, getattr(module, key)) for module, values in overrides.items() for key in values]
    try:
        for module, values in overrides.items():
            for key, value in values.items():
                setattr(module, key, value)
        yield
    finally:
        for module, key, value in previous:
            setattr(module, key, value)


def csv_bytes(fields, rows):
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=fields, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        require(set(row) <= set(fields), "Unexpected CSV columns")
        writer.writerow({field: "" if row.get(field) is None else row[field] for field in fields})
    return stream.getvalue().encode("utf-8")


class Tables:
    def __init__(self):
        self.data = {}
        self.schema = {}

    def add(self, name, fields, rows, primary, foreign=()):
        self.data[name] = sorted(rows, key=lambda row: tuple(row.get(key, "") for key in primary))
        self.schema[name] = {
            "columns": list(fields), "primaryKey": list(primary),
            "foreignKeys": [{"columns": list(cols), "table": target, "references": list(refs)}
                            for cols, target, refs in foreign],
        }

    def validate(self):
        for name, rows in self.data.items():
            spec = self.schema[name]
            keys = [tuple(row.get(key) for key in spec["primaryKey"]) for row in rows]
            require(all(all(value not in (None, "") for value in key) for key in keys), f"Empty PK in {name}")
            require(len(keys) == len(set(keys)), f"Duplicate PK in {name}")
            for relation in spec["foreignKeys"]:
                targets = {tuple(row.get(key) for key in relation["references"])
                           for row in self.data[relation["table"]]}
                for row in rows:
                    key = tuple(row.get(column) for column in relation["columns"])
                    if all(value in (None, "") for value in key):
                        continue
                    require(key in targets, f"Broken FK in {name}: {key}")

    def files(self):
        self.validate()
        return {f"{name}.csv": csv_bytes(self.schema[name]["columns"], rows) for name, rows in self.data.items()}


def fk(columns, table, references=("id",)):
    return tuple(columns), table, tuple(references)


def rating_map(snapshot):
    return {(sample["id"], row["memberId"]): row["score"]
            for meeting in snapshot["meetings"] for sample in meeting["samples"] for row in sample["ratings"]}


def validate_approval(snapshot, report, approval):
    archive.validate(snapshot)
    require(report.get("approved") is True and report.get("unresolved") == 0 and report.get("issues") == [],
            "Unapproved reconciliation; no archive may be written")
    require(report.get("revision") == snapshot["revision"] == approval["revision"], "Approved revision mismatch")
    snapshot_hash = sha256(json_bytes(snapshot))
    require(snapshot_hash == report.get("snapshotSha256") == approval["snapshotSha256"], "Snapshot digest mismatch")
    require(sha256(json_bytes(report)) == approval["reportSha256"], "Report digest mismatch")
    require(sha256(json_bytes(snapshot) + json_bytes(report)) == approval["pairSha256"], "Approved pair digest mismatch")
    require(report["counts"] == approval["counts"], "Approved counts changed")
    ratings = rating_map(snapshot)
    require(len(ratings) == report["counts"]["acceptedBallots"], "Ballot count mismatch")
    for row in report["legacyBallots"]:
        require(ratings.get((row["sampleId"], row["memberId"])) == row["score"], "Legacy ballot changed or lost")
    recent = [row for row in report["responses"] if "2026-09-01" <= row["date"] < "2026-12-01"]
    require(len(recent) == 118 and len({row.get("sampleId") for row in recent}) == 9
            and all(row["disposition"] == "added" for row in recent), "Recent source coverage changed")


def baseline_tables(snapshot, report, before_report, decisions, legacy_text, response_text):
    tables = Tables()
    member_ids = {row["name"]: row["id"] for row in snapshot["members"]}
    samples = {sample["id"]: sample for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    ratings = rating_map(snapshot)
    catalogs = entities.public_entities(snapshot, [sample["bottle"] for sample in samples.values()])
    tables.add("members", ("id", "name"), [{key: row[key] for key in ("id", "name")} for row in snapshot["members"]], ("id",))
    for collection in ("members", "distilleries", "brands", "organizations"):
        rows = snapshot.get(collection, [])
        if collection != "members":
            tables.add(collection, ("id", "name", "source_url", "owner_id"),
                       [{"id": row["id"], "name": row["name"], "source_url": row.get("source"), "owner_id": row.get("ownerId")}
                        for row in rows], ("id",), (fk(("owner_id",), "organizations"),))
        tables.add(f"{collection}_aliases", ("entity_id", "alias"),
                   [{"entity_id": row["id"], "alias": alias} for row in rows for alias in sorted(set(row.get("aliases", [])))],
                   ("entity_id", "alias"), (fk(("entity_id",), collection),))
    product_fields = [field for field in entities.PRODUCT_FIELDS if field != "distilleryIds"]
    tables.add("whiskies", ("id", *product_fields),
               [{key: row.get(key) for key in ("id", *product_fields)} for row in catalogs["whiskies"]], ("id",),
               (fk(("distilleryId",), "distilleries"), fk(("brandId",), "brands"),
                fk(("bottlerId",), "organizations"), fk(("bottledForId",), "organizations")))
    tables.add("whiskies_aliases", ("whisky_id", "alias"),
               [{"whisky_id": row["id"], "alias": alias} for row in catalogs["whiskies"] for alias in row.get("aliases", [])],
               ("whisky_id", "alias"), (fk(("whisky_id",), "whiskies"),))
    tables.add("whisky_distilleries", ("whisky_id", "distillery_id"),
               [{"whisky_id": row["id"], "distillery_id": value}
                for row in catalogs["whiskies"] for value in row.get("distilleryIds", [])],
               ("whisky_id", "distillery_id"), (fk(("whisky_id",), "whiskies"), fk(("distillery_id",), "distilleries")))
    tables.add("meetings", ("id", "date", "revision"),
               [{key: row[key] for key in ("id", "date", "revision")} for row in snapshot["meetings"]], ("id",))
    sample_rows, evidence, warnings = [], [], []
    for meeting in snapshot["meetings"]:
        for sample in meeting["samples"]:
            bottle = sample["bottle"]
            scores = [row["score"] for row in sample["ratings"]]
            policy = sample.get("averagePolicy", "ballots")
            row = {
                "id": sample["id"], "meeting_id": meeting["id"], "number": sample["number"],
                "whisky_id": bottle["id"], "source_label": sample.get("sourceLabel", bottle["name"]),
                "legacy_average": sample.get("legacyAvg"), "average_policy": policy,
                "ballot_average": sum(scores) / len(scores) if scores else None,
                "effective_average": sample.get("legacyAvg") if policy == "legacy" else sum(scores) / len(scores) if scores else None,
                "votes": len(scores), "notes": bottle.get("notes", ""), "origin": bottle.get("origin", ""),
            }
            row.update({f"legacy_{key}": sample.get("legacyMetadata", {}).get(key, "") for key in ("age", "abv", "price", "size", "origin")})
            sample_rows.append(row)
            evidence.extend({"sample_id": sample["id"], "field": field, "kind": value.get("kind", "source-label"),
                             "value": value["value"], "source_url": value.get("source")}
                            for field, value in bottle.get("evidence", {}).items())
            warnings.extend({"sample_id": sample["id"], "ordinal": index, "warning": value}
                            for index, value in enumerate(bottle.get("identityIssues", []), 1))
    tables.add("samples", tuple(sample_rows[0]), sample_rows, ("id",),
               (fk(("meeting_id",), "meetings"), fk(("whisky_id",), "whiskies")))
    tables.add("ratings", ("sample_id", "member_id", "score"),
               [{"sample_id": sample, "member_id": member, "score": score} for (sample, member), score in ratings.items()],
               ("sample_id", "member_id"), (fk(("sample_id",), "samples"), fk(("member_id",), "members")))
    tables.add("sample_evidence", ("sample_id", "field", "kind", "value", "source_url"), evidence,
               ("sample_id", "field"), (fk(("sample_id",), "samples"),))
    tables.add("sample_warnings", ("sample_id", "ordinal", "warning"), warnings,
               ("sample_id", "ordinal"), (fk(("sample_id",), "samples"),))

    _, legacy_rows = migrate.records(legacy_text)
    _, source_responses = migrate.records(response_text)
    occurrences, legacy_audit = Counter(), []
    for index, row in enumerate(legacy_rows, 2):
        name = row["WHISKY"].strip()
        sample_id = None
        disposition = "personal-average" if name == "PERSONAL AVERAGE" else "blank-label" if not name else "sample"
        if disposition == "sample":
            day = refresh.tasting_date(row["DATE"].strip())
            occurrences[(day, name)] += 1
            sample_id = migrate.identifier("sample", f"{day}|{name}|{occurrences[(day, name)]}")
            require(sample_id in samples, "Legacy source sample lost")
        legacy_audit.append({"source_row": index, "sample_id": sample_id, "disposition": disposition})
    tables.add("audit/legacy_rows", ("source_row", "sample_id", "disposition"), legacy_audit,
               ("source_row",), (fk(("sample_id",), "samples"),))
    tables.add("audit/legacy_ballots", ("source_row", "sample_id", "member_id", "score", "disposition", "form_row", "accepted_score"),
               [{"source_row": row["legacyRow"], "sample_id": row["sampleId"], "member_id": row["memberId"],
                 "score": row["score"], "disposition": row["disposition"], "form_row": row.get("formRow"),
                 "accepted_score": ratings[(row["sampleId"], row["memberId"])]} for row in report["legacyBallots"]],
               ("source_row", "member_id"),
               (fk(("source_row",), "audit/legacy_rows", ("source_row",)), fk(("sample_id", "member_id"), "ratings", ("sample_id", "member_id")),
                fk(("form_row",), "audit/responses", ("source_row",))))
    before = {row["row"]: row for row in before_report["responses"]}
    response_rows = []
    for row in report["responses"]:
        decision = decisions.get("responses", {}).get(str(row["row"]), {})
        member = member_ids.get(row["member"])
        response_rows.append({
            "source_row": row["row"], "timestamp": row["timestamp"], "raw_name": row["rawName"],
            "date": row["date"], "sample_number": row["sample"], "member_id": member,
            "sample_id": row.get("sampleId"), "source_score": row["score"],
            "accepted_score": ratings.get((row.get("sampleId"), member)),
            "disposition": row["disposition"], "before_review": before[row["row"]]["disposition"],
            "action": decision.get("action"), "reason": row.get("reason"),
        })
    tables.add("audit/responses", tuple(response_rows[0]), response_rows, ("source_row",),
               (fk(("member_id",), "members"), fk(("sample_id",), "samples")))
    sources = [{"sample_id": row["sampleId"], "member_id": row["memberId"], "source_kind": "legacy",
                "source_row": row["legacyRow"], "disposition": row["disposition"]} for row in report["legacyBallots"]]
    sources.extend({"sample_id": row["sample_id"], "member_id": row["member_id"], "source_kind": "response",
                    "source_row": row["source_row"], "disposition": row["disposition"]}
                   for row in response_rows if row["sample_id"])
    tables.add("rating_sources", ("sample_id", "member_id", "source_kind", "source_row", "disposition"), sources,
               ("source_kind", "source_row", "sample_id", "member_id"),
               (fk(("sample_id", "member_id"), "ratings", ("sample_id", "member_id")),))
    require({(row["sample_id"], row["member_id"]) for row in sources} == set(ratings), "Untraced accepted ballot")
    require([row["source_row"] for row in response_rows] == list(range(2, len(source_responses) + 2)),
            "Full response source coverage failed")
    require(len(legacy_audit) == len(legacy_rows), "Full legacy source coverage failed")
    require(len(report["legacyBallots"]) == 3907 and len(legacy_rows) == 406 and len(source_responses) == 1495,
            "Historical source row counts changed")
    tables.validate()
    return tables


def annotation_tables(snapshot, context):
    ledger, member_data = archive.read_models(snapshot)
    samples = {sample["id"]: sample for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    tastings = {row["id"]: row for row in ledger["tastings"]}
    require({(row["tastingId"], row["memberId"]): row["score"] for row in member_data["ratings"]} == rating_map(snapshot),
            "Annotation changed ratings")
    require(set(tastings) == set(samples), "Annotation changed sample keys")
    coverage, tags = [], []
    for tasting in ledger["tastings"]:
        sample = samples[tasting["id"]]
        bottle = sample["bottle"]
        notes = bottle.get("notes", "")
        profile = tasting["profile"]
        source_kind = tasting.get("sourceKind")
        method, cache_key, cache_section, donor = "missing", None, None, None
        if profile:
            if source_kind == "Other club tasting":
                method = "same-expression-club-notes"
                donors = [row["id"] for row in ledger["tastings"] if row["name"] == tasting["name"]
                          and row["date"] == tasting["sourceDate"] and not row.get("sourceKind")
                          and row["profile"] == profile]
                require(len(donors) == 1, "Ambiguous inherited profile provenance")
                donor = donors[0]
            elif refresh.profile(notes, "")[0]:
                method = "source-notes-vocabulary"
            elif bottle.get("profile"):
                method = "canonical-reviewed-profile"
            else:
                method = "reviewed-expression-cache"
                candidates = [sample.get("sourceLabel", bottle["name"]), bottle["name"]]
                for name in candidates:
                    if refresh.profile(notes, name)[0] != profile:
                        continue
                    if name in context["expressions"]:
                        cache_section, cache_key = "expressions", name
                        break
                    if name in context["historical"] or name in context["catalogue"]:
                        cache_section = "historical" if name in context["historical"] else "catalogue"
                        cache_key = name
                        break
                require(cache_key is not None, "Profile has no frozen provenance")
        missing_reason = "" if profile else "Source notes have no recognized descriptors and no reviewed profile is available." if notes.strip() else "No source notes or reviewed exact-expression profile available."
        coverage.append({
            "sample_id": sample["id"], "whisky_id": bottle["id"], "status": "covered" if profile else "missing",
            "method": method, "has_source_notes": int(bool(notes.strip())),
            "descriptor_count": sum(len(words) for words in profile.values()),
            "source_kind": source_kind or ("Club source notes" if method == "source-notes-vocabulary" else None),
            "source_url": tasting.get("source"), "source_date": tasting.get("sourceDate"),
            "donor_sample_id": donor, "cache_section": cache_section, "cache_key": cache_key,
            "missing_reason": missing_reason,
        })
        for family, words in profile.items():
            require(family in context["families"], "Unknown flavour family")
            tags.extend({"sample_id": sample["id"], "family": family, "ordinal": index, "descriptor": word}
                        for index, word in enumerate(words, 1))
    tables = Tables()
    tables.add("profiles", tuple(coverage[0]), coverage, ("sample_id",))
    tables.add("flavour_tags", ("sample_id", "family", "ordinal", "descriptor"), tags,
               ("sample_id", "family", "ordinal"), (fk(("sample_id",), "profiles", ("sample_id",)),))
    tables.add("flavour_vocabulary", ("descriptor", "family"),
               [{"descriptor": word, "family": family} for word, family in context["words"].items()], ("descriptor",))
    tables.validate()
    return tables, dict(sorted(Counter(row["method"] for row in coverage).items()))


def owner_choices(answers):
    rows = [
        {"topic": "july", "key": "2026-07-25", "choice": answers["july"],
         "reason": "Keep Alex C.'s published four-ballot flight; do not add a separate Mike Happy flight."},
        {"topic": "identities", "key": "blank answers", "choice": "omit",
         "reason": "Owner left identities blank; unresolved identities are omitted from accepted ballots, never from raw sources/audit."},
        {"topic": "sample", "key": "unmatched pour", "choice": "omit",
         "reason": "Owner supplied no bottle match; omit the unmatched pour from accepted ballots and retain the source row."},
        {"topic": "additions", "key": "historical form-only", "choice": answers["additions"],
         "reason": "Accept otherwise resolved Form-only additions, including the nine September-November 2026 samples."},
        {"topic": "pending", "key": "review", "choice": answers["pending"],
         "reason": "No pending answers or manual follow-up remain in this owner review."},
    ]
    rows.extend({"topic": "meeting", "key": day, "choice": choice,
                 "reason": "Keep published scores and assignments for this meeting's conflicts; retain differing Form entries in the audit."}
                for day, choice in answers["meetings"].items())
    return sorted(rows, key=lambda row: (row["topic"], row["key"]))


def manifest(files, metadata):
    result = {**metadata, "files": {path: {"sha256": sha256(data), "bytes": len(data)} for path, data in sorted(files.items())}}
    checksums = "".join(f"{entry['sha256']}  {path}\n" for path, entry in result["files"].items()).encode()
    return {**files, "manifest.json": json_bytes(result), "SHA256SUMS": checksums}


def validate_zip(data, files):
    expected = {path.as_posix(): content for path, content in files.items()}
    with zipfile.ZipFile(io.BytesIO(data)) as bundle:
        require(bundle.namelist() == sorted(expected), "ZIP member inventory or order changed")
        require(not bundle.comment, "Unexpected ZIP comment")
        for entry in bundle.infolist():
            require(entry.date_time == ZIP_TIMESTAMP and entry.compress_type == zipfile.ZIP_STORED
                    and entry.create_system == 3 and entry.external_attr == (0o100644 << 16)
                    and not entry.extra and not entry.comment, "ZIP metadata is not deterministic")
            require(bundle.read(entry) == expected[entry.filename], f"ZIP bytes differ: {entry.filename}")


def zip_bytes(files):
    require(all(not path.is_absolute() and ".." not in path.parts
                and path.parts[0] in ("baseline", "annotated", "history") for path in files),
            "Invalid ZIP member path")
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_STORED) as bundle:
        for path, data in sorted(files.items(), key=lambda item: item[0].as_posix()):
            entry = zipfile.ZipInfo(path.as_posix(), date_time=ZIP_TIMESTAMP)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            bundle.writestr(entry, data)
    data = stream.getvalue()
    validate_zip(data, files)
    return data


def build(root=ROOT):
    baseline = root / "archive" / "baseline"
    source_dir = baseline / "sources"
    approval_bytes = (root / "archive" / "history" / "approval.json").read_bytes()
    approval = json.loads(approval_bytes)
    answers_path = root / "archive" / "history" / "review-answers.json"
    decisions_path = root / "sources" / "reconciliation.json"
    inputs = {
        "review-answers.json": answers_path.read_bytes(),
        "reconciliation.json": decisions_path.read_bytes(),
        **{f"sources/{name}": (source_dir / name).read_bytes() for name in (
            "legacy.csv", "responses.csv", "reconciliation-before-review.json", "reviewed-context.json")},
    }
    require({name: sha256(data) for name, data in inputs.items()} == approval["inputSha256"], "Approved input hash mismatch")
    answers = json.loads(inputs["review-answers.json"].decode("utf-8-sig"))
    decisions = json.loads(inputs["reconciliation.json"].decode("utf-8-sig"))
    require(answers["revision"] == approval["reviewedRevision"] and answers["july"] == "alex"
            and len(answers["meetings"]) == 21 and set(answers["meetings"].values()) == {"published"}
            and answers["identities"] == {} and answers["sample"] == {} and answers["additions"] == "add"
            and answers["pending"] == 0 and answers.get("manualFollowUp") == [], "Owner choices changed")
    for key, name in (("legacy", "legacy.csv"), ("responses", "responses.csv")):
        require(sha256(inputs[f"sources/{name}"]) == decisions["sourceHashes"][key], "Frozen source hash mismatch")
    legacy_text = (source_dir / "legacy.csv").read_text(encoding="utf-8-sig")
    response_text = (source_dir / "responses.csv").read_text(encoding="utf-8-sig")
    before_decisions = json.loads(inputs["sources/reconciliation-before-review.json"])
    context = json.loads(inputs["sources/reviewed-context.json"])
    with reviewed_context(context):
        _, before_report = migrate.reconcile(legacy_text, response_text, before_decisions)
        require(before_report["revision"] == answers["revision"] and before_report["unresolved"] == 113,
                "Original reviewed candidate changed")
        snapshot, report = migrate.reconcile(legacy_text, response_text, decisions)
        validate_approval(snapshot, report, approval)
        tables = baseline_tables(snapshot, report, before_report, decisions, legacy_text, response_text)
        annotated, coverage = annotation_tables(snapshot, context)
    changed = []
    for number, decision in decisions.get("responses", {}).items():
        old = before_decisions.get("responses", {}).get(number, {})
        changed.append({"source_row": int(number), "action": decision.get("action"),
                        "member": decision.get("member"), "date": decision.get("date"), "sample": decision.get("sample"),
                        "reason": decision.get("reason"), "changed_by_owner_review": int(old != decision),
                        "previous_action": old.get("action"), "previous_reason": old.get("reason")})
    tables.add("audit/response_decisions",
               ("source_row", "action", "member", "date", "sample", "reason", "changed_by_owner_review", "previous_action", "previous_reason"),
               changed, ("source_row",), (fk(("source_row",), "audit/responses", ("source_row",)),))
    tables.add("audit/owner_choices", ("topic", "key", "choice", "reason"), owner_choices(answers), ("topic", "key"))
    files = {
        **inputs, **tables.files(), "approval.json": approval_bytes,
        "DATA_DICTIONARY.md": document_bytes((root / "docs" / "history-archive.md").read_bytes()),
        "approved-snapshot.json": json_bytes(snapshot), "reconciliation-report.json": json_bytes(report),
        "schema.json": json_bytes({"schema": 1, "tables": tables.schema, "csv": "UTF-8, LF, RFC4180 quoting; empty is missing, zero is numeric zero."}),
    }
    files = manifest(files, {
        "schema": 1, "version": "baseline", "revision": snapshot["revision"],
        "approvedPairSha256": approval["pairSha256"], "counts": report["counts"],
        "tableRows": {name: len(rows) for name, rows in sorted(tables.data.items())},
        "sourceCoverage": {"legacyRows": 406, "legacySampleRows": 399, "legacyNonSampleRows": 7, "responses": 1495},
        "responseDispositions": dict(sorted(Counter(row["disposition"] for row in report["responses"]).items())),
        "warnings": [
            "Owner-approved historical reconciliation, not a claim that all product identity metadata is verified.",
            "Raw source CSVs contain original member labels, free text and spreadsheet values; import as data, not formulas.",
            "Age unknown and explicit NAS differ. Empty fields are unknown, not inferred.",
            "This folder is a self-contained data download; the documented repository checkout supplies regeneration code.",
        ],
    })
    annotated_files = manifest({
        **annotated.files(),
        "schema.json": json_bytes({
            "schema": 1, "tables": annotated.schema,
            "externalForeignKeys": [
                {"table": "profiles", "columns": ["sample_id"], "tablePath": "../baseline/samples.csv", "references": ["id"]},
                {"table": "profiles", "columns": ["whisky_id"], "tablePath": "../baseline/whiskies.csv", "references": ["id"]},
                {"table": "profiles", "columns": ["donor_sample_id"], "tablePath": "../baseline/samples.csv", "references": ["id"]},
            ],
        }),
    }, {
        "schema": 1, "version": "annotated", "revision": snapshot["revision"],
        "approvedPairSha256": approval["pairSha256"], "baselineManifestSha256": sha256(files["manifest.json"]),
        "baseline": "../baseline", "sharedTables": {
            f"../baseline/{name}.csv": sha256(files[f"{name}.csv"]) for name in tables.data
        }, "coverage": coverage, "coveredSamples": 408 - coverage.get("missing", 0),
        "missingSamples": coverage.get("missing", 0), "sampleCount": 408, "ratingsCount": 4057,
        "reviewedContextSha256": sha256(inputs["sources/reviewed-context.json"]),
        "warnings": ["Annotations are deterministic vocabulary extraction from retained notes or existing reviewed exact-expression caches, not new research or AI.",
                     "Profiles are per tasting; missing profiles are explicit. Notes and vocabulary do not establish release identity.",
                     "source_date is the source tasting date when inherited; it is not an invented retrieval date.",
                     "Identities and ratings are the hash-pinned baseline tables, not duplicated or revised here."],
    })
    result = {**{Path("baseline") / name: data for name, data in files.items()},
              **{Path("annotated") / name: data for name, data in annotated_files.items()}}
    bundle = zip_bytes({
        **result,
        Path("history") / "approval.json": approval_bytes,
        Path("history") / "review-answers.json": inputs["review-answers.json"],
    })
    return {**result, Path("history-data.zip"): bundle,
            Path("history-data.zip.sha256"): f"{sha256(bundle)}  history-data.zip\n".encode("ascii")}


def export(root=ROOT, write=False):
    files = build(root)
    base = root / "archive"
    differences = [str(path) for path, data in files.items() if not (base / path).exists() or (base / path).read_bytes() != data]
    expected = set(files)
    extras = [str(path.relative_to(base)) for folder in ("baseline", "annotated")
              for path in (base / folder).rglob("*") if path.is_file() and path.relative_to(base) not in expected]
    require(not extras, f"Unexpected archive files (not removed): {extras}")
    if write:
        for path, data in files.items():
            output = base / path
            if not output.exists() or output.read_bytes() != data:
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(data)
    else:
        require(not differences, f"Archive is stale; regenerate with --write: {differences}")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true", help="Write only after frozen approval and all invariants validate")
    mode.add_argument("--check", action="store_true", help="Verify exact deterministic bytes without writing")
    args = parser.parse_args()
    files = export(write=args.write)
    print(f"{'Wrote/verified' if args.write else 'Verified'} {len(files)} files; 4057 ballots, 408 samples; no publication or source cutover.")


if __name__ == "__main__":
    main()
