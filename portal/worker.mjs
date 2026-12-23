import {HttpError, check, text, nameKey, meetingDate, validateMeeting, validateSnapshot, ballotSignature} from "./validation.mjs";
import {catalogProduct} from "./public/entities.mjs";
import {saveDraftResearch, researchStatus, runResearch, stripPrivate} from "./research.mjs";
import {planFacts} from "./facts.mjs";
import {chartIntent} from "./chart-intent.mjs";

const encoder = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const query = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const one = (env, sql, ...args) => query(env, sql, ...args).first();
const all = async (env, sql, ...args) => (await query(env, sql, ...args).all()).results;
const run = (env, sql, ...args) => query(env, sql, ...args).run();
const json = (value, status = 200, extra = {}) => new Response(JSON.stringify(value), {
  status, headers: {"content-type": "application/json", "cache-control": "no-store",
    "x-content-type-options": "nosniff", ...extra},
});
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
async function equal(a, b) {
  const left = await digest(a), right = await digest(b);
  let different = 0;
  for (let i = 0; i < left.length; i++) different |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return different === 0;
}
export async function passwordVerifier(password, pepper) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(pepper), {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(password))), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function body(request, limit = 2_000_000) {
  check(request.headers.get("content-type")?.split(";")[0] === "application/json", "Use JSON content type.", 415);
  check(Number(request.headers.get("content-length") ?? 0) <= limit, "Request is too large.", 413);
  const reader = request.body?.getReader(), chunks = [];
  let size = 0;
  if (reader) {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new HttpError(413, "too_large", "Request is too large."); }
      chunks.push(value);
    }
  }
  const raw = await new Blob(chunks).text();
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw new HttpError(400, "invalid_json", "Malformed JSON."); }
  check(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed), "Expected a JSON object.");
  return parsed;
}
function chartOrigin(request, env) {
  const origin = request.headers.get("origin"), allowed = env.PUBLIC_SITE_ORIGIN;
  check(typeof allowed === "string" && allowed && origin === allowed,
    "The chart assistant is available only from the public whisky site.", 403, "origin");
  return {
    "access-control-allow-origin": allowed,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}
function browserOrigin(request, url) {
  check(request.headers.get("origin") === url.origin, "This request must come from the portal.", 403, "origin");
}
async function session(request, env) {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-dram-session=([^;]+)/)?.[1];
  if (!token) return false;
  return !!await one(env, "SELECT token_hash FROM sessions WHERE token_hash=? AND expires>? AND verifier=?", await digest(token), now(), env.PASSWORD_VERIFIER ?? "");
}
async function machine(request, env, secret) {
  check(typeof env[secret] === "string" && env[secret].length >= 32, "Automation access is not configured.", 503, "not_configured");
  const supplied = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  check(await equal(supplied, env[secret]), "Unauthorized.", 401, "unauthorized");
}
async function catalog(env) {
  const rows = await all(env, "SELECT kind,data FROM catalog ORDER BY name_key");
  return {
    members: rows.filter(row => row.kind === "member").map(row => JSON.parse(row.data)),
    distilleries: rows.filter(row => row.kind === "distillery").map(row => JSON.parse(row.data)),
    brands: rows.filter(row => row.kind === "brand").map(row => JSON.parse(row.data)),
    organizations: rows.filter(row => row.kind === "organization").map(row => JSON.parse(row.data)),
  };
}
const jobView = row => ({id: row.id, revision: row.id, status: row.status, error: row.error, runUrl: row.run_url});
async function getJob(env, id) {
  const job = await one(env, "SELECT * FROM jobs WHERE id=?", id);
  check(job, "Publication not found.", 404, "not_found"); return job;
}
async function dispatch(env, id) {
  const job = await getJob(env, id);
  if (job.status !== "queued") return jobView(job);
  const latest = await one(env, "SELECT id,version FROM jobs ORDER BY version DESC LIMIT 1");
  if (job.version < latest.version) {
    await run(env, "UPDATE jobs SET status='failed',error=?,next_attempt=NULL WHERE id=? AND status='queued'",
      "Superseded by a newer approved publication. This meeting is included in that newer snapshot.", id);
    return jobView(await getJob(env, id));
  }
  try {
    check(env.GITHUB_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? ""), "GitHub dispatch is not configured.", 503, "not_configured");
    const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/ledger.yml/dispatches`, {
      method: "POST", headers: {"authorization": `Bearer ${env.GITHUB_TOKEN}`, "accept": "application/vnd.github+json",
        "content-type": "application/json", "user-agent": "DramLedgerPortal"},
      body: JSON.stringify({ref: "main", inputs: {publication_id: id}}),
    });
    check(response.ok, `GitHub dispatch failed (${response.status}).`, 502, "dispatch_failed");
    await run(env, "UPDATE jobs SET status='publishing',error=NULL,next_attempt=NULL,attempts=attempts+1 WHERE id=? AND status='queued'", id);
  } catch (error) {
    console.error("Publication dispatch failed", error.message);
    await run(env, "UPDATE jobs SET status='failed',error=?,attempts=attempts+1,next_attempt=? WHERE id=? AND status='queued'",
      error instanceof HttpError ? error.message : "Network error dispatching publication. Retry is available.",
      now() + Math.min(3600, 60 * 2 ** Math.min(job.attempts, 5)), id);
  }
  return jobView(await getJob(env, id));
}
async function importArchive(env, data) {
  check(data.review?.approved === true && data.review?.unresolved === 0, "Historical review must be approved with zero unresolved items.");
  const reviewed = stripPrivate(data.snapshot);
  validateSnapshot(reviewed);
  const serialized = JSON.stringify(reviewed), hash = await digest(serialized);
  const prior = await one(env, "SELECT value FROM settings WHERE key='import_hash'");
  if (prior) {
    check(prior.value === hash, "A different archive was already imported.", 409, "conflict");
    return {imported: true, revision: `import-${hash}`, unchanged: true};
  }
  const occupied = await one(env, "SELECT (SELECT COUNT(*) FROM meetings)+(SELECT COUNT(*) FROM catalog)+(SELECT COUNT(*) FROM jobs) AS count");
  check(occupied.count === 0, "Import requires an empty database.", 409, "conflict");
  const snapshot = {...reviewed, revision: `import-${hash}`};
  const statements = [query(env, "INSERT INTO settings(key,value) VALUES ('import_hash',?)", hash)];
  for (const [collection, kind] of [["members", "member"], ["distilleries", "distillery"], ["brands", "brand"], ["organizations", "organization"]]) {
    for (const item of snapshot[collection] ?? []) statements.push(query(env, "INSERT INTO catalog(kind,id,name_key,data) VALUES (?,?,?,?)", kind, item.id, nameKey(item.name), JSON.stringify(item)));
  }
  for (const meeting of snapshot.meetings) statements.push(query(env, "INSERT INTO meetings(id,date,revision,data,published_data) VALUES (?,?,?,?,?)",
    meeting.id, meeting.date, meeting.revision, JSON.stringify(meeting), JSON.stringify(meeting)));
  statements.push(query(env, "INSERT INTO jobs(id,version,idempotency_key,status,snapshot,created_at,next_attempt) VALUES (?,1,?,'queued',?,?,?)",
    snapshot.revision, snapshot.revision, JSON.stringify(snapshot), now(), now()));
  statements.push(query(env, "UPDATE settings SET value='1' WHERE key='publication_version'"));
  await env.DB.batch(statements);
  return {imported: true, revision: snapshot.revision, unchanged: false};
}
async function route(request, env, ctx) {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
  check(env.DB, "Database is not configured.", 503, "not_configured");
  if (path === "/api/chart-intent") {
    try {
      const cors = chartOrigin(request, env);
      if (method === "OPTIONS") return new Response(null, {status: 204, headers: cors});
      check(method === "POST", "Use POST for chart requests.", 405, "method");
      return json(await chartIntent(env, await body(request, 2048)), 200, cors);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      let cors = {};
      try { cors = chartOrigin(request, env); } catch {}
      return json({error: error.message, code: error.code}, error.status, cors);
    }
  }
  if (path.startsWith("/api/automation/")) {
    const importing = path === "/api/automation/import";
    await machine(request, env, importing ? "IMPORT_TOKEN" : "PIPELINE_TOKEN");
    if (importing && method === "POST") return json(await importArchive(env, await body(request)));
    if (path === "/api/automation/export" && method === "GET") {
      const revision = url.searchParams.get("revision");
      const job = revision ? await getJob(env, revision) : await one(env, "SELECT * FROM jobs ORDER BY version DESC LIMIT 1");
      check(job, "No approved snapshot is available.", 404, "not_found");
      return json(stripPrivate(JSON.parse(job.snapshot)));
    }
    const statusPath = path.match(/^\/api\/automation\/jobs\/([^/]+)\/status$/);
    if (statusPath && method === "POST") {
      const job = await getJob(env, statusPath[1]), data = await body(request);
      check(["publishing", "published", "failed"].includes(data.status), "Invalid publication status.");
      if (job.status === "published") return json(jobView(job));
      text(data.error ?? "", "error", 500, true);
      check(!data.runUrl || data.runUrl.startsWith(`https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/`), "Invalid workflow URL.");
      let snapshot = JSON.parse(job.snapshot);
      if (data.snapshot) {
        validateSnapshot(data.snapshot);
        check(data.snapshot.revision === job.id && ballotSignature(data.snapshot) === ballotSignature(snapshot), "Enrichment changed historical identities or ballots.");
        snapshot = stripPrivate(data.snapshot);
      }
      const statements = [query(env, "UPDATE jobs SET status=?,error=?,run_url=?,snapshot=?,next_attempt=NULL WHERE id=? AND status!='published'",
        data.status, data.status === "failed" ? data.error || "Publication failed. See the workflow run." : null, data.runUrl || null, JSON.stringify(snapshot), job.id)];
      if (data.status === "published" && data.snapshot) {
        for (const meeting of snapshot.meetings) statements.push(query(env,
          "UPDATE meetings SET published_data=? WHERE id=? AND json_extract(published_data,'$.revision')=?",
          JSON.stringify(meeting), meeting.id, meeting.revision));
      }
      await env.DB.batch(statements);
      return json(jobView(await getJob(env, job.id)));
    }
    const factsPath = path.match(/^\/api\/automation\/jobs\/([^/]+)\/facts$/);
    if (factsPath && method === "POST") {
      const job = await getJob(env, factsPath[1]), data = await body(request);
      check(job.status === "published", "Whisky facts can only be written for a published snapshot.", 409, "conflict");
      check(data.snapshot?.revision === job.id, "The cleaned snapshot belongs to another publication.", 409, "conflict");
      const existing = await catalog(env);
      const rows = (await all(env, "SELECT id,revision,data,published_data FROM meetings")).map(row => ({
        id: row.id, revision: row.revision, data: JSON.parse(row.data), published: row.published_data ? JSON.parse(row.published_data) : null}));
      const plan = planFacts({before: JSON.parse(job.snapshot), cleaned: data.snapshot, merges: data.merges ?? [], existing, rows});
      if (plan.stats.unchanged) return json(plan.stats);
      const statements = plan.created.map(item => query(env,
        "INSERT INTO catalog(kind,id,name_key,data) VALUES ('distillery',?,?,?) ON CONFLICT DO NOTHING", item.id, nameKey(item.name), JSON.stringify(item)));
      for (const item of plan.catalogUpdates) statements.push(query(env,
        "UPDATE catalog SET name_key=?,data=? WHERE kind='distillery' AND id=?", nameKey(item.name), JSON.stringify(item), item.id));
      for (const patch of plan.patches) {
        if (patch.data) statements.push(query(env, "UPDATE meetings SET data=? WHERE id=? AND revision=?", JSON.stringify(patch.data), patch.id, patch.revision));
        if (patch.published) statements.push(query(env, "UPDATE meetings SET published_data=? WHERE id=? AND json_extract(published_data,'$.revision')=?",
          JSON.stringify(patch.published), patch.id, patch.publishedRevision));
      }
      for (const id of plan.removed) statements.push(query(env, "DELETE FROM catalog WHERE kind='distillery' AND id=?", id));
      statements.push(query(env, "UPDATE jobs SET snapshot=? WHERE id=?", JSON.stringify(plan.snapshot), job.id));
      await env.DB.batch(statements);
      return json(plan.stats);
    }
    throw new HttpError(404, "not_found", "Automation endpoint not found.");
  }
  if (method !== "GET") browserOrigin(request, url);
  if (path === "/api/session" && method === "GET") return json({authenticated: await session(request, env)});
  if (path === "/api/login" && method === "POST") {
    check(env.PASSWORD_PEPPER?.length >= 32 && /^[0-9a-f]{64}$/.test(env.PASSWORD_VERIFIER ?? ""), "Login is not configured.", 503, "not_configured");
    const data = await body(request); text(data.password, "password", 512);
    const ip = await digest(request.headers.get("cf-connecting-ip") ?? "local");
    await run(env, "INSERT INTO login_attempts(id,attempts,expires) VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,expires=CASE WHEN expires<=? THEN ? ELSE expires END",
      ip, now() + 900, now(), now(), now() + 900);
    const attempts = await one(env, "SELECT attempts FROM login_attempts WHERE id=?", ip);
    check(attempts.attempts <= 10, "Too many login attempts. Try again later.", 429, "rate_limited");
    check(await equal(await passwordVerifier(data.password, env.PASSWORD_PEPPER), env.PASSWORD_VERIFIER), "Incorrect password.", 401, "unauthorized");
    const token = crypto.randomUUID() + crypto.randomUUID();
    await env.DB.batch([
      query(env, "DELETE FROM sessions WHERE expires<=?", now()),
      query(env, "DELETE FROM login_attempts WHERE expires<=? OR id=?", now(), ip),
      query(env, "INSERT INTO sessions(token_hash,expires,verifier) VALUES (?,?,?)", await digest(token), now() + 28800, env.PASSWORD_VERIFIER),
    ]);
    return json({authenticated: true}, 200, {"set-cookie": `__Host-dram-session=${token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`});
  }
  check(await session(request, env), "Sign in to continue.", 401, "unauthorized");
  if (path === "/api/logout" && method === "POST") {
    await body(request);
    const token = request.headers.get("cookie").match(/(?:^|;\s*)__Host-dram-session=([^;]+)/)[1];
    await run(env, "DELETE FROM sessions WHERE token_hash=?", await digest(token));
    return json({authenticated: false}, 200, {"set-cookie": "__Host-dram-session=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"});
  }
  check(await one(env, "SELECT value FROM settings WHERE key='import_hash'"),
    "The reviewed historical archive has not been imported yet. Ask the administrator to finish setup.", 503, "migration_pending");
  if (path === "/api/catalog" && method === "GET") {
    const result = await catalog(env), bottles = new Map(), frequencies = new Map();
    for (const row of await all(env, "SELECT data FROM meetings")) {
      for (const sample of JSON.parse(row.data).samples) {
        if (sample.bottle.name) {
          const expression = catalogProduct(sample.bottle);
          bottles.set(expression.id, expression);
        }
        for (const rating of sample.ratings) frequencies.set(rating.memberId, (frequencies.get(rating.memberId) ?? 0) + 1);
      }
    }
    return json({...result, members: result.members.map(member => ({...member, frequency: frequencies.get(member.id) ?? 0})), bottles: [...bottles.values()],
      capabilities: {publishingConfigured: Boolean(env.GITHUB_TOKEN), researchConfigured: Boolean(env.AI && env.TAVILY_API_KEY)}});
  }
  const catalogKinds = {"/api/members": "member", "/api/distilleries": "distillery", "/api/brands": "brand", "/api/organizations": "organization"};
  if (Object.hasOwn(catalogKinds, path) && method === "POST") {
    const data = await body(request); text(data.name, "name"); const name = data.name.trim();
    const kind = catalogKinds[path];
    const existing = await all(env, "SELECT data FROM catalog WHERE kind=?", kind);
    check(!existing.some(row => {
      const entity = JSON.parse(row.data);
      return [entity.name, ...(entity.aliases ?? [])].some(value => nameKey(value) === nameKey(name));
    }), "That name or alias already exists. Select the existing entry.", 409, "duplicate_name");
    const item = {id: `${kind}-${crypto.randomUUID()}`, name, aliases: []};
    const inserted = await run(env, "INSERT INTO catalog(kind,id,name_key,data) VALUES (?,?,?,?) ON CONFLICT(kind,name_key) DO NOTHING",
      kind, item.id, nameKey(name), JSON.stringify(item));
    check(inserted.meta.changes === 1, "That name already exists. Select the existing entry.", 409, "duplicate_name");
    return json(item, 201);
  }
  if (path === "/api/meetings" && method === "GET") {
    return json({meetings: (await all(env, "SELECT * FROM meetings ORDER BY date DESC,id")).map(row => ({
      id: row.id, date: row.date, revision: row.revision, sampleCount: JSON.parse(row.data).samples.length,
      publishedRevision: row.published_data ? JSON.parse(row.published_data).revision : null,
    }))});
  }
  if (path === "/api/meetings" && method === "POST") {
    const data = await body(request); meetingDate(data.date);
    const meeting = {id: `meeting-${crypto.randomUUID()}`, date: data.date, revision: 0, samples: []};
    await run(env, "INSERT INTO meetings(id,date,revision,data) VALUES (?,?,0,?)", meeting.id, meeting.date, JSON.stringify(meeting));
    return json(meeting, 201);
  }
  const researchPath = path.match(/^\/api\/meetings\/([^/]+)\/research$/);
  if (researchPath && method === "GET") {
    const row = await one(env, "SELECT data FROM meetings WHERE id=?", researchPath[1]);
    check(row, "Meeting not found.", 404, "not_found");
    return json(await researchStatus(env, JSON.parse(row.data)));
  }
  const meetingPath = path.match(/^\/api\/meetings\/([^/]+)(\/publish)?$/);
  if (meetingPath) {
    const id = meetingPath[1], row = await one(env, "SELECT * FROM meetings WHERE id=?", id);
    check(row, "Meeting not found.", 404, "not_found");
    if (!meetingPath[2] && method === "GET") return json(JSON.parse(row.data));
    if (!meetingPath[2] && method === "PUT") {
      const data = await body(request);
      check(Number.isInteger(data.expectedRevision) && data.meeting?.id === id, "Invalid edit request.");
      const meeting = {...data.meeting, revision: data.expectedRevision + 1}, catalogs = await catalog(env);
      validateMeeting(meeting, catalogs);
      const saved = await saveDraftResearch(env, row, meeting, data.expectedRevision, catalogs);
      ctx.waitUntil(runResearch(env, id));
      return json(saved);
    }
    if (meetingPath[2] && method === "POST") {
      const data = await body(request); text(data.idempotencyKey, "publication key");
      const previous = await one(env, "SELECT * FROM jobs WHERE idempotency_key=?", data.idempotencyKey);
      if (previous) {
        check(previous.meeting_id === id && previous.edit_revision === data.expectedRevision, "Publication key belongs to another revision.", 409, "conflict");
        return json(jobView(previous));
      }
      check(row.revision === data.expectedRevision, "Save the current meeting before publishing.", 409, "revision_conflict");
      const meeting = stripPrivate(JSON.parse(row.data)), catalogs = await catalog(env);
      validateMeeting(meeting, catalogs, true);
      check(meeting.samples.some(sample => sample.ratings.length > 0), "Enter at least one rating.");
      const others = (await all(env, "SELECT published_data FROM meetings WHERE published_data IS NOT NULL AND id!=?", id)).map(item => JSON.parse(item.published_data));
      const version = Number((await one(env, "SELECT value FROM settings WHERE key='publication_version'")).value);
      const jobId = crypto.randomUUID();
      const snapshot = stripPrivate({schema: 2, revision: jobId, ...catalogs, meetings: [...others, meeting]});
      const used = new Set(snapshot.meetings.flatMap(item => [...(item.attendeeIds ?? []), ...item.samples.flatMap(sample => sample.ratings.map(rating => rating.memberId))]));
      snapshot.members = snapshot.members.filter(member => used.has(member.id));
      validateSnapshot(snapshot);
      const results = await env.DB.batch([
        query(env, "INSERT INTO jobs(id,version,meeting_id,edit_revision,idempotency_key,status,snapshot,created_at,next_attempt) SELECT ?,?,?,?,?,'queued',?,?,? WHERE EXISTS(SELECT 1 FROM meetings WHERE id=? AND revision=?) AND EXISTS(SELECT 1 FROM settings WHERE key='publication_version' AND value=?)",
          jobId, version + 1, id, row.revision, data.idempotencyKey, JSON.stringify(snapshot), now(), now(), id, row.revision, String(version)),
        query(env, "UPDATE meetings SET published_data=data WHERE id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=?)", id, jobId),
        query(env, "UPDATE settings SET value=? WHERE key='publication_version' AND EXISTS(SELECT 1 FROM jobs WHERE id=?)", String(version + 1), jobId),
      ]);
      check(results[0].meta.changes === 1, "Another publication or edit completed. Reload and retry.", 409, "revision_conflict");
      ctx.waitUntil(dispatch(env, jobId));
      return json(jobView(await getJob(env, jobId)), 202);
    }
  }
  const jobPath = path.match(/^\/api\/jobs\/([^/]+)(\/retry)?$/);
  if (jobPath) {
    const job = await getJob(env, jobPath[1]);
    if (!jobPath[2] && method === "GET") return json(jobView(job));
    if (jobPath[2] && method === "POST") {
      await body(request);
      if (job.status === "failed") {
        const latest = await one(env, "SELECT version FROM jobs ORDER BY version DESC LIMIT 1");
        check(job.version === latest.version, "This revision was superseded. The newer publication includes this meeting.", 409, "superseded");
        await run(env, "UPDATE jobs SET status='queued',error=NULL,next_attempt=? WHERE id=? AND status='failed'", now(), job.id);
        ctx.waitUntil(dispatch(env, job.id));
      }
      return json(jobView(await getJob(env, job.id)));
    }
  }
  throw new HttpError(404, "not_found", "Endpoint not found.");
}
export default {
  async fetch(request, env, ctx) {
    try { return await route(request, env, ctx); }
    catch (error) {
      if (error instanceof HttpError) return json({error: error.message, code: error.code}, error.status);
      console.error("Portal request failed", error.name, error.message);
      return json({error: "The request failed. Reload to check saved state before retrying, or contact the administrator.", code: "server_error"}, 500);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runResearch(env));
    for (const job of await all(env, "SELECT id FROM jobs WHERE status IN ('queued','failed') AND next_attempt<=? AND attempts<5 ORDER BY version LIMIT 3", now())) {
      await run(env, "UPDATE jobs SET status='queued' WHERE id=? AND status='failed'", job.id);
      ctx.waitUntil(dispatch(env, job.id));
    }
  },
};
