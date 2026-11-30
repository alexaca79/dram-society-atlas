import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.publish import build_snapshot, check_current, portal_origin
from scripts.stamp import portal_link, versioned


class PublicationTests(unittest.TestCase):
    def fixture(self):
        return json.loads((Path(__file__).parent / "fixtures" / "archive.json").read_text())

    def test_all_read_models_share_revision_and_round_trip(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            ledger = build_snapshot(self.fixture(), root)
            member_data = json.loads((root / "site" / "data" / "members.json").read_text())
            public = json.loads((root / "sources" / "archive.json").read_text())
            self.assertEqual(ledger["revision"], member_data["revision"])
            self.assertEqual(ledger["revision"], public["revision"])
            self.assertEqual(build_snapshot(public, root), ledger)
            self.assertNotIn("Pear and honey", json.dumps(public))

    def test_stale_publication_is_rejected(self):
        with patch("scripts.publish.api", return_value={"revision": "newer"}):
            with self.assertRaisesRegex(ValueError, "newer"):
                check_current("older")

    def test_portal_origin_and_stamp_are_safe_and_optional(self):
        html = '<a id="portal-link" href="#" hidden>Steve portal</a>'
        self.assertEqual(portal_link(html, ""), html)
        self.assertNotIn("hidden", portal_link(html, "https://portal.example/"))
        for bad in ("http://portal.example", "https://a:b@portal.example", "https://portal.example/path", 'https://portal.example/?x="'):
            with self.assertRaises(ValueError):
                portal_origin(bad)
            with self.assertRaises(ValueError):
                portal_link(html, bad)
        self.assertIn("./data/members.json?v=abcdef0", versioned("fetch('./data/members.json')", "abcdef0"))


if __name__ == "__main__":
    unittest.main()
