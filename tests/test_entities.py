import copy
import json
import unittest
from pathlib import Path

from scripts.archive import public_snapshot, read_models, validate
from scripts.entities import Entities, enrich_snapshot
from scripts.migrate import bottle


class EntityTests(unittest.TestCase):
    def setUp(self):
        self.entities = Entities()

    def product(self, name, **metadata):
        return self.entities.bottle(bottle(name, raw=metadata), reidentify=True)

    def name(self, collection, identifier):
        return next(row["name"] for row in self.entities.rows()[collection] if row["id"] == identifier)

    def test_spelling_and_shared_brand_are_not_distillery_aliases(self):
        a, b = self.product("Bunnahabain 12"), self.product("Bunnahabhain 12")
        self.assertEqual(a["id"], b["id"])
        self.assertEqual(a["aliases"], ["Bunnahabain 12"])
        for name, distillery in (("Longrow", "Springbank"), ("Hazelburn", "Springbank"),
                                 ("Port Charlotte SC:01", "Bruichladdich"), ("Ledaig", "Tobermory"),
                                 ("Ballechin", "Edradour"), ("Kilkerran", "Glengyle"), ("Ancnoc 12", "Knockdhu")):
            item = self.product(name)
            self.assertEqual(self.name("distilleries", item["distilleryId"]), distillery)
            self.assertNotEqual(self.name("brands", item["brandId"]), distillery)

    def test_midleton_aliases_share_the_modern_distillery_without_rewriting_bottle_names(self):
        item = self.product("New Midleton Distillery 12")
        self.assertEqual(item["name"], "New Midleton Distillery 12")
        self.assertEqual(self.name("distilleries", item["distilleryId"]), "Midleton")
        self.assertEqual(item["distilleryIds"], [item["distilleryId"]])

    def test_independent_bottler_relationships(self):
        for name, bottler_name, distillery in (
            ("G&M Glen Grant", "Gordon & MacPhail", "Glen Grant"),
            ("Hepburn's Choice Glenlossie", "Hunter Laing", "Glenlossie"),
            ("Glen Elgin SMOS", "Elixir Distillers", "Glen Elgin"),
            ("Carn Mor Miltonduff 2011", "Morrison Scotch Whisky Distillers", "Miltonduff"),
            ("Cadenhead Malt Festival Glenlossie 17 Year Bourbon Hogshead", "Cadenhead's", "Glenlossie"),
        ):
            item = self.product(name)
            self.assertEqual(self.name("organizations", item["bottlerId"]), bottler_name)
            self.assertEqual(self.name("distilleries", item["distilleryId"]), distillery)
            self.assertEqual(item["bottlingType"], "independent")
            self.assertNotEqual(item["category"], "bourbon")

    def test_release_numbers_and_unknowns_are_not_collapsed(self):
        self.assertNotEqual(self.product("Ardbeg Batch #1")["id"], self.product("Ardbeg Batch #2")["id"])
        self.assertNotEqual(self.product("Ardbeg 10", abv=46)["id"], self.product("Ardbeg 10", abv=50)["id"])
        self.assertEqual(self.product("Whisky 100 Proof")["ageStatement"], "unknown")
        self.assertIsNone(self.product("Whisky 100 Proof")["abv"])
        self.assertIsNone(self.product("Mac-Talla")["distilleryId"])
        self.assertIsNone(self.product("Nikka Chita")["distilleryId"])
        self.assertTrue(any("Conflicting" in value for value in self.product("Nikka Chita")["identityIssues"]))
        self.assertEqual(self.product("Kilchoman Cask #338")["caskNumber"], "338")
        self.assertEqual(self.product("Tricarragh Bunnahabhain Hogshead Bourbon")["category"], "unknown")
        self.assertIsNone(self.product("Moonbroch Burnside 26 yr")["bottlerId"])
        self.assertEqual(self.name("distilleries", self.product("Yamazakura Asaka Sakura Cask")["distilleryId"]), "Asaka")
        self.assertEqual(self.product("Whisky", SIZE="70 cl")["volumeMl"], 700)
        self.assertIsNone(self.product("Whisky", SIZE="700")["volumeMl"])
        self.assertEqual(self.product("Glenmorangie Port Cask Finish")["finish"], "Port Cask Finish")
        self.assertEqual(self.product("Glenmorangie Grand Vintage 1997")["distilledYear"], 1997)
        self.assertNotEqual(self.product("Example", bottler="Unknown A")["id"], self.product("Example", bottler="Unknown B")["id"])

    def test_cleanup_is_repeatable_and_preserves_tastings_and_ballots(self):
        snapshot = json.loads((Path(__file__).parent / "fixtures" / "archive.json").read_text())
        sample = snapshot["meetings"][0]["samples"][0]
        sample["bottle"] = bottle("G&M Glen Grant")
        original = copy.deepcopy(snapshot)
        cleaned = enrich_snapshot(snapshot)
        self.assertEqual(snapshot, original)
        self.assertEqual(cleaned, enrich_snapshot(cleaned))
        self.assertEqual(cleaned["meetings"][0]["samples"][0]["ratings"], sample["ratings"])
        self.assertEqual(cleaned["meetings"][0]["samples"][0]["id"], sample["id"])
        validate(cleaned)
        public = public_snapshot(cleaned)
        self.assertEqual(read_models(cleaned), read_models(public))
        ledger, _ = read_models(cleaned)
        self.assertEqual(ledger["tastings"][0]["bottler"], "Gordon & MacPhail")
        self.assertEqual(len(ledger["entities"]["whiskies"]), 1)
        self.assertNotIn("ratings", ledger["entities"]["whiskies"][0])
        for field, value in (("brandId", "missing"), ("volumeMl", -1), ("bottlingType", "guessed"),
                             ("distilleryIds", ["missing"]), ("bottledYear", True)):
            invalid = copy.deepcopy(cleaned)
            invalid["meetings"][0]["samples"][0]["bottle"][field] = value
            with self.assertRaises(ValueError):
                validate(invalid)


if __name__ == "__main__":
    unittest.main()
