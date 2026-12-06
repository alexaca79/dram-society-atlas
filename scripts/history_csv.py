"""One flat, spreadsheet-safe CSV of the whole approved history: a row per ballot, a row per unrated tasting."""

import csv
import io

COLUMNS = (
    "date", "sample", "blind", "blindBasis", "whiskyId", "whisky", "originalLabel", "distillery", "brand", "bottler", "bottledFor", "bottlingType",
    "category", "ageStatement", "ageYears", "abv", "country", "region", "clubOrigin", "cask", "finish", "batch", "release",
    "caskNumber", "distilledYear", "bottledYear", "volumeMl", "clubAverage", "ballots", "member", "score",
    "openIdentityIssues", "factSources",
)


def safe(value):
    """Numbers stay numbers; text that a spreadsheet could run as a formula is defused with a leading apostrophe."""
    if value is None:
        return ""
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value


def history_rows(ledger, member_data):
    names = {row["id"]: row["name"] for row in member_data["members"]}
    ballots = {}
    for rating in member_data["ratings"]:
        ballots.setdefault(rating["tastingId"], []).append((names[rating["memberId"]], rating["score"]))
    for tasting in sorted(ledger["tastings"], key=lambda row: (row["date"], row["sample"], row["id"])):
        facts = {
            "date": tasting["date"], "sample": tasting["sample"], "blind": tasting.get("blind", False),
            "blindBasis": tasting.get("blindBasis", "unflagged"), "whiskyId": tasting["whiskyId"], "whisky": tasting["name"],
            "originalLabel": tasting.get("sourceLabel", ""), "distillery": "; ".join(tasting.get("distilleries", [])),
            "brand": tasting.get("brand"), "bottler": tasting.get("bottler"), "bottledFor": tasting.get("bottledFor"),
            "bottlingType": tasting.get("bottlingType"), "category": tasting.get("category"), "ageStatement": tasting.get("ageStatement"),
            "ageYears": tasting.get("ageYears"), "abv": tasting.get("abv"), "country": tasting.get("country"), "region": tasting.get("region"),
            "clubOrigin": tasting.get("origin"), "cask": tasting.get("cask"), "finish": tasting.get("finish"), "batch": tasting.get("batch"),
            "release": tasting.get("release"), "caskNumber": tasting.get("caskNumber"), "distilledYear": tasting.get("distilledYear"),
            "bottledYear": tasting.get("bottledYear"), "volumeMl": tasting.get("volumeMl"), "clubAverage": tasting.get("avg"),
            "ballots": tasting.get("votes"), "openIdentityIssues": " ".join(tasting.get("identityIssues", [])),
            "factSources": " ".join(sorted(set(tasting.get("fieldSources", {}).values()))),
        }
        for member, score in sorted(ballots.get(tasting["id"], [(None, None)]), key=lambda item: (item[0] or "", item[1] or 0)):
            yield {**facts, "member": member, "score": score}


def history_csv(ledger, member_data):
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(COLUMNS)
    for row in history_rows(ledger, member_data):
        writer.writerow([safe(row[column]) for column in COLUMNS])
    return out.getvalue()
