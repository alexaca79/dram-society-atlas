"""Conservative product identity cleanup; never infer a secret distillery or a release."""

import copy
import hashlib
import json
import re
import unicodedata
from pathlib import Path

from scripts.catalogue import title_key

RULES = json.loads((Path(__file__).resolve().parents[1] / "sources" / "entities.json").read_text(encoding="utf-8"))
PRODUCT_FIELDS = (
    "name", "distilleryId", "distilleryIds", "brandId", "bottlerId", "bottledForId", "bottler", "bottlingType",
    "ageStatement", "ageYears", "abv", "country", "region", "category",
    "cask", "finish", "batch", "release", "caskNumber", "distilledYear", "bottledYear", "volumeMl",
)
TEXT_FIELDS = ("country", "region", "finish", "batch", "release", "caskNumber")
CATEGORIES = ("unknown", "single-malt", "blended-malt", "single-grain", "blended", "single-pot-still", "bourbon", "rye", "other")
BOTTLING_TYPES = ("unknown", "official", "independent", "private-label")


def uid(kind, value):
    return kind + "-" + hashlib.sha256(value.encode()).hexdigest()[:20]


def tidy(value):
    return " ".join(unicodedata.normalize("NFKC", value).translate(str.maketrans(
        {"\u2019": "'", "\u2018": "'", "\u201c": '"', "\u201d": '"', "\u00a0": " "})).split())


def contains(label, name):
    return f" {title_key(name)} " in f" {title_key(label)} "


def canonical_distillery_name(name):
    key = title_key(name)
    for canonical, rule in RULES.get("distilleries", {}).items():
        if key in {title_key(value) for value in (canonical, *rule.get("aliases", []))}:
            return canonical
    return name


def normalize_distillery_catalog(snapshot):
    """Consolidate explicitly reviewed aliases; preserve an existing canonical ID and every tasting reference."""
    groups = {}
    for row in snapshot.get("distilleries", []):
        canonical = canonical_distillery_name(row["name"])
        groups.setdefault(title_key(canonical), []).append(row)
    rows, redirects = [], {}
    for key, group in groups.items():
        canonical = canonical_distillery_name(group[0]["name"])
        configured = RULES.get("distilleries", {}).get(canonical, {})
        if len(group) > 1 and not configured.get("aliases"):
            rows.extend(group)
            continue
        survivor = next((row for row in group if row["name"] == canonical), group[0])
        survivor = next((row for row in group if row["name"] == canonical and row["id"] == uid("distillery", key)), survivor)
        aliases = {alias for row in group for alias in row.get("aliases", [])}
        aliases.update(configured.get("aliases", []))
        aliases.update(row["name"] for row in group if title_key(row["name"]) != key)
        aliases = sorted({alias for alias in aliases if title_key(alias) != key}, key=lambda alias: (alias.casefold(), alias))
        row = {**survivor, "name": canonical}
        if aliases or "aliases" in row:
            row["aliases"] = aliases
        if configured.get("source"):
            row["source"] = configured["source"]
        elif not row.get("source"):
            source = next((item["source"] for item in group if item.get("source")), None)
            if source:
                row["source"] = source
        rows.append(row)
        for old in group:
            if old["id"] != row["id"]:
                redirects[old["id"]] = row["id"]
    snapshot["distilleries"] = sorted(rows, key=lambda row: (row["name"].casefold(), row["id"]))
    if redirects:
        for meeting in snapshot.get("meetings", []):
            for sample in meeting.get("samples", []):
                bottle = sample["bottle"]
                if bottle.get("distilleryId") in redirects:
                    bottle["distilleryId"] = redirects[bottle["distilleryId"]]
                if "distilleryIds" in bottle:
                    original = bottle["distilleryIds"]
                    bottle["distilleryIds"] = list(dict.fromkeys(redirects.get(value, value) for value in original))
                    if len(original) > 1 and len(bottle["distilleryIds"]) == 1 and not bottle.get("distilleryId"):
                        bottle["distilleryId"] = bottle["distilleryIds"][0]
    return redirects


