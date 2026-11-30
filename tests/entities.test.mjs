import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validateSnapshot, ballotSignature} from "../portal/validation.mjs";
import {forkChangedProduct} from "../portal/public/entities.mjs";

const fixture = () => {
  const snapshot = JSON.parse(readFileSync(new URL("./fixtures/archive.json", import.meta.url)));
  snapshot.brands = [{id: "brand", name: "Example brand", aliases: []}];
  snapshot.organizations = [{id: "bottler", name: "Example independent bottler", aliases: []}];
  Object.assign(snapshot.meetings[0].samples[0].bottle, {brandId: "brand", bottlerId: "bottler", bottlingType: "independent", batch: "1"});
  return snapshot;
};
test("entity references, years and evidence validate strictly", () => {
  validateSnapshot(fixture());
  for (const [field, value] of [["brandId", "absent"], ["bottlerId", "absent"], ["distilleryIds", ["absent"]],
    ["category", "made-up"], ["volumeMl", -1], ["bottledYear", true], ["evidence", {name: {value: "x", source: "javascript:alert(1)"}}]]) {
    const snapshot = fixture();
    snapshot.meetings[0].samples[0].bottle[field] = value;
    assert.throws(() => validateSnapshot(snapshot));
  }
});
test("release changes fork identity without carrying flavour attribution", () => {
  const original = fixture().meetings[0].samples[0].bottle;
  const edited = {...original, batch: "2", profile: {Oak: ["oak"]}, source: "https://example.org/old-release"};
  forkChangedProduct(edited, [original], () => "new-release");
  assert.equal(edited.id, "whisky-new-release");
  assert.equal(edited.profile, undefined);
  assert.equal(edited.notes, original.notes);
  assert.equal(original.batch, "1");
});
test("same release identity cannot silently describe two batches or change producer in a callback", () => {
  const snapshot = fixture(), copy = structuredClone(snapshot.meetings[0].samples[0]);
  copy.id = "another-sample"; copy.number = 2; copy.bottle.batch = "2";
  snapshot.meetings[0].samples.push(copy);
  assert.throws(() => validateSnapshot(snapshot));
  const original = fixture(), changed = fixture();
  changed.meetings[0].samples[0].bottle.bottlerId = null;
  assert.notEqual(ballotSignature(original), ballotSignature(changed));
});
