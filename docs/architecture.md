# Architecture

Everything runs on free tiers: GitHub (public repository, Pages, Actions), Cloudflare
(Workers Free, one D1 database, Workers AI), Tavily (free search) and HCP Terraform
(free, at most 500 managed resources). There are no servers to look after.

The diagrams are Mermaid; GitHub renders them in place.

## 1. System overview

Steve edits on his phone. Members only ever see static files from GitHub Pages.

```mermaid
flowchart LR
  subgraph People
    Steve([Steve, phone])
    Member([Members, browser])
  end

  subgraph CF[Cloudflare free account]
    Worker[Worker: portal API and editor]
    D1[(D1 database: meetings, catalog, jobs)]
    AI[Workers AI: Llama 3.3 70B]
    Cron{{Cron every 10 min}}
  end

  Tavily[(Tavily search, free)]
  subgraph GH[GitHub public repository]
    Ledger[[ledger.yml]]
    Main[(main: archive.json, ledger.json, history.csv)]
    Pages[GitHub Pages site]
  end

  Steve -->|saves a whisky and ratings| Worker
  Worker <--> D1
  Cron --> Worker
  Worker -->|bottle identity only| Tavily
  Worker -->|search results, untrusted| AI
  Worker -->|workflow_dispatch when Steve publishes| Ledger
  Ledger -->|pull the approved snapshot, PIPELINE_TOKEN| Worker
  Ledger -->|validate, build, commit| Main
  Ledger -->|deploy| Pages
  Ledger -->|acknowledge the live revision| Worker
  Ledger -->|write back cleaned facts, PIPELINE_TOKEN| Worker
  Member --> Pages
```

Only bottle identity (name, bottler, age, batch) leaves Cloudflare for research. Member
names, ratings and tasting notes stay in D1. The public site is built from an allowlisted
snapshot, so private notes and source quotes never reach it.

## 2. What happens when Steve enters a whisky

```mermaid
sequenceDiagram
  autonumber
  actor Steve
  participant W as Worker
  participant D as D1
  participant T as Tavily
  participant A as Workers AI
  participant G as GitHub Actions

  Steve->>W: save meeting with a new whisky name
  W->>D: store the draft and a research job
  W-->>Steve: saved immediately, research pending
  loop cron, bounded by daily and monthly caps
    W->>D: lease a due job
    W->>T: search for this exact release
    T-->>W: pages and snippets
    W->>A: extract fields as JSON, quoting the page
    A-->>W: candidate fields
    W->>W: accept a field only if the quote is literally on a returned page, the release matches, and units and ranges are valid
    W->>D: write accepted fields with HTTPS source URLs, quotes kept private
  end
  Steve->>W: check bottle research, edit anything
  Note over Steve,W: Anything Steve edits becomes manual and is never overwritten
  Steve->>W: publish the meeting
  W->>G: workflow_dispatch
  G->>W: fetch the approved snapshot
  G->>G: validate, build ledger.json, members.json, history.csv
  G->>G: commit and deploy Pages
  G->>W: acknowledge the live revision
  G->>W: write the cleaned whisky facts back (never ballots)
```

Failures never invent data: a field with no literal, matching evidence stays empty and the
editor says why. Steve can fill it by hand.

## 3. Cleaning the historical archive

The 402 historical whiskies were cleaned once, by GitHub Copilot agents working from the
web, not by the free Workers AI model. Nothing is accepted without a quote from a page that
`verify-sources` re-fetches and re-checks.

```mermaid
flowchart TD
  A[(sources/archive.json, schema 2)] --> B[Batch by distillery]
  B --> C[Copilot agents research each bottle on the web]
  C --> D[Result files: value, source URL, verbatim quote]
  D --> E[history_audit.py import-research]
  C --> T[Tasting notes: source URL, verbatim nose/palate/finish quote]
  T --> U[history_audit.py import-flavour: tags derived from the quote]
  U --> F
  E --> F[(sources/history-decisions.json)]
  F --> G{Owner review}
  G -->|accept a correction| F
  G -->|acknowledge with a reason| F
  F --> H[history_audit.py verify-sources: re-fetch every URL, find every quote]
  H --> I[history_audit.py apply: pin ballots and scope]
  I --> J[(sources/archive.json, cleaned)]
  J --> K[history_audit.py check: zero blockers and gaps, ballots unchanged]
  F --> P[publish.py build: layers the decisions over every approved snapshot]
  W[(Worker export)] --> P
  P --> L[ledger.json, members.json, history.csv, archive.json]
  K --> M[(docs/history-review.md)]
```

