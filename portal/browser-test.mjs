import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium, request} from "playwright";

const baseURL = process.env.PORTAL_TEST_URL ?? "http://localhost:8787";
assert.match(baseURL, /^http:\/\/localhost:\d+$/, "Browser smoke tests must use an isolated local portal.");
const client = await request.newContext({baseURL});
const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/archive.json", import.meta.url)));
fixture.brands = [{id: "brand-browser", name: "Example Brand", aliases: ["Old Brand"]}];
fixture.organizations = [{id: "company-browser", name: "Example Bottler", aliases: []}];
const imported = await client.post("/api/automation/import", {
  headers: {authorization: "Bearer fixture-import-token-at-least-32-characters"},
  data: {snapshot: fixture, review: {approved: true, unresolved: 0}},
});
assert.equal(imported.status(), 200, await imported.text());
const browser = await chromium.launch({headless: true});
const context = await browser.newContext({viewport: {width: 390, height: 844}});
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", error => pageErrors.push(error.message));
try {
  await page.goto(baseURL);
  await page.getByLabel("Password", {exact: true}).fill("fixture-password");
  await page.getByRole("button", {name: "Sign in", exact: true}).click();
  await page.waitForFunction(() => !document.getElementById("desk").hidden);
  const resetStatus = await page.evaluate(async meeting => {
    const current = await (await fetch(`/api/meetings/${meeting.id}`)).json();
    return (await fetch(`/api/meetings/${meeting.id}`, {method: "PUT", headers: {"content-type": "application/json"},
      body: JSON.stringify({expectedRevision: current.revision, meeting})})).status;
  }, fixture.meetings[0]);
  assert.equal(resetStatus, 200);
  await page.locator("#meeting-picker").selectOption("meeting-example");
  await page.getByRole("button", {name: "Add sample", exact: true}).waitFor();
  assert.equal(await page.getByLabel("Example A, sample 1", {exact: true}).inputValue(), "0");
  const guest = `Browser guest ${crypto.randomUUID().slice(0, 8)}`;
  await page.locator("#member-name").fill(guest);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", {name: "Add member", exact: true}).click();
  await page.getByLabel(`${guest}, sample 1`, {exact: true}).waitFor();
  await page.getByRole("button", {name: "Add sample", exact: true}).click();
  await page.getByLabel("Whisky name", {exact: true}).fill("Browser test dram");
  await page.getByLabel("Whisky name", {exact: true}).press("Tab");
  await page.getByLabel("Distillery (blank if unknown)", {exact: true}).fill("Example Distillery");
  await page.getByLabel("Distillery (blank if unknown)", {exact: true}).press("Tab");
  await page.getByLabel("Age statement", {exact: true}).selectOption("years");
  await page.getByLabel("Age in years", {exact: true}).fill("5");
  await page.getByLabel("Age in years", {exact: true}).press("Tab");
  await page.getByText("Optional bottle details", {exact: true}).click();
  await page.getByLabel("Brand", {exact: true}).fill("Old Brand");
  await page.getByLabel("Brand", {exact: true}).press("Tab");
  assert.equal(await page.getByLabel("Brand", {exact: true}).inputValue(), "Example Brand");
  await page.getByLabel("Bottler / company", {exact: true}).fill("Example Bottler");
  await page.getByLabel("Bottler / company", {exact: true}).press("Tab");
  await page.getByLabel("Bottling type", {exact: true}).selectOption("independent");
  await page.getByLabel("ABV (%)", {exact: true}).fill("56.5");
  await page.getByLabel("ABV (%)", {exact: true}).press("Tab");
  await page.getByLabel("Batch", {exact: true}).fill("3");
  await page.getByLabel("Batch", {exact: true}).press("Tab");
  await page.getByLabel("Example A, sample 2", {exact: true}).fill("88");
  await page.waitForFunction(() => document.getElementById("save-status").textContent === "Saved");
  await page.getByLabel(`${guest}, sample 2`, {exact: true}).fill("90");
  await page.getByRole("button", {name: "Save draft", exact: true}).click();
  await page.waitForFunction(() => document.getElementById("save-status").textContent === "Saved");
  await page.reload();
  await page.waitForFunction(() => !document.getElementById("desk").hidden);
  await page.locator("#meeting-picker").selectOption("meeting-example");
  await page.getByRole("button", {name: "Sample 2", exact: true}).click();
  assert.equal(await page.getByLabel("Example A, sample 2", {exact: true}).inputValue(), "88");
  assert.equal(await page.getByLabel(`${guest}, sample 2`, {exact: true}).inputValue(), "90");
  assert.equal(await page.getByLabel("Whisky name", {exact: true}).inputValue(), "Browser test dram");
  assert.equal(await page.getByLabel("Age in years", {exact: true}).inputValue(), "5");
  await page.getByText("Optional bottle details", {exact: true}).click();
  assert.equal(await page.getByLabel("Bottler / company", {exact: true}).inputValue(), "Example Bottler");
  assert.equal(await page.getByLabel("ABV (%)", {exact: true}).inputValue(), "56.5");
  assert.equal(await page.getByLabel("Batch", {exact: true}).inputValue(), "3");
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", {name: "Review & publish", exact: true}).click();
  await page.waitForFunction(() => /configured|failed/i.test(document.getElementById("publish-status").textContent), null, {timeout: 20000});
  assert.equal(await page.getByRole("button", {name: "Retry publication", exact: true}).isVisible(), true);
  if (process.env.PORTAL_SCREENSHOT) await page.screenshot({path: process.env.PORTAL_SCREENSHOT, fullPage: true});
  assert.deepEqual(pageErrors, []);
  console.log("Mobile browser verified: login, members, zero/autosave, distillery/age, brand aliases, bottler, ABV/batch persistence, safe publication failure.");
} catch (error) {
  console.error("Browser state:", await page.locator("#notice").textContent(), await page.locator("#bottle-editor").innerText());
  if (process.env.PORTAL_SCREENSHOT) await page.screenshot({path: process.env.PORTAL_SCREENSHOT, fullPage: true});
  throw error;
} finally {
  await context.close(); await browser.close(); await client.dispose();
}
