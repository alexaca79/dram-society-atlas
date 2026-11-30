"""Send a reviewed migration to an empty D1 portal; never replace existing history."""

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.archive import dumps, validate
from scripts.publish import portal_origin


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--review", type=Path, required=True)
    args = parser.parse_args()
    snapshot = validate(json.loads(args.archive.read_text(encoding="utf-8")))
    review = json.loads(args.review.read_text(encoding="utf-8"))
    if review.get("approved") is not True or review.get("unresolved") != 0:
        raise ValueError("Resolve and approve every review item before import")
    if review.get("revision") != snapshot["revision"] or review.get("snapshotSha256") != hashlib.sha256(dumps(snapshot).encode()).hexdigest():
        raise ValueError("Review report does not match this exact archive")
    token = os.environ.get("PORTAL_IMPORT_TOKEN", "")
    if len(token) < 32:
        raise ValueError("Set the separate PORTAL_IMPORT_TOKEN through the environment")
    payload = {"snapshot": snapshot, "review": {"approved": True, "unresolved": 0}}
    request = Request(portal_origin(os.environ.get("PORTAL_URL", "")) + "/api/automation/import",
                      data=dumps(payload).encode(), headers={"Authorization": "Bearer " + token,
                      "Content-Type": "application/json", "User-Agent": "DramLedgerMigration"})
    try:
        with urlopen(request, timeout=60) as response:
            result = json.load(response)
    except HTTPError as error:
        details = error.read(2000).decode("utf-8", errors="replace")
        raise RuntimeError(f"Portal import failed (HTTP {error.code}): {details}") from None
    print(f"Import accepted. Approved revision: {result['revision']}. Publication is a separate verified step.")


if __name__ == "__main__":
    main()
