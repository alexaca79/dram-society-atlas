import copy
import csv
import io
import json
import unittest
import zipfile
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from scripts import archive, export_history as exporter, migrate, refresh

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT_SHA = "d863aebe0d8366a62d04e0c0a8db3a2491db2ad0c0692e7c332d75b032ef8993"
REPORT_SHA = "e94fd1b8c90dda8c65fede0749f5e93897a9b3d9a23dd849345b8769b0599f74"
PAIR_SHA = "aea4241870160dfcc340a7a7d7a32ed299cda84e40fc9928f56115b1072e5c51"


def csv_rows(data):
    return list(csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline="")))


class HistoricalArchiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files = exporter.build()
        cls.snapshot = json.loads(cls.files[Path("baseline") / "approved-snapshot.json"])
        cls.report = json.loads(cls.files[Path("baseline") / "reconciliation-report.json"])
        cls.approval = json.loads(cls.files[Path("baseline") / "approval.json"])
        cls.context = json.loads(cls.files[Path("baseline") / "sources" / "reviewed-context.json"])

    def table(self, name, version="baseline"):
        return csv_rows(self.files[Path(version) / f"{name}.csv"])

    def test_exact_approved_snapshot_report_pair(self):
        snapshot_bytes = self.files[Path("baseline") / "approved-snapshot.json"]
        report_bytes = self.files[Path("baseline") / "reconciliation-report.json"]
        self.assertEqual(exporter.sha256(snapshot_bytes), SNAPSHOT_SHA)
        self.assertEqual(exporter.sha256(report_bytes), REPORT_SHA)
        self.assertEqual(exporter.sha256(snapshot_bytes + report_bytes), PAIR_SHA)
        self.assertEqual(self.approval["pairSha256"], PAIR_SHA)
        self.assertEqual(self.report["snapshotSha256"], SNAPSHOT_SHA)
        self.assertEqual(self.report["issues"], [])
        self.assertEqual(self.report["unresolved"], 0)
        self.assertTrue(self.report["approved"])
        self.assertEqual(self.report["counts"], {
            "sourceResponses": 1495, "legacyBallots": 3907, "acceptedBallots": 4057, "tastings": 408,
        })
        self.assertEqual(archive.dumps(self.snapshot).encode(), snapshot_bytes)
        self.assertEqual(archive.dumps(self.report).encode(), report_bytes)

    def test_source_byte_hashes_and_full_row_coverage(self):
        for name, digest in (
            ("legacy.csv", "0f741435bbc33fde85be36e51f8d77440ded4f38e8fbc935922f32475d31c894"),
            ("responses.csv", "56a59cd268d1c65322bde73a749dc2e600204714b8cd925243f80b6d22c2cd0d"),
        ):
            self.assertEqual(exporter.sha256(self.files[Path("baseline") / "sources" / name]), digest)
        legacy = self.table("sources/legacy")
        raw_responses = self.table("sources/responses")
        self.assertEqual(len(legacy), 406)
        self.assertEqual(len(raw_responses), 1495)
        legacy_audit = self.table("audit/legacy_rows")
        response_audit = self.table("audit/responses")
        self.assertEqual({int(row["source_row"]) for row in legacy_audit}, set(range(2, 408)))
        self.assertEqual({int(row["source_row"]) for row in response_audit}, set(range(2, 1497)))
        self.assertEqual(Counter(row["disposition"] for row in legacy_audit),
                         {"sample": 399, "blank-label": 6, "personal-average": 1})
        self.assertEqual(Counter(row["disposition"] for row in response_audit),
                         {"linked": 1184, "added": 150, "kept-legacy": 120, "excluded": 40, "not-rated": 1})
        for row in response_audit:
            raw = raw_responses[int(row["source_row"]) - 2]
            self.assertEqual(row["timestamp"], raw["Timestamp"])
            self.assertEqual(row["raw_name"], raw["Name"].strip())
            score = refresh.score(raw["Rating"])
            self.assertEqual(float(row["source_score"]) if row["source_score"] else None, score)
            if row["disposition"] == "excluded":
                self.assertTrue(row["reason"])
                self.assertEqual(row["accepted_score"], "")
        self.assertIn(b"\r\n", self.files[Path("baseline") / "sources" / "legacy.csv"])

    def test_all_legacy_ballots_unchanged_and_every_accepted_ballot_traced(self):
        ratings = {(row["sample_id"], row["member_id"]): float(row["score"]) for row in self.table("ratings")}
        self.assertEqual(ratings, exporter.rating_map(self.snapshot))
        self.assertEqual(len(ratings), 4057)
        legacy = self.table("audit/legacy_ballots")
        self.assertEqual(len(legacy), 3907)
        for row in legacy:
            self.assertEqual(float(row["score"]), ratings[(row["sample_id"], row["member_id"])])
            self.assertEqual(float(row["accepted_score"]), float(row["score"]))
        sources = self.table("rating_sources")
        self.assertEqual({(row["sample_id"], row["member_id"]) for row in sources}, set(ratings))
        self.assertEqual(len(sources), 5361)
        raw_legacy = self.table("sources/legacy")
        members = {row["id"]: row["name"] for row in self.table("members")}
        for row in legacy:
            self.assertEqual(refresh.score(raw_legacy[int(row["source_row"]) - 2][members[row["member_id"]]]),
                             float(row["score"]))

    def test_owner_choices_recent_responses_and_july_attribution(self):
        answers = json.loads(self.files[Path("baseline") / "review-answers.json"])
        self.assertEqual(answers["revision"], "migration-9f623d48f4dac516758c")
        self.assertEqual(answers["july"], "alex")
        self.assertEqual(len(answers["meetings"]), 21)
        self.assertEqual(set(answers["meetings"].values()), {"published"})
        self.assertEqual(answers["pending"], 0)
        self.assertEqual(answers["additions"], "add")
        recent = [row for row in self.report["responses"] if "2026-09-01" <= row["date"] < "2026-12-01"]
        self.assertEqual(len(recent), 118)
        self.assertEqual(len({row["sampleId"] for row in recent}), 9)
        self.assertEqual({row["date"] for row in recent}, {"2026-09-25", "2026-10-30", "2026-11-27"})
        self.assertTrue(all(row["disposition"] == "added" for row in recent))
        july = [row for row in self.report["responses"] if row["row"] in (1347, 1348, 1363, 1377)]
        self.assertEqual(len(july), 4)
        self.assertTrue(all(row["member"] == "Alex C." and row["disposition"] == "kept-legacy" for row in july))
        choices = self.table("audit/owner_choices")
        self.assertEqual(len(choices), 26)
        self.assertTrue(all(row["reason"] for row in choices))
        decisions = self.table("audit/response_decisions")
        self.assertTrue(all(row["reason"] for row in decisions if row["action"]))
        self.assertTrue(all(row["reason"].startswith("Owner history review 2026-11-30:")
                            for row in decisions if row["changed_by_owner_review"] == "1"))

    def test_original_labels_notes_metadata_averages_and_unknown_age(self):
        samples = {row["id"]: row for row in self.table("samples")}
        raw = self.table("sources/legacy")
        for mapping in self.table("audit/legacy_rows"):
            if not mapping["sample_id"]:
                continue
            source = raw[int(mapping["source_row"]) - 2]
            row = samples[mapping["sample_id"]]
            self.assertEqual(row["source_label"], source["WHISKY"].strip())
            self.assertEqual(row["notes"], source["NOTES"])
            for name in ("age", "abv", "price", "size", "origin"):
                self.assertEqual(row[f"legacy_{name}"], source[name.upper()])
            self.assertEqual(float(row["legacy_average"]) if row["legacy_average"] else None, refresh.score(source["AVG"]))
        self.assertEqual(Counter(row["average_policy"] for row in samples.values()), {"legacy": 299, "ballots": 109})
        self.assertEqual(Counter(sample["bottle"]["ageStatement"]
                                 for meeting in self.snapshot["meetings"] for sample in meeting["samples"]),
                         {"years": 243, "nas": 156, "unknown": 9})
        for row in samples.values():
            self.assertEqual(row["effective_average"],
                             row["legacy_average"] if row["average_policy"] == "legacy" else row["ballot_average"])
        self.assertEqual(len(self.table("sample_warnings")), 86)
        self.assertEqual(len(self.table("sample_evidence")), 1221)

    def test_zero_is_data_and_conflicting_zero_sources_are_preserved(self):
        output = csv_rows(exporter.csv_bytes(("score",), [{"score": 0}, {"score": None}]))
        self.assertEqual(output, [{"score": "0"}, {"score": ""}])
        zeros = [row for row in self.table("audit/responses") if row["source_score"] and float(row["source_score"]) == 0]
        self.assertEqual({int(row["source_row"]): float(row["accepted_score"]) for row in zeros}, {450: 80, 1350: 1})
        self.assertTrue(all(row["disposition"] == "kept-legacy" for row in zeros))

    def test_serialized_primary_and_foreign_keys(self):
        for version in ("baseline", "annotated"):
            schema = json.loads(self.files[Path(version) / "schema.json"])
            tables = {name: self.table(name, version) for name in schema["tables"]}
            for name, spec in schema["tables"].items():
                with self.subTest(version=version, table=name):
                    rows = tables[name]
                    keys = [tuple(row[key] for key in spec["primaryKey"]) for row in rows]
                    self.assertTrue(all(all(key) for key in keys))
                    self.assertEqual(len(keys), len(set(keys)))
                    for relation in spec["foreignKeys"]:
                        targets = {tuple(row[key] for key in relation["references"]) for row in tables[relation["table"]]}
                        for row in rows:
                            key = tuple(row[column] for column in relation["columns"])
                            if any(key):
                                self.assertIn(key, targets)
            for relation in schema.get("externalForeignKeys", []):
                target = Path(version) / relation["tablePath"]
                target = Path("baseline") / target.name
                targets = {tuple(row[key] for key in relation["references"]) for row in csv_rows(self.files[target])}
                for row in tables[relation["table"]]:
                    key = tuple(row[column] for column in relation["columns"])
                    if any(key):
                        self.assertIn(key, targets)

    def test_table_validator_rejects_duplicate_keys_and_orphan_links(self):
        table = exporter.Tables()
        table.add("parent", ("id",), [{"id": "a"}, {"id": "a"}], ("id",))
        with self.assertRaisesRegex(ValueError, "Duplicate PK"):
            table.validate()
        table = exporter.Tables()
        table.add("parent", ("id",), [{"id": "a"}], ("id",))
        table.add("child", ("id", "parent"), [{"id": "b", "parent": "absent"}], ("id",),
                  (exporter.fk(("parent",), "parent"),))
        with self.assertRaisesRegex(ValueError, "Broken FK"):
            table.validate()

    def test_flavour_coverage_frozen_provenance_and_unchanged_keys_ratings(self):
        profiles = self.table("profiles", "annotated")
        tags = self.table("flavour_tags", "annotated")
        self.assertEqual({row["sample_id"] for row in profiles}, {row["id"] for row in self.table("samples")})
        self.assertEqual(Counter(row["method"] for row in profiles), {
            "missing": 198, "reviewed-expression-cache": 56, "same-expression-club-notes": 3, "source-notes-vocabulary": 151,
        })
        by_sample = {}
        for row in tags:
            by_sample.setdefault(row["sample_id"], {}).setdefault(row["family"], []).append((int(row["ordinal"]), row["descriptor"]))
        with exporter.reviewed_context(self.context):
            ledger, members = archive.read_models(self.snapshot)
        for tasting in ledger["tastings"]:
            actual = {family: [word for _, word in sorted(words)] for family, words in by_sample.get(tasting["id"], {}).items()}
            self.assertEqual(actual, tasting["profile"])
        self.assertEqual({(row["tastingId"], row["memberId"]): row["score"] for row in members["ratings"]},
                         exporter.rating_map(self.snapshot))
        for row in profiles:
            if row["method"] == "missing":
                self.assertNotIn(row["sample_id"], by_sample)
                self.assertTrue(row["missing_reason"])
                self.assertEqual(row["descriptor_count"], "0")
            elif row["method"] == "reviewed-expression-cache":
                self.assertIn(row["cache_key"], self.context[row["cache_section"]])
                self.assertTrue(row["source_url"].startswith("https://"))
            elif row["method"] == "same-expression-club-notes":
                self.assertTrue(row["donor_sample_id"])
                self.assertTrue(row["source_date"])
            else:
                self.assertEqual(row["has_source_notes"], "1")
        manifest = json.loads(self.files[Path("annotated") / "manifest.json"])
        for filename, digest in manifest["sharedTables"].items():
            self.assertEqual(exporter.sha256(self.files[Path("baseline") / filename.split("../baseline/")[1]]), digest)
        self.assertEqual(manifest["baselineManifestSha256"], exporter.sha256(self.files[Path("baseline") / "manifest.json"]))

    def test_missing_notes_do_not_invent_a_profile(self):
        snapshot = copy.deepcopy(self.snapshot)
        meeting = snapshot["meetings"][0]
        sample = meeting["samples"][0]
        snapshot["meetings"] = [{**meeting, "samples": [sample]}]
        sample["sourceLabel"] = sample["bottle"]["name"] = "Unknown expression without reviewed descriptors"
        sample["bottle"]["notes"] = ""
        sample["bottle"]["aliases"] = []
        sample["bottle"].pop("profile", None)
        with exporter.reviewed_context(self.context):
            annotated, coverage = exporter.annotation_tables(snapshot, self.context)
        self.assertEqual(coverage, {"missing": 1})
        self.assertEqual(annotated.data["flavour_tags"], [])

    def test_frozen_context_is_restored_and_live_cache_changes_do_not_leak(self):
        original = refresh.EXPRESSIONS
        with patch.object(refresh, "EXPRESSIONS", {"Unrelated later research": {"descriptors": "smoke", "url": "https://example.com"}}):
            with exporter.reviewed_context(self.context):
                self.assertEqual(refresh.EXPRESSIONS, self.context["expressions"])
            self.assertIn("Unrelated later research", refresh.EXPRESSIONS)
            self.assertEqual(exporter.build(), self.files)
        self.assertIs(refresh.EXPRESSIONS, original)

    def test_deterministic_regeneration_checksums_and_persisted_bytes(self):
        self.assertEqual(exporter.build(), self.files)
        self.assertEqual(exporter.export(write=False), self.files)
        for path, data in self.files.items():
            self.assertEqual((ROOT / "archive" / path).read_bytes(), data)
        for version in ("baseline", "annotated"):
            manifest = json.loads(self.files[Path(version) / "manifest.json"])
            sums = self.files[Path(version) / "SHA256SUMS"].decode().splitlines()
            self.assertEqual(len(sums), len(manifest["files"]))
            for name, entry in manifest["files"].items():
                data = self.files[Path(version) / name]
                self.assertEqual(exporter.sha256(data), entry["sha256"])
                self.assertEqual(len(data), entry["bytes"])
                self.assertIn(f"{entry['sha256']}  {name}", sums)

    def test_crlf_and_lf_docs_produce_identical_dictionary_manifests_and_zip(self):
        target = ROOT / "docs" / "history-archive.md"
        read_bytes = Path.read_bytes
        lf = exporter.document_bytes(read_bytes(target))
        self.assertNotIn(b"\r", lf)
        self.assertEqual(self.files[Path("baseline") / "DATA_DICTIONARY.md"], lf)
        for document in (lf, lf.replace(b"\n", b"\r\n")):
            with self.subTest(crlf=b"\r\n" in document):
                def altered(path):
                    return document if path == target else read_bytes(path)
                with patch.object(Path, "read_bytes", altered):
                    regenerated = exporter.build()
                self.assertEqual(regenerated, self.files)
                for name in ("legacy.csv", "responses.csv", "reconciliation-before-review.json"):
                    path = Path("baseline") / "sources" / name
                    self.assertEqual(regenerated[path], read_bytes(ROOT / "archive" / path))
                    self.assertIn(b"\r\n", regenerated[path])
        self.assertEqual(exporter.document_bytes(b"\xef\xbb\xbfLine one\r\nLine two\r"), b"Line one\nLine two\n")

    def zip_payload(self):
        return {
            **{path: data for path, data in self.files.items() if path.parts[0] in ("baseline", "annotated")},
            Path("history") / "approval.json": (ROOT / "archive" / "history" / "approval.json").read_bytes(),
            Path("history") / "review-answers.json": (ROOT / "archive" / "history" / "review-answers.json").read_bytes(),
        }

    def test_zip_is_deterministic_and_every_extracted_byte_matches(self):
        payload = self.zip_payload()
        data = self.files[Path("history-data.zip")]
        self.assertEqual(exporter.zip_bytes(dict(reversed(list(payload.items())))), data)
        self.assertEqual(self.files[Path("history-data.zip.sha256")],
                         f"{exporter.sha256(data)}  history-data.zip\n".encode("ascii"))
        with zipfile.ZipFile(io.BytesIO(data)) as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertEqual(bundle.namelist(), sorted(path.as_posix() for path in payload))
            self.assertEqual(len(bundle.infolist()), 43)
            self.assertNotIn("history-data.zip", bundle.namelist())
            self.assertNotIn("history-data.zip.sha256", bundle.namelist())
            for entry in bundle.infolist():
                self.assertEqual(entry.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(entry.compress_type, zipfile.ZIP_STORED)
                self.assertEqual(entry.create_system, 3)
                self.assertEqual(entry.external_attr, 0o100644 << 16)
                self.assertEqual(entry.extra, b"")
                self.assertEqual(entry.comment, b"")
                self.assertEqual(bundle.read(entry), payload[Path(entry.filename)])

    def test_zip_verifier_rejects_missing_or_different_member_bytes(self):
        payload = self.zip_payload()
        data = self.files[Path("history-data.zip")]
        key = Path("baseline") / "ratings.csv"
        changed = {**payload, key: payload[key] + b"\n"}
        with self.assertRaisesRegex(ValueError, "ZIP bytes differ"):
            exporter.validate_zip(data, changed)
        with self.assertRaisesRegex(ValueError, "inventory"):
            exporter.validate_zip(data, {path: content for path, content in payload.items() if path != key})
        with self.assertRaisesRegex(ValueError, "Invalid ZIP member"):
            exporter.zip_bytes({Path("..") / "outside.csv": b"not allowed"})

    def test_check_detects_stale_zip_and_checksum_without_writing(self):
        read_bytes = Path.read_bytes
        for name in ("history-data.zip", "history-data.zip.sha256"):
            with self.subTest(name=name):
                target = ROOT / "archive" / name
                def altered(path):
                    return b"outdated" if path == target else read_bytes(path)
                with patch.object(exporter, "build", return_value=self.files), patch.object(Path, "read_bytes", altered), patch.object(Path, "write_bytes") as write:
                    with self.assertRaisesRegex(ValueError, "Archive is stale"):
                        exporter.export(write=False)
                    write.assert_not_called()

    def test_unapproved_or_changed_inputs_cannot_write_any_archive(self):
        read_bytes = Path.read_bytes
        targets = [
            ROOT / "archive" / "history" / "review-answers.json",
            ROOT / "sources" / "reconciliation.json",
            ROOT / "archive" / "baseline" / "sources" / "legacy.csv",
            ROOT / "archive" / "baseline" / "sources" / "responses.csv",
            ROOT / "archive" / "baseline" / "sources" / "reviewed-context.json",
        ]
        for target in targets:
            with self.subTest(path=target):
                def altered(path):
                    data = read_bytes(path)
                    return data + b"\n" if path == target else data
                with patch.object(Path, "read_bytes", altered), patch.object(Path, "write_bytes") as write, patch.object(Path, "mkdir") as mkdir:
                    with self.assertRaisesRegex(ValueError, "input hash mismatch"):
                        exporter.export(write=True)
                    write.assert_not_called()
                    mkdir.assert_not_called()

    def test_unapproved_or_mismatched_pair_cannot_write_any_archive(self):
        reconcile = migrate.reconcile
        for field, value in (("approved", False), ("unresolved", 1), ("issues", [{"type": "review"}]),
                             ("snapshotSha256", "0" * 64), ("entities", [])):
            with self.subTest(field=field):
                def altered(*args):
                    snapshot, report = reconcile(*args)
                    if report["unresolved"] == 0:
                        report[field] = value
                    return snapshot, report
                with patch.object(migrate, "reconcile", altered), patch.object(Path, "write_bytes") as write, patch.object(Path, "mkdir") as mkdir:
                    with self.assertRaises(ValueError):
                        exporter.export(write=True)
                    write.assert_not_called()
                    mkdir.assert_not_called()
        damaged = copy.deepcopy(self.approval)
        damaged["pairSha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "pair digest"):
            exporter.validate_approval(self.snapshot, self.report, damaged)


if __name__ == "__main__":
    unittest.main()
