import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {chromium} from "../portal/node_modules/playwright/index.mjs";
import worker, {passwordVerifier} from "../portal/worker.mjs";

const origin = "https://portal.example";
const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/archive.json", import.meta.url)));
const originalFetch = globalThis.fetch;
globalThis.fetch = async url => {
  if (String(url).startsWith("https://api.github.com/repos/example/ledger/actions/workflows/")) return new Response(null, {status: 204});
  throw new Error(`Unexpected external request during isolated browser test: ${url}`);
};
const browser = await chromium.launch({headless: true});
try {
  for (const width of [390, 1280]) {
    const db = new DatabaseSync(":memory:");
    const migrations = new URL("../portal/migrations/", import.meta.url);
    for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(name, migrations), "utf8"));
    const prepare = (sql, params = []) => ({
      bind: (...args) => prepare(sql, args),
      first: async () => db.prepare(sql).get(...params) ?? null,
      all: async () => ({results: db.prepare(sql).all(...params)}),
      run: async () => ({meta: {changes: Number(db.prepare(sql).run(...params).changes)}}),
    });
    const env = {
      DB: {prepare, async batch(statements) {
        db.exec("BEGIN");
        try { const results = []; for (const statement of statements) results.push(await statement.run()); db.exec("COMMIT"); return results; }
        catch (error) { db.exec("ROLLBACK"); throw error; }
      }},
      PASSWORD_PEPPER: "browser-test-pepper-with-at-least-32-characters",
      IMPORT_TOKEN: "browser-test-import-token-with-at-least-32-characters",
      PIPELINE_TOKEN: "browser-test-pipeline-token-with-at-least-32-characters",
      GITHUB_TOKEN: "browser-test-only", GITHUB_REPOSITORY: "example/ledger",
      ASSETS: {async fetch(request) {
        const name = new URL(request.url).pathname.slice(1) || "index.html";
        if (!/^[a-z0-9.-]+\.(html|css|mjs)$/.test(name)) return new Response("Not found", {status: 404});
        const type = name.endsWith(".mjs") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html";
        return new Response(readFileSync(new URL(`../portal/public/${name}`, import.meta.url)), {headers: {"content-type": type}});
      }},
    };
    env.PASSWORD_VERIFIER = await passwordVerifier("browser-fixture-password", env.PASSWORD_PEPPER);
    const pending = [], ctx = {waitUntil: promise => pending.push(promise)};
    const flush = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
    const machine = async (path, data, secret = env.PIPELINE_TOKEN) => {
      const response = await worker.fetch(new Request(origin + path, {
        method: data === undefined ? "GET" : "POST",
        headers: {authorization: `Bearer ${secret}`, "content-type": "application/json"},
        ...(data === undefined ? {} : {body: JSON.stringify(data)}),
      }), env, ctx);
      assert.ok(response.ok, `Machine endpoint ${path} failed ${response.status}: ${await response.clone().text()}`);
      return response.json();
    };
    const imported = await machine("/api/automation/import", {snapshot: fixture(), review: {approved: true, unresolved: 0}}, env.IMPORT_TOKEN);
    assert.ok(imported.imported);
    await flush();
    const context = await browser.newContext({viewport: {width, height: 900}});
    const page = await context.newPage(), errors = [], saves = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => dialog.accept());
    await page.route(origin + "/**", async route => {
      const request = route.request();
      if (request.method() === "PUT") saves.push(JSON.parse(request.postData()));
      const response = await worker.fetch(new Request(request.url(), {
        method: request.method(), headers: await request.allHeaders(),
        ...(["GET", "HEAD"].includes(request.method()) ? {} : {body: request.postData()}),
      }), env, ctx);
      await route.fulfill({status: response.status, headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer())});
    });
    try {
      await page.goto(origin);
      await page.getByLabel("Password", {exact: true}).fill("wrong-password");
      await page.getByRole("button", {name: "Sign in", exact: true}).click();
      await page.waitForFunction(() => document.getElementById("notice").textContent.includes("Incorrect password"));
      await page.getByLabel("Password", {exact: true}).fill("browser-fixture-password");
      await page.getByRole("button", {name: "Sign in", exact: true}).click();
      await page.locator("#desk").waitFor({state: "visible"});
      await page.getByLabel("New meeting date").fill("2026-12-01");
      await page.getByRole("button", {name: "Create meeting"}).click();
      await page.locator("#editor").waitFor({state: "visible"});
      const id = await page.locator("#meeting-picker").inputValue();
      const stored = () => JSON.parse(db.prepare("SELECT data FROM meetings WHERE id=?").get(id).data);
      await page.locator("#member-name").fill("example a");
      await page.getByRole("button", {name: "Add member", exact: true}).click();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM catalog WHERE kind='member'").get().n, 2);
      await page.locator("#member-name").fill("Browser Guest");
      await page.getByRole("button", {name: "Add member", exact: true}).click();
      await page.waitForFunction(() => document.getElementById("member-name").value === "");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM catalog WHERE kind='member'").get().n, 3);
      await page.getByRole("button", {name: "Add sample", exact: true}).click();
      await page.getByLabel("Example A, sample 1", {exact: true}).fill("101");
      assert.equal(await page.getByLabel("Example A, sample 1", {exact: true}).evaluate(input => input.checkValidity()), false);
      await page.getByLabel("Example A, sample 1", {exact: true}).fill("0");
      await page.getByLabel("Browser Guest, sample 1", {exact: true}).fill("42");
      await page.getByLabel("Whisky name", {exact: true}).fill("Example Distillery Browser Fixture 12 Year Old Single Malt 46% ABV Batch 3 Cask #27 700ml");
      await page.getByLabel("Whisky name", {exact: true}).press("Tab");
      assert.equal(await page.getByLabel("Age statement", {exact: true}).inputValue(), "years");
      assert.equal(await page.getByLabel("Age in years", {exact: true}).inputValue(), "12");
      assert.equal(await page.getByLabel("Distillery (blank if unknown)", {exact: true}).inputValue(), "Example Distillery");
      assert.match(await page.locator(".label-parse").textContent(), /12 years.*46% ABV.*batch 3.*cask 27/);
      assert.equal(await page.locator("#bottle-editor details.wide").evaluate(details => details.open), true);
      assert.equal(await page.getByLabel("ABV (%)", {exact: true}).inputValue(), "46");
      assert.equal(await page.getByLabel("Whisky category", {exact: true}).inputValue(), "single-malt");
      assert.equal(await page.getByLabel("Batch", {exact: true}).inputValue(), "3");
      assert.equal(await page.getByLabel("Cask number", {exact: true}).inputValue(), "27");
      assert.equal(await page.getByLabel("Bottle size (ml)", {exact: true}).inputValue(), "700");
      await page.getByLabel("ABV (%)", {exact: true}).fill("101");
      await page.getByLabel("ABV (%)", {exact: true}).press("Tab");
      assert.equal(await page.getByLabel("ABV (%)", {exact: true}).evaluate(input => input.checkValidity()), false);
      for (const [label, value] of [["ABV (%)", "46"], ["Origin", "Scotland"], ["Bottler / company", "An unlisted bottler"], ["Cask maturation", "Bourbon hogshead"]]) {
        await page.getByLabel(label, {exact: true}).fill(value);
        await page.getByLabel(label, {exact: true}).press("Tab");
      }
      await page.getByLabel("Private tasting notes (optional)").fill("Pear and honey. PRIVATE TEST NOTE.");
      await page.getByRole("button", {name: "Save draft", exact: true}).click();
      await page.waitForFunction(() => document.getElementById("save-status").textContent === "Saved");
      await flush();
      let meeting = stored();
      assert.equal(meeting.samples[0].ratings.find(row => row.memberId === "member-a").score, 0);
      assert.equal(meeting.samples[0].bottle.ageYears, 12);
      assert.equal(meeting.samples[0].bottle.abv, 46);
      assert.equal(meeting.samples[0].bottle.batch, "3");
      assert.equal(meeting.samples[0].bottle.caskNumber, "27");
      assert.equal(meeting.samples[0].bottle.volumeMl, 700);
      assert.equal(meeting.samples[0].bottle.bottler, "An unlisted bottler");
      for (const field of ["abv", "origin", "bottler", "cask", "notes", "ageYears"]) {
        assert.ok(saves.at(-1).meeting.samples[0].bottle.manualFields.includes(field), field);
      }
      const assignedId = meeting.samples[0].bottle.id;
      const researchJobs = db.prepare("SELECT COUNT(*) AS n FROM research_jobs").get().n;
      for (const score of ["1", "0"]) {
        await page.getByLabel("Example A, sample 1", {exact: true}).fill(score);
        await page.getByRole("button", {name: "Save draft", exact: true}).click();
        await page.waitForFunction(() => document.getElementById("save-status").textContent === "Saved");
        await flush();
        assert.equal(stored().samples[0].bottle.id, assignedId, "Score-only saves must reuse the server-assigned release ID");
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM research_jobs").get().n, researchJobs, "Score edits must not restart research");
      }
      await page.getByRole("button", {name: "Add sample", exact: true}).click();
      await page.getByLabel("Example A, sample 2", {exact: true}).fill("91");
      await page.getByRole("button", {name: "Review & publish", exact: true}).click();
      await page.waitForFunction(() => document.getElementById("notice").textContent.includes("Reveal the whisky for sample 2"));
      await page.getByLabel("Whisky name", {exact: true}).fill("Browser Fixture Cask 15");
      await page.getByLabel("Whisky name", {exact: true}).press("Tab");
      await page.getByLabel("Age statement", {exact: true}).selectOption("nas");
      await page.getByRole("row", {name: /Browser Guest/}).getByRole("button", {name: "Remove"}).click();
      await page.getByRole("button", {name: "Save draft", exact: true}).click();
      await page.waitForFunction(() => document.getElementById("save-status").textContent === "Saved");
      await flush();
      meeting = stored();
      assert.equal(meeting.samples.length, 2);
      assert.equal(meeting.samples[1].bottle.ageStatement, "nas");
      assert.equal(meeting.samples[1].bottle.ageYears, null);
      assert.deepEqual(meeting.samples.map(sample => sample.ratings.map(row => row.score)), [[0], [91]]);
      await page.reload();
      await page.locator("#desk").waitFor({state: "visible"});
      await page.getByLabel("Resume a meeting").selectOption(id);
      await page.getByLabel("Whisky name", {exact: true}).waitFor({state: "visible"});
      assert.equal(await page.getByLabel("Whisky name", {exact: true}).inputValue(), "Example Distillery Browser Fixture 12 Year Old Single Malt 46% ABV Batch 3 Cask #27 700ml");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByRole("button", {name: "Review & publish", exact: true}).click();
      await page.waitForFunction(() => /Queued|Publishing/.test(document.getElementById("publish-status").textContent));
      await flush();
      const snapshot = await machine("/api/automation/export");
      const latest = snapshot.meetings.find(row => row.id === id);
      assert.deepEqual(latest.samples.map(sample => sample.ratings.map(row => row.score)), [[0], [91]]);
      assert.deepEqual(snapshot.meetings.find(row => row.id === "meeting-example").samples[0].ratings, fixture().meetings[0].samples[0].ratings);
      assert.equal(snapshot.members.some(member => member.name === "Browser Guest"), false);
      for (const sample of latest.samples) sample.bottle.notes = "";
      await machine(`/api/automation/jobs/${snapshot.revision}/status`, {status: "published", snapshot, runUrl: "https://github.com/example/ledger/actions/runs/123"});
      await page.getByRole("button", {name: "Check publication", exact: true}).click();
      await page.waitForFunction(() => document.getElementById("publish-status").textContent.startsWith("Published"));
      await page.getByRole("button", {name: "Sign out", exact: true}).click();
      await page.locator("#login-panel").waitFor({state: "visible"});
      delete env.GITHUB_TOKEN;
      await page.getByLabel("Password", {exact: true}).fill("browser-fixture-password");
      await page.getByRole("button", {name: "Sign in", exact: true}).click();
      await page.locator("#desk").waitFor({state: "visible"});
      await page.getByLabel("Resume a meeting").selectOption(id);
      await page.getByLabel("Whisky name", {exact: true}).waitFor({state: "visible"});
      assert.equal(await page.getByRole("button", {name: "Review & publish", exact: true}).isDisabled(), true);
      assert.match(await page.locator("#setup-status").textContent(), /Publishing setup is incomplete/);
      await page.getByRole("button", {name: "Check bottle research", exact: true}).click();
      assert.match(await page.locator("#research-status").textContent(), /not configured/);
      await page.getByRole("button", {name: "Sign out", exact: true}).click();
      await page.locator("#login-panel").waitFor({state: "visible"});
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}px: login, alias/new guest, dates, scores/zero/blank, invalid input, 2 pours, one-label bottle parsing, age/NAS, manual review, saved reload, guest removal, immutable publication and acknowledgement.`);
    } finally {
      await flush(); await context.close(); db.close();
    }
  }
} finally {
  await browser.close(); globalThis.fetch = originalFetch;
}
