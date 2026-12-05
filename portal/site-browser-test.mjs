import assert from "node:assert/strict";
import {chromium} from "playwright";

const baseURL = process.env.SITE_TEST_URL ?? "http://localhost:8790";
assert.match(baseURL, /^http:\/\/localhost:\d+$/, "Use an isolated static preview.");
const browser = await chromium.launch({headless: true});
const page = await browser.newPage({viewport: {width: 1280, height: 900}});
const errors = [], requests = [];
page.on("pageerror", error => errors.push(error.message));
page.on("request", request => requests.push(request.url()));
await page.route("**/docs.google.com/**", route => route.abort());
try {
  await page.goto(baseURL);
  await page.waitForFunction(() => document.getElementById("stats").children.length > 0);
  await page.getByRole("link", {name: "My favourites", exact: true}).click();
  assert.equal(requests.some(url => /members\.json/.test(url)), false);
  await page.getByRole("button", {name: "Load member list", exact: true}).click();
  await page.waitForFunction(() => !document.getElementById("member-wrap").hidden);
  await page.locator("#member").selectOption("0");
  await page.getByRole("heading", {name: "Example A’s notebook", exact: true}).waitFor();
  await page.getByRole("heading", {name: "What matters to your score?", exact: true}).waitFor();
  assert.match(await page.locator("#member-explorer .rating-model-card").innerText(), /Need 20 scored, profiled tastings/);
  assert.equal(requests.filter(url => /members\.json/.test(url)).length, 1);
  assert.equal(requests.some(url => url.includes("docs.google.com")), false);
  assert.equal(await page.locator("#offline").isVisible(), false);
  assert.equal(await page.locator('a[href*="undefined"]').count(), 0);
  await page.getByRole("link", {name: "Whisky analytics", exact: true}).click();
  await page.waitForFunction(() => document.getElementById("club-explorer").children.length > 0);
  await page.getByRole("heading", {name: "What matters to the club’s score?", exact: true}).waitFor();
  assert.match(await page.locator("#club-explorer .rating-model-card").innerText(), /Need 20 scored, profiled tastings/);
  await page.getByRole("link", {name: "Whisky archive", exact: true}).click();
  await page.locator("#catalogue").getByRole("button", {name: "Example 12", exact: true}).click();
  await page.locator("#detail[open]").waitFor();
  assert.match(await page.locator("#detail-body").innerText(), /Club meeting record/);
  assert.deepEqual(errors, []);
  console.log("Static browser verified: canonical overview/archive/charts, lazy member load, zero ballot, no Google requests.");
} finally { await browser.close(); }