class Entities:
    def __init__(self, catalogs=None):
        from scripts.refresh import ALIASES, DISTILLERIES

        if catalogs and "distilleries" in catalogs:
            catalogs = {**catalogs, "distilleries": copy.deepcopy(catalogs["distilleries"])}
            normalize_distillery_catalog(catalogs)
        self.catalogs = {name: {} for name in ("distilleries", "brands", "organizations")}
        self.corrections = dict(RULES["spellings"])
        for name in DISTILLERIES:
            canonical = RULES["distilleryNames"].get(name, name)
            self.corrections[name] = canonical
            self.add("distilleries", canonical)
        for alias, name in ALIASES.items():
            if alias in ("longrow", "hazelburn", "port charlotte", "octomore", "ledaig", "ladaig", "longtow red"):
                continue
            canonical = RULES["distilleryNames"].get(name, name)
            self.corrections[alias] = canonical
            self.add("distilleries", canonical, aliases=[alias])
        for collection in ("organizations", "brands"):
            for name, metadata in RULES[collection].items():
                self.add(collection, name, **{k: v for k, v in metadata.items() if k in ("aliases", "source")})
                self.corrections[name] = name
                for alias in metadata.get("aliases", []):
                    self.corrections[alias] = name
        for metadata in RULES["brands"].values():
            if metadata.get("distillery"):
                self.add("distilleries", metadata["distillery"])
        for name, metadata in RULES.get("distilleries", {}).items():
            self.add("distilleries", name, **{key: value for key, value in metadata.items() if key in ("aliases", "source")})
        for name, metadata in RULES["brands"].items():
            if metadata.get("owner"):
                self.add("brands", name, ownerId=self.add("organizations", metadata["owner"]))
        # Existing IDs win. Normalization is only performed during explicit cleanup/import.
        for collection, rows in (catalogs or {}).items():
            if collection not in self.catalogs:
                continue
            for row in rows:
                name = self.clean_name(row["name"])
                previous = self.catalogs[collection].get(title_key(name), {})
                aliases = set(previous.get("aliases", [])) | set(row.get("aliases", []))
                if collection == "distilleries":
                    aliases = {alias for alias in aliases if not any(title_key(self.clean_name(alias)) == title_key(brand) for brand in RULES["brands"])}
                aliases.discard(name)
                self.catalogs[collection][title_key(name)] = {**previous, **row, "name": name, "aliases": sorted(aliases)}

    def add(self, collection, name, **metadata):
        name = tidy(name)
        item = self.catalogs[collection].setdefault(title_key(name), {
            "id": uid({"distilleries": "distillery", "brands": "brand", "organizations": "organization"}[collection], title_key(name)),
            "name": name, "aliases": [],
        })
        item["aliases"] = sorted(set(item["aliases"]) | set(metadata.pop("aliases", [])))
        item.update(metadata)
        return item["id"]

    def clean_name(self, name):
        result = tidy(name)
        # A single substitution prevents cascades such as Cadenhead -> Cadenhead's's.
        choices = sorted(self.corrections, key=len, reverse=True)
        mapping = {value.casefold(): self.corrections[value] for value in choices}
        pattern = r"(?<!\w)(?:" + "|".join(re.escape(value) for value in choices) + r")(?!\w)"
        result = re.sub(pattern, lambda match: mapping[match[0].casefold()], result, flags=re.I)
        return result

    def rows(self):
        return {name: sorted(rows.values(), key=lambda row: row["name"].casefold()) for name, rows in self.catalogs.items()}

    def bottle(self, original, *, reidentify=False):
        bottle = copy.deepcopy(original)
        raw = original["name"]
        name = self.clean_name(raw)
        bottle.update(name=name, aliases=sorted(set(original.get("aliases", [])) | ({raw} if raw != name else set())))
        evidence = bottle.setdefault("evidence", {})
        issues = list(bottle.get("identityIssues", []))
        if name != raw:
            evidence["name"] = {"kind": "reviewed-alias", "value": raw}
        for field in TEXT_FIELDS:
            bottle.setdefault(field, "")
        for field in ("brandId", "bottlerId", "bottledForId", "distilledYear", "bottledYear", "volumeMl"):
            bottle.setdefault(field, None)
        bottle.setdefault("bottlingType", "unknown")
        bottle.setdefault("category", "unknown")

        def infer(field, value, source=None):
            if bottle.get(field) in (None, "", "unknown", []):
                bottle[field] = value
                evidence[field] = {"kind": "source-label" if not source else "verified-relationship",
                                   "value": raw, **({"source": source} if source else {})}

        distillers = {row["id"] for row in self.catalogs["distilleries"].values()
                      if any(contains(name, alias) for alias in [row["name"], *row["aliases"]])}
        brands = [(brand, rule) for brand, rule in RULES["brands"].items() if contains(name, brand)]
        # Prefer the most specific brand label, not its enclosing producer name.
        brands.sort(key=lambda item: len(item[0]), reverse=True)
        brand, brand_rule = brands[0] if brands else (None, {})
        if brand:
            infer("brandId", self.add("brands", brand), brand_rule.get("source"))
        if brand_rule.get("distillery"):
            distillers.add(self.add("distilleries", brand_rule["distillery"]))
        if not bottle.get("distilleryId") and len(distillers) == 1:
            infer("distilleryId", next(iter(distillers)), brand_rule.get("source"))
        supplied = bottle.get("distilleryIds", [])
        bottle["distilleryIds"] = sorted(set(supplied) | ({bottle["distilleryId"]} if bottle.get("distilleryId") else set()) | distillers)
        if len(bottle["distilleryIds"]) > 1:
            bottle["distilleryId"] = None
            issues.append("Multiple distilleries named: confirm a blend versus a misleading label.")
        bottlers = {org for org, rule in RULES["organizations"].items() if rule["independent"]
                    and (contains(name, org) or contains(self.clean_name(bottle.get("bottler", "")), org))}
        if brand_rule.get("bottler"):
            bottlers.add(brand_rule["bottler"])
        if len(bottlers) == 1:
            bottler = next(iter(bottlers))
            infer("bottlerId", self.add("organizations", bottler), brand_rule.get("source") or RULES["organizations"][bottler].get("source"))
            bottle["bottler"] = bottler
            infer("bottlingType", "independent")
            if not brand:
                infer("brandId", self.add("brands", bottler))
        elif len(bottlers) > 1:
            issues.append("Multiple bottlers named: verify the bottling company.")
        elif bottle.get("bottler") and not bottle.get("bottlerId"):
            issues.append("Unresolved bottler label.")
        if not bottle.get("brandId") and bottle.get("distilleryId"):
            distillery = next(row for row in self.catalogs["distilleries"].values() if row["id"] == bottle["distilleryId"])
            infer("brandId", self.add("brands", distillery["name"]))

        age = re.search(r"\b(\d{1,2})\s*(?:yr|years?|y\.o\.)(?:\b|$)", name, re.I)
        if age and bottle.get("ageStatement") == "unknown" and int(age[1]) > 0:
            infer("ageStatement", "years")
            infer("ageYears", int(age[1]))
        batch = re.search(r"\bbatch\s*(?:no\.?\s*|#\s*)?([A-Za-z0-9]+(?:[.-]\d+)*)\b", name, re.I)
        if batch:
            infer("batch", batch[1])
        cask = re.search(r"\bcask\s*(?:no\.?|number|#)\s*([A-Za-z0-9/-]+)", name, re.I)
        if cask:
            infer("caskNumber", cask[1])
        woods = r"(?:oloroso|px|pedro ximenez|bourbon|sherry|port|madeira|bordeaux|red wine|white port|rum|mizunara)"
        casks = re.findall(rf"\b{woods}(?:\s+(?:sherry|wine))?\s+(?:casks?|hogsheads?|barriques?|butts?|barrels?|pipes?)\b", name, re.I)
        if casks:
            infer("cask", "; ".join(casks))
        finish = re.search(rf"\b({woods}(?:\s+cask)?\s+finish)\b", name, re.I)
        if finish:
            infer("finish", finish[1])
        for label, field in (("vintage|distilled", "distilledYear"), ("bottled", "bottledYear")):
            year = re.search(rf"\b(?:{label})\s+((?:18|19|20)\d{{2}})\b", name, re.I)
            if year:
                infer(field, int(year[1]))
        for phrase, category in (("single malt", "single-malt"), ("blended malt", "blended-malt"),
                                 ("single grain", "single-grain"), ("bourbon", "bourbon"), ("straight rye", "rye")):
            # "Bourbon cask" describes maturation, not bourbon whisky.
            if contains(name, phrase) and not (phrase == "bourbon" and re.search(r"\b(?:cask|hogshead|barrel)\b", name, re.I)):
                infer("category", category)
        origin = tidy(bottle.get("origin", ""))
        countries = {"irish": "Ireland", "ireland": "Ireland", "american": "United States", "amercian": "United States",
                     "canadian": "Canada", "canada": "Canada", "japanese": "Japan", "japan": "Japan",
                     "scotland": "Scotland", "scotch": "Scotland", "sweden": "Sweden", "india": "India",
                     "taiwan": "Taiwan", "australia": "Australia", "new zealand": "New Zealand", "france": "France"}
        regions = {"islay": "Islay", "speyside": "Speyside", "highland": "Highland", "highlands": "Highland",
                   "lowland": "Lowland", "lowlands": "Lowland", "campbeltown": "Campbeltown"}
        if origin.casefold() in countries:
            infer("country", countries[origin.casefold()])
        elif origin.casefold() in regions:
            infer("country", "Scotland")
            infer("region", regions[origin.casefold()])
        if bottle.get("distilleryId"):
            distillery_name = next(row["name"] for row in self.catalogs["distilleries"].values() if row["id"] == bottle["distilleryId"])
            rule = RULES.get("distilleries", {}).get(distillery_name, {})
            if rule.get("country"):
                infer("country", rule["country"], rule.get("source"))
        for label, message in RULES["reviewLabels"].items():
            if title_key(raw) == title_key(label):
                issues.append(message)
        if not bottle["distilleryIds"]:
            issues.append("Distillery unknown or undisclosed; brand/bottler is not a substitute.")
        bottle["identityIssues"] = sorted(set(issues))
        if reidentify:
            identity = {field: bottle.get(field) for field in PRODUCT_FIELDS}
            identity["name"] = title_key(name)
            bottle["id"] = uid("whisky", json.dumps(identity, sort_keys=True, ensure_ascii=False))
        return bottle


