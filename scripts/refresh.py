"""Build the public, nameless tasting ledger from the club's CSV export."""

import argparse
import csv
import io
import json
import math
import os
import re
import sys
import unicodedata
from datetime import date
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))
SHEET = "https://docs.google.com/spreadsheets/d/1NylWfaHPKyWlShZL-EkZbwJhJSW2wBkuvBN2q2wr0Ok"
EXPORT = SHEET + "/export?format=csv&gid=0"
OUTPUT = ROOT / "site" / "data" / "ledger.json"
FAMILIES = {
    "Fruit": "fruit fruits fruity apple apples pear pears peach peaches apricot apricots orange oranges citrus lemon lime grapefruit cherry cherries berry berries raspberry plum plums fig figs raisins raisin date dates currants banana pineapple mango lychee sultanas sherry",
    "Sweet": "sweet sweetness honey vanilla caramel toffee fudge butterscotch syrup sugar molasses maple treacle chocolate cocoa marzipan",
    "Spice": "spice spices spicy cinnamon nutmeg clove cloves ginger pepper peppery anise liquorice licorice cardamom allspice",
    "Oak": "oak oaky wood woody cedar sandalwood tannin tannins tannic sawdust leather tobacco",
    "Smoke": "smoke smoked smoky smokey peat peaty peated bonfire ash ashy charcoal tar iodine medicinal",
    "Coastal": "salt salty salted salinity saline brine briny briney maritime coastal seaweed sea kelp seaspray",
    "Floral": "floral flowers blossom blossoms rose roses heather lavender violet grassy grass herbal herbs hay",
    "Malt & nut": "malt malty cereal cereals grain barley oat oats oatmeal biscuit biscuits nut nuts nutty almond almonds hazelnut hazelnuts walnut walnuts coffee espresso toast toasted",
}
WORDS = {word: family for family, words in FAMILIES.items() for word in words.split()}
DISTILLERIES = """Aberfeldy|Aberlour|Amrut|Ardbeg|Ardmore|Ardnamurchan|Arran|Auchentoshan|Aultmore|Balblair|Balmenach|Balvenie|Ben Nevis|Benriach|Benromach|Bowmore|Bruichladdich|Buffalo Trace|Bunnahabhain|Burnt Church|Caol Ila|Cardhu|Chichibu|Clynelish|Cragganmore|Craigellachie|Daftmill|Dailuaine|Dalmore|Dalwhinnie|Deanston|Dingle|Edradour|Glen Elgin|Glen Grant|Glen Mhor|Glen Scotia|Glenallachie|Glencadam|Glendronach|Glenfarclas|Glenfiddich|Glengoyne|Glenkinchie|Glenlivet|Glenlossie|Glenmorangie|Glenrothes|Glenturret|Hellyers Road|High Coast|Highland Park|Inchgower|Indri|Isle of Harris|Isle of Raasay|Jura|Kavalan|Kilchoman|Lagavulin|Laphroaig|Lindores|Linkwood|Longmorn|Macallan|Macduff|Miltonduff|Mortlach|Oban|Old Forester|Old Pulteney|Pokeno|Port Ellen|Rosebank|Royal Brackla|Scapa|Springbank|Starlight|Still Austin|Strathisla|Talisker|Tamdhu|Teaninich|Tobermory|Tomatin|Tomintoul|Tormore|Tullibardine|Waterford|Yamazaki|Yoichi""".split("|")
ALIASES = {
    "balvennie": "Balvenie", "balvenue": "Balvenie", "bunnahabain": "Bunnahabhain",
    "glen allachie": "Glenallachie", "glenfarcals": "Glenfarclas", "glnemorangie": "Glenmorangie",
    "caol isla": "Caol Ila", "craigellaichie": "Craigellachie", "laphoraig": "Laphroaig",
    "lagavaulin": "Lagavulin", "mcallan": "Macallan", "arbeg": "Ardbeg",
    "erdradour": "Edradour", "old forrester": "Old Forester", "lindore s": "Lindores",
    "longrow": "Springbank", "hazelburn": "Springbank", "longtow red": "Springbank",
    "port charlotte": "Bruichladdich", "octomore": "Bruichladdich", "ledaig": "Tobermory",
    "ladaig": "Tobermory",
}
MATCHES = {**{name.lower(): name for name in DISTILLERIES}, **ALIASES}
DISTILLERY_PATTERN = re.compile(r"\b(?:" + "|".join(map(re.escape, sorted(MATCHES, key=len, reverse=True))) + r")\b")
EXPRESSIONS = json.loads((ROOT / "sources" / "expressions.json").read_text(encoding="utf-8"))
HISTORY = json.loads((ROOT / "sources" / "historical.json").read_text(encoding="utf-8"))
CATALOGUE = json.loads((ROOT / "sources" / "catalogue.json").read_text(encoding="utf-8"))
BACKFILL = {**CATALOGUE, **HISTORY}
WORDS.update({"mint":"Floral", "pecan":"Malt & nut", "pecans":"Malt & nut"})
# These specific expressions recur in the ledger. A distillery name alone is not a match.
REPEAT_EXPRESSIONS = {"Glenmorangie Nectar D'Or", "Glenlivet Master Dist. Reserve", "Yamazaki 12"}


