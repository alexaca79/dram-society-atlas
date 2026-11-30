# Approved historical archive

This is a frozen, owner-reviewed **data archive**, not the active website
source. It does not activate `sources\archive.json`, change `site\data`, or
claim all bottle metadata or flavour profiles are complete.

## Versions and scope

- **Download `archive\history-data.zip`** for the complete archive in one file.
  It contains the `baseline` and `annotated` folders plus the two authoritative
  `history` approval/answer files, preserving every original source byte.
  `archive\history-data.zip.sha256` is its external checksum.
- `archive\baseline` is a self-contained download: relational CSVs, original
  byte-exact source CSVs, reviewed configuration, exact canonical snapshot and
  reconciliation report, owner answers, decisions, approval receipt, dictionary,
  schema, manifests and checksums.
- `archive\annotated` is a small overlay on that baseline, not a second set of
  ratings. Its manifest references every shared baseline table by hash.
  Join `profiles.csv` and `flavour_tags.csv` to baseline `samples.csv` by
  `sample_id = id`; use the unchanged baseline `ratings.csv`.
- `archive\history` holds the authoritative owner answers and approval receipt.
  Copies inside the baseline make that folder independently understandable.
  The `DATA_DICTIONARY.md` in the baseline is this document, normalized to
  UTF-8 without a BOM and LF line endings so Windows and Linux checkouts
  generate identical dictionary, manifest and ZIP bytes.

The review closed **113 flags** on candidate
`migration-9f623d48f4dac516758c`. The approved revision is
`migration-42aed7d25d239f6e7bf0`: **4,057 accepted ballots, 408 samples,
168 meetings, 402 whisky/release identities and 103 members**.
All **3,907** previously published individual scores remain unchanged.
The 150 additions comprise 32 historical Form-only ballots and all
118 responses for nine samples on September 25, October 30 and November 27,
2026.

All **1,495** Form response records and **406** legacy records are retained.
The legacy export has 399 sample records, six blank-label records and one
personal-average record. CSV record numbers, not physical text lines, identify
sources: the header is record 1; multiline quoted notes do not advance the
record number. The exports retain their original bytes, including CRLFs,
embedded newlines, raw labels, notes, nonnumeric cells and aggregate rows.

## Owner choices and audit trail

`review-answers.json` is the exact supplied answer file:

- July 25, 2026: retain **Alex C.** for the four disputed scores; do not add a
  separate Mike Happy flight.
- All 21 listed meeting conflicts: **keep published**.
- Blank identity answers and the unmatched pour: **omit from accepted
  ballots**, not from the sources or audit.
- Otherwise resolved Form-only additions: **add**. Pending answers: **0**.

`audit\owner_choices.csv` explains those choices.
`audit\response_decisions.csv` records every explicit response decision, its
reason, previous action/reason and whether the owner review changed it.
`sources\reconciliation-before-review.json` preserves the original candidate's
decision configuration; `reconciliation.json` preserves the final decisions.
The final report retains automatic alias evidence, sample-match candidates,
entity evidence and each response/legacy-ballot disposition.

Final response dispositions: **1,184 linked, 150 added, 120 kept-legacy,
40 excluded, one not-rated**. Exclusion means “not a separate accepted ballot,”
not erasure. The two Form zeros at records 450 and 1350 remain zero in the
source and audit; the owner retained the conflicting published 80 and 1.
There are no zero-valued accepted ballots in this particular approved dataset;
the exporter supports numeric zero and never treats it as missing.

## Data dictionary

Generated CSVs use UTF-8 without a BOM, LF record endings, and CSV quoting for
commas, quotes and multiline fields. Empty optional numeric/ID fields mean
missing; `0` is numeric zero. Empty text is retained as empty text, not an
inferred value. Import raw text columns as text, not executable spreadsheet
formulas. No apostrophe sanitization modifies source text. IDs are opaque,
case-sensitive strings; never use display names as join keys.
`schema.json` specifies exact columns, primary keys and foreign keys.

