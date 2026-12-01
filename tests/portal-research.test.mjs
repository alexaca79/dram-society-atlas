import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import worker, {passwordVerifier} from "../portal/worker.mjs";
import {runResearch, LIMITS, MODEL} from "../portal/research.mjs";
import {validateSnapshot} from "../portal/validation.mjs";

const bottleName = "Example Reserve Batch B4", url = "https://www.thewhiskyexchange.com/p/123/example";
const lines = ["ABV: 46%", "Age: 12 years", "Distillery: Example Distillery", "Region: Speyside",
  "Bottler: Independent Company", "Cask: Bourbon", "Nose: pear and honey."];
const sources = () => [{url, title: `${bottleName} | The Whisky Exchange`, content: `# ${bottleName}\n${lines.join("\n")}`, score: 0.9}];
const candidates = () => [
  {field: "abv", value: 46, quote: lines[0], url},
  {field: "ageYears", value: 12, quote: lines[1], url},
  {field: "distillery", value: "Example Distillery", quote: lines[2], url},
  {field: "origin", value: "Speyside", quote: lines[3], url},
  {field: "bottler", value: "Independent Company", quote: lines[4], url},
  {field: "cask", value: "Bourbon", quote: lines[5], url},
  {field: "flavourTags", value: "pear", quote: "pear", url},
  {field: "flavourTags", value: "honey", quote: "honey", url},
];
const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/archive.json", import.meta.url)));
function database(t) {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  for (const migration of ["0001_portal", "0002_entities", "0003_research"]) {
    db.exec(readFileSync(new URL(`../portal/migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  const prepare = (sql, params = []) => ({
    sql,
    bind: (...args) => prepare(sql, args),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({results: db.prepare(sql).all(...params)}),
    run: async () => ({meta: {changes: Number(db.prepare(sql).run(...params).changes)}}),
    execute: () => ({meta: {changes: Number(db.prepare(sql).run(...params).changes)}}),
  });
  // D1 batches execute atomically without interleaving statements from concurrent requests.
  return {prepare, async batch(statements) {
    db.exec("BEGIN");
    try {
      const results = statements.map(statement => statement.execute());
      db.exec("COMMIT"); return results;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }};
}
async function setup(t, options = {}) {
  const DB = database(t), calls = {search: [], ai: []}, pending = [], snapshot = fixture();
  const env = {DB, PASSWORD_PEPPER: "fixture-pepper-with-at-least-32-characters",
    PIPELINE_TOKEN: "fixture-pipeline-token-at-least-32-characters", TAVILY_API_KEY: "fixture-private-tavily-key",
    AI: {async run(model, input) {
      calls.ai.push({model, input});
      return options.ai ? options.ai(model, input) : {response: JSON.stringify({candidates: candidates()})};
    }}};
  env.PASSWORD_VERIFIER = await passwordVerifier("fixture-password", env.PASSWORD_PEPPER);
  if (options.unconfigured) { delete env.AI; delete env.TAVILY_API_KEY; }
  Object.assign(env, options.env ?? {});
  t.mock.method(globalThis, "fetch", async (address, init) => {
    calls.search.push({address, init, body: JSON.parse(init.body)});
    assert.equal(address, "https://api.tavily.com/search", "No other external endpoint may be fetched");
    return options.search ? options.search(address, init) : Response.json({results: sources()});
  });
  const sql = (statement, ...params) => DB.prepare(statement).bind(...params);
  await sql("INSERT INTO settings(key,value) VALUES ('import_hash','fixture')").run();
  for (const [kind, collection] of [["member", "members"], ["distillery", "distilleries"]]) {
    for (const item of snapshot[collection]) await sql("INSERT INTO catalog(kind,id,name_key,data) VALUES (?,?,?,?)",
      kind, item.id, item.name.toLowerCase(), JSON.stringify(item)).run();
  }
  for (const meeting of snapshot.meetings) await sql("INSERT INTO meetings(id,date,revision,data,published_data,research_manual_revision) VALUES (?,?,?,?,?,?)",
    meeting.id, meeting.date, meeting.revision, JSON.stringify(meeting), JSON.stringify(meeting), meeting.revision).run();
  let cookie = "";
  const ctx = {waitUntil: promise => pending.push(promise)};
  async function request(path, method = "GET", data, headers = {}) {
    const response = await worker.fetch(new Request(`https://portal.example${path}`, {method,
      headers: {"content-type": "application/json", origin: "https://portal.example", cookie, ...headers},
      ...(data === undefined ? {} : {body: JSON.stringify(data)})}), env, ctx);
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    return {status: response.status, data: await response.json()};
  }
  const login = await request("/api/login", "POST", {password: "fixture-password"}); assert.equal(login.status, 200);
  const create = async () => (await request("/api/meetings", "POST", {date: "2026-11-28"})).data;
  const sample = (number = 1) => ({id: `sample-${crypto.randomUUID()}`, number, bottle: {
    id: `bottle-${crypto.randomUUID()}`, name: bottleName, distilleryId: null, ageStatement: "unknown",
    ageYears: null, abv: null, origin: "", bottler: "", cask: "", notes: "",
  }, ratings: [{memberId: "member-a", score: 80}], averagePolicy: "ballots"});
  const save = (meeting, revision = meeting.revision) => request(`/api/meetings/${meeting.id}`, "PUT", {expectedRevision: revision, meeting});
  const get = async id => (await request(`/api/meetings/${id}`)).data;
  const status = async id => (await request(`/api/meetings/${id}/research`)).data;
  const flush = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  const retry = async () => {
    await sql("UPDATE research_jobs SET next_attempt=0 WHERE status IN ('retry','unavailable','budget_limited')").run();
    await worker.scheduled({}, env, ctx); await flush();
  };
  return {env, sql, calls, request, create, sample, save, get, status, flush, retry, ctx};
}
const deferred = () => {
  let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve};
};
async function draft(harness) {
  const meeting = await harness.create(); meeting.samples.push(harness.sample()); return meeting;
}