def tasting_date(value: str) -> str:
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return date.fromisoformat(value).isoformat()
    a, b, year = map(int, value.split("/"))
    # The club changed its display convention between Dec 2024 and Jan 2025.
    month, day = (b, a) if a > 12 or (b <= 12 and year <= 2024) else (a, b)
    return date(year, month, day).isoformat()


def score(text: str) -> float | None:
    if text.strip().lower() in {"", "x", "dnr", "#div/0!", "#n/a"}:
        return None
    value = float(text)
    if not math.isfinite(value) or not 0 <= value <= 100:
        raise ValueError(f"Score outside 0-100: {text!r}")
    return value


def distillery(name: str) -> str | None:
    text = unicodedata.normalize("NFKD", name.lower())
    text = re.sub(r"[^a-z0-9]+", " ", "".join(c for c in text if not unicodedata.combining(c)))
    matches = {MATCHES[m.group()] for m in DISTILLERY_PATTERN.finditer(text)}
    return matches.pop() if len(matches) == 1 else None


def profile(notes: str, name: str) -> tuple[dict, str | None]:
    def extract(text: str) -> dict:
        # Ignore common explicit negations, e.g. "no peat" and "not overly smoky".
        text = re.sub(r"\b(?:no|not|without|absence of|free of)\s+(?:any |overly |much |very |a trace of )?(?:\w+)(?:\s+or\s+\w+)?", " ", text.lower())
        terms: dict[str, list[str]] = {}
        for word in re.findall(r"[a-z]+", text):
            family = WORDS.get(word)
            if family and word not in terms.setdefault(family, []) and len(terms[family]) < 3:
                terms[family].append(word)
        return terms

    tags = extract(notes)
    if tags:
        return tags, None
    if name in EXPRESSIONS:
        source = EXPRESSIONS[name]
        return extract(source["descriptors"]), source["url"]
    if name in BACKFILL:
        _, descriptors, url = BACKFILL[name]
        return extract(descriptors), url
    return {}, None


