import csv
import io
import json
import tempfile
import unittest
from pathlib import Path

from scripts.refresh import build, distillery, profile, save, score, tasting_date
from scripts.entities import PRODUCT_FIELDS


def example(*rows):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(["WHISKY", "DATE", "NOTES", "ORIGIN", "AVG", "STD DEV", "Sample A", "Sample B"])
    writer.writerows(rows)
    return buffer.getvalue()


FIRST = ["First, example", "27/09/2012", 'Pear, "fresh"\nand honey', "Highland", "47.5", "", "0", "95"]


class RefreshTests(unittest.TestCase):
    def test_change_in_date_convention(self):
        for raw, iso in [("5/9/2019", "2019-09-05"), ("09/05/2025", "2025-09-05"),
                         ("1/30/2026", "2026-01-30"), ("2026-07-25", "2026-07-25")]:
            self.assertEqual(tasting_date(raw), iso)

    def test_real_csv_layout_and_public_allowlist(self):
        result = build(example(FIRST, ["Blank scores", "11/07/2025", "", "", "#DIV/0!", "", "x", "DNR"],
                               ["", "8/28/2026", "", "", "#DIV/0!", "", "", ""],
                               ["PERSONAL AVERAGE", "", "", "", "", "", "55", "99"]))
        a, b = result["tastings"]
        self.assertEqual(set(a), {"name", "date", "origin", "avg", "votes", "distillery", "profile",
                                 "whiskyId", "sourceLabel", "identityIssues", "distilleries", "brand", "bottler", "bottledFor"} | set(PRODUCT_FIELDS))
        self.assertEqual((a["votes"], a["avg"], a["profile"]), (2, 47.5, {"Fruit": ["pear"], "Sweet": ["honey"]}))
        self.assertEqual((b["votes"], b["avg"], b["profile"]), (0, None, {}))
        self.assertNotIn("Sample A", json.dumps(result))

    def test_distillery_not_brand_guessing(self):
        self.assertEqual(distillery("Signatory Caol Ila (2010)"), "Caol Ila")
        self.assertEqual(distillery("Port Charlotte SC:01"), "Bruichladdich")
        self.assertIsNone(distillery("Unknown blend"))
        self.assertIsNone(distillery("Ardbeg and Bowmore"))

    def test_profile_provenance(self):
        self.assertEqual(profile("Not smoky; pears", "Pappy Van Winkle 20"), ({"Fruit":["pears"]}, None))
        tags, url = profile("", "Pappy Van Winkle 20")
        self.assertIn("Sweet", tags)
        self.assertTrue(url.startswith("https://www.buffalotracedistillery.com/"))
        self.assertEqual(profile("", "Pappy Van Winkle 23"), ({}, None))

    def test_invalid_export_does_not_replace_a_snapshot(self):
        for text in ["<html>login</html>", example(), example(FIRST).replace("Sample B", "Sample A"),
                     example([*FIRST[:4], "101", *FIRST[5:]]), example(FIRST[:-1])]:
            with self.assertRaises(ValueError):
                build(text)

    def test_stability_and_data_loss_guard(self):
        data = build(example(FIRST))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "ledger.json"
            self.assertTrue(save(data, path))
            self.assertFalse(save(data, path))
            before = path.read_bytes()
            for corrupted in [{"tastings":[]}, {"tastings":[{**data["tastings"][0], "votes": 0}]}]:
                with self.assertRaises(ValueError):
                    save(corrupted, path)
                self.assertEqual(path.read_bytes(), before)

    def test_scores(self):
        for s in ("", "DNR", "x", "#DIV/0!"):
            self.assertIsNone(score(s))
        self.assertEqual(score("0"), 0)
        for s in ("nan", "inf", "101", "-1", "unexpected"):
            with self.assertRaises(ValueError):
                score(s)
