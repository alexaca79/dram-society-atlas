"""Bind the Worker to an explicitly configured D1 database before deployment."""

import json
import os
import re
from pathlib import Path


def main():
    database = os.environ.get("PORTAL_D1_DATABASE_ID", "")
    if not re.fullmatch(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", database) or set(database) <= {"0", "-"}:
        raise ValueError("Set PORTAL_D1_DATABASE_ID to the real free D1 database ID")
    path = Path(__file__).resolve().parents[1] / "portal" / "wrangler.jsonc"
    config = json.loads(path.read_text(encoding="utf-8"))
    config["d1_databases"][0]["database_id"] = database
    path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