def build(text: str) -> dict:
    from scripts.entities import Entities, PRODUCT_FIELDS, public_entities
    from scripts.migrate import bottle as make_bottle

    entities, products = Entities(), []
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff"), newline=""), strict=True)
    header = [s.strip() for s in next(reader, [])]
    required = ("WHISKY", "DATE", "NOTES", "ORIGIN", "AVG", "STD DEV")
    if not all(header.count(k) == 1 for k in required):
        raise ValueError("Missing or repeated worksheet header; refusing to publish.")
    start = header.index("STD DEV") + 1
    if not header[start:] or not all(header[start:]) or len(set(header[start:])) != len(header[start:]):
        raise ValueError("Expected distinct member columns after STD DEV.")
    rows = []
    for row in reader:
        if not any(row):
            continue
        if len(row) != len(header):
            raise ValueError(f"Unexpected row width near CSV line {reader.line_num}")
        fields = dict(zip(header[:start], row[:start]))
        name, raw_date = fields["WHISKY"].strip(), fields["DATE"].strip()
        if not name or name.upper() == "PERSONAL AVERAGE":
            continue
        try:
            day = tasting_date(raw_date)
            votes = sum(score(s) is not None for s in row[start:])
            avg = score(fields["AVG"])
        except ValueError as exc:
            raise ValueError(f"Invalid tasting at CSV line {reader.line_num}: {exc}") from exc
        origin = fields["ORIGIN"].strip()
        tags, url = profile(fields["NOTES"], name)
        item = {"name": name, "date": day, "origin": {"Irish": "Ireland", "Amercian": "American"}.get(origin, origin),
                "distillery": distillery(name), "avg": avg, "votes": votes, "profile": tags}
        if url:
            item["source"] = url
            item["sourceKind"] = BACKFILL[name][0] if name not in EXPRESSIONS else "Producer"
        product = entities.bottle(make_bottle(name, raw=fields), reidentify=True)
        if not item["profile"] and product["name"] != name:
            tags, url = profile(fields["NOTES"], product["name"])
            item["profile"] = tags
            if url:
                item["source"] = url
                item["sourceKind"] = BACKFILL[product["name"]][0] if product["name"] not in EXPRESSIONS else "Producer"
        products.append(product)
        item.update({field: product[field] for field in PRODUCT_FIELDS if field in product})
        item.update(whiskyId=product["id"], sourceLabel=name, identityIssues=product["identityIssues"])
        item["_product"] = product
        rows.append(item)
    if not rows or not any(r["avg"] is not None for r in rows) or not any(r["votes"] for r in rows):
        raise ValueError("No usable ratings in export; refusing to publish.")
    donors = {r["sourceLabel"]: r for r in sorted(rows, key=lambda x: x["date"])
              if r["sourceLabel"] in REPEAT_EXPRESSIONS and r["profile"] and "source" not in r}
    for r in rows:
        if not r["profile"] and r["sourceLabel"] in donors:
            donor = donors[r["sourceLabel"]]
            r.update(profile=donor["profile"], sourceKind="Other club tasting", sourceDate=donor["date"])
    catalogs = entities.rows()
    names = {collection: {row["id"]: row["name"] for row in values} for collection, values in catalogs.items()}
    for row in rows:
        product = row.pop("_product")
        row["distillery"] = names["distilleries"].get(product.get("distilleryId"))
        row["distilleries"] = [names["distilleries"][value] for value in product["distilleryIds"]]
        row["brand"] = names["brands"].get(product["brandId"])
        row["bottler"] = names["organizations"].get(product["bottlerId"], product.get("bottler", ""))
        row["bottledFor"] = names["organizations"].get(product["bottledForId"])
    return {"schema": 1, "sheet": SHEET, "families": list(FAMILIES), "tastings": rows,
            "entities": public_entities(catalogs, products)}


def save(data: dict, output: Path, allow_shrink: bool = False) -> bool:
    payload = (json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if output.exists():
        prior = output.read_bytes()
        if prior == payload:
            return False
        previous = json.loads(prior)["tastings"]
        rows = data["tastings"]
        if not allow_shrink and (len(rows) < len(previous) * .9 or
                sum(r["votes"] for r in rows) < sum(r["votes"] for r in previous) * .9):
            raise ValueError("Over 10% of tastings or ratings disappeared. Review before --allow-shrink.")
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_suffix(".tmp")
    tmp.write_bytes(payload)
    os.replace(tmp, output)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path, help="Local worksheet export for offline validation")
    parser.add_argument("--archive", type=Path, help="Approved schema-2 snapshot (defaults to the migrated archive when present)")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--allow-shrink", action="store_true")
    args = parser.parse_args()
    if args.csv and args.archive:
        parser.error("Choose --csv or --archive, not both")
    canonical = args.archive or (ROOT / "sources" / "archive.json" if not args.csv and (ROOT / "sources" / "archive.json").exists() else None)
    if canonical:
        sys.path.insert(0, str(ROOT))
        from scripts.archive import read_models
        from scripts.publish import build_snapshot
        snapshot = json.loads(canonical.read_text(encoding="utf-8"))
        if args.output == OUTPUT:
            data = build_snapshot(snapshot, ROOT, args.allow_shrink)
        else:
            data = read_models(snapshot)[0]
            save(data, args.output, args.allow_shrink)
        print(f"Validated canonical archive: {len(data['tastings'])} tastings.")
        return
    if args.csv:
        text = args.csv.read_text(encoding="utf-8-sig")
    else:
        with urlopen(Request(EXPORT, headers={"User-Agent": "DramSocietyLedger/1.0"}), timeout=45) as response:
            text = response.read().decode("utf-8-sig")
    data = build(text)
    updated = save(data, args.output, args.allow_shrink)
    rows = data["tastings"]
    print(f"{'Updated' if updated else 'Unchanged'}: {len(rows)} tastings, "
          f"{sum(r['votes'] for r in rows)} ratings, {sum(bool(r['profile']) for r in rows)} flavour profiles.")


if __name__ == "__main__":
    main()
