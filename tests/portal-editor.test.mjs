import test from "node:test";
import assert from "node:assert/strict";
import {attendees, exactMember, findMembers, newSample, parseBottleLabel, parseScore, publicationProblems} from "../portal/public/model.mjs";
import {markManual, autoSource, reconcileSavedMeeting} from "../portal/public/research-ui.mjs";
import {catalogProduct, forkChangedProduct} from "../portal/public/entities.mjs";

test("autocomplete uses reviewed aliases without conflating people", () => {
  const members = [{id: "a", name: "Alex C.", aliases: ["Alex"], frequency: 5}, {id: "b", name: "Alex A", aliases: [], frequency: 1}];
  assert.equal(exactMember(members, " alex ")[0].id, "a");
  assert.equal(exactMember(members, "Al").length, 0);
  assert.equal(findMembers(members, "Al").length, 2);
});
test("scores preserve zero and reject malformed input", () => {
  assert.equal(parseScore(""), null); assert.equal(parseScore("0"), 0); assert.equal(parseScore("98.5"), 98.5);
  for (const value of ["NaN", "Infinity", "-1", "101", "0x50", "80 points"]) assert.throws(() => parseScore(value));
});
test("bottle labels fill only explicit release details and known catalog relationships", () => {
  const parsed = parseBottleLabel("Example Distillery 12 Year Old Speyside Single Malt 56.5% ABV Batch No. B3 Cask #42 Distilled 2011 Bottled 2023 700ml", {
    distilleries: [{id: "distillery-example", name: "Example Distillery", aliases: []}],
  });
  assert.deepEqual(parsed.bottle, {
    ageStatement: "years", ageYears: 12, abv: 56.5, batch: "B3", caskNumber: "42",
    distilledYear: 2011, bottledYear: 2023, volumeMl: 700, category: "single-malt",
    region: "Speyside", country: "Scotland", origin: "Speyside",
    distilleryId: "distillery-example", distilleryIds: ["distillery-example"],
  });
  assert.ok(parsed.details.includes("56.5% ABV"));
  assert.ok(parsed.manualFields.includes("ageYears"));
  assert.ok(parsed.manualFields.includes("distilleryId"));
  const known = parseBottleLabel("Octomore 15.3 61.3% ABV", {
    brands: [{id: "brand-octomore", name: "Octomore", aliases: []}],
    bottles: [{brandId: "brand-octomore", distilleryId: "distillery-brui", country: "Scotland", region: "Islay", category: "single-malt"}],
  });
  assert.deepEqual(known.bottle, {
    abv: 61.3, distilleryId: "distillery-brui", distilleryIds: ["distillery-brui"],
    brandId: "brand-octomore", region: "Islay", country: "Scotland", category: "single-malt", origin: "Islay",
  });
});
test("bottle parsing distinguishes whisky type from cask maturation and avoids label prose", () => {
  const matured = parseBottleLabel("Ardbeg 8 Year Old Bourbon Cask 46%").bottle;
  assert.equal(matured.category, undefined);
  assert.equal(matured.caskNumber, undefined);
  assert.equal(matured.cask, "Bourbon Cask");
  const bourbon = parseBottleLabel("Four Roses Small Batch Bourbon 50%").bottle;
  assert.equal(bourbon.category, "bourbon");
  assert.equal(bourbon.country, "United States");
  assert.equal(bourbon.batch, undefined);
  const canadian = parseBottleLabel("Canadian Rye Whisky NAS 46% 70cl").bottle;
  assert.deepEqual([canadian.ageStatement, canadian.category, canadian.country, canadian.origin, canadian.volumeMl],
    ["nas", "rye", "Canada", "Canada", 700]);
  assert.equal(parseBottleLabel("A bottle with a deliberately vague label").details.length, 0);
  assert.equal(parseBottleLabel("Highland Park 18 Year Old 43%").bottle.region, undefined);
});
test("samples, attendance and publishing remain explicit", () => {
  const meeting = {samples: [], attendeeIds: ["a"]};
  assert.ok(publicationProblems(meeting).length);
  const sample = newSample(meeting, () => "fixture");
  meeting.samples.push(sample);
  assert.equal(sample.number, 1);
  assert.deepEqual(attendees(meeting), ["a"]);
  sample.bottle.name = "Example"; sample.ratings.push({memberId: "b", score: 0});
  assert.deepEqual(attendees(meeting), ["a", "b"]);
  assert.deepEqual(publicationProblems(meeting), []);
  sample.bottle.ageStatement = "years";
  assert.ok(publicationProblems(meeting).length);
});

