# Meeting portal contract

The public site stays on GitHub Pages. The editor and authenticated API share a
Cloudflare Worker origin. All dates below are explicit ISO meeting dates;
submission timestamps are not meeting identifiers. Unknown values are null or
empty, never invented. Scores are finite numbers from 0 through 100.

## Canonical snapshot (schema 2)

See [the synthetic fixture](../tests/fixtures/archive.json). A snapshot contains:

- `schema: 2`, immutable publication `revision` (string).
- `members`: `{id, name, aliases: string[]}`. IDs survive display-name edits.
- `distilleries`: `{id, name, aliases: string[]}`.
- `brands` and `organizations`: `{id, name, aliases: string[], source?, ownerId?}`.
  Distilleries can also carry `source` and `ownerId`. Owners reference an
  organization only when evidenced; this is not a historical ownership ledger.
- `meetings`: `{id, date, revision, samples}`. `revision` is an integer edit version.
  Optional `attendeeIds` retains selected attendees even before they enter a score.
- Samples: `{id, number, bottle, ratings}`. Sample numbers are positive integers,
  unique within their meeting. Sample IDs are globally unique.
- Bottles: `{id, name, distilleryId, ageStatement, ageYears, abv, origin,
  bottler, cask, notes}`. `ageStatement` is `unknown`, `nas` or `years`;
  `ageYears` is a positive integer only for `years`. `abv` is null or a finite
  number greater than zero and at most 100. A distillery ID may be null.
- Optional bottle enrichment: `profile` (family -> short keyword array),
  `source` (HTTPS attribution URL), `sourceKind`, `sourceDate`, and `evidence`
  (field -> `{source, value}`). Manual entry is never overwritten by inference.
- Ratings: `{memberId, score}`. At most one accepted rating per sample/member.
- Optional sample `legacyAvg` preserves the old sheet average for audit. The
  `averagePolicy` is `legacy` only for explicitly retained historical aggregates,
  otherwise `ballots`; new portal samples always use `ballots`.
- Optional sample `legacyMetadata` preserves original `age`, `abv`, `price`,
  `size` and `origin` strings without guessing units or missing values.
- Optional sample `sourceLabel` preserves the exact original whisky label.

### Lightweight product entities

The bottle ID identifies a whisky release, not a tasting, producer or physical
bottle serial number. Immutable meeting snapshots embed the release attributes;
`ledger.entities.whiskies` provides the deduplicated product dimension. Repeated
samples keep separate scores and notes. The same ID cannot describe conflicting
release attributes. Changing a selected release's attributes in the editor forks
its ID rather than silently changing other tastings.

Optional, backward-compatible bottle fields:

| Fields | Meaning |
| --- | --- |
| `distilleryIds` | Known contributing distilleries; empty for undisclosed production. `distilleryId` is an optional primary reference and must be in this list. |
| `brandId` | Marketed brand/range, distinct from the production site. |
| `bottlerId`, `bottledForId` | Organizations responsible for bottling and the commissioned/private-label customer respectively; neither implies a distillery. |
| `bottlingType` | `unknown`, `official`, `independent`, `private-label`. |
| `category` | `unknown`, `single-malt`, `blended-malt`, `single-grain`, `blended`, `single-pot-still`, `bourbon`, `rye`, `other`. |
| `country`, `region` | Normalized geography where known; original `origin` remains separate. |
| `cask`, `finish`, `batch`, `release`, `caskNumber` | Distinguishing maturation/release labels; never removed during identity matching. |
| `distilledYear`, `bottledYear`, `volumeMl` | Nullable positive integers; bottling cannot precede distillation. Bare legacy sizes are not assumed to be millilitres. |
| `aliases`, `identityIssues` | Original spellings and visible unresolved identity warnings. |
| `evidence` | Field -> `{kind, value, source?}`; kind is `source-label`, `reviewed-alias`, `verified-relationship` or `manual`. HTTPS sources support only the stated relationship, not every detail of a particular bottle. |

Longrow and Hazelburn are brands made at Springbank, not distillery-name
synonyms. A Cadenhead's Glenlossie bottling links separately to its bottler and
distillery. Moonbroch is a brand owned by Independent Bottlers Group; that
relationship alone does not identify the actual bottling company.

