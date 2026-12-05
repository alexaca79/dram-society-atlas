# Meeting portal: setup, migration and recovery

The mobile editor is served by a Cloudflare Worker, not by GitHub Pages. Its
authenticated API saves drafts to D1. The public site remains a static Pages
release. Published member names and scores are intentionally public and fetched
only when a visitor requests their favourites.

**Do not retire Google Forms or Sheets merely because this code is installed.**
The approved historical import has been published and acknowledged; this
deployment uses `LEDGER_DATA_SOURCE=worker`. Pages no longer reads live Sheets.
Steve's automatic dispatch and live research still need their private provider
credentials and end-to-end verification before retiring the old entry points.
New Form responses are not automatically incorporated into the frozen archive.
For a fresh installation, the source defaults to `legacy` until reviewed cutover.
No production database ID or credentials are included in the repository.

## Free-only operation

Use Cloudflare **Workers Free**, one free D1 database, the included `workers.dev`
hostname and standard GitHub-hosted runners in this public repository. No paid
APIs, custom domain purchase, paid runners, KV, R2 or paid queue service is needed.
Never enable an automatic paid upgrade.

Current published limits include 100,000 dynamic Worker requests/day, 10 ms CPU
per invocation, 5 million D1 rows read/day, 100,000 rows written/day and 500 MB per
database. Free quotas are account-wide. Static Worker asset requests are free;
public ledger/favourites traffic goes to Pages, not D1. Free-plan exhaustion
returns errors, not unlimited free availability. Check current provider terms
and account usage before launch; do not interpret this design as a guarantee of
future pricing.

The small catalogue is loaded once for local autocomplete; edits are debounced
and each meeting is saved transactionally as JSON. Catalog identities, sessions,
revision checks, publication jobs and import state use indexed SQL tables.
Keeping a meeting's samples/ballots together avoids dozens of queries for every
phone save. Server validation enforces member/sample uniqueness and score ranges.

## Provision the backend

From the repository root, with Python and Node 24:

```powershell
Set-Location portal
npm.cmd ci
npx.cmd wrangler login
npx.cmd wrangler d1 create dram-ledger
```

Confirm the correct account and that it is on the Free plan. Set the returned
database ID as `PORTAL_D1_DATABASE_ID` in the environment, then from the root:

```powershell
python scripts\configure_worker.py
Set-Location portal
npx.cmd wrangler d1 migrations apply dram-ledger --remote
npm.cmd run deploy
```

The all-zero ID in the checked-in configuration is deliberately non-production.
CI injects the real ID before deployment. Record the Worker HTTPS origin; do not
put a password or token in its URL.
The editor remains gated until the reviewed archive has been imported, so early
drafts cannot accidentally prevent the empty-database migration.

### Secrets

Use the Worker dashboard or `npx.cmd wrangler secret put NAME`. Never put values
in commits, Pages assets, Actions inputs or chat.

| Worker secret | Purpose |
| --- | --- |
| `PASSWORD_PEPPER`, `PASSWORD_VERIFIER` | Server-side shared-password verification |
| `PIPELINE_TOKEN` | Strong random automation credential for snapshot export/status |
| `IMPORT_TOKEN` | Different strong random credential for one-time historical import |
| `GITHUB_TOKEN` | Repository-scoped fine-grained GitHub token with Actions write permission for workflow dispatch |

Use at least 32 random characters for each automation token. Tokens are not the
shared portal password. Keep each one in two places: the Worker secret above and the
matching GitHub Actions secret (`PORTAL_PIPELINE_TOKEN`, `PORTAL_IMPORT_TOKEN`). The portal
workflow copies the GitHub secrets to the Worker with `wrangler secret bulk` on every deploy,
so to rotate a token, set a new value in the GitHub secret and run **Validate and deploy the
meeting portal**. Until that run finishes, the ledger workflow and the Worker hold different
tokens. Configure the requested password privately:

```powershell
python scripts\portal_password.py
```

This prompts without echo, generates a random server-side pepper, uploads an HMAC
verifier and never writes the password. Changing the verifier invalidates
existing sessions. If one secret update fails, rerun the command; login remains
unavailable until both match. Sessions expire, logout revokes the current token,
and repeated failed login attempts are throttled.

