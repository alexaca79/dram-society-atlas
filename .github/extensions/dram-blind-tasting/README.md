# Blind Tasting Evidence canvas

Workspace canvas ID: `dram-society-blind-tasting`.

The extension reads the repository's frozen approved archive and distinguishes:

- explicit `Blind` markers in original sample labels;
- accepted rating provenance from the sample-number-only response Form;
- meetings after the club-confirmed cutover that have no accepted Form
  provenance.

With the archive currently checked in, the result is:

- one confirmed blind flight on 2016-01-28, covering six samples;
- 2023-03-03 as the club-confirmed all-blind cutover;
- Form evidence for 42 of 44 meetings after that date;
- documentation gaps on 2023-06-24 and 2025-06-20.
- a possible earlier lead on 2017-01-26: raw worksheet note “Mystery bottle
  tasting event, no new bottles”; it has no named approved sample and does not
  prove concealment.

The cutover is an analytical flag in `sources/blind-decisions.json`, supported
by sample-number-only Form evidence. It is not a bottle-by-bottle audit and an
unflagged meeting is unknown, not proven not blind.

## Sources

- `archive/baseline/approved-snapshot.json`
- `archive/baseline/rating_sources.csv`
- `archive/baseline/sources/responses.csv`
- `archive/baseline/sources/legacy.csv`
- `sources/blind-decisions.json`

The extension never modifies the frozen archive. No durable extension state
is written: live selection and server state are retained in memory for the
current `instanceId`.

## Actions

- `summarize_evidence`: return the summary, confirmed event, cutover, coverage,
  gaps and limitations.
- `select_meeting`: select an archived meeting by ISO date.
- `refresh_analysis`: reread the source files and rebuild the report.

Validate with:

```powershell
node --check ".github\extensions\dram-blind-tasting\extension.mjs"
node --test tests\blind-tasting-analysis.test.mjs
```
