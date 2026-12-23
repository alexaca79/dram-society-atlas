import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import worker, {passwordVerifier} from "../portal/worker.mjs";
import {validateSnapshot} from "../portal/validation.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/archive.json", import.meta.url)));
test("entity migration preserves an existing populated catalog", t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec(readFileSync(new URL("../portal/migrations/0001_portal.sql", import.meta.url), "utf8"));
  const original = JSON.stringify({id: "existing", name: "Existing member", aliases: ["Alias"]});
  db.prepare("INSERT INTO catalog(kind,id,name_key,data) VALUES ('member','existing','existing member',?)").run(original);
  db.exec(readFileSync(new URL("../portal/migrations/0002_entities.sql", import.meta.url), "utf8"));
  assert.equal(db.prepare("SELECT data FROM catalog WHERE id='existing'").get().data, original);
  assert.doesNotThrow(() => db.prepare("INSERT INTO catalog(kind,id,name_key,data) VALUES ('organization','new','new','{}')").run());
});
function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../portal/migrations/0001_portal.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../portal/migrations/0002_entities.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../portal/migrations/0003_research.sql", import.meta.url), "utf8"));
  const prepare = (sql, params = []) => ({
    bind: (...args) => prepare(sql, args),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({results: db.prepare(sql).all(...params)}),
    run: async () => ({meta: {changes: Number(db.prepare(sql).run(...params).changes)}}),
  });
  return {prepare, async batch(statements) {
    db.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      db.exec("COMMIT"); return results;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }, close: () => db.close()};
}
async function setup(t) {
  const DB = database(); t.after(() => DB.close());
  const env = {DB, PASSWORD_PEPPER: "fixture-pepper-with-at-least-32-characters",
    PIPELINE_TOKEN: "fixture-pipeline-token-at-least-32-characters", IMPORT_TOKEN: "fixture-import-token-at-least-32-characters",
    GITHUB_REPOSITORY: "example/ledger"};
  env.PASSWORD_VERIFIER = await passwordVerifier("fixture-password", env.PASSWORD_PEPPER);
  let cookie = "";
  const pending = [];
  const ctx = {waitUntil: promise => pending.push(promise)};
  async function request(path, method = "GET", data, headers = {}) {
    const response = await worker.fetch(new Request(`https://portal.example${path}`, {
      method, headers: {origin: "https://portal.example", "content-type": "application/json", cookie, ...headers},
      ...(data === undefined ? {} : {body: JSON.stringify(data)}),
    }), env, ctx);
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    return {status: response.status, data: await response.json(), headers: response.headers};
  }
  return {env, request, flush: async () => { await Promise.all(pending.splice(0)); }};
}