Configure repository **Actions variables** by hand:

- `CLOUDFLARE_ACCOUNT_ID`: chosen free account ID.
- `PORTAL_D1_DATABASE_ID`: real database UUID.
- `PORTAL_URL`: Worker HTTPS origin, with no path/query.
- `PORTAL_ENABLED=true`: enable deployment after configuration is complete.
- `LEDGER_DATA_SOURCE`: leave `legacy` until the reviewed import is ready, then
  set `worker`. `canonical` is an explicit offline/restore mode reading the
  committed approved snapshot, not a silent network-error fallback.

Configure repository **Actions secrets**:

- `CLOUDFLARE_API_TOKEN`: scoped to the selected account, with Workers Scripts Edit, D1 Edit
  and Account Settings Read, as deployment requires.
- `PORTAL_PIPELINE_TOKEN`: exactly the Worker `PIPELINE_TOKEN`.
- `PORTAL_IMPORT_TOKEN` (optional): exactly the Worker `IMPORT_TOKEN`, used only to push it to
  the Worker. Leave it unset once the history has been imported; the Worker keeps its value.

The portal workflow validates on relevant source changes. When `PORTAL_ENABLED=true` it also
applies the migrations, deploys the Worker, copies the tokens and checks that the deployed
portal answers, so every merge to `main` that touches `portal/` goes live without a manual
step. The existing ledger workflow retains Pages deployment and
the generated `gh-pages` branch. The configured portal link is inserted into
the deployment artifact, not hardcoded to an unprovisioned account.

## Reconcile every historical record

Working exports are git-ignored. The owner-approved frozen source exports are
intentionally tracked in [the historical archive](history-archive.md), with raw
bytes, review decisions and checksums preserved. Do not replace that baseline
with new, unreviewed exports.
[reconciliation.json](../sources/reconciliation.json) pins their SHA-256 hashes
and records reviewed meeting/bottle mappings, member aliases and rollover dates.
When source files change, rerun the audit and review decisions before changing
those hashes.

```powershell
python scripts\migrate.py --legacy legacy.csv --responses responses.csv `
  --decisions sources\reconciliation.json --report migration-review.json `
  --output approved-archive.json
```

The command writes JSON and row-by-row CSV review reports and refuses to write a publishable archive
while any issue remains. Re-running identical inputs is deterministic.
Frequency helps order name suggestions; it never merges unrelated people.
Conservative spelling plus repeated score evidence can establish clear aliases;
the report lists every such decision. Set `applyClearAliases=false` for a wholly
manual alias pass.

Review the following decision fields:

- `aliases`: normalized form name -> existing canonical member name.
- `sampleRows`: `"2026-07-25#1": 123` identifies the **legacy worksheet record
  number including its header**, not an assumed within-meeting row position.
- `responses`: form record number -> decision. Optional `member`, `date` and
  `sample` resolve a particular row without globally merging an ambiguous name.
- A response `action` is `use-form`, `keep-legacy`, `exclude` or `review`, with a required
  explanatory `reason`. Exclude superseded duplicates explicitly rather than
  silently using the last submission. Confirm new guests by their row-specific
  `member` value.
- `review` records an identity correction without accepting the score or bottle
  assignment. The row remains a blocking review issue, even when the legacy
  ballot is missing. Held, excluded and non-rated rows do not supply score
  evidence for automatic member or sample matching.

Both JSON and CSV review reports retain explicit decision reasons, including
excluded source rows and decisions to keep an existing legacy score.

Every legacy ballot remains in the union unless an explicitly reviewed form
correction replaces that member/sample value. Existing sheet-only historical
aggregates retain their original average; matched/rebuilt samples average the
accepted numeric ballots. Real zero counts; blank/DNR responses are recorded as
not-rated. Repeated bottle tastings remain separate stable sample IDs.
An explicit `keep-legacy` decision leaves the existing ballot and aggregate
policy untouched; other accepted form ballots still select the computed mean.
Original age, ABV, price, size and origin strings remain as legacy metadata.
New age/ABV interpretations are only accepted where unambiguous.

### Product names and third-party bottlings

