"""Version local asset URLs in the deployment artifact, not in the working source."""

import argparse
import html
import re
from pathlib import Path
from urllib.parse import urlsplit

ASSET = re.compile(r"""(["'])(\./[\w./-]+\.(?:mjs|css|json))\1""")


def versioned(text: str, version: str) -> str:
    if not re.fullmatch(r"[a-f0-9]{7,64}", version):
        raise ValueError("Expected a Git revision.")
    return ASSET.sub(lambda m: f"{m[1]}{m[2]}?v={version}{m[1]}", text)


def portal_link(text: str, url: str) -> str:
    if not url:
        return text
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.path not in ("", "/") or parsed.query or parsed.fragment
            or not re.fullmatch(r"[a-zA-Z0-9.-]+", parsed.hostname) or parsed.port not in (None, 443)):
        raise ValueError("Portal link must be an HTTPS origin")
    return text.replace('<a id="portal-link" href="#" hidden>',
                        f'<a id="portal-link" href="{html.escape(url.rstrip("/"), quote=True)}">')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    parser.add_argument("revision")
    parser.add_argument("--portal-url", default="")
    args = parser.parse_args()
    for path in [args.site / "index.html", *args.site.glob("*.mjs")]:
        text = versioned(path.read_text(encoding="utf-8"), args.revision)
        if path.name == "index.html":
            text = portal_link(text, args.portal_url)
        path.write_text(text, encoding="utf-8")