def enrich_snapshot(snapshot):
    result = copy.deepcopy(snapshot)
    normalize_distillery_catalog(result)
    entities = Entities({field: result.get(field, []) for field in ("distilleries", "brands", "organizations")})
    for meeting in result["meetings"]:
        for sample in meeting["samples"]:
            sample.setdefault("sourceLabel", sample["bottle"]["name"])
            sample["bottle"] = entities.bottle(sample["bottle"], reidentify=True)
    result.update(entities.rows())
    return result


def entity_report(snapshot):
    catalogs = {field: {row["id"]: row["name"] for row in snapshot.get(field, [])}
                for field in ("distilleries", "brands", "organizations")}
    return [{
        "sampleId": sample["id"], "date": meeting["date"], "whiskyId": bottle["id"],
        "originalName": sample.get("sourceLabel", bottle["name"]), "name": bottle["name"],
        "distilleries": [catalogs["distilleries"][value] for value in bottle.get("distilleryIds", [])],
        "brand": catalogs["brands"].get(bottle.get("brandId")),
        "bottler": catalogs["organizations"].get(bottle.get("bottlerId"), bottle.get("bottler", "")),
        "bottledFor": catalogs["organizations"].get(bottle.get("bottledForId")),
        **{field: bottle.get(field) for field in PRODUCT_FIELDS if field not in ("name", "distilleryId", "distilleryIds", "brandId", "bottlerId", "bottledForId", "bottler")},
        "sources": sorted({evidence["source"] for evidence in bottle.get("evidence", {}).values() if evidence.get("source")}),
        "issues": bottle.get("identityIssues", []),
    } for meeting in snapshot["meetings"] for sample in meeting["samples"] for bottle in [sample["bottle"]]]


def public_evidence(evidence):
    return {field: {key: copy.deepcopy(item[key]) for key in ("value", "kind", "source") if key in item}
            for field, item in evidence.items()}


def public_entities(catalogs, bottles):
    result = {}
    for collection in ("distilleries", "brands", "organizations"):
        result[collection] = [{key: copy.deepcopy(row[key]) for key in ("id", "name", "aliases", "source", "ownerId") if key in row}
                              for row in catalogs.get(collection, [])]
    products = {}
    for bottle in bottles:
        product = {key: copy.deepcopy(bottle[key]) for key in ("id", *PRODUCT_FIELDS, "aliases", "evidence", "identityIssues") if key in bottle}
        if "evidence" in product:
            product["evidence"] = public_evidence(product["evidence"])
        previous = products.get(bottle["id"])
        if previous:
            if any(previous.get(field) != product.get(field) for field in PRODUCT_FIELDS):
                raise ValueError(f"Conflicting metadata for whisky entity {bottle['id']}; use a distinct release ID")
            product["aliases"] = sorted(set(previous.get("aliases", [])) | set(product.get("aliases", [])))
        products[bottle["id"]] = product
    result["whiskies"] = sorted(products.values(), key=lambda row: row["id"])
    return result
