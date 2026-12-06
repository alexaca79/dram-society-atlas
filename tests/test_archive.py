import copy
import json
import unittest
from pathlib import Path

from scripts.archive import public_snapshot, read_models, validate
from scripts.blind import blind_flag, blind_metadata


def fixture():
    return json.loads((Path(__file__).parent / "fixtures" / "archive.json").read_text())


class ArchiveTests(unittest.TestCase):
    def test_members_are_separate_and_zero_counts(self):
        ledger, members = read_models(fixture())
        row = ledger["tastings"][0]
        self.assertEqual((row["avg"], row["votes"]), (45, 2))
        self.assertNotIn("Example A", json.dumps(ledger))
        self.assertEqual(members["revision"], ledger["revision"])
        self.assertEqual(members["ratings"][0]["score"], 0)
        self.assertEqual(row["id"], "sample-example")

    def test_explicitly_retained_legacy_average(self):
        data = fixture()
        sample = data["meetings"][0]["samples"][0]
        sample.update(averagePolicy="legacy", legacyAvg=44.9)
        self.assertEqual(read_models(data)[0]["tastings"][0]["avg"], 44.9)

    def test_blind_flag_uses_explicit_event_and_confirmed_cutover(self):
        self.assertEqual(blind_flag("2016-01-28", "Caol Ila (Blind)"), (True, "explicit"))
        self.assertEqual(blind_flag("2023-03-02", "Caol Ila"), (False, "unflagged"))
        self.assertEqual(blind_flag("2023-03-03", "Caol Ila"), (True, "cutover"))
        self.assertEqual(blind_flag("2026-11-27", "Caol Ila"), (True, "cutover"))

        ledger, _ = read_models(fixture())
        row = ledger["tastings"][0]
        self.assertTrue(row["blind"])
        self.assertEqual(row["blindBasis"], "cutover")
        self.assertEqual(ledger["analytics"]["blind"], blind_metadata())
        public = public_snapshot(fixture())
        sample = public["meetings"][0]["samples"][0]
        self.assertTrue(sample["blind"])
        self.assertEqual(sample["blindBasis"], "cutover")

    def test_invalid_ballots_and_references(self):
        for value in (True, -1, 101, float("nan"), "80"):
            data = fixture()
            data["meetings"][0]["samples"][0]["ratings"][0]["score"] = value
            with self.assertRaises(ValueError):
                validate(data)
        data = fixture()
        data["meetings"][0]["samples"][0].update(blind=False, blindBasis="cutover")
        with self.assertRaisesRegex(ValueError, "Blind flag disagrees|Blind flag and basis"):
            validate(data)
        for change in ("member", "sample", "date", "age"):
            data = fixture()
            meeting = data["meetings"][0]
            sample = meeting["samples"][0]
            if change == "member":
                sample["ratings"].append(copy.deepcopy(sample["ratings"][0]))
            elif change == "sample":
                meeting["samples"].append(copy.deepcopy(sample))
            elif change == "date":
                meeting["date"] = "2026-02-30"
            else:
                sample["bottle"]["ageYears"] = None
            with self.assertRaises(ValueError):
                validate(data)

    def test_public_archive_omits_notes_and_arbitrary_fields(self):
        data = fixture()
        data["password"] = "not-a-real-credential"
        data["members"][0]["secret"] = "private"
        data["meetings"][0]["draft"] = True
        clean = public_snapshot(data)
        text = json.dumps(clean)
        for omitted in ("not-a-real-credential", "private", "Pear and honey", '"draft"'):
            self.assertNotIn(omitted, text)
        self.assertEqual(clean["meetings"][0]["samples"][0]["bottle"]["profile"], {"Fruit": ["pear"], "Sweet": ["honey"]})
        self.assertEqual(read_models(clean), read_models(data))

    def test_verified_flavours_round_trip_without_private_evidence(self):
        data = fixture()
        bottle = data["meetings"][0]["samples"][0]["bottle"]
        bottle.update(notes="", flavourTags=["vanilla", "pear"],
                      flavourSources=["https://producer.example/bottle", "https://retailer.example/bottle"],
                      fieldSources={"abv": "https://producer.example/bottle"},
                      manualFields=["notes"], research={"quote": "PRIVATE RESEARCH QUOTE"})
        bottle["evidence"] = {"abv": {"value": "46", "kind": "manual",
                                    "source": "https://producer.example/bottle", "quote": "PRIVATE RESEARCH QUOTE"}}
        before = copy.deepcopy(data["meetings"][0]["samples"][0]["ratings"])
        ledger, _ = read_models(data)
        row = ledger["tastings"][0]
        self.assertEqual(row["profile"], {"Sweet": ["vanilla"], "Fruit": ["pear"]})
        self.assertEqual(row["sourceKind"], "Verified research")
        self.assertEqual(row["flavourSources"], bottle["flavourSources"])
        public = public_snapshot(data)
        for secret in ("PRIVATE RESEARCH QUOTE", "manualFields", '"research"', '"quote"'):
            self.assertNotIn(secret, json.dumps(public))
            self.assertNotIn(secret, json.dumps(ledger))
        self.assertEqual(read_models(public), read_models(data))
        self.assertEqual(public["meetings"][0]["samples"][0]["ratings"], before)

    def test_manual_notes_take_precedence_over_researched_flavours(self):
        data = fixture()
        bottle = data["meetings"][0]["samples"][0]["bottle"]
        bottle.update(flavourTags=["peat"], flavourSources=["https://producer.example/bottle"])
        row = read_models(data)[0]["tastings"][0]
        self.assertEqual(row["profile"], {"Fruit": ["pear"], "Sweet": ["honey"]})
        self.assertNotIn("flavourSources", row)
        self.assertNotIn("flavourTags", public_snapshot(data)["meetings"][0]["samples"][0]["bottle"])

    def test_alias_lookup_cannot_replace_published_manual_flavour_profiles(self):
        data = fixture()
        sample = data["meetings"][0]["samples"][0]
        sample["sourceLabel"] = "Laphroaig 1/4 Cask"
        sample["bottle"].update(name="Laphroaig Quarter Cask", aliases=[sample["sourceLabel"]])
        expected = read_models(data)
        self.assertEqual(expected[0]["tastings"][0]["profile"], {"Fruit": ["pear"], "Sweet": ["honey"]})
        for _ in range(3):
            data = public_snapshot(data)
            self.assertEqual(read_models(data), expected)
            self.assertNotIn("source", data["meetings"][0]["samples"][0]["bottle"])

    def test_complete_approved_history_survives_three_publication_round_trips(self):
        path = Path(__file__).resolve().parents[1] / "archive" / "baseline" / "approved-snapshot.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        expected = read_models(data)
        for _ in range(3):
            data = public_snapshot(data)
            self.assertEqual(read_models(data), expected)
        self.assertEqual(len(expected[0]["tastings"]), 408)
        self.assertEqual(len(expected[1]["ratings"]), 4057)

    def test_research_annotations_require_known_tags_and_safe_attribution(self):
        for updates in (
            {"flavourTags": ["invented"]}, {"flavourTags": ["pear"]},
            {"flavourTags": ["pear", "pear"], "flavourSources": ["https://producer.example"]},
            {"flavourTags": ["pear"], "flavourSources": ["javascript:alert(1)"]},
            {"fieldSources": {"abv": {"url": "https://producer.example", "quote": "private"}}},
            {"fieldSources": {"password": "https://producer.example"}},
        ):
            data = fixture()
            data["meetings"][0]["samples"][0]["bottle"].update(updates)
            with self.subTest(updates=updates), self.assertRaises(ValueError):
                validate(data)


if __name__ == "__main__":
    unittest.main()
