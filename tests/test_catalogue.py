import unittest

from scripts.catalogue import collect, title_key
from scripts.refresh import BACKFILL, EXPRESSIONS, HISTORY, WORDS, build, profile
from test_refresh import example


class CoverageTests(unittest.TestCase):
    def test_exact_expression_and_sensory_section(self):
        names = ["Example 12", "Other 20", "Example", "Vague Label"]
        products = [("Example 12", "https://test/12", "Oak cask. Nose: pears, vanilla and honey."),
                    ("Other 21", "https://test/21", "Nose: oak and honey."),
                    ("Example", "https://test/simple", "Nose: oak and honey."),
                    ("Vague Label", "https://test/vague", "Matured in oak and sherry casks.")]
        self.assertEqual(collect(names, products, WORDS), {"Example 12": ["Catalogue match","honey pears vanilla","https://test/12"]})
        self.assertNotEqual(title_key("Bottle 9.3"), title_key("Bottle 93"))
        self.assertFalse(collect(names, products + [("Example 12","https://test/other","Nose: oak and honey.")], WORDS))

    def test_historical_database_and_priority(self):
        self.assertFalse(set(BACKFILL) & set(EXPRESSIONS))
        for name, (kind, words, url) in HISTORY.items():
            with self.subTest(name=name):
                self.assertIn(kind, {"Retailer", "Independent review", "Producer"})
                self.assertTrue(url.startswith("https://"))
                self.assertTrue(set(words.split()).issubset(WORDS))
                self.assertEqual(profile("", name)[1], url)
                self.assertEqual(profile("pear", name), ({"Fruit":["pear"]},None))

    def test_named_repeat_not_generic_distillery(self):
        def rec(name,day,notes):
            return [name,day,notes,"Japan","82","","80","84"]
        rows = build(example(rec("Yamazaki 12","1/1/2020","pear"),rec("Yamazaki 12","1/1/2021",""),
                             rec("Yamazaki","1/1/2020","honey"),rec("Yamazaki","1/1/2021","")))["tastings"]
        self.assertEqual((rows[1]["sourceKind"],rows[1]["sourceDate"]),("Other club tasting","2020-01-01"))
        self.assertFalse(rows[-1]["profile"])
