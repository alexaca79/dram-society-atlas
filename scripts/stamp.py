"""Version local asset URLs in the deployment artifact, not in the working source."""

import argparse
import re
from pathlib import Path

ASSET = re.compile(r"""(["'])(\./[\w./-]+\.(?:mjs|css|json))\1""")


def versioned(text: str, version: str) -> str:
    if not re.fullmatch(r"[a-f0-9]{7,64}", version):
        raise ValueError("Expected a Git revision.")
    return ASSET.sub(lambda m: f"{m[1]}{m[2]}?v={version}{m[1]}", text)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    parser.add_argument("revision")
    args = parser.parse_args()
    for path in [args.site / "index.html", *args.site.glob("*.mjs")]:
        path.write_text(versioned(path.read_text(encoding="utf-8"), args.revision), encoding="utf-8")
