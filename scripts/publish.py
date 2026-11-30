"""Build approved read models and acknowledge a verified Pages deployment."""

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit, urlencode
from urllib.request import Request, urlopen

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.archive import dumps, public_snapshot, read_models
from scripts.history_audit import DECISIONS, clean_published
from scripts.history_csv import history_csv
from scripts.refresh import EXPORT, ROOT, build as build_legacy, save


def portal_origin(value):
    parsed = urlsplit(value)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ("", "/"):
        raise ValueError("PORTAL_URL must be an HTTPS origin, without credentials, path or query")
    if not re.fullmatch(r"[a-zA-Z0-9.-]+", parsed.hostname) or parsed.port not in (None, 443):
        raise ValueError("Invalid portal origin")
    return value.rstrip("/")


def api(path, data=None):
    origin = portal_origin(os.environ.get("PORTAL_URL", ""))
    token = os.environ.get("PORTAL_PIPELINE_TOKEN", "")
    if len(token) < 32:
        raise ValueError("PORTAL_PIPELINE_TOKEN is not configured")
    request = Request(origin + "/api/automation/" + path,
                      data=None if data is None else dumps(data).encode(),
                      headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
                               "User-Agent": "DramLedgerPublisher"})
    with urlopen(request, timeout=45) as response:
        return json.load(response)


def build_snapshot(snapshot, root=ROOT, allow_shrink=False):
    ledger, members = read_models(snapshot)
    public = public_snapshot(snapshot)
    # Run the loss guard before replacing any of the coupled output files.
    save(ledger, root / "site" / "data" / "ledger.json", allow_shrink)
    for path, data in ((root / "site" / "data" / "members.json", dumps(members)),
                       (root / "sources" / "archive.json", dumps(public)),
                       (root / "site" / "data" / "history.csv", "\ufeff" + history_csv(ledger, members))):
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        temporary.write_text(data, encoding="utf-8", newline="")
        temporary.replace(path)
    return ledger


def output_revision(revision):
    if revision and not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", revision):
        raise ValueError("Invalid publication revision")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as handle:
            handle.write(f"revision={revision}\n")


def check_current(revision):
    if api("export").get("revision") != revision:
        raise ValueError("A newer approved publication exists; refusing to deploy a stale revision")


def reviewed(source):
    """Apply the cited whisky-fact review to the snapshot, so a portal that still holds the club's original
    spellings cannot publish them again. Ballots, whisky IDs and the revision are untouched."""
    if not DECISIONS.exists():
        return source
    return clean_published(source, json.loads(DECISIONS.read_text(encoding="utf-8")))


def build(args):
    if args.publication_id and args.source != "worker":
        raise ValueError("Portal publications require LEDGER_DATA_SOURCE=worker")
    if args.input:
        source = json.loads(args.input.read_text(encoding="utf-8"))
    elif args.source == "worker":
        if args.publication_id and not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", args.publication_id):
            raise ValueError("Invalid publication ID")
        suffix = "?" + urlencode({"revision": args.publication_id}) if args.publication_id else ""
        if args.publication_id:
            check_current(args.publication_id)
        source = api("export" + suffix)
    elif args.source == "canonical":
        source = json.loads((ROOT / "sources" / "archive.json").read_text(encoding="utf-8"))
    else:
        if (ROOT / "sources" / "archive.json").exists():
            raise ValueError("A canonical archive exists; refusing to overwrite it from legacy Sheets")
        with urlopen(Request(EXPORT, headers={"User-Agent": "DramLedgerPublisher"}), timeout=45) as response:
            source = {"schema": 0, "csv": response.read().decode("utf-8-sig")}
    if args.save_input:
        args.save_input.write_text(dumps(source), encoding="utf-8")
    if args.source == "legacy":
        if source.get("schema") != 0 or "csv" not in source:
            raise ValueError("Expected frozen legacy input")
        ledger = build_legacy(source["csv"])
        save(ledger, ROOT / "site" / "data" / "ledger.json")
        output_revision("")
    else:
        if args.publication_id and source.get("revision") != args.publication_id:
            raise ValueError("Export returned a different publication")
        ledger = build_snapshot(reviewed(source))
        output_revision(ledger["revision"])
    print(f"Validated {len(ledger['tastings'])} tastings and {sum(row['votes'] for row in ledger['tastings'])} ratings.")