test("snapshot fixture validates; invalid/duplicate ratings do not", () => {
  validateSnapshot(fixture());
  for (const score of [-1, 101, "80", true]) {
    const snapshot = fixture(); snapshot.meetings[0].samples[0].ratings[0].score = score;
    assert.throws(() => validateSnapshot(snapshot));
  }
});
test("entity catalogs persist, aliases cannot duplicate, and broken links reject saves", async t => {
  const {request, env} = await setup(t);
  const snapshot = fixture();
  snapshot.brands = [{id: "example-brand", name: "Example Brand", aliases: ["Old spelling"]}];
  snapshot.organizations = [{id: "example-company", name: "Independent Company", aliases: []}];
  await request("/api/automation/import", "POST", {snapshot, review: {approved: true, unresolved: 0}},
    {authorization: `Bearer ${env.IMPORT_TOKEN}`});
  await request("/api/login", "POST", {password: "fixture-password"});
  assert.equal((await request("/api/catalog")).data.brands[0].name, "Example Brand");
  assert.equal((await request("/api/brands", "POST", {name: "Old spelling"})).status, 409);
  const created = await request("/api/organizations", "POST", {name: "New Bottler"});
  assert.equal(created.status, 201);
  const meeting = fixture().meetings[0];
  Object.assign(meeting.samples[0].bottle, {brandId: "example-brand", bottlerId: created.data.id});
  assert.equal((await request("/api/meetings/meeting-example", "PUT", {expectedRevision: 1, meeting})).status, 200);
  meeting.samples[0].bottle.bottlerId = "missing";
  assert.equal((await request("/api/meetings/meeting-example", "PUT", {expectedRevision: 2, meeting})).status, 400);
});
test("server authentication, origin rejection, rotation and explicit errors", async t => {
  const {request, env} = await setup(t);
  assert.equal((await request("/api/catalog")).status, 401);
  assert.equal((await request("/api/login", "POST", {password: "fixture-password"}, {origin: "https://evil.example"})).status, 403);
  assert.equal((await request("/api/login", "POST", null)).status, 400);
  assert.equal((await request("/api/login", "POST", {password: "wrong"})).status, 401);
  const login = await request("/api/login", "POST", {password: "fixture-password"});
  assert.match(login.headers.get("set-cookie"), /Secure; HttpOnly; SameSite=Strict/);
  assert.equal((await request("/api/session")).data.authenticated, true);
  assert.equal((await request("/api/meetings", "POST", {date: "2026-11-27"})).data.code, "migration_pending");
  env.PASSWORD_VERIFIER = "0".repeat(64);
  assert.equal((await request("/api/session")).data.authenticated, false);
});
test("approved import, immutable export, edit conflicts and idempotent publish", async t => {
  const {request, env, flush} = await setup(t);
  const token = {authorization: `Bearer ${env.IMPORT_TOKEN}`};
  assert.equal((await request("/api/automation/import", "POST", {snapshot: fixture(), review: {approved: false, unresolved: 1}}, token)).status, 400);
  const body = {snapshot: fixture(), review: {approved: true, unresolved: 0}};
  const imported = await request("/api/automation/import", "POST", body, token);
  assert.equal(imported.status, 200);
  assert.equal((await request("/api/automation/import", "POST", body, token)).data.unchanged, true);
  const exportHeaders = {authorization: `Bearer ${env.PIPELINE_TOKEN}`};
  assert.equal((await request("/api/automation/export", "GET", undefined, token)).status, 401);
  const original = (await request("/api/automation/export", "GET", undefined, exportHeaders)).data;
  await request("/api/login", "POST", {password: "fixture-password"});
  assert.equal((await request("/api/catalog")).data.bottles[0].notes, "");
  const meeting = fixture().meetings[0];
  meeting.samples[0].ratings[0].score = 75;
  assert.equal((await request(`/api/meetings/${meeting.id}`, "PUT", {expectedRevision: 0, meeting})).status, 409);
  const saved = await request(`/api/meetings/${meeting.id}`, "PUT", {expectedRevision: 1, meeting});
  assert.equal(saved.data.revision, 2);
  assert.equal((await request("/api/automation/export", "GET", undefined, exportHeaders)).data.meetings[0].samples[0].ratings[0].score, 0);
  const published = await request(`/api/meetings/${meeting.id}/publish`, "POST", {expectedRevision: 2, idempotencyKey: "fixture-publish"});
  assert.equal(published.status, 202);
  await flush();
  const repeat = await request(`/api/meetings/${meeting.id}/publish`, "POST", {expectedRevision: 2, idempotencyKey: "fixture-publish"});
  assert.equal(repeat.data.id, published.data.id);
  assert.equal(repeat.data.status, "failed");
  const exported = (await request(`/api/automation/export?revision=${original.revision}`, "GET", undefined, exportHeaders)).data;
  assert.equal(exported.meetings[0].samples[0].ratings[0].score, 0);
  const changed = (await request(`/api/automation/export?revision=${published.data.id}`, "GET", undefined, exportHeaders)).data;
  changed.meetings[0].samples[0].ratings[0].score = 99;
  assert.equal((await request(`/api/automation/jobs/${published.data.id}/status`, "POST", {status: "published", snapshot: changed}, exportHeaders)).status, 400);
});

