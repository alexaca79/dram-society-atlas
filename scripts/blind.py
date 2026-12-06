"""Apply the owner-confirmed blind-tasting cutover to public analytics."""

import json
import re
from datetime import date
from pathlib import Path


DECISIONS = Path(__file__).resolve().parents[1] / "sources" / "blind-decisions.json"


def _load():
    value = json.loads(DECISIONS.read_text(encoding="utf-8"))
    if value.get("schema") != 1:
        raise ValueError("Expected blind decision schema 1")
    cutover = value.get("cutoverDate")
    if not isinstance(cutover, str) or date.fromisoformat(cutover).isoformat() != cutover:
        raise ValueError("Invalid blind cutover date")
    explicit = value.get("explicitDates")
    if not isinstance(explicit, list) or any(
        not isinstance(item, str) or date.fromisoformat(item).isoformat() != item
        for item in explicit
    ):
        raise ValueError("Invalid explicit blind dates")
    caveat = value.get("caveat")
    if not isinstance(caveat, str) or not caveat.strip():
        raise ValueError("Blind analysis caveat is required")
    return {
        "cutoverDate": cutover,
        "explicitDates": sorted(set(explicit)),
        "caveat": caveat,
    }


BLIND = _load()


def blind_metadata():
    return dict(BLIND)


def blind_flag(meeting_date, source_label=""):
    if not isinstance(meeting_date, str) or date.fromisoformat(meeting_date).isoformat() != meeting_date:
        raise ValueError("Invalid meeting date for blind flag")
    if re.search(r"\bblind\b", source_label, flags=re.IGNORECASE) or meeting_date in BLIND["explicitDates"]:
        return True, "explicit"
    if meeting_date >= BLIND["cutoverDate"]:
        return True, "cutover"
    return False, "unflagged"