No inference converts "100 proof" into ABV without knowing the proof system, a
bourbon cask into bourbon whisky, or a private label into a guessed distillery.
Unknown information is valid data, not an invitation to fabricate a match.

Drafts may contain an empty bottle name, but publishing may not. A blank score is
represented by absence of that member's rating, not zero. A meeting without any
ratings cannot publish. Repeated expressions at different meetings stay separate.
No password, session, token, or raw source response belongs in this snapshot.

The snapshot revision is an opaque job ID for portal publications. Export is an
immutable union of approved meetings, never all live drafts. Published metadata
may be enriched without changing IDs, meetings, members or accepted scores.
Historical import provenance and individual review decisions remain in the
operator's reconciliation report and import audit, not public product prose.

## Browser API

All JSON errors have `{error: string, code: string}` and a non-2xx status.
Private responses use `Cache-Control: no-store`. Authenticated mutations require
same-origin requests and JSON content type; sessions use Secure, HttpOnly,
SameSite cookies. The browser never receives automation credentials.

| Method/path | Body | Response |
| --- | --- | --- |
| POST `/api/chart-intent` | `{prompt}` | `{chart, explanation}` for the public chart controls |
| GET `/api/session` | - | `{authenticated: boolean}` |
| POST `/api/login` | `{password}` | `{authenticated: true}` and session cookie |
| POST `/api/logout` | `{}` | `{authenticated: false}` |
| GET `/api/catalog` | - | `{members, distilleries, brands, organizations, bottles}` |
| POST `/api/members` | `{name}` | newly created `{id,name,aliases}` |
| POST `/api/distilleries` | `{name}` | newly created `{id,name,aliases}` |
| POST `/api/brands` | `{name}` | newly created brand |
| POST `/api/organizations` | `{name}` | newly created bottler/company or private-label customer |
| GET `/api/meetings` | - | `{meetings: [{id,date,revision,sampleCount,publishedRevision}]}` |
| POST `/api/meetings` | `{date}` | full meeting `{id,date,revision,samples}` |
| GET `/api/meetings/:id` | - | full meeting |
| PUT `/api/meetings/:id` | `{expectedRevision, meeting}` | saved full meeting with incremented revision |
| POST `/api/meetings/:id/publish` | `{expectedRevision,idempotencyKey}` | publication job |
| GET `/api/jobs/:id` | - | publication job |
| POST `/api/jobs/:id/retry` | `{}` | publication job |

A publication job is `{id, revision, status, error, runUrl}`; status is `queued`,
`publishing`, `published` or `failed`. A saved draft is not a published job.
An already-used idempotency key returns the original job, unless the request
differs. Revision conflicts return 409 without modifying existing data.
Additions to autocomplete require explicit confirmation; never silently merge
similar names. Existing canonical names and aliases cannot be added again.
Ambiguous same-name releases require selection by ID, not an arbitrary match.
Catalog lists include only authenticated data and are small enough
for in-memory browser filtering.

`/api/chart-intent` is the exception to session authentication. It accepts only a
240-character chart request from the configured public Pages origin, calls
Workers AI, and returns one strictly validated workbench configuration. The
prompt contains no archive or member data. A global daily counter caps public
calls; the Worker reserves a request before invoking the model.

## Automation API

Use Bearer `PIPELINE_TOKEN`, never a browser cookie, for the following routes:

- GET `/api/automation/export?revision=JOB_ID`: exact approved snapshot. Without
  a revision, export the latest approved snapshot, not drafts.
- POST `/api/automation/jobs/:id/status`:
  `{status, error?, runUrl?, snapshot?}`. `published` is accepted only for the
  matching job after deployment. An optional enriched snapshot must retain every
  ID and accepted ballot, and may update bottle metadata only. Preserve newer
  drafts. Status updates are idempotent and must not regress published jobs.