test("manual edits, including blanks, remove automatic attribution without touching scores", () => {
  const bottle = {abv: null, notes: "", fieldSources: {abv: "https://producer.example/bottle", flavourTags: "https://producer.example/bottle"},
    flavourTags: ["pear"], flavourSources: ["https://producer.example/bottle"]};
  assert.deepEqual(autoSource(bottle, "abv"), {url: "https://producer.example/bottle", site: "producer.example"});
  markManual(bottle, "abv"); markManual(bottle, "abv"); markManual(bottle, "notes");
  assert.deepEqual(bottle.manualFields, ["abv", "notes"]);
  assert.equal(bottle.abv, null);
  assert.equal(autoSource(bottle, "abv"), null);
  assert.equal(bottle.flavourTags, undefined);
  assert.equal(bottle.flavourSources, undefined);
  assert.equal(catalogProduct(bottle).manualFields, undefined);
  for (const source of ["javascript:alert(1)", "http://producer.example", "https://user:password@producer.example", {url: "https://producer.example"}]) {
    assert.throws(() => autoSource({fieldSources: {abv: source}}, "abv"), /Invalid automatic/);
  }
});

test("changing a selected release clears borrowed research and keeps manual ownership", () => {
  const original = {id: "whisky-a", name: "Release 12", abv: 46};
  const edited = {...original, abv: 50, manualFields: ["abv"], fieldSources: {ageYears: "https://producer.example"},
    flavourTags: ["pear"], flavourSources: ["https://producer.example"]};
  forkChangedProduct(edited, [original], () => "new");
  assert.equal(edited.id, "whisky-new");
  assert.deepEqual(edited.manualFields, ["abv"]);
  for (const field of ["fieldSources", "flavourTags", "flavourSources"]) assert.equal(edited[field], undefined);
});

test("saved server IDs are adopted without replacing live objects or concurrent manual edits", () => {
  const submitted = {id: "meeting-a", revision: 1, samples: [{id: "sample-a",
    bottle: {id: "client-id", name: "Example 12", abv: null, ageStatement: "unknown", ageYears: null},
    ratings: [{memberId: "member-a", score: 0}]}]};
  const saved = structuredClone(submitted);
  saved.revision = 2;
  Object.assign(saved.samples[0].bottle, {id: "server-id", abv: 46, ageStatement: "years", ageYears: 12,
    fieldSources: {abv: "https://producer.example", ageYears: "https://producer.example"}});
  for (const abv of [null, 47]) {
    const local = structuredClone(submitted), liveBottle = local.samples[0].bottle;
    liveBottle.abv = abv; markManual(liveBottle, "abv");
    local.samples[0].ratings[0].score = 81;
    reconcileSavedMeeting(local, submitted, saved);
    assert.equal(local.samples[0].bottle, liveBottle);
    assert.equal(liveBottle.id, "server-id");
    assert.equal(liveBottle.abv, abv);
    assert.equal(liveBottle.ageYears, 12);
    assert.equal(autoSource(liveBottle, "abv"), null);
    assert.equal(autoSource(liveBottle, "ageYears").site, "producer.example");
    assert.equal(local.samples[0].ratings[0].score, 81);
    assert.equal(local.revision, 2);
  }
  const replaced = structuredClone(submitted);
  replaced.samples[0].bottle = {id: "another-bottle", name: "A different release", abv: 55};
  reconcileSavedMeeting(replaced, submitted, saved);
  assert.deepEqual(replaced.samples[0].bottle, {id: "another-bottle", name: "A different release", abv: 55});
  const clean = structuredClone(submitted);
  reconcileSavedMeeting(clean, submitted, saved);
  assert.equal(clean.samples[0].bottle.id, "server-id");
  assert.equal(clean.samples[0].bottle.abv, 46);
});
