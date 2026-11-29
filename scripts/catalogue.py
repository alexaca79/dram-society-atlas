"""Incrementally cache unambiguous product-feed matches; store tags, never product prose."""

import argparse
import html
import json
import re
import time
import unicodedata
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen
from urllib.robotparser import RobotFileParser

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "sources" / "catalogue.json"
STORES = ("https://craftcellars.ca", "https://www.abbeywhisky.com")
AGENT = "DramLedgerResearch"


def title_key(title: str) -> str:
    text = unicodedata.normalize("NFKC", title).casefold().replace("’", "'")
    # Keep every number, age, batch, cask and distinguishing word.
    return " ".join(re.findall(r"[^\W_]+", text))


def sensory_terms(body: str, vocabulary: dict[str, str]) -> list[str]:
    plain = html.unescape(re.sub(r"<[^>]*>", " ", body))
    markers = r"(?:nose|palate|taste|finish)"
    terms = set()
    # A cask description or product title alone isn't tasting evidence.
    for m in re.finditer(rf"\b{markers}\s*:\s*([^.!?]{{5,350}})", plain, re.I):
        phrase = re.split(r"\b(?:aged|matured|distilled|bottled|pairing|pair with)\b", m[1], maxsplit=1, flags=re.I)[0]
        if re.search(r"\b(?:not|no|without|unlike|less)\b", phrase, flags=re.I):
            continue
        terms.update(w for w in re.findall(r"[a-z]+", phrase.lower()) if w in vocabulary)
    return sorted(terms)


def collect(names, products, vocabulary):
    desired = {}
    for name in set(names):
        k = title_key(name)
        if len(k.split()) >= 2:
            desired.setdefault(k, []).append(name)
    matches = {}
    for title, url, body in products:
        key = title_key(title)
        if key not in desired or len(desired[key]) != 1:
            continue
        matches.setdefault(key, {})[url] = sensory_terms(body, vocabulary)
    added = {}
    for key, candidates in matches.items():
        if len(candidates) != 1:
            continue
        url, terms = next(iter(candidates.items()))
        if len(terms) >= 2:
            added[desired[key][0]] = ["Catalogue match", " ".join(terms), url]
    return added


def fetch(url):
    with urlopen(Request(url, headers={"User-Agent": AGENT + "/1.0 (public whisky notes)"}), timeout=15) as response:
        return response.read().decode("utf-8")


def products(pages):
    for base in STORES:
        robots = RobotFileParser()
        robots.parse(fetch(base + "/robots.txt").splitlines())
        delay = max(1, robots.crawl_delay(AGENT) or robots.crawl_delay("*") or 0)
        previous = None
        for number in range(1, pages + 1):
            url = f"{base}/products.json?limit=250&page={number}"
            if not robots.can_fetch(AGENT, url):
                raise ValueError(f"{base} disallows this product feed.")
            batch = json.loads(fetch(url))["products"]
            if not batch or batch[0]["id"] == previous:
                break
            previous = batch[0]["id"]
            for item in batch:
                yield item["title"], base + "/products/" + quote(item["handle"], safe="-"), item["body_html"] or ""
            if len(batch) < 250:
                break
            if number < pages:
                time.sleep(delay)


def main():
    from refresh import OUTPUT, WORDS

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pages", type=int, default=2, choices=range(1, 41), metavar="1..40")
    args = parser.parse_args()
    ledger = json.loads(OUTPUT.read_text(encoding="utf-8"))
    cached = json.loads(CACHE.read_text(encoding="utf-8"))
    missing = {r["name"] for r in ledger["tastings"] if not r["profile"] and r["name"] not in cached}
    additions = collect(missing, products(args.pages), WORDS) if missing else {}
    if additions:
        updated = {**cached, **additions}
        temporary = CACHE.with_suffix(".tmp")
        temporary.write_bytes((json.dumps(updated, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode())
        temporary.replace(CACHE)
    print(f"Checked {len(missing)} unprofiled bottle labels; {len(additions)} new exact catalogue matches.")


if __name__ == "__main__":
    main()
