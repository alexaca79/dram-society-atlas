import unittest

from scripts.stamp import versioned


class StampTests(unittest.TestCase):
    def test_versions_relative_module_edges_and_json_not_original_feed(self):
        code = """import './insights.mjs'; fetch("./data/ledger.json"); fetch("https://example.com/sheet.json")"""
        out = versioned(code, "abcdef0")
        self.assertIn("'./insights.mjs?v=abcdef0'", out)
        self.assertIn('"./data/ledger.json?v=abcdef0"', out)
        self.assertIn('"https://example.com/sheet.json"', out)
        self.assertEqual(versioned(out, "abcdef0"), out)