The [entity rules](../sources/entities.json) distinguish spelling corrections,
distilleries, marketed brands/ranges and bottling organizations. Verified
brand-to-distillery and range-to-bottler relationships carry source URLs.
The [cleanup module](../scripts/entities.py) runs during legacy refresh and
historical migration, keeping original labels and every dated tasting. The
migration also writes `migration-review.entities.csv`, a product-only report
with IDs, before/after names, relationships, metadata, sources and open questions.
Product metadata warnings are separate from the historical ballot approval gate.

Review unknown/undisclosed producers rather than filling them from the brand or
retailer. In particular, "Nikka Chita" needs a bottle-label check; it is not
silently rewritten as Suntory. Private-label brands may commission other
bottlers: Moonbroch ownership alone does not establish who bottled each release.
Research limited batches individually; current brand ownership and current
product specifications are not proof of a historical bottle's production.

`ledger.entities.whiskies` has one ID per release signature, retaining age, ABV,
batch, cask and other distinguishing fields. Unknown versus known specifications
are not silently merged. Spelling-only variants with identical specifications
can share an ID; sample IDs, scores, source labels and tasting notes stay separate.
Conservative under-matching is preferable to combining two different releases.
Catalog evidence records the scope of each known fact, not copied product prose.

Steve can leave the optional details collapsed for ordinary entry. When needed,
open them to select the brand, bottler, bottled-for organization, contributing
distilleries, category, ABV, origin and release/cask details. New entities require
confirmation. Select release disambiguates bottles with the same display name.
Editing a known release creates a separate identity, preserving other tastings.
New names are explicitly entered/confirmed; there is no fuzzy auto-merge.

For a new bottle, Steve can paste the full label into **Whisky name** and move
on. An exact catalogue release still loads first. Otherwise, the editor
immediately reads explicit age or NAS, ABV, batch, cask number, cask/finish,
distilled and bottled years, bottle size, category, geography, and known
distillery/brand relationships. The detail section opens with a short summary
for review. Values that are not explicit are left blank; vague prose, a
percentage after “cask”, and “Bourbon Cask” are not treated as a cask number or
bourbon category. Background research remains a separate, source-verified
check after the draft is saved.

### Cleaned history in the portal database

The 402 historical whiskies were researched once and the result is kept in
[`sources/history-decisions.json`](../sources/history-decisions.json). Every publication
layers it over the Worker's export, and after the site deploys the ledger workflow runs
`python scripts/publish.py writeback --revision <id>`, so Steve's catalog shows the same
corrected names, ages, regions, categories and cited flavour notes as the public site. The Worker accepts that
call only if every ballot, score and ID is unchanged, and it never overwrites a club-recorded
ABV or anything Steve edited by hand (his private notes or hand-picked flavour tags included). D1 Time Travel (see the recovery notes below) is the
undo if a write-back ever needs reversing.

The write-back needs a Worker that already has the `facts` route. The portal workflow deploys the
Worker on every merge to `main` that touches `portal/`, but it runs alongside the ledger
workflow, so when one change updates both the Worker and the data the write-back can reach the
old Worker first. A 404 from the write-back step means exactly that: wait for **Validate and
deploy the meeting portal** to finish, then rerun the ledger workflow. If CI deployment is
switched off (`PORTAL_ENABLED` not `true`), deploy by hand instead:

```powershell
python scripts/configure_worker.py   # needs PORTAL_D1_DATABASE_ID; do not commit the edited wrangler.jsonc
cd portal; npx wrangler deploy --keep-vars
```

Apply **all** D1 migrations, including `0002_entities.sql`. It expands the
existing catalog without losing its rows. No extra service or dependency is
needed; the static product dimension contains no member ballots or raw notes.

Review both directions: every form response and every legacy ballot must have a
disposition. Check before/after member, meeting and tasting totals and explain
every change. Product enrichment is not a reason to guess a person's identity or
assign an uncertain tasting sample.

## Import and publish

Set local `PORTAL_URL` and `PORTAL_IMPORT_TOKEN` securely in the environment.
Never paste the token into the command line or this document.

```powershell
python scripts\import_portal.py --archive approved-archive.json --review migration-review.json
```