- POST `/api/automation/jobs/:id/facts`:
  `{snapshot, merges?: [{sampleId, from, into}]}`. Allowed only for a `published` job, with a
  cleaned schema-2 snapshot whose `revision` is that job's ID. It writes cleaned whisky
  **facts** (name, distilleries, bottling type, age, ABV only where blank, country, region,
  category, identity issues, evidence and field sources) into `meetings.data`,
  `meetings.published_data` and the job's snapshot, and inserts any new distilleries. It
  refuses, and writes nothing, unless the stored ballots are identical: every member, sample,
  rating, number, revision and brand/bottler link must match (a declared `merge` is the only
  permitted change of a sample's whisky ID, and the tasting keeps its own notes). It never
  overwrites a club-recorded ABV or a field Steve has edited by hand, only touches a meeting
  copy whose revision still equals the snapshot's, never bumps revisions, and validates the
  whole result before the single transaction. Repeating it changes nothing
  (`unchanged: true`). The response is `{revision, meetings, samples, distilleries, unchanged}`.
  Explicit reviewed distillery aliases may consolidate a duplicate catalog ID: the
  surviving entry retains the old name as an alias, all stored references are
  remapped, and ballots and manual ownership are preserved. Unlisted renames or
  removals are still rejected.

Use a separate Bearer `IMPORT_TOKEN` for one-time initialization:

- POST `/api/automation/import`: `{snapshot, review: {approved: true, unresolved: 0}}`.
  Reject unapproved data and non-empty databases. Repeating an identical import
  is idempotent; replacing existing history is never an implicit import operation.

The Worker dispatches `.github/workflows/ledger.yml` on `main` using its server-only
GitHub credential. Workflow inputs are `publication_id` (job ID). API callers
cannot choose a repository, branch or workflow. The workflow reads `PORTAL_URL`
and `PORTAL_PIPELINE_TOKEN` from its configured variable/secret.

## Publication read models

Python generates:

- The existing aggregate `site/data/ledger.json`, preserving its tasting fields
  while adding stable `id`, `meetingId`, `sample` and shared `revision`. Individual
  ratings and member names are still excluded from this aggregate.
  Its `entities` contains separate `distilleries`, `brands`, `organizations` and
  `whiskies` dimensions. Tasting rows include `whiskyId`, display metadata,
  the boolean `blind` analytical flag and `blindBasis`. The ledger's
  `analytics.blind` object carries the confirmed cutover and its caveat.
  The legacy schema-1 importer exposes the same product dimension and keeps
  `sourceLabel` for exact legacy member matching during the transition.
- `site/data/members.json`: `{schema: 1, revision, members: [{id,name}],
  ratings: [{tastingId, memberId, score}]}`. Load only on the member's explicit
  request; reject mismatched ledger/member revisions.
- `sources/archive.json`: a portable, public schema-2 snapshot of approved history,
  with notes replaced by derived short profiles and secrets/drafts excluded.
  Published samples carry the derived `blind` and `blindBasis` fields.
- `site/data/history.csv`: the whole approved history in one flat, spreadsheet-safe
  file (UTF-8 with BOM; one row per ballot, plus one row per unrated tasting; text
  that a spreadsheet could run as a formula is prefixed with an apostrophe). It is
  linked from the site footer and, like the other read models, includes meetings
  added after the archive was frozen. The `blind` and `blindBasis` columns expose
  the same analytical decision.

Every publication is built from `reviewed(snapshot)`: `sources/history-decisions.json`
is layered over whatever snapshot the pipeline received, whether the Worker's export
or the committed file. Ballots, scores, whisky IDs and the revision are never
changed, and the build fails if an unedited reviewed meeting's ballots have moved.
Whiskies the review never saw (new ones Steve enters) pass through unchanged. The
acknowledgement step omits the enriched snapshot whenever a decisions file exists (the cleaned
snapshot would rightly fail the status route's ballot-signature check, which also covers
distillery IDs), and a following `publish.py writeback` step sends the cleaned facts and cited
flavour tags to the `facts` route above. D1, `archive.json`, `ledger.json` and `history.csv` therefore all carry the
reviewed values, and Steve sees them in the portal. If a write-back is ever rejected, the site
is already correct and the workflow run is left red so someone looks.

Public pages do not call D1. Source imports and historical conflict reports are
not deployed. GitHub snapshots are a published-history restore source, not a
backup of passwords, sessions or unpublished drafts.
