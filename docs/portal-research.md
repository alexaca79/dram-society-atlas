# Evidence-backed bottle research

The historical baseline is frozen separately from new meeting research. Never
replace its ballots, raw sources or owner decisions with model output.
The [annotated archive](history-archive.md) uses the existing reviewed flavour
cache; missing profiles are explicit, not synthetic.

## Services and free operation

- Cloudflare Workers AI model:
  `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, through the Worker's `AI` binding.
  [Cloudflare documents 10,000 free neurons per day](https://developers.cloudflare.com/workers-ai/platform/pricing/).
  The allocation is account-wide, not per whisky or per Worker.
- Tavily [basic search costs one credit](https://docs.tavily.com/documentation/api-credits).
  Its free plan supplies 1,000 credits/month without a card. Advanced search,
  extract, crawl and research have different costs; this integration does not
  silently switch to them.
- Keep both services on their free plans and paid usage disabled. Local
  reservations and bounded attempts complement provider quotas; they do not
  grant additional allowance or account for unrelated applications.
- This integration reserves at most 25 Tavily searches/day and 300/month,
  and 25 AI calls/day and 600/month, with three attempts per provider. One
  whisky uses one search and at most one AI call (about 300 neurons), so a
  busy meeting night stays well inside both free allowances. Deployment
  variables can only lower these caps. Work beyond a cap waits for the next
  window.
- No automatic paid upgrade, alternate model, synthetic fallback or unsourced
  metadata is used when a provider is unavailable.

## One-time deployment

The D1 entity migration already occupies `0002`; research uses
`0003_research.sql`. Preserve migration order.

1. Create a free Tavily key. From `portal`, store it with
   `npx.cmd wrangler secret put TAVILY_API_KEY`. Do not put it in source,
   command arguments, browser storage or chat.
2. Keep the existing `AI` binding in the Wrangler configuration. Use the
   authorized account and actual D1 ID through the existing configuration
   helper, then apply migrations and deploy.
3. Publishing independently requires a dedicated repository-scoped
   `GITHUB_TOKEN` Worker secret with Actions write access, and a matching
   `PIPELINE_TOKEN` / GitHub `PORTAL_PIPELINE_TOKEN` pair. Never use a broad
   personal credential as the Worker's token.
4. CI Worker deployment additionally needs `CLOUDFLARE_API_TOKEN` in GitHub
   and the existing account/database variables. Do not enable `PORTAL_ENABLED`
   until those credentials work. A manual authorized deployment does not
   configure future CI deployments.
5. Import only the exact approved archive/report pair. Set the ledger data
   source to `worker`, publish, verify the live revision and acknowledge it.
   Retire Forms/Sheets only after a real publication succeeds and the owner
   archives or closes the old entry points.

## Behaviour and evidence

Saving a new whisky name creates durable background work. Research does not
delay the saved-draft response. The ten-minute cron retries eligible failures;
the editor reports unavailable, pending and completed research explicitly.
“Check bottle research” refreshes status without discarding unsaved inputs.

Only bottle identity fields go to external services: never member names,
ratings, cookies or private tasting notes. Returned pages and model responses
are untrusted.

The research pipeline for one whisky:

1. One Tavily basic search for the bottle name plus fact keywords returns up
   to five results, each with up to three page excerpts (`chunks_per_source`).
   No raw page bodies or Tavily answers are requested.
2. Only results whose title names this bottle reach the model. Every name
   word must appear. A retailer or producer suffix after `|`, `-` or `–` is
   fine, but another age, batch, edition, cask finish or strength in the
   title rejects the page. If nothing matches, the job ends as `no_evidence`
   without spending an AI call.
3. Workers AI returns JSON candidates, each with the field, the value, the
   page URL and a short verbatim quote. The plain and OpenAI-style
   (`choices[0].message.content`) response shapes are both accepted, with or
   without a ```json fence.
4. A deterministic verifier keeps a candidate only when:
   - the quote is on that page, outside "you may also like" recommendations
     and headings for other bottles;
   - the sentence around it states the value with the right label or
     context, and doesn't negate, compare or describe another age or
     edition;
   - the units and ranges are valid (ABV 40–80% with exactly one percentage,
     never proof conversion; the age matches the name's age);
   - a trusted producer or retailer, or two independent sites, agree;
   - nothing on the matching pages contradicts it. For example, an LCBO 40%
     and a producer 45% veto the ABV.

   A plausible value alone is not evidence.

Origins use the club's own labels: a Scotch region (Speyside, Islay,
Highland, Island, Lowland, Campbeltown), "Bourbon" for American bourbon,
"American" for other US whiskey, otherwise the country. A bare "Scotland" is
never written, because the club records the region.

Unknown distilleries are suggestions, not automatically created catalogue
entities. Steve can verify one and explicitly add it. Changing an auto-filled
field makes it manual, including clearing it. Changing releases clears
borrowed flavour attribution. Reused product IDs cannot describe contradictory
releases. Background work must neither overwrite manual fields nor change
scores or published snapshots.

Private quotations and ownership state stay in D1. Public snapshots use
allowlisted field attribution, flavour vocabulary keywords and HTTPS source
URLs, not quotes or model prose. Manual tasting notes take precedence over
automatic flavour tags; raw notes are not published.

## Verification

```powershell
python -m unittest discover -s tests
node --test tests\portal-editor.test.mjs tests\portal-api.test.mjs tests\portal-research.test.mjs tests\portal-research-verifier.test.mjs tests\entities.test.mjs
node tests\portal-browser.e2e.mjs
python scripts\export_history.py --check
```

Browser tests use the real Worker handlers and isolated SQLite databases at
390px and 1280px. They exercise sign-in, member aliases/new guests, invalid
scores, zero versus blank, age/NAS, bottle details, manual ownership, saved
reloads, stable release IDs across score-only saves, concurrent manual edits,
guest removal, immutable publication and acknowledgement. Provider
tests use deterministic fixtures and never spend live credits.

Before calling the deployment Steve-ready, also verify the configured live
providers, a real draft/save cycle, and the complete Worker-to-Actions-to-Pages
acknowledgement path. Do not publish fabricated test ratings. Missing secrets
or unverified live provider behaviour remain explicit release blockers.
