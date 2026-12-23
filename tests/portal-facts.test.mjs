import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {planFacts} from "../portal/facts.mjs";
import {ballotCore} from "../portal/validation.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/archive.json", import.meta.url)));

// Two meetings: the second tasted the same whisky again under a separate ID, which the cleaning pass merges.
function world() {
  const raw = fixture(), first = raw.meetings[0];
  const second = structuredClone(first);
  Object.assign(second, {id: "meeting-two", date: "2026-12-18"});
  Object.assign(second.samples[0], {id: "sample-two", ratings: [{memberId: "member-a", score: 80}, {memberId: "member-b", score: 70}]});
  second.samples[0].bottle = {...structuredClone(first.samples[0].bottle), id: "bottle-twin", notes: "Second pour"};
  raw.meetings.push(second);

  const cleaned = structuredClone(raw);
  cleaned.distilleries.push({id: "distillery-new", name: "Brand New", aliases: []});
  const survivor = cleaned.meetings[0].samples[0].bottle;
  Object.assign(survivor, {name: "Example 12 Year", category: "single-malt", bottlingType: "official", country: "Scotland", region: "Speyside",
    distilleryId: "distillery-new", distilleryIds: ["distillery-new"], identityIssues: [], fieldSources: {category: "https://example.com/page"}});
  cleaned.meetings[1].samples[0].bottle = {...structuredClone(survivor), notes: "Second pour"};
  const merges = [{sampleId: "sample-two", from: "bottle-twin", into: "bottle-example"}];

  const existing = {members: raw.members, distilleries: raw.distilleries, brands: [], organizations: []};
  const rows = raw.meetings.map(meeting => ({id: meeting.id, revision: meeting.revision, data: structuredClone(meeting), published: structuredClone(meeting)}));
  return {raw, cleaned, merges, existing, rows};
}
const plan = (w, changes = {}) => planFacts({before: w.raw, cleaned: w.cleaned, merges: w.merges, existing: w.existing, rows: w.rows, ...changes});
const rejects = (action, status = 409) => assert.throws(action, error => error.status === status);