| Baseline table | Grain / primary key | Meaning |
| --- | --- | --- |
| `members.csv` | `id` | Canonical member name; original Form labels remain in the source and response audit. |
| `meetings.csv` | `id` | ISO `date`, canonical integer `revision`. |
| `whiskies.csv` | `id` | A conservative product/release identity, not a guaranteed resolved bottle. Same identity may recur across samples. |
| `distilleries.csv` | `id` | Distillery names, optional evidence `source_url`, optional `owner_id` organization FK. Catalogs can include unused entries. |
| `brands.csv` | `id` | Brand names, optional evidence URL and owner FK; a brand is not a distillery. |
| `organizations.csv` | `id` | Bottlers, owners and other organizations; optional source URL/owner FK. |
| `members_aliases.csv`, `distilleries_aliases.csv`, `brands_aliases.csv`, `organizations_aliases.csv` | `(entity_id, alias)` | Reviewed alias attached to its catalog entity. |
| `whiskies_aliases.csv` | `(whisky_id, alias)` | Original/reviewed alternative product labels, unioned across occurrences. |
| `whisky_distilleries.csv` | `(whisky_id, distillery_id)` | All known contributing distilleries; not necessarily a unique primary producer. |
| `samples.csv` | `id` | A tasting occurrence: `meeting_id`, sample `number`, `whisky_id`, original `source_label`, original `notes`/`origin`, aggregate fields and legacy metadata. |
| `ratings.csv` | `(sample_id, member_id)` | One accepted numeric `score` in 0–100 per member/sample. No fabricated rows for nonparticipation. |
| `rating_sources.csv` | `(source_kind, source_row, sample_id, member_id)` | Every accepted ballot's legacy and/or Form provenance. `source_kind` selects the corresponding raw CSV/audit table. Several source records may support one ballot. |
| `sample_evidence.csv` | `(sample_id, field)` | Occurrence-specific field evidence: `kind`, original `value`, optional `source_url`; not collapsed across repeated releases. |
| `sample_warnings.csv` | `(sample_id, ordinal)` | Retained identity uncertainty/review warnings in original order. |
| `audit\legacy_rows.csv` | `source_row` | All 406 raw legacy records; nullable sample FK and `sample`, `blank-label` or `personal-average` disposition. |
| `audit\legacy_ballots.csv` | `(source_row, member_id)` | All 3,907 original scores, disposition, optional linked `form_row`, unchanged `accepted_score`. |
| `audit\responses.csv` | `source_row` | All 1,495 records: source timestamp/name/score, normalized date/sample/member, optional accepted sample/score, before-review and final disposition, explicit action/reason. |
| `audit\response_decisions.csv` | `source_row` | Explicit final decisions and their before-review values; not every automatically resolved row needs an explicit action. |
| `audit\owner_choices.csv` | `(topic, key)` | Human-readable scope, selected choice and reason. |

`whiskies.csv` uses the existing canonical product field names:
`name`, `distilleryId`, `brandId`, `bottlerId`, `bottledForId`, `bottler`,
`bottlingType`, `ageStatement`, `ageYears`, `abv`, `country`, `region`,
`category`, `cask`, `finish`, `batch`, `release`, `caskNumber`,
`distilledYear`, `bottledYear`, `volumeMl`. Entity IDs are foreign keys.
`ageStatement` distinguishes `unknown`, explicit `nas` and `years`; only
`years` has an integer `ageYears`. Unknown ABV/year/volume remain empty.
Text categories use the existing canonical enumerations. Multiple contributing
distilleries can mean no primary `distilleryId`. Unknown or undisclosed origin
is not replaced by a brand or bottler.

For `samples.csv`, `legacy_average` is the preserved published aggregate,
`ballot_average` is the arithmetic mean of accepted scores,
`average_policy` is the canonical `legacy` or `ballots` policy, and
`effective_average` follows that policy. These are not interchangeable.
`votes` counts accepted ratings, including any numeric zeros.
Policies are preserved exactly from reconciliation: 299 legacy, 109 ballots.
`legacy_age`, `legacy_abv`, `legacy_price`, `legacy_size` and `legacy_origin`
retain unparsed source text. Original `AVG`, `STD DEV`, raw dates, other
metadata, member cells and personal averages remain in `sources\legacy.csv`.
`approved-snapshot.json` also retains the complete original canonical structure.

### Annotation overlay

| Table | Key | Meaning |
| --- | --- | --- |
| `profiles.csv` | `sample_id` | One row for **every** baseline sample, with unchanged `whisky_id`, covered/missing `status`, method, source-note presence, descriptor count and provenance. |
| `flavour_tags.csv` | `(sample_id, family, ordinal)` | Existing profile descriptor in its family and extraction order; FK to `profiles`. No row for an invented tag. |
| `flavour_vocabulary.csv` | `descriptor` | Frozen descriptor-to-family mapping from the reviewed vocabulary. |

