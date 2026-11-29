# The Dram Ledger

[Open Whisky Analytics](https://alexaca79.github.io/dram-society-atlas/#analytics) · [My favourites](https://alexaca79.github.io/dram-society-atlas/#members) · [Refresh runs](https://github.com/alexaca79/dram-society-atlas/actions/workflows/ledger.yml)

Dram Society Canada’s tasting archive, served as static HTML, CSS, ES modules, one crest and one JSON file. No database, paid API, analytics trackers, JS packages, charting library or external fonts.

[![Sample of the whisky analytics dashboard](docs/analytics.png)](https://alexaca79.github.io/dram-society-atlas/#analytics)

## Explore

- **Overview:** opens on the latest dated flight. Each pour gets a score, vote count and a flavour wheel (or an explicit missing-note state). Select any recorded meeting to replay the flight; its mean gives equal weight to its scored pours, regardless of turnout.
- **Whisky analytics:** filter by whisky, distillery, flavour, origin/style, year, score range/band or minimum vote count. See score dials, annual trends, histogram, distillery/flavour rankings and a favourite-flavour wheel. Select a chart bar to filter, or pick a reference whisky for similar pours.
- **Chart workbench:** at the bottom of Whisky Analytics, build scatter plots, bars, date/year lines and histograms. Choose axes from recorded scores, votes, dates, whisky, distillery, origin/style, flavour families, descriptors and evidence type. Start with whisky-focused presets or isolate one bottle's repeat tastings. Use the analytics selection or the entire archive, set group summaries/minimums and bar limits, and activate marks to inspect their underlying tastings. Bars and lines can summarise each group by mean, median, 25th/75th percentile, minimum, maximum, standard deviation or sum, and overlay variation as a 25–75% box with mean ± 1 SD, SD whiskers, percentile whiskers, a min–max box plot or the full range. Sort bars by value, standard deviation (most variable or most consistent), 25–75% spread, tasting count or axis order; zoom the value axis to the data (bars become dots so differences aren't exaggerated); and download the chart values with every group's spread statistics as CSV. Variation is the spread between tastings in a group (sample SD, Excel-style interpolated percentiles); the archive stores one club average per tasting, so it is not the spread of individual ballots, and single-tasting groups have no spread. Scatter plots require numeric axes; histograms count tastings; lines use numeric/date X axes. Missing numeric values are excluded, real zeros retained, and overlapping flavour/descriptor groups are not additive. Age, ABV and price are not recorded and are not inferred.
- **Whisky archive:** browse all dated pours, even those without a club average. Tasting cards show votes, scores, descriptors and provenance.
- **My favourites:** load the public worksheet and choose a member. The same explorer uses that member’s scores and compares their mean with the club’s mean for the same filtered records. “What to try next” excludes bottle names already scored by the selected member. Matching uses flavour families, not a prediction of enjoyment.

## Source and methodology

The analytics and member explorers also support exact tasting descriptors, meeting dates, source types, top ten and highest/lowest quarters with ties. Members can sort or filter on their difference from the club and download only their filtered ratings as a local CSV. The club average includes the selected member's vote. The historical coverage table counts *all* dated pours, even unscored ones, with drill-downs by year and source.

### Historical flavour cache

The importer reprocesses **the entire archive** on each refresh. This tasting’s notes take precedence. [Reviewed historical matches](sources/historical.json) retain the expression, source category, short sensory keywords and original URL; [original producer matches](sources/expressions.json) remain supported. Three reviewed repeat expressions can use another tasting’s notes when otherwise missing, with the donor date shown. Distillery peers are only suggestions, never substitutes for bottle-specific evidence.

The initial backfill checked public Craft Cellars and Abbey Whisky product feeds plus individual supplier, producer and review pages. Similar titles, unspecified batches and descriptions of maturation alone were not accepted as tasting profiles. The weekly/manual workflow checks up to two pages of each public JSON feed against unresolved names in the previous snapshot, then refreshes the worksheet. [The catalogue connector](scripts/catalogue.py) requires a unique normalized title within the checked records, preserves numbers, and only extracts explicit sensory text. New automatic results are labelled `Catalogue match` and saved in [a tiny incremental cache](sources/catalogue.json). Feeds are optional: an outage is flagged without discarding previous matches or blocking ratings updates. No catalogue requests run in a visitor’s browser.

To run a wider discovery pass locally: `python scripts/catalogue.py --pages 40` followed by `python scripts/refresh.py`. Review the JSON diff before publishing. To resolve an ambiguous bottle, add a reviewed historical entry or add actual tasting notes to the sheet. No raw supplier descriptions are republished.

The [club worksheet](https://docs.google.com/spreadsheets/d/1NylWfaHPKyWlShZL-EkZbwJhJSW2wBkuvBN2q2wr0Ok/edit?gid=0) is the source of truth. A tasting is one dated, named whisky row; repeat pours are separate observations. The published club score is the unadjusted `AVG` column. The dial averages those scores **per tasting**, not weighted by attendance. Real zeros count; empty ballots, `DNR`, `x` and worksheet division errors do not. Blank scheduled rows and the summary footer are excluded. The sheet switched from day-first to month-first dates in 2025.

Flavour families come from keyword matches on notes, with short, attributed [producer descriptors](sources/expressions.json) as fallbacks for exact expressions. This is a simple vocabulary, not a sensory assessment: complex or negated prose can be misclassified. Untagged pours are excluded from flavour percentages. A whisky may have multiple families. The favourites wheel uses the top quarter **including ties**. Rankings show sample sizes and a configurable minimum; they describe associations, not causes. Similarity is the number of shared families divided by the number in either profile (Jaccard index). Candidates are ranked by their best similarity to a reference, then by shared family count, club score and vote count.

Distillery matching uses explicit names and reviewed aliases, not origin or bottler alone. Unconfirmed names and ambiguous matches stay unassigned. Sources for range aliases: [Springbank / Longrow / Hazelburn](https://www.springbank.scot/whisky/), [Bruichladdich / Port Charlotte / Octomore](https://www.bruichladdich.com/), [Tobermory / Ledaig](https://tobermorydistillery.com/). Origin/style follows the club’s labels, not a standardized geography.

The public JSON has **no member column names, individual ballots, presenter names or raw notes**. Opening the member tab alone does not download them. “Load member list” fetches the public CSV directly from Google into that tab’s memory; a local CSV picker is available if Google or the browser blocks the request. This is not access control: the underlying sheet is public. The [Facebook group](https://www.facebook.com/groups/dramsocietytoronto) is linked; no login-gated posts were copied. The club supplied the crest.

## Refresh and publish

[The workflow](.github/workflows/ledger.yml) runs on pushes to `main`, every **Monday at 10:17 UTC**, or manually via **Actions → Refresh and publish the ledger → Run workflow**, selecting `main`. It runs both test suites, fetches the worksheet and commits only changed aggregates. Pushes and manual runs always publish; scheduled runs compare the result with the live snapshot and skip deployment if identical. A failed fetch, schema change or suspicious loss of records stops the workflow and leaves the previous Pages deployment intact. Google Sheet edits may take up to a week to appear; use a manual run for an earlier refresh.

Each publish creates or updates **`gh-pages`**, a generated-output branch containing only the website (including versioned asset URLs), then deploys that same website through GitHub Actions. Make source changes on `main`, not `gh-pages`; the workflow replaces generated output while preserving the branch's release history. Updates to `gh-pages` do not trigger this workflow. To deploy on request, ask the assistant to run the workflow on `main`, or use the manual Actions button above. A manual run refreshes ratings as well as redeploying the website.

For another repository, set **Settings → Pages → Build and deployment → Source: GitHub Actions** (not “Deploy from a branch”), and permit the refresh job to write the snapshot to `main` and generated releases to `gh-pages`. No Google token is needed as long as the worksheet remains publicly exportable. Inactive public repositories can have their schedule [disabled by GitHub after 60 days](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/disabling-and-enabling-a-workflow).

## Run locally

From the repository root with Python 3.12 and a current Node.js:

```sh
python -m unittest discover -s tests
node --test tests/*.test.mjs
python scripts/refresh.py
python -m http.server 8000 --directory site
```

Open `http://localhost:8000/#analytics`. To work offline, skip the refresh and use the committed snapshot. To test an export without overwriting it, use `python scripts/refresh.py --csv ratings.csv --output preview.json`. IDs are matched by name, date and duplicate occurrence, not by spreadsheet row number. Raw exports are git-ignored; never add them to the published site.