test("cleaned facts reach every stored copy while ballots, ratings and IDs stay exactly as recorded", () => {
  const w = world(), result = plan(w);
  assert.deepEqual(result.stats, {revision: "fixture-publication", meetings: 2, samples: 2, distilleries: 1, unchanged: false});
  assert.deepEqual(result.created.map(item => item.name), ["Brand New"]);
  for (const patch of result.patches) {
    for (const doc of [patch.data, patch.published]) {
      const stored = w.rows.find(row => row.id === patch.id).data;
      assert.equal(doc.revision, stored.revision);
      assert.deepEqual(doc.samples.map(sample => [sample.id, sample.number, sample.ratings, sample.averagePolicy]),
        stored.samples.map(sample => [sample.id, sample.number, sample.ratings, sample.averagePolicy]));
      assert.equal(doc.samples[0].bottle.name, "Example 12 Year");
      assert.equal(doc.samples[0].bottle.category, "single-malt");
      assert.equal(doc.samples[0].bottle.distilleryId, "distillery-new");
    }
  }
  assert.equal(ballotCore(result.snapshot, new Map([["sample-two", "bottle-twin"]])), ballotCore(w.raw, new Map([["sample-two", "bottle-twin"]])));
});
test("a merge moves the tasting to the surviving whisky, keeps its own notes, and must be declared", () => {
  const w = world(), twin = plan(w).patches.find(patch => patch.id === "meeting-two").data.samples[0].bottle;
  assert.equal(twin.id, "bottle-example");
  assert.equal(twin.notes, "Second pour");
  rejects(() => plan(w, {merges: []}));
  rejects(() => plan(w, {merges: [{sampleId: "sample-two", from: "bottle-other", into: "bottle-example"}]}));
});
test("the club's recorded ABV can be filled when blank but never changed", () => {
  const w = world();
  for (const meeting of w.cleaned.meetings) meeting.samples[0].bottle.abv = 40;
  rejects(() => plan(w));
  for (const group of [w.rows.map(row => row.data), w.rows.map(row => row.published), w.raw.meetings]) for (const meeting of group) meeting.samples[0].bottle.abv = null;
  assert.equal(plan(w).patches[0].data.samples[0].bottle.abv, 40);
});
test("ballots cannot change: scores, members, sample numbers and revisions are all guarded", () => {
  for (const change of [
    w => { w.cleaned.meetings[0].samples[0].ratings[0].score = 1; },
    w => { w.cleaned.meetings[0].samples[0].number = 7; },
    w => { w.cleaned.meetings[0].samples[0].ratings.pop(); },
    w => { w.cleaned.meetings[0].revision = 9; },
    w => { w.cleaned.members[0].name = "Someone Else"; },
    w => { w.cleaned.distilleries[0].name = "Renamed Distillery"; },
  ]) { const w = world(); change(w); rejects(() => plan(w), 409); }
});
test("a distillery that already exists under another ID is refused, not duplicated", () => {
  const w = world();
  w.existing.distilleries.push({id: "distillery-other", name: "brand new", aliases: []});
  rejects(() => plan(w));
});
test("explicit distillery aliases merge catalog IDs and remap stored drafts without touching ballots", () => {
  const w = world(), old = "distillery-example", canonical = "distillery-canonical";
  const raw = w.raw.distilleries[0];
  w.cleaned.distilleries[0] = {id: canonical, name: "Canonical Distillery", aliases: [raw.name]};
  w.existing.distilleries.push({id: canonical, name: "Canonical Distillery", aliases: []});
  for (const meeting of w.cleaned.meetings) for (const sample of meeting.samples) {
    if (sample.bottle.distilleryId === old) sample.bottle.distilleryId = canonical;
    sample.bottle.distilleryIds = (sample.bottle.distilleryIds ?? []).map(id => id === old ? canonical : id);
  }
  w.rows[0].data.samples[0].bottle.manualFields = ["distilleryId"];
  w.rows[1].data.revision = 5; w.rows[1].revision = 5;
  const result = plan(w);
  assert.deepEqual(result.removed, [old]);
  assert.deepEqual(result.catalogUpdates.map(item => item.id), [canonical]);
  assert.ok(result.catalogUpdates[0].aliases.includes(raw.name));
  const manual = result.patches.find(patch => patch.id === "meeting-example").data.samples[0].bottle;
  assert.equal(manual.distilleryId, canonical);
  assert.deepEqual(manual.manualFields, ["distilleryId"]);
  const latest = result.patches.find(patch => patch.id === "meeting-two").data;
  assert.equal(latest.revision, 5);
  assert.equal(latest.samples[0].bottle.distilleryId, canonical);
  assert.deepEqual(latest.samples[0].ratings, w.rows[1].data.samples[0].ratings);
  const second = plan(w, {before: result.snapshot, existing: {members: w.existing.members, distilleries: [result.catalogUpdates[0], ...result.created], brands: [], organizations: []},
    rows: w.rows.map(row => ({...row, data: result.patches.find(patch => patch.id === row.id)?.data ?? row.data,
      published: result.patches.find(patch => patch.id === row.id)?.published ?? row.published}))});
  assert.equal(second.stats.unchanged, true);
});
test("hand-edited fields and private fields in the portal survive; unedited copies only", () => {
  const w = world();
  Object.assign(w.rows[0].data.samples[0].bottle, {manualFields: ["ageStatement"], ageStatement: "nas", ageYears: null, quote: "kept", research: {run: 1}});
  w.raw.meetings[0].samples[0].bottle.ageStatement = "nas"; w.raw.meetings[0].samples[0].bottle.ageYears = null;
  w.cleaned.meetings[0].samples[0].bottle.ageStatement = "years"; w.cleaned.meetings[0].samples[0].bottle.ageYears = 12;
  const edited = plan(w).patches.find(patch => patch.id === "meeting-example").data.samples[0].bottle;
  assert.equal(edited.ageStatement, "nas");
  assert.equal(edited.ageYears, null);
  assert.deepEqual(edited.manualFields, ["ageStatement"]);
  assert.equal(edited.quote, "kept");
  assert.equal(edited.category, "single-malt");
  w.rows[1].data.revision = 5; w.rows[1].revision = 5;
  const later = plan(w).patches.find(patch => patch.id === "meeting-two");
  assert.equal(later.data, undefined);
  assert.equal(later.published.samples[0].bottle.id, "bottle-example");
});
test("cited flavour tags reach the portal, but never over Steve's own notes or hand-picked tags", () => {
  const url = "https://producer.example/notes", flavoured = () => {
    const w = world();
    for (const meeting of w.cleaned.meetings) {
      const bottle = meeting.samples[0].bottle;
      Object.assign(bottle, {flavourTags: ["honey", "pear"], flavourSources: [url], fieldSources: {...bottle.fieldSources, flavourTags: url}});
    }
    return w;
  };
  const stored = w => plan(w).patches.find(patch => patch.id === "meeting-example").data.samples[0].bottle;
  const filled = stored(flavoured());
  assert.deepEqual([filled.flavourTags, filled.flavourSources, filled.fieldSources.flavourTags], [["honey", "pear"], [url], url]);
  for (const own of [{manualFields: ["notes"], notes: "Private note"}, {manualFields: ["flavourTags"], flavourTags: ["fig"], flavourSources: ["https://steve.example/"]}]) {
    const w = flavoured();
    Object.assign(w.rows[0].data.samples[0].bottle, own);
    const kept = stored(w);
    assert.deepEqual([kept.flavourTags, kept.flavourSources, kept.fieldSources.flavourTags], [own.flavourTags, own.flavourSources, undefined]);
    assert.equal(kept.category, "single-malt");
  }
});
test("the tidied origin label reaches the portal, but never over a place Steve typed himself", () => {
  const tidied = () => {
    const w = world();
    for (const meeting of w.cleaned.meetings) Object.assign(meeting.samples[0].bottle, {origin: "Speyside"});
    return w;
  };
  const stored = w => plan(w).patches.find(patch => patch.id === "meeting-example").data.samples[0].bottle;
  assert.deepEqual([stored(tidied()).origin, stored(tidied()).country, stored(tidied()).region], ["Speyside", "Scotland", "Speyside"]);
  const w = tidied();
  Object.assign(w.rows[0].data.samples[0].bottle, {manualFields: ["origin"], origin: "Highlands", country: "", region: ""});
  const kept = stored(w);
  assert.deepEqual([kept.origin, kept.country, kept.region], ["Highlands", "", ""]);
  assert.equal(kept.category, "single-malt");
});
test("planning twice is a no-op, and the cleaned snapshot must be internally consistent", () => {
  const w = world(), first = plan(w);
  const after = {...w.existing, distilleries: [...w.existing.distilleries, ...first.created]};
  const rows = w.rows.map(row => { const patch = first.patches.find(item => item.id === row.id); return {...row, data: patch?.data ?? row.data, published: patch?.published ?? row.published}; });
  assert.equal(plan(w, {before: first.snapshot, existing: after, rows}).stats.unchanged, true);
  const broken = world();
  broken.cleaned.meetings[1].samples[0].bottle.category = "bourbon";
  rejects(() => plan(broken), 400);
});