Coverage is **210/408 samples**: 151 use original club source notes, 56 use
existing reviewed exact-expression caches, three inherit notes from another
approved same-expression club tasting. **198 are missing** and remain explicit
in `profiles.csv`, with a `missing_reason`. No AI or web request is made.
The vocabulary is a deterministic lexical classifier, not a new tasting,
release-identity proof or completeness guarantee.

`source-notes-vocabulary` points to `samples.notes`;
`reviewed-expression-cache` identifies `cache_section` and `cache_key` inside
`sources\reviewed-context.json` and retains the existing attribution URL/kind.
`same-expression-club-notes` identifies `donor_sample_id` and its original
tasting `source_date`. Dates are not invented retrieval dates. Missing
URLs/dates remain blank. The frozen context includes entity rules, aliases,
distillery names, descriptor vocabulary, exact-expression caches and the
reviewed repeated-expression allowlist. Later live research/cache edits do
not silently change this archive.

## Integrity and deterministic reproduction

Run from the repository root on the checkout containing this archive:

```powershell
python scripts\export_history.py --check
python scripts\export_history.py --write
python -m unittest discover -s tests -p test_export_history.py
```

No network or additional packages are required. `--check` is read-only.
`--write` validates all inputs, the original reviewed candidate, the complete
approved snapshot/report pair, PK/FKs and source/ballot coverage **before**
writing any output. It writes only changed archive files; it never removes
unexpected files or writes `sources\archive.json` or `site\data`.
Unexpected files in the two generated folders cause a refusal.
Both commands also build and verify the downloadable ZIP and its checksum.
Every ZIP member is read back in memory and compared byte-for-byte with its
generated file or authoritative approval/answer file before any write.
`--check` additionally detects a missing, stale or altered persisted ZIP or
checksum. No extraction to scratch directories is needed.

The authoritative `archive\history\approval.json` pins the exact original
answers, final decisions, original decisions, context and source bytes.
It is deliberately **not** regenerated by `--write`: changed answers, inputs,
scores, revision, report, flags or pair digest require a separate explicit
review. Do not replace that receipt merely to make a failed check pass.

JSON pair serialization is exactly `scripts.archive.dumps`: UTF-8 without
BOM, compact separators, non-ASCII preserved, one final LF. The pair digest is
SHA-256 of snapshot bytes **followed by** report bytes.

| Digest | SHA-256 |
| --- | --- |
| Raw legacy export | `0f741435bbc33fde85be36e51f8d77440ded4f38e8fbc935922f32475d31c894` |
| Raw response export | `56a59cd268d1c65322bde73a749dc2e600204714b8cd925243f80b6d22c2cd0d` |
| Canonical snapshot | `d863aebe0d8366a62d04e0c0a8db3a2491db2ad0c0692e7c332d75b032ef8993` |
| Reconciliation report | `e94fd1b8c90dda8c65fede0749f5e93897a9b3d9a23dd849345b8769b0599f74` |
| Approved pair | `aea4241870160dfcc340a7a7d7a32ed299cda84e40fc9928f56115b1072e5c51` |

Each version's `manifest.json` records file sizes/hashes and
`SHA256SUMS` lists the same payload files. These two index files intentionally
do not hash themselves or each other; `--check` regenerates and verifies both.
The annotated manifest additionally pins the entire baseline manifest.
The ZIP uses sorted member names, fixed timestamps (`1980-01-01 00:00:00`),
fixed regular-file permissions and no comments or extra metadata.
Members use ZIP's portable slash-separated names; filesystem commands here
use Windows paths. ZIP entries are stored without compression so output does
not depend on a particular compression-library version. The ZIP contains
neither itself nor its checksum, and neither is an input to the baseline or
annotated manifests: there is no ZIP-in-ZIP or self-hash recursion.
Verify its external checksum on Windows with:

```powershell
Get-FileHash archive\history-data.zip -Algorithm SHA256
Get-Content archive\history-data.zip.sha256
```

`archive\.gitattributes` disables Git newline rewriting within the archive:
do not normalize the frozen exports or approval inputs. Only the generated
dictionary copy is normalized; its source document may use either CRLF or LF.
CSV whitespace checks are disabled locally because text fields intentionally
retain original whitespace and multiline notes. Other archived text still
checks trailing whitespace and space-before-tab, while allowing preserved
CRLF record endings. Code checks outside the archive are unchanged.
Final `sources\reconciliation.json` uses repository-standard LF. CSV source
hashes apply to original file bytes; the reconciliation engine's historical
revision calculation uses decoded text with universal newlines. These are
deliberately different hashes.
