# The Dram Ledger

[Open Whisky Analytics](https://alexaca79.github.io/dram-society-atlas/#analytics) · [My favourites](https://alexaca79.github.io/dram-society-atlas/#members) · [Refresh runs](https://github.com/alexaca79/dram-society-atlas/actions/workflows/ledger.yml)

Dram Society Canada’s tasting archive, served as static HTML, CSS, ES modules, one crest and one JSON file. No database, paid API, analytics trackers, JS packages, charting library or external fonts.

[![Sample of the whisky analytics dashboard](docs/analytics.png)](https://alexaca79.github.io/dram-society-atlas/#analytics)

## Explore

- **Overview:** latest flight, club totals, flavour wheel and top-rated tastings.
- **Whisky analytics:** filter by whisky, distillery, flavour, origin/style, year, score range/band or minimum vote count. See score dials, annual trends, histogram, distillery/flavour rankings and a favourite-flavour wheel. Select a chart bar to filter, or pick a reference whisky for similar pours.
- **Whisky archive:** browse all dated pours, even those without a club average. Tasting cards show votes, scores, descriptors and provenance.
- **My favourites:** load the public worksheet and choose a member. The same explorer uses that member’s scores and compares their mean with the club’s mean for the same filtered records. “What to try next” excludes bottle names already scored by the selected member. Matching uses flavour families, not a prediction of enjoyment.

## Source and methodology

The [club worksheet](https://docs.google.com/spreadsheets/d/1NylWfaHPKyWlShZL-EkZbwJhJSW2wBkuvBN2q2wr0Ok/edit?gid=0) is the source of truth. A tasting is one dated, named whisky row; repeat pours are separate observations. The published club score is the unadjusted `AVG` column. The dial averages those scores **per tasting**, not weighted by attendance. Real zeros count; empty ballots, `DNR`, `x` and worksheet division errors do not. Blank scheduled rows and the summary footer are excluded. The sheet switched from day-first to month-first dates in 2025.

Flavour families come from keyword matches on notes, with short, attributed [producer descriptors](sources/expressions.json) as fallbacks for exact expressions. This is a simple vocabulary, not a sensory assessment: complex or negated prose can be misclassified. Untagged pours are excluded from flavour percentages. A whisky may have multiple families. The favourites wheel uses the top quarter **including ties**. Rankings show sample sizes and a configurable minimum; they describe associations, not causes. Similarity is the number of shared families divided by the number in either profile (Jaccard index). Candidates are ranked by their best similarity to a reference, then by shared family count, club score and vote count.

Distillery matching uses explicit names and reviewed aliases, not origin or bottler alone. Unconfirmed names and ambiguous matches stay unassigned. Sources for range aliases: [Springbank / Longrow / Hazelburn](https://www.springbank.scot/whisky/), [Bruichladdich / Port Charlotte / Octomore](https://www.bruichladdich.com/), [Tobermory / Ledaig](https://tobermorydistillery.com/). Origin/style follows the club’s labels, not a standardized geography.

The public JSON has **no member column names, individual ballots, presenter names or raw notes**. Opening the member tab alone does not download them. “Load member list” fetches the public CSV directly from Google into that tab’s memory; a local CSV picker is available if Google or the browser blocks the request. This is not access control: the underlying sheet is public. The [Facebook group](https://www.facebook.com/groups/dramsocietytoronto) is linked; no login-gated posts were copied. The club supplied the crest.

## Refresh and publish

[The workflow](.github/workflows/ledger.yml) runs on pushes to `main`, every **Monday at 10:17 UTC**, or manually via **Actions → Refresh and publish the ledger → Run workflow**. It runs both test suites, fetches the worksheet and commits only changed aggregates. On scheduled/manual runs it compares the result with the live snapshot and skips deployment if identical. Code pushes always publish. A failed fetch, schema change or suspicious loss of records stops the workflow and leaves the previous Pages deployment intact. Google Sheet edits may take up to a week to appear; use a manual run for an earlier refresh.

For another repository, set **Settings → Pages → Build and deployment → Source: GitHub Actions**, and permit the refresh job to write the snapshot to `main`. No Google token is needed as long as the worksheet remains publicly exportable. Inactive public repositories can have their schedule [disabled by GitHub after 60 days](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/disabling-and-enabling-a-workflow).

## Run locally

From the repository root with Python 3.12 and a current Node.js:

```sh
python -m unittest discover -s tests
node --test tests/analytics.test.mjs
python scripts/refresh.py
python -m http.server 8000 --directory site
```

Open `http://localhost:8000/#analytics`. To work offline, skip the refresh and use the committed snapshot. To test an export without overwriting it, use `python scripts/refresh.py --csv ratings.csv --output preview.json`. IDs are matched by name, date and duplicate occurrence, not by spreadsheet row number. Raw exports are git-ignored; never add them to the published site.