Import requires zero unresolved review items and an empty database. An identical
retry is idempotent; a different import cannot overwrite existing history.
The local importer also verifies that the review digest matches the exact
snapshot, rather than accepting an unrelated approval report.
Import creates a queued approved revision. Configure
`LEDGER_DATA_SOURCE=worker` before its first dispatch; the scheduled Worker
retries pending dispatches. Run the ledger workflow manually with the returned
publication ID if needed. Rotate or remove `IMPORT_TOKEN` after acceptance.

Steve opens the portal, selects/creates a meeting and uses member/distillery
autocomplete. Scores save as drafts; **Publish** freezes a revision. Editing a
published meeting does not change the public site until it is republished.
Unknown age is different from NAS. A blank rating is different from zero.

Actions exports that exact revision, validates it, checks available product
feeds against current unresolved bottle labels, and builds three read models:

- `site/data/ledger.json`: aggregates only, still without member names/ballots.
- `site/data/members.json`: ID-linked public member ratings, loaded on request.
- `sources/archive.json`: portable, versioned published history with source
  metadata and short descriptors, not raw notes, sessions or drafts.

Source attribution and distinguishing ages/casks/batches are retained. Optional
product-feed failure is visibly reported and never discards ratings or invents
tasting notes. New bottle fields remain unknown until verified.

Only after deployment and a live revision check is the job reported Published.
A dispatch/build/deployment failure leaves the last Pages release intact.
Superseded jobs cannot overwrite a newer approved release. A failed job exposes
its error and, when applicable, a safe retry. A GitHub dispatch response alone is
not publication success.

## Validation and retirement checklist

Run unit/integration tests:

```powershell
python -m unittest discover -s tests
$tests = Get-ChildItem tests -Filter *.test.mjs | ForEach-Object { $_.FullName }
node --test $tests
Set-Location portal
npm.cmd run check
```

The API tests use real SQLite transactions behind a D1-shaped adapter. The
browser smoke test uses an isolated local Wrangler D1 database and dummy fixture
credentials; never point it at production. Apply migrations locally, start
`wrangler dev` with the fixture secrets used in `browser-test.mjs`, install
Chromium with `npx.cmd playwright install chromium` when needed, then run
`node browser-test.mjs`. It checks phone entry, save/reload and explicit
publication failure without contacting GitHub.

Before retirement:

1. Resolve and approve all historical issues; match the approved union in D1 and
   public snapshots, including all newly identified meeting samples.
2. Verify phone autocomplete, missing/zero scores, reload, expiry, conflicting
   edits, error recovery and publication on the actual deployed Worker.
3. Verify public overview, archives, charts, favourites and downloads with Google
   unavailable; no visitor should need Google or a D1 read for public analytics.
4. Measure actual Worker CPU, D1 row reads/writes including indexes, storage and
   account-wide free quota headroom.
5. Verify an actual GitHub Actions run and Pages revision, including recovery from
   a failed or superseded publication.
6. Export a backup and exercise published-history restoration.
7. Have the Form owner stop accepting responses and make both Sheets read-only
   archives. Public viewer access alone cannot perform these owner operations.

## Recovery

- **Unsaved edit:** keep the tab open, restore connectivity and Save draft. After
  a revision conflict, do not blindly overwrite the other editor: review the
  saved copy before re-entering your changes.
- **Failed publish:** follow the shown workflow/error. Retry the latest approved
  revision; older superseded revisions are intentionally rejected.
- **API outage/quota exhaustion:** public Pages remains available. Wait for quota
  reset or fix the outage; do not silently enable paid services.
- **Bad published release:** restore a reviewed prior snapshot, verify its
  counts, and publish a deliberate corrective revision. Do not hard-reset branch
  history or re-import into a nonempty production database.
- **Database recovery:** D1 Free currently provides seven days of Time Travel.
  A GitHub archive can initialize a new empty database after validation and
  operator approval, but it does not restore sessions, raw import evidence,
  private aliases or unpublished drafts. Keep those in protected offline exports
  or D1 recovery history as appropriate.
- **Password exposure:** run the password setup command again. Rotate automation
  credentials independently; never publish them in a troubleshooting report.
