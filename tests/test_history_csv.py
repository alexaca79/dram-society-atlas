import csv
import io
import json
import tempfile
import unittest
from pathlib import Path

from scripts.archive import read_models
from scripts.history_csv import COLUMNS, history_csv, safe
from scripts.publish import build_snapshot


def fixture():
    return json.loads((Path(__file__).parent / "fixtures" / "archive.json").read_text())


def rows(text):
    return list(csv.DictReader(io.StringIO(text)))


class HistoryCsvTests(unittest.TestCase):
    def test_one_row_per_ballot_with_the_whisky_facts_beside_each(self):
        ledger, members = read_models(fixture())
        table = rows(history_csv(ledger, members))
        self.assertEqual(list(table[0]), list(COLUMNS))
        self.assertEqual([(row["member"], row["score"]) for row in table], [("Example A", "0"), ("Example B", "90")])
        self.assertEqual({(row["whisky"], row["abv"], row["ageYears"], row["clubAverage"], row["ballots"]) for row in table}, {("Example 12", "46", "12", "45.0", "2")})
        self.assertEqual({(row["blind"], row["blindBasis"]) for row in table}, {("True", "cutover")})

    def test_unrated_tastings_are_kept_with_a_blank_ballot(self):
        data = fixture()
        data["meetings"][0]["samples"][0]["ratings"] = []
        table = rows(history_csv(*read_models(data)))
        self.assertEqual([(row["whisky"], row["member"], row["score"], row["ballots"]) for row in table], [("Example 12", "", "", "0")])

    def test_text_that_a_spreadsheet_would_run_is_defused(self):
        for value in ("=HYPERLINK(\"http://x\")", "+1", "-2+3", "@SUM(A1)", "\tcmd"):
            self.assertEqual(safe(value), "'" + value)
        self.assertEqual((safe(None), safe(0), safe(46.5), safe("Springbank 10")), ("", 0, 46.5, "Springbank 10"))
        data = fixture()
        data["meetings"][0]["samples"][0]["bottle"]["name"] = "=cmd|' /C calc'!A0"
        table = rows(history_csv(*read_models(data)))
        self.assertTrue(table[0]["whisky"].startswith("'="))

    def test_publishing_writes_an_excel_friendly_file_next_to_the_other_read_models(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            build_snapshot(fixture(), root)
            raw = (root / "site" / "data" / "history.csv").read_bytes()
            self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
            self.assertIn(b"\r\n", raw)
            self.assertEqual(len(rows(raw.decode("utf-8-sig"))), 2)


if __name__ == "__main__":
    unittest.main()