test("successful dispatch and acknowledgement preserve later drafts and cannot regress", async t => {
  const {request, env, flush} = await setup(t);
  const originalFetch = globalThis.fetch;
  const dispatches = [];
  globalThis.fetch = async (url, options) => {
    dispatches.push({url, body: JSON.parse(options.body)});
    return new Response(null, {status: 204});
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  env.GITHUB_TOKEN = "fixture-token-not-a-real-github-credential";
  await request("/api/automation/import", "POST", {snapshot: fixture(), review: {approved: true, unresolved: 0}}, {authorization: `Bearer ${env.IMPORT_TOKEN}`});
  await request("/api/login", "POST", {password: "fixture-password"});
  const publication = await request("/api/meetings/meeting-example/publish", "POST", {expectedRevision: 1, idempotencyKey: "successful-publication"});
  await flush();
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].body.ref, "main");
  assert.equal(dispatches[0].body.inputs.publication_id, publication.data.id);
  const laterDraft = fixture().meetings[0];
  laterDraft.samples[0].ratings[0].score = 70;
  assert.equal((await request("/api/meetings/meeting-example", "PUT", {expectedRevision: 1, meeting: laterDraft})).status, 200);
  const headers = {authorization: `Bearer ${env.PIPELINE_TOKEN}`};
  const frozen = (await request(`/api/automation/export?revision=${publication.data.id}`, "GET", undefined, headers)).data;
  frozen.meetings[0].samples[0].bottle.profile = {Fruit: ["pear"]};
  const acknowledged = await request(`/api/automation/jobs/${publication.data.id}/status`, "POST", {
    status: "published", snapshot: frozen, runUrl: "https://github.com/example/ledger/actions/runs/1",
  }, headers);
  assert.equal(acknowledged.data.status, "published");
  assert.equal((await request("/api/meetings/meeting-example")).data.samples[0].ratings[0].score, 70);
  assert.equal((await request(`/api/automation/jobs/${publication.data.id}/status`, "POST", {status: "failed", error: "Late callback"}, headers)).data.status, "published");
});