Rules that keep it honest:

- Ballots are pinned per meeting by hash. `check` fails if any rating moves.
- Whisky IDs are never recomputed, so published ballots and the live signature stay valid.
- The decisions are layered over **every** approved snapshot at publish time, whether it comes
  from the Worker or the committed file. The portal may still hold the club's original
  spellings; without the layer, the next publication would copy them back over the cleaned
  files. Whiskies added after the review pass through untouched and are researched live.
- The acknowledgement step omits the enriched snapshot when a decisions file exists, because the
  portal's status route (rightly) refuses a distillery-ID change as an "enrichment". A separate
  `publish.py writeback` step then sends the cleaned facts to `/api/automation/jobs/:id/facts`,
  which writes them into D1 only if every ballot, score and ID is identical, never overwrites a
  club-recorded ABV or a hand-edited field, and is idempotent.
- **The club's recorded numbers win.** Where a source disagrees with a recorded ABV, the club's
  value is kept and the difference is listed in `docs/history-review.md`. Sources only fill blanks.
- Owner decisions live in the same ledger: `keepClub` (groups whose recorded values are kept),
  `rename` (a corrected name, such as Oban 10 to Oban 14) and `mergeInto` (two entries that are the
  same product; the ballots are re-pinned to the survivor and no score or rating changes).
- A fact that disagrees with an authoritative source is held back until the owner accepts it.
- The club's own `origin` label is never overwritten.
- Whiskies with no sourced flavour get a `flavour` entry: one published tasting note for the same
  bottling (`match: exact`) or the same ongoing release (`match: expression`), with its URL and
  verbatim quote. The flavour tags are derived from the quote with the portal's vocabulary and
  negations ("no peat") skipped; `verify-sources` re-checks the quote like any other. Steve's own
  notes, his hand-picked tags, an existing sourced profile and the portal's live research all win.
  Whiskies where no note was published are listed in the review report.
- `sources/reconciliation.json` and `archive/` are frozen and hash-pinned; cleaning writes
  only to `sources/archive.json` through `sources/history-decisions.json`.

## 4. Who owns what (infrastructure as code)

```mermaid
flowchart LR
  subgraph TF[Terraform, in HCP free workspace]
    D1R[cloudflare_d1_database]
    Tok[random_password: pipeline and import tokens]
    Sec[github_actions_secret x2]
    Var[github_actions_variable x5]
  end

  subgraph Wr[wrangler, from portal.yml]
    Mig[d1 migrations]
    Dep[Worker code, cron, bindings]
    SB[secret bulk: tokens]
  end

  subgraph Hand[Typed once by a human]
    CFT[CLOUDFLARE_API_TOKEN]
    GHT[GitHub token in HCP workspace]
    Tav[TAVILY_API_KEY]
    Pw[portal password via portal_password.py]
    WGH[Worker GITHUB_TOKEN, Actions write]
  end

  D1R -->|id| Var
  Tok --> Sec
  Sec -->|PORTAL_PIPELINE_TOKEN, PORTAL_IMPORT_TOKEN| SB
  Var -->|PORTAL_D1_DATABASE_ID| Mig
  Mig --> Dep
  CFT --> Dep
  CFT -.-> TF
  GHT -.-> TF
  Tav -.-> Dep
  Pw -.-> Dep
  WGH -.-> Dep
```

Terraform owns the D1 database and the shared settings. Wrangler keeps owning the Worker, its
cron and the schema migrations, because the migration command needs the explicit database ID
in `portal/wrangler.jsonc`. Secrets that only a person can create stay out of Terraform
state. See [infra/README.md](../infra/README.md) for the runbook.
