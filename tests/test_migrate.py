import csv
import io
import tempfile
import unittest
from pathlib import Path

from scripts.migrate import reconcile, write_report


def csv_text(rows):
    stream = io.StringIO(newline="")
    csv.writer(stream).writerows(rows)
    return stream.getvalue()


def inputs(ratings=None):
    legacy = csv_text([
        ["WHISKY", "DATE", "AVG", "STD DEV", "Alex C.", "Other"],
        ["Old 12", "7/25/2026", "45", "", "0", "90"],
        ["Older bottle", "1/30/2026", "85", "", "", "85"],
    ])
    responses = csv_text([
        ["Timestamp", "Name", "Whiskey tasting sample number", "Rating"],
        *(ratings or [["7/26/2026 00:01:00", "Alex", "1", "0"]]),
    ])
    decisions = {"aliases": {"alex": "Alex C."}, "rolloverDates": ["2026-07-26"], "sampleRows": {"2026-07-25#1": 2}}
    return legacy, responses, decisions


class MigrationTests(unittest.TestCase):
    def test_preserves_legacy_only_and_zero_and_reruns(self):
        args = inputs()
        archive, report = reconcile(*args)
        self.assertTrue(report["approved"])
        self.assertEqual(report["counts"]["legacyBallots"], 3)
        self.assertEqual(report["counts"]["acceptedBallots"], 3)
        self.assertEqual(report["responses"][0]["disposition"], "linked")
        self.assertEqual(reconcile(*args), (archive, report))

    def test_conflict_requires_explicit_decision(self):
        legacy, responses, decisions = inputs([["7/25/2026 21:00:00", "Alex", "1", "78"]])
        _, report = reconcile(legacy, responses, decisions)
        self.assertFalse(report["approved"])
        self.assertEqual(report["issues"][0]["type"], "score")
        decisions["responses"] = {"2": {"action": "use-form", "reason": "Reviewed against original ballot"}}
        archive, report = reconcile(legacy, responses, decisions)
        self.assertTrue(report["approved"])
        sample = archive["meetings"][-1]["samples"][0]
        self.assertIn(78, [rating["score"] for rating in sample["ratings"]])

    def test_ambiguous_alias_and_duplicate_are_not_silently_merged(self):
        legacy, responses, decisions = inputs([["7/25/2026 21:00:00", "Alex", "1", "0"], ["7/25/2026 21:01:00", "Alex", "1", "0"]])
        _, report = reconcile(legacy, responses, decisions)
        self.assertEqual(report["issues"][0]["type"], "duplicate")
        legacy, responses, decisions = inputs([["7/25/2026 21:00:00", "Al", "1", "0"]])
        _, report = reconcile(legacy, responses, decisions)
        self.assertEqual(report["issues"][0]["type"], "identity")

    def test_keep_legacy_leaves_ballots_and_aggregate_policy_untouched(self):
        legacy, _, decisions = inputs()
        rows = list(csv.reader(io.StringIO(legacy)))
        rows[1][2] = "44.9"
        legacy = csv_text(rows)
        _, unrated, _ = inputs([["7/25/2026 21:00:00", "Alex", "1", "DNR"]])
        original, _ = reconcile(legacy, unrated, decisions)
        _, responses, _ = inputs([["7/25/2026 21:00:00", "Alex", "1", "78"]])
        decisions["responses"] = {"2": {"action": "keep-legacy", "reason": "Preserve the published record"}}
        archive, report = reconcile(legacy, responses, decisions)
        self.assertTrue(report["approved"])
        self.assertEqual(archive["meetings"], original["meetings"])
        sample = archive["meetings"][-1]["samples"][0]
        self.assertEqual(sample["averagePolicy"], "legacy")
        self.assertEqual(sample["legacyAvg"], 44.9)

    def test_new_sample_and_explicit_new_member(self):
        legacy, responses, decisions = inputs([["9/25/2026 21:00:00", "Guest", "1", "88"]])
        decisions["responses"] = {"2": {"member": "Guest"}}
        decisions["newSamples"] = [{"date": "2026-09-25", "number": 1, "name": "New bottle", "distillery": "Example"}]
        _, report = reconcile(legacy, responses, decisions)
        self.assertTrue(report["approved"])
        self.assertEqual(report["counts"]["acceptedBallots"], 4)

    def test_review_keeps_identity_without_accepting_existing_or_missing_ballots(self):
        for raw_name, member in (("Al", "Alex C."), ("Guest", "Guest")):
            with self.subTest(member=member):
                legacy, unrated, decisions = inputs([["7/25/2026 21:00:00", raw_name, "1", "DNR"]])
                original, _ = reconcile(legacy, unrated, decisions)
                _, responses, _ = inputs([["7/25/2026 21:00:00", raw_name, "1", "78"]])
                reason = "=Identity resolved; pour assignment still requires review"
                decisions["responses"] = {"2": {"member": member, "action": "review", "reason": reason}}
                archive, report = reconcile(legacy, responses, decisions)
                self.assertFalse(report["approved"])
                self.assertEqual(report["issues"], [{"row": 2, "type": "review", "reason": reason}])
                self.assertEqual(archive["meetings"], original["meetings"])
                self.assertEqual(report["counts"]["acceptedBallots"], 3)
                response = report["responses"][0]
                self.assertEqual(response["member"], member)
                self.assertEqual(response["score"], 78)
                self.assertEqual(response["disposition"], "unresolved-review")
                self.assertNotIn("sampleId", response)
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "review.json"
                    write_report(path, report)
                    with path.with_suffix(".csv").open(encoding="utf-8-sig", newline="") as handle:
                        self.assertEqual(next(csv.DictReader(handle))["reason"], "'" + reason)
                decisions["responses"]["2"].update(
                    action="keep-legacy" if member == "Alex C." else "use-form",
                    reason="Pour assignment reviewed",
                )
                _, approved = reconcile(legacy, responses, decisions)
                self.assertTrue(approved["approved"])
                self.assertEqual(approved["counts"]["acceptedBallots"], 3 if member == "Alex C." else 4)

    def test_review_rows_do_not_infer_pour_numbers(self):
        legacy = csv_text([
            ["WHISKY", "DATE", "AVG", "STD DEV", "Alex C.", "Other", "Third"],
            ["Old 12", "7/25/2026", "56.7", "", "0", "90", "80"],
        ])
        _, responses, decisions = inputs([
            ["7/25/2026 21:00:00", "Alex", "99", "0"],
            ["7/25/2026 21:01:00", "Other", "99", "90"],
            ["7/25/2026 21:02:00", "Third", "99", "80"],
        ])
        decisions["sampleRows"] = {}
        decisions["responses"] = {str(row): {"action": "review", "reason": "Unverified sample number"} for row in (2, 3, 4)}
        archive, report = reconcile(legacy, responses, decisions)
        self.assertEqual(report["sampleMatches"], [])
        self.assertEqual(report["unresolved"], 3)
        self.assertEqual(archive["meetings"][0]["samples"][0]["number"], 1)
        self.assertEqual(report["responses"][0]["score"], 0)

    def test_held_and_excluded_rows_do_not_supply_alias_evidence(self):
        for action in ("review", "exclude"):
            with self.subTest(action=action):
                legacy, responses, decisions = inputs([
                    ["7/25/2026 21:00:00", "Alex Cc", "1", "0"],
                    ["7/25/2026 21:01:00", "Alex Cc", "1", "0"],
                    ["7/25/2026 21:02:00", "Alex Cc", "1", "0"],
                ])
                decisions["responses"] = {str(row): {"action": action, "reason": "Not reliable identity evidence"} for row in (2, 3)}
                _, report = reconcile(legacy, responses, decisions)
                self.assertEqual(report["clearAliases"], [])
                self.assertEqual(report["responses"][2]["disposition"], "unresolved")
                self.assertIsNone(report["responses"][2]["member"])
                self.assertFalse(report["approved"])

    def test_explicit_exact_duplicate_exclusion_retains_the_ballot_and_both_source_rows(self):
        legacy, responses, decisions = inputs([
            ["7/25/2026 21:00:00", "Alex", "1", "0"],
            ["7/25/2026 21:01:00", "Alex", "1", "0"],
        ])
        decisions["responses"] = {"3": {"action": "exclude", "reason": "Exact repeat of response 2"}}
        archive, report = reconcile(legacy, responses, decisions)
        self.assertTrue(report["approved"])
        self.assertEqual(report["counts"]["sourceResponses"], 2)
        self.assertEqual(report["counts"]["acceptedBallots"], 3)
        self.assertEqual([row["disposition"] for row in report["responses"]], ["linked", "excluded"])
        self.assertEqual([rating["score"] for rating in archive["meetings"][-1]["samples"][0]["ratings"]], [90, 0])

    def test_explicit_decision_reasons_survive_json_and_csv_reports(self):
        for action in ("use-form", "keep-legacy", "exclude"):
            with self.subTest(action=action):
                legacy, responses, decisions = inputs([["7/25/2026 21:00:00", "Alex", "1", "78"]])
                reason = "=Reviewed against the source"
                decisions["responses"] = {"2": {"action": action, "reason": reason}}
                _, report = reconcile(legacy, responses, decisions)
                self.assertTrue(report["approved"])
                self.assertEqual(report["responses"][0]["reason"], reason)
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "review.json"
                    write_report(path, report)
                    with path.with_suffix(".csv").open(encoding="utf-8-sig", newline="") as handle:
                        self.assertEqual(next(csv.DictReader(handle))["reason"], "'" + reason)

    def test_dnr_is_recorded_but_not_a_ballot(self):
        _, report = reconcile(*inputs([["7/25/2026 21:00:00", "Alex", "1", "DNR"]]))
        self.assertTrue(report["approved"])
        self.assertEqual(report["counts"]["acceptedBallots"], 3)
        self.assertEqual(report["responses"][0]["disposition"], "not-rated")

    def test_review_csv_does_not_execute_untrusted_names_as_formulas(self):
        _, report = reconcile(*inputs([["7/25/2026 21:00:00", "=1+1", "1", "80"]]))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "review.json"
            write_report(path, report)
            with path.with_suffix(".csv").open(encoding="utf-8-sig", newline="") as handle:
                self.assertEqual(next(csv.DictReader(handle))["rawName"], "'=1+1")
        self.assertEqual(report["responses"][0]["rawName"], "=1+1")


if __name__ == "__main__":
    unittest.main()