test("cleaned whisky facts are written back to D1: facts only, published jobs only, ballots untouched, repeatable", async t => {
  const {request, env} = await setup(t);
  const importer = {authorization: `Bearer ${env.IMPORT_TOKEN}`}, pipeline = {authorization: `Bearer ${env.PIPELINE_TOKEN}`};
  const raw = fixture(), second = structuredClone(raw.meetings[0]);
  Object.assign(second, {id: "meeting-two", date: "2026-12-18"});
  second.samples[0].id = "sample-two";
  second.samples[0].bottle = {...structuredClone(raw.meetings[0].samples[0].bottle), id: "bottle-twin", notes: "Second pour"};
  raw.meetings.push(second);
  const job = (await request("/api/automation/import", "POST", {snapshot: raw, review: {approved: true, unresolved: 0}}, importer)).data.revision;
  const exported = async () => (await request(`/api/automation/export?revision=${job}`, "GET", undefined, pipeline)).data;
  const cleaned = await exported();
  cleaned.distilleries.push({id: "distillery-new", name: "Brand New", aliases: []});
  const survivor = cleaned.meetings[0].samples[0].bottle;
  Object.assign(survivor, {name: "Example 12 Year", category: "single-malt", region: "Speyside", distilleryId: "distillery-new", distilleryIds: ["distillery-new"]});
  cleaned.meetings[1].samples[0].bottle = {...structuredClone(survivor), notes: "Second pour"};
  const facts = {snapshot: cleaned, merges: [{sampleId: "sample-two", from: "bottle-twin", into: "bottle-example"}]};
  const write = (body = facts, headers = pipeline, id = job) => request(`/api/automation/jobs/${id}/facts`, "POST", body, headers);

  assert.equal((await write(facts, importer)).status, 401);
  assert.equal((await write()).status, 409);
  await request(`/api/automation/jobs/${job}/status`, "POST", {status: "published"}, pipeline);
  const tampered = structuredClone(facts);
  tampered.snapshot.meetings[0].samples[0].ratings[0].score = 1;
  assert.equal((await write(tampered)).status, 409);
  assert.equal((await write({...facts, snapshot: {...cleaned, revision: "another"}})).status, 409);
  await request("/api/login", "POST", {password: "fixture-password"});
  assert.equal((await request("/api/meetings/meeting-two")).data.samples[0].bottle.id, "bottle-twin");

  const written = await write();
  assert.deepEqual(written.data, {revision: job, meetings: 2, samples: 2, distilleries: 1, unchanged: false});
  const meetings = await Promise.all(["meeting-example", "meeting-two"].map(async id => (await request(`/api/meetings/${id}`)).data));
  assert.deepEqual(meetings.map(meeting => [meeting.revision, meeting.samples[0].bottle.id, meeting.samples[0].bottle.name, meeting.samples[0].bottle.notes]),
    [[1, "bottle-example", "Example 12 Year", "Pear and honey"], [1, "bottle-example", "Example 12 Year", "Second pour"]]);
  assert.deepEqual(meetings.map(meeting => meeting.samples[0].ratings), [raw.meetings[0].samples[0].ratings, raw.meetings[1].samples[0].ratings]);
  const published = JSON.parse((await env.DB.prepare("SELECT published_data FROM meetings WHERE id='meeting-two'").first()).published_data);
  assert.equal(published.samples[0].bottle.category, "single-malt");
  assert.ok((await request("/api/catalog")).data.distilleries.some(item => item.name === "Brand New"));
  assert.equal((await exported()).meetings[1].samples[0].bottle.id, "bottle-example");

  assert.deepEqual((await write()).data, {revision: job, meetings: 0, samples: 0, distilleries: 0, unchanged: true});
});

test("an explicit distillery alias removes the duplicate and remaps stored references safely", async t => {
  const {request, env} = await setup(t);
  const importer = {authorization: `Bearer ${env.IMPORT_TOKEN}`}, pipeline = {authorization: `Bearer ${env.PIPELINE_TOKEN}`};
  const raw = fixture(), canonical = raw.distilleries[0];
  const legacy = {id: "distillery-legacy", name: "Legacy Example Distillery", aliases: []};
  raw.distilleries.push(legacy);
  const bottle = raw.meetings[0].samples[0].bottle;
  bottle.distilleryId = legacy.id; bottle.distilleryIds = [legacy.id];
  const imported = await request("/api/automation/import", "POST", {snapshot: raw, review: {approved: true, unresolved: 0}}, importer);
  assert.equal(imported.status, 200);
  const job = imported.data.revision;
  await request(`/api/automation/jobs/${job}/status`, "POST", {status: "published"}, pipeline);
  const cleaned = structuredClone(raw);
  cleaned.revision = job;
  cleaned.distilleries = [{...canonical, aliases: [legacy.name]}];
  const fresh = cleaned.meetings[0].samples[0].bottle;
  fresh.distilleryId = canonical.id; fresh.distilleryIds = [canonical.id];
  const write = () => request(`/api/automation/jobs/${job}/facts`, "POST", {snapshot: cleaned}, pipeline);
  const first = await write();
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.unchanged, false);
  const exported = (await request(`/api/automation/export?revision=${job}`, "GET", undefined, pipeline)).data;
  assert.deepEqual(exported.distilleries.map(item => item.id), [canonical.id]);
  assert.deepEqual(exported.meetings[0].samples[0].ratings, raw.meetings[0].samples[0].ratings);
  assert.equal(exported.meetings[0].samples[0].bottle.distilleryId, canonical.id);
  assert.equal((await write()).data.unchanged, true);
});