def writeback(revision, root=ROOT):
    """Give the portal's database the same cleaned whisky facts the site publishes.

    Only facts travel: the Worker refuses anything that changes a ballot, a score, an ID or a club-recorded ABV."""
    snapshot = json.loads((root / "sources" / "archive.json").read_text(encoding="utf-8"))
    if snapshot["revision"] != revision:
        raise ValueError("Checked-out snapshot differs from publication")
    path = root / "sources" / "history-decisions.json"
    if not path.exists():
        return None
    samples = {sample["id"] for meeting in snapshot["meetings"] for sample in meeting["samples"]}
    merges = [{"sampleId": sample, "from": move["was"], "into": move["into"]}
              for sample, move in sorted(json.loads(path.read_text(encoding="utf-8")).get("merges", {}).items()) if sample in samples]
    return api(f"jobs/{revision}/facts", {"snapshot": snapshot, "merges": merges})


def verify_deployment(base_url, revision):
    parsed = urlsplit(base_url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Expected an HTTPS Pages URL")
    for attempt in range(4):
        url = base_url.rstrip("/") + "/data/ledger.json?" + urlencode({"publication": revision, "attempt": attempt})
        with urlopen(Request(url, headers={"Cache-Control": "no-cache"}), timeout=30) as response:
            deployed = json.load(response)
        if deployed.get("revision") == revision:
            return
        if attempt < 3:
            time.sleep(2 ** attempt)
    raise ValueError("Pages has not served the expected publication; refusing to report success")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    builder = commands.add_parser("build")
    builder.add_argument("--source", choices=("legacy", "canonical", "worker"), required=True)
    builder.add_argument("--publication-id", default="")
    builder.add_argument("--input", type=Path)
    builder.add_argument("--save-input", type=Path)
    current = commands.add_parser("check")
    current.add_argument("--revision", required=True)
    status = commands.add_parser("status")
    status.add_argument("--revision", required=True)
    status.add_argument("--state", choices=("published", "failed"), required=True)
    status.add_argument("--verify-url")
    status.add_argument("--run-url", required=True)
    facts = commands.add_parser("writeback", help="send the cleaned whisky facts back to the portal database")
    facts.add_argument("--revision", required=True)
    args = parser.parse_args()
    if args.command == "build":
        build(args)
        return
    if args.command == "check":
        check_current(args.revision)
        return
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", args.revision):
        raise ValueError("Invalid publication revision")
    if args.command == "writeback":
        result = writeback(args.revision)
        print("No decisions file; nothing to write back." if result is None else
              f"Portal facts written back: {result['meetings']} meetings, {result['samples']} samples, {result['distilleries']} distilleries"
              + (" (already up to date)." if result["unchanged"] else "."))
        return
    data = {"status": args.state, "runUrl": args.run_url}
    if args.state == "published":
        if not args.verify_url:
            raise ValueError("A live deployment URL is required")
        verify_deployment(args.verify_url, args.revision)
        snapshot = json.loads((ROOT / "sources" / "archive.json").read_text(encoding="utf-8"))
        if snapshot["revision"] != args.revision:
            raise ValueError("Checked-out snapshot differs from publication")
        # The review corrects whisky facts, which the portal rightly refuses as an "enrichment"; the
        # approved meetings stay exactly as they were published.
        if not DECISIONS.exists():
            data["snapshot"] = snapshot
    else:
        data["error"] = "The publication workflow failed. Open its run for details, then retry."
    api(f"jobs/{args.revision}/status", data)
    print(f"Publication status acknowledged: {args.state}.")


if __name__ == "__main__":
    main()