test("durable enrichment uses public-only bounded requests, persists private evidence and safe provenance", async t => {
  const h = await setup(t), meeting = await draft(h);
  const saved = await h.save(meeting); assert.equal(saved.status, 200); await h.flush();
  const enriched = await h.get(meeting.id), bottle = enriched.samples[0].bottle;
  assert.equal(enriched.revision, 2);
  assert.equal(bottle.abv, 46); assert.equal(bottle.ageYears, 12); assert.equal(bottle.ageStatement, "years");
  assert.equal(bottle.distilleryId, "distillery-example"); assert.deepEqual(bottle.distilleryIds, ["distillery-example"]);
  assert.equal(bottle.origin, "Speyside"); assert.equal(bottle.bottler, "Independent Company"); assert.equal(bottle.cask, "Bourbon");
  assert.equal(bottle.notes, ""); assert.deepEqual(bottle.flavourTags, ["honey", "pear"]);
  assert.deepEqual(bottle.flavourSources, [url]); assert.equal(bottle.fieldSources.abv, url);
  assert.notEqual(bottle.id, meeting.samples[0].bottle.id);
  assert.deepEqual(enriched.samples[0].ratings, meeting.samples[0].ratings);
  const status = await h.status(meeting.id);
  assert.equal(status.meetingRevision, 2); assert.equal(status.samples[0].status, "complete");
  assert.deepEqual(status.samples[0].autoFields.abv, {value: 46, url});
  assert.ok(!JSON.stringify(status).includes("quote")); assert.ok(!JSON.stringify(enriched).includes("manualFields"));
  const privateState = await h.sql("SELECT auto_fields FROM research_samples WHERE meeting_id=?", meeting.id).first();
  assert.match(privateState.auto_fields, /ABV: 46%/);
  assert.equal(h.calls.search.length, 1); assert.equal(h.calls.ai.length, 1);
  const search = h.calls.search[0].body;
  assert.equal(search.search_depth, "basic"); assert.equal(search.max_results, LIMITS.results);
  assert.equal(search.chunks_per_source, LIMITS.chunks); assert.equal(search.include_raw_content, false);
  assert.ok(search.query.startsWith(bottleName));
  assert.equal(h.calls.ai[0].model, MODEL); assert.equal(h.calls.ai[0].input.max_tokens, LIMITS.maxTokens);
  const publicInput = JSON.parse(h.calls.ai[0].input.messages[1].content);
  assert.deepEqual(Object.keys(publicInput).sort(), ["bottle", "sources"]);
  assert.equal(publicInput.bottle.name, bottleName);
  for (const secret of [meeting.id, meeting.samples[0].id, "member-a", "ratings", "fixture-password", h.env.TAVILY_API_KEY]) {
    assert.ok(!JSON.stringify(h.calls.ai[0].input).includes(secret));
    assert.ok(!JSON.stringify(search).includes(secret));
  }
  const capabilities = (await h.request("/api/catalog")).data.capabilities;
  assert.deepEqual(capabilities, {publishingConfigured: false, researchConfigured: true});
});
test("unchanged names are deduplicated; forging provenance cannot replace authoritative fields", async t => {
  const h = await setup(t), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  const fresh = await h.get(meeting.id);
  Object.assign(fresh.samples[0].bottle, {fieldSources: {abv: "https://forged.example/"},
    flavourTags: ["smoke"], flavourSources: ["https://forged.example/"],
    research: {quote: "forged"}, autoFields: {abv: {value: 99, url}}});
  const saved = await h.save(fresh); assert.equal(saved.status, 200); await h.flush();
  assert.equal(h.calls.search.length, 1);
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_jobs").first()).n, 1);
  const bottle = (await h.get(meeting.id)).samples[0].bottle;
  assert.equal(bottle.fieldSources.abv, url);
  assert.deepEqual(bottle.flavourTags, ["honey", "pear"]);
  assert.ok(!JSON.stringify(bottle).includes("forged"));
});
test("explicit manual blanks, unknown ages, manual values and notes cannot be overwritten", async t => {
  const h = await setup(t), meeting = await draft(h), bottle = meeting.samples[0].bottle;
  Object.assign(bottle, {abv: 55, origin: "Ireland", notes: "My own note",
    manualFields: ["distilleryId", "ageStatement", "cask", "bottler"]});
  assert.equal((await h.save(meeting)).status, 200); await h.flush();
  const after = (await h.get(meeting.id)).samples[0].bottle;
  assert.equal(after.abv, 55); assert.equal(after.origin, "Ireland");
  assert.equal(after.distilleryId, null); assert.equal(after.ageStatement, "unknown"); assert.equal(after.ageYears, null);
  assert.equal(after.cask, ""); assert.equal(after.bottler, ""); assert.equal(after.notes, "My own note");
  assert.equal(after.flavourTags, undefined); assert.equal(after.manualFields, undefined);
  assert.deepEqual((await h.status(meeting.id)).samples[0].autoFields, {});
});
test("selected known releases retain unknown metadata and do not queue research", async t => {
  const h = await setup(t), meeting = await h.create(), sample = h.sample();
  sample.bottle = structuredClone(fixture().meetings[0].samples[0].bottle);
  meeting.samples.push(sample); assert.equal((await h.save(meeting)).status, 200); await h.flush();
  assert.equal(h.calls.search.length, 0);
  assert.equal((await h.status(meeting.id)).samples[0].status, "idle");
  assert.equal((await h.get(meeting.id)).samples[0].bottle.cask, "");
});
test("selecting a catalog release after enrichment never clears coincidentally matching values", async t => {
  const h = await setup(t), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  const edited = await h.get(meeting.id);
  const selected = structuredClone(fixture().meetings[0].samples[0].bottle);
  edited.samples[0].bottle = selected;
  const saved = await h.save(edited); assert.equal(saved.status, 200); await h.flush();
  assert.deepEqual(saved.data.samples[0].bottle, selected);
  assert.equal(h.calls.search.length, 1);
});
test("selecting a researched release carries only authoritative annotations and remains unenriched", async t => {
  const h = await setup(t), first = await draft(h);
  await h.save(first); await h.flush();
  const researched = (await h.get(first.id)).samples[0].bottle;
  const second = await draft(h); second.samples[0].bottle = structuredClone(researched);
  second.samples[0].bottle.fieldSources.abv = "https://forged.example/";
  const selected = await h.save(second); await h.flush();
  assert.equal(selected.status, 200);
  assert.deepEqual(selected.data.samples[0].bottle, researched);
  const resaved = await h.save(selected.data); await h.flush();
  assert.deepEqual(resaved.data.samples[0].bottle, researched);
  assert.equal(h.calls.search.length, 1);
  assert.equal((await h.status(second.id)).samples[0].status, "idle");
});
test("unknown distillery names are safe suggestions and never create catalog entries", async t => {
  const h = await setup(t, {
    search: () => Response.json({results: [{url, title: bottleName, content: `# ${bottleName}\nDistillery: New Distillery`}]}),
    ai: () => ({response: JSON.stringify({candidates: [{field: "distillery", value: "New Distillery", quote: "Distillery: New Distillery", url}]})}),
  });
  const meeting = await draft(h); await h.save(meeting); await h.flush();
  const result = (await h.status(meeting.id)).samples[0];
  assert.equal(result.status, "complete");
  assert.deepEqual(result.suggestions, [{field: "distillery", value: "New Distillery", url}]);
  assert.equal((await h.get(meeting.id)).samples[0].bottle.distilleryId, null);
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM catalog WHERE kind='distillery'").first()).n, 1);
});
test("unconfigured providers never break saves; cron resumes durable jobs after configuration", async t => {
  const h = await setup(t, {unconfigured: true}), meeting = await draft(h);
  assert.equal((await h.save(meeting)).status, 200); await h.flush();
  let state = (await h.status(meeting.id)).samples[0];
  assert.equal(state.status, "unavailable"); assert.match(state.error, /configure Workers AI and TAVILY_API_KEY/);
  assert.equal(h.calls.search.length, 0);
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_reservations").first()).n, 0);
  assert.equal((await h.request("/api/catalog")).data.capabilities.researchConfigured, false);
  h.env.TAVILY_API_KEY = "configured-later";
  h.env.AI = {run: async () => ({response: JSON.stringify({candidates: candidates()})})};
  await h.retry();
  state = (await h.status(meeting.id)).samples[0]; assert.equal(state.status, "complete");
  assert.equal((await h.get(meeting.id)).samples[0].bottle.abv, 46);
});
test("daily and monthly budgets defer without spending or attempts, and resume at reset", async t => {
  for (const period of ["DAILY", "MONTHLY"]) {
    const h = await setup(t, {env: {[`RESEARCH_TAVILY_${period}_LIMIT`]: 0}}), meeting = await draft(h);
    await h.save(meeting); await h.flush();
    assert.equal((await h.status(meeting.id)).samples[0].status, "budget_limited");
    assert.equal(h.calls.search.length, 0);
    const job = await h.sql("SELECT search_attempts,next_attempt FROM research_jobs").first();
    assert.equal(job.search_attempts, 0); assert.ok(job.next_attempt > Date.now() / 1000);
    h.env[`RESEARCH_TAVILY_${period}_LIMIT`] = 1; await h.retry();
    assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
    assert.equal(h.calls.search.length, 1);
  }
});
test("AI budget retry reuses cached Tavily excerpts rather than spending another credit", async t => {
  const h = await setup(t, {env: {RESEARCH_AI_DAILY_LIMIT: 0}}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  assert.equal((await h.status(meeting.id)).samples[0].status, "budget_limited");
  assert.equal(h.calls.search.length, 1); assert.equal(h.calls.ai.length, 0);
  h.env.RESEARCH_AI_DAILY_LIMIT = 1; await h.retry();
  assert.equal(h.calls.search.length, 1); assert.equal(h.calls.ai.length, 1);
  assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
});
test("concurrent workers claim once and persistent budget reservations cannot exceed a cap", async t => {
  const h = await setup(t, {env: {RESEARCH_TAVILY_DAILY_LIMIT: 1}}), a = await draft(h), b = await draft(h);
  await Promise.all([h.save(a), h.save(b)]); await h.flush();
  await Promise.all([runResearch(h.env), runResearch(h.env)]);
  assert.equal(h.calls.search.length, 1);
  assert.deepEqual([(await h.status(a.id)).samples[0].status, (await h.status(b.id)).samples[0].status].sort(), ["budget_limited", "complete"]);
  const usage = await h.sql("SELECT used FROM research_usage WHERE provider='tavily' AND length(period)=10").first();
  assert.equal(usage.used, 1);
});
test("environment limits can lower but never raise hard free-tier request caps", async t => {
  const h = await setup(t, {env: {RESEARCH_TAVILY_DAILY_LIMIT: 999999, RESEARCH_AI_DAILY_LIMIT: 999999}});
  const day = new Date().toISOString().slice(0, 10);
  await h.sql("INSERT INTO research_usage(provider,period,used) VALUES ('tavily',?,?)", day, LIMITS.tavilyDaily).run();
  const meeting = await draft(h); await h.save(meeting); await h.flush();
  assert.equal(h.calls.search.length, 0); assert.equal((await h.status(meeting.id)).samples[0].status, "budget_limited");
});
test("quota failures are explicit, persist charged reservations, and stop at bounded retry limit", async t => {
  const h = await setup(t, {search: () => Response.json({error: "private quota details"}, {status: 429})}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  let state = (await h.status(meeting.id)).samples[0];
  assert.equal(state.status, "retry"); assert.match(state.error, /Tavily.*quota/); assert.ok(!state.error.includes("private"));
  for (let i = 1; i < LIMITS.attempts; i++) await h.retry();
  state = (await h.status(meeting.id)).samples[0];
  assert.equal(state.status, "failed"); assert.match(state.error, /bounded retry limit/);
  await h.retry(); assert.equal(h.calls.search.length, LIMITS.attempts);
  const reservations = await h.sql("SELECT COUNT(*) AS n FROM research_reservations WHERE provider='tavily'").first();
  assert.equal(reservations.n, LIMITS.attempts);
});
test("AI quota errors retry the same evidence without leaking provider errors or repeating search", async t => {
  let fail = true;
  const h = await setup(t, {ai: () => {
    if (fail) throw Object.assign(new Error("private neuron quota details"), {status: 429});
    return {response: JSON.stringify({candidates: candidates()})};
  }}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  assert.equal((await h.status(meeting.id)).samples[0].status, "retry");
  assert.match((await h.status(meeting.id)).samples[0].error, /Workers AI.*quota/);
  fail = false; await h.retry();
  assert.equal(h.calls.search.length, 1); assert.equal(h.calls.ai.length, 2);
  assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
});
test("network failures and oversized responses are explicit retriable failures", async t => {
  for (const search of [
    () => { throw new Error("private network details"); },
    () => new Response("x".repeat(LIMITS.responseBytes + 1)),
    () => new Response("{", {headers: {"content-type": "application/json"}}),
  ]) {
    const h = await setup(t, {search}), meeting = await draft(h);
    await h.save(meeting); await h.flush();
    const state = (await h.status(meeting.id)).samples[0];
    assert.equal(state.status, "retry"); assert.ok(state.error); assert.ok(!state.error.includes("private"));
    assert.equal(h.calls.ai.length, 0);
  }
});
test("provider timeouts abort bounded work, keep charged reservations and retry explicitly", async t => {
  for (const provider of ["search", "ai"]) {
    const started = deferred();
    const h = await setup(t, {[provider]: async () => { started.resolve(); return new Promise(() => {}); }}), meeting = await draft(h);
    t.mock.timers.enable({apis: ["setTimeout"]});
    await h.save(meeting); await started.promise;
    t.mock.timers.tick(provider === "search" ? LIMITS.searchTimeout : LIMITS.aiTimeout);
    await h.flush();
    const state = (await h.status(meeting.id)).samples[0];
    assert.equal(state.status, "retry"); assert.match(state.error, /timed out/);
    assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_reservations WHERE provider=?", provider === "search" ? "tavily" : "ai").first()).n, 1);
    if (provider === "search") assert.equal(h.calls.search[0].init.signal.aborted, true);
    t.mock.timers.reset();
  }
});
test("oversized AI output fails explicitly without becoming annotations", async t => {
  const h = await setup(t, {ai: () => ({response: "x".repeat(LIMITS.outputChars + 1)})}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  assert.equal((await h.status(meeting.id)).samples[0].status, "retry");
  assert.equal((await h.get(meeting.id)).samples[0].bottle.abv, null);
});
test("Workers AI structured JSON responses pass the same deterministic verifier", async t => {
  const h = await setup(t, {ai: () => ({response: {candidates: candidates()}})}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
  assert.equal((await h.get(meeting.id)).samples[0].bottle.abv, 46);
});
test("invalid or fabricated AI output is retried or withheld, never silently applied", async t => {
  const h = await setup(t, {ai: () => ({response: "not json"})}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  assert.equal((await h.status(meeting.id)).samples[0].status, "retry");
  h.env.AI.run = async () => ({response: JSON.stringify({candidates: [{field: "abv", value: 50, url, quote: "ABV: 50%"}]})});
  await h.retry();
  assert.equal((await h.status(meeting.id)).samples[0].status, "no_evidence");
  assert.equal((await h.get(meeting.id)).samples[0].bottle.abv, null);
});
test("search results about other bottles never reach AI or become evidence", async t => {
  const h = await setup(t, {search: () => Response.json({results: [
    {title: "Example Reserve 18 Year Old", url, content: "ABV: 46%"},
    {title: `${bottleName} Cask Strength`, url, content: "ABV: 58%"},
    {title: bottleName, url, raw_content: "ABV: 46%"},
  ]})}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  assert.equal(h.calls.ai.length, 0);
  assert.equal((await h.status(meeting.id)).samples[0].status, "no_evidence");
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_reservations WHERE provider='ai'").first()).n, 0);
});
test("only matching pages are sent to AI, and OpenAI-style fenced responses are parsed", async t => {
  const other = {url: "https://shop.example/other", title: "Example Reserve 18 Year Old", content: "ABV: 40%"};
  const h = await setup(t, {search: () => Response.json({results: [other, ...sources()]}),
    ai: () => ({choices: [{message: {content: `\`\`\`json\n${JSON.stringify({candidates: candidates()})}\n\`\`\``}}]})});
  const meeting = await draft(h); await h.save(meeting); await h.flush();
  const sent = JSON.parse(h.calls.ai[0].input.messages[1].content).sources;
  assert.deepEqual(sent.map(source => source.url), [url]);
  assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
  const bottle = (await h.get(meeting.id)).samples[0].bottle;
  assert.equal(bottle.abv, 46); assert.equal(bottle.origin, "Speyside");
});
test("manual edits during in-flight research preserve explicit blanks and ratings", async t => {
  const started = deferred(), release = deferred();
  const h = await setup(t, {ai: async () => { started.resolve(); await release.promise; return {response: JSON.stringify({candidates: candidates()})}; }});
  const meeting = await draft(h), initial = await h.save(meeting); await started.promise;
  const editing = initial.data; editing.samples[0].bottle.manualFields = ["abv", "ageYears", "notes"];
  editing.samples[0].bottle.notes = "Steve's manual note"; editing.samples[0].ratings[0].score = 99;
  assert.equal((await h.save(editing)).status, 200);
  release.resolve(); await h.flush();
  const after = await h.get(meeting.id);
  assert.equal(after.samples[0].bottle.abv, null); assert.equal(after.samples[0].bottle.ageYears, null);
  assert.equal(after.samples[0].bottle.ageStatement, "unknown"); assert.equal(after.samples[0].bottle.notes, "Steve's manual note");
  assert.equal(after.samples[0].bottle.flavourTags, undefined); assert.equal(after.samples[0].ratings[0].score, 99);
  assert.equal(after.samples[0].bottle.origin, "Speyside");
});
test("auto-only revision rebase preserves unsaved edits without forcing reload; user conflicts remain 409", async t => {
  const h = await setup(t), meeting = await draft(h), initial = await h.save(meeting);
  const editing = structuredClone(initial.data);
  editing.samples[0].bottle.manualFields = ["abv", "notes"];
  editing.samples[0].bottle.notes = "Unsaved note"; editing.samples[0].ratings[0].score = 91;
  await h.flush(); assert.equal((await h.get(meeting.id)).revision, 2);
  const rebased = await h.save(editing, 1); assert.equal(rebased.status, 200); await h.flush();
  assert.equal(rebased.data.revision, 3);
  const after = rebased.data.samples[0];
  assert.equal(after.bottle.abv, null); assert.equal(after.bottle.ageYears, 12); assert.equal(after.bottle.ageStatement, "years");
  assert.equal(after.bottle.notes, "Unsaved note"); assert.equal(after.ratings[0].score, 91);
  assert.equal(after.bottle.fieldSources.abv, undefined);
  assert.equal((await h.save(editing, 1)).status, 409);
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_draft_bases WHERE meeting_id=?", meeting.id).first()).n, 0);
});
test("CAS collisions retain verified results durably and retry application without new provider calls", async t => {
  const started = deferred(), release = deferred();
  const h = await setup(t, {ai: async () => { started.resolve(); await release.promise; return {response: JSON.stringify({candidates: candidates()})}; }});
  const meeting = await draft(h); await h.save(meeting); await started.promise;
  const originalBatch = h.env.DB.batch.bind(h.env.DB);
  let collisions = 0;
  h.env.DB.batch = async statements => {
    if (collisions < 3 && statements[0].sql.startsWith("UPDATE meetings SET data=?,revision=?")) {
      collisions++;
      const editing = await h.get(meeting.id);
      editing.samples[0].ratings[0].score = 80 + collisions;
      assert.equal((await h.save(editing)).status, 200);
    }
    return originalBatch(statements);
  };
  release.resolve(); await h.flush();
  assert.equal(collisions, 3); assert.equal((await h.status(meeting.id)).samples[0].status, "retry");
  assert.ok((await h.sql("SELECT result FROM research_jobs").first()).result);
  await h.retry();
  const after = await h.get(meeting.id);
  assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
  assert.equal(after.samples[0].ratings[0].score, 83); assert.equal(after.samples[0].bottle.abv, 46);
  assert.equal(h.calls.search.length, 1); assert.equal(h.calls.ai.length, 1);
});
test("stale generations cannot apply results after a new name, release, or sample removal", async t => {
  for (const change of ["name", "release", "remove"]) {
    const started = deferred(), release = deferred();
    const h = await setup(t, {ai: async () => { started.resolve(); await release.promise; return {response: JSON.stringify({candidates: candidates()})}; }});
    const meeting = await draft(h), initial = await h.save(meeting); await started.promise;
    const edit = initial.data;
    if (change === "remove") edit.samples = [];
    else edit.samples[0].bottle[change] = change === "name" ? "Different Bottle 18" : "2025";
    delete h.env.AI;
    assert.equal((await h.save(edit)).status, 200);
    release.resolve(); await h.flush();
    const after = await h.get(meeting.id);
    if (change !== "remove") assert.equal(after.samples[0].bottle.abv, null);
    else assert.deepEqual(after.samples, []);
    assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_jobs WHERE status='stale'").first()).n, 1);
  }
});
test("renaming after completion invalidates auto evidence and forks identity", async t => {
  const h = await setup(t), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  const edited = await h.get(meeting.id), priorId = edited.samples[0].bottle.id;
  edited.samples[0].bottle.name = "Different Bottle 18"; delete h.env.AI;
  const saved = await h.save(edited); assert.equal(saved.status, 200); await h.flush();
  const bottle = saved.data.samples[0].bottle;
  assert.notEqual(bottle.id, priorId); assert.equal(bottle.abv, null); assert.equal(bottle.ageYears, null);
  assert.equal(bottle.ageStatement, "unknown"); assert.equal(bottle.fieldSources, undefined); assert.equal(bottle.flavourTags, undefined);
  assert.deepEqual((await h.status(meeting.id)).samples[0].autoFields, {});
});
test("simultaneous user saves use SQL CAS for both drafts and manual ownership", async t => {
  const h = await setup(t, {unconfigured: true}), meeting = await draft(h), initial = await h.save(meeting); await h.flush();
  const left = structuredClone(initial.data), right = structuredClone(initial.data);
  left.samples[0].bottle.abv = 50; left.samples[0].bottle.manualFields = ["abv"];
  right.samples[0].bottle.origin = "Ireland"; right.samples[0].bottle.manualFields = ["origin"];
  const outcomes = await Promise.all([h.save(left), h.save(right)]); await h.flush();
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 409]);
  const winner = outcomes.find(result => result.status === 200).data;
  assert.deepEqual(await h.get(meeting.id), winner);
  const state = await h.sql("SELECT manual_fields FROM research_samples WHERE meeting_id=?", meeting.id).first();
  const manual = JSON.parse(state.manual_fields);
  assert.equal(manual.includes("abv"), winner.samples[0].bottle.abv === 50);
  assert.equal(manual.includes("origin"), winner.samples[0].bottle.origin === "Ireland");
});
test("concurrent new products cannot reuse one client ID for contradictory releases", async t => {
  const h = await setup(t, {unconfigured: true}), left = await draft(h), right = await draft(h);
  left.samples[0].bottle.id = "shared-client-product"; right.samples[0].bottle.id = "shared-client-product";
  right.samples[0].bottle.name = "A different release 18";
  const saved = await Promise.all([h.save(left), h.save(right)]); await h.flush();
  assert.ok(saved.every(result => result.status === 200));
  assert.notEqual(saved[0].data.samples[0].bottle.id, saved[1].data.samples[0].bottle.id);
});
test("maximum-size meetings persist all deduplicated jobs in one bounded five-statement batch", async t => {
  const h = await setup(t, {unconfigured: true}), meeting = await h.create(), sizes = [];
  meeting.samples = Array.from({length: 100}, (_, index) => h.sample(index + 1));
  const originalBatch = h.env.DB.batch.bind(h.env.DB);
  h.env.DB.batch = statements => { sizes.push(statements.length); return originalBatch(statements); };
  const saved = await h.save(meeting); await h.flush();
  assert.equal(saved.status, 200); assert.deepEqual(sizes, [5]);
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_jobs").first()).n, 100);
  assert.equal((await h.sql("SELECT COUNT(*) AS n FROM research_samples").first()).n, 100);
});
test("expired leases recover with no lost reservation or duplicate concurrent attempt", async t => {
  const h = await setup(t, {unconfigured: true}), meeting = await draft(h);
  await h.save(meeting); await h.flush();
  await h.sql("UPDATE research_jobs SET status='running',lease_token='expired',lease_until=0,search_attempts=1").run();
  const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  const job = await h.sql("SELECT id FROM research_jobs").first();
  await h.sql("INSERT INTO research_reservations(id,job_id,provider,created_at) VALUES ('prior-attempt',?,'tavily',0)", job.id).run();
  for (const period of [day, month]) await h.sql("INSERT INTO research_usage(provider,period,used) VALUES ('tavily',?,1)", period).run();
  h.env.AI = {run: async () => ({response: JSON.stringify({candidates: candidates()})})}; h.env.TAVILY_API_KEY = "configured";
  await Promise.all([runResearch(h.env), runResearch(h.env)]);
  assert.equal(h.calls.search.length, 1); assert.equal((await h.status(meeting.id)).samples[0].status, "complete");
  assert.equal((await h.sql("SELECT used FROM research_usage WHERE provider='tavily' AND period=?", day).first()).used, 2);
  assert.equal((await h.sql("SELECT search_attempts FROM research_jobs").first()).search_attempts, 2);
});
test("shared product edits fork IDs, preserve ballots and cannot mutate approved snapshots", async t => {
  const h = await setup(t), oldMeeting = fixture().meetings[0];
  const approved = await h.request(`/api/meetings/${oldMeeting.id}/publish`, "POST", {expectedRevision: 1, idempotencyKey: "immutable-before-research"});
  assert.equal(approved.status, 202); await h.flush();
  const exportHeaders = {authorization: `Bearer ${h.env.PIPELINE_TOKEN}`};
  const original = (await h.request(`/api/automation/export?revision=${approved.data.id}`, "GET", undefined, exportHeaders)).data;
  const edit = await h.get(oldMeeting.id);
  edit.samples[0].bottle.name = bottleName;
  edit.samples[0].bottle.ageStatement = "unknown"; edit.samples[0].bottle.ageYears = null;
  edit.samples[0].bottle.abv = null; edit.samples[0].bottle.distilleryId = null; edit.samples[0].bottle.origin = "";
  const saved = await h.save(edit); assert.equal(saved.status, 200); await h.flush();
  const researched = await h.get(edit.id);
  assert.notEqual(researched.samples[0].bottle.id, oldMeeting.samples[0].bottle.id);
  assert.deepEqual(researched.samples[0].ratings, oldMeeting.samples[0].ratings);
  const exported = (await h.request(`/api/automation/export?revision=${approved.data.id}`, "GET", undefined, exportHeaders)).data;
  assert.deepEqual(exported, original); validateSnapshot(exported);
  assert.equal(JSON.parse((await h.sql("SELECT published_data FROM meetings WHERE id=?", edit.id).first()).published_data).samples[0].bottle.name, "Example 12");
  const next = await h.request(`/api/meetings/${edit.id}/publish`, "POST", {expectedRevision: researched.revision, idempotencyKey: "after-research"});
  assert.equal(next.status, 202); await h.flush();
  const publicAfter = (await h.request(`/api/automation/export?revision=${next.data.id}`, "GET", undefined, exportHeaders)).data;
  assert.ok(!JSON.stringify(publicAfter).includes("manualFields")); assert.ok(!JSON.stringify(publicAfter).includes('"quote"'));
  validateSnapshot(publicAfter);
});
test("research status requires authentication and returns explicit missing-meeting errors", async t => {
  const h = await setup(t);
  assert.equal((await h.request("/api/meetings/missing/research")).status, 404);
  await h.request("/api/logout", "POST", {});
  assert.equal((await h.request("/api/meetings/meeting-example/research")).status, 401);
});
