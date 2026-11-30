import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {verifyCandidates, publicBottleIdentity, flavourWords, httpsSource, stripPrivate} from "../portal/research.mjs";
import {validateMeeting} from "../portal/validation.mjs";

const name = "Example Reserve Batch B4";
const identity = publicBottleIdentity({name});
const url = "https://www.thewhiskyexchange.com/p/123/example";
const source = (raw = "ABV: 46%", address = url, title = name) => ({url: address, title, raw_content: `# ${title}\n${raw}`});
const candidate = (field = "abv", value = 46, quote = "ABV: 46%", address = url) => ({field, value, quote, url: address});
const verify = (sources, candidates, bottle = identity, catalog) => verifyCandidates(bottle, sources, candidates, catalog);

test("generated vocabulary exactly matches actual scripts.refresh.FAMILIES", () => {
  const actual = JSON.parse(execFileSync("python", ["-c", "import json; from scripts.refresh import FAMILIES; print(json.dumps(FAMILIES))"],
    {cwd: new URL("..", import.meta.url), encoding: "utf8"}));
  const generated = JSON.parse(readFileSync(new URL("../portal/vocabulary.json", import.meta.url), "utf8"));
  assert.deepEqual(generated, actual);
  assert.deepEqual([...flavourWords].sort(), [...new Set(Object.values(actual).flatMap(words => words.split(" ")))].sort());
  assert.ok(flavourWords.has("pear"));
  assert.ok(!flavourWords.has("magical"));
});
test("exact page identity, verbatim tiny quotes, typed values, and trusted domain verify", () => {
  assert.equal(verify([source()], [candidate()]).fields.abv.value, 46);
  assert.equal(verify([source("ABV: 46%", url, `${name} | The Whisky Exchange`)], [candidate()]).fields.abv.value, 46);
  assert.equal(verify([source("| **ABV** | 46% |")], [candidate("abv", 46, "46%")]).fields.abv.value, 46);
});
test("fabricated quotes, value mismatches, source URLs, string numbers and lengthy quotes fail closed", () => {
  for (const forged of [
    candidate("abv", 46, "ABV: 48%"), candidate("abv", 48), candidate("abv", "46"),
    candidate("abv", 46, "ABV: 46%", "https://attacker.example/bottle"),
    candidate("abv", 46, "x".repeat(161)), candidate("abv", 46, ""),
    candidate("abv", 46, "ABV: 46%\nNose: honey"),
  ]) assert.deepEqual(verify([source()], [forged]).fields, {});
  assert.deepEqual(verify([{...source(), raw_content: "", content: "ABV: 46%"}], [candidate()]).fields, {});
  assert.deepEqual(verify([{...source(), raw_content: "ABV: 46%"}], [candidate()]).fields, {});
});
test("near matches, extra numeric identity tokens and unrelated title suffixes never match", () => {
  for (const wrong of ["Example Reserve Batch B40", "Example Reserve", "Example Reserve Batch B5", "Example Reserve Batch B4 2023",
    `${name} - 2024 release`, `${name} | Batch B5`, `${name} - another shop`, `Buy ${name}`, `${name} Cask 99`]) {
    assert.deepEqual(verify([source("ABV: 46%", url, wrong)], [candidate()]).fields, {}, wrong);
  }
  for (const [field, value, wrong] of [["release", "2024", "2023"], ["batch", "A7", "A8"],
    ["caskNumber", "123", "124"], ["distilledYear", 2002, 2003], ["bottledYear", 2022, 2023], ["volumeMl", 700, 750]]) {
    const bottle = publicBottleIdentity({name: "Example Reserve", [field]: value});
    const label = field === "caskNumber" ? "cask" : field === "volumeMl" ? "" : field.replace("Year", "");
    const goodTitle = `Example Reserve ${label} ${value}${field === "volumeMl" ? "ml" : ""}`.replace(/\s+/g, " ");
    assert.equal(verify([source("ABV: 46%", url, goodTitle)], [candidate()], bottle).fields.abv.value, 46);
    assert.deepEqual(verify([source("ABV: 46%", url, goodTitle.replace(String(value), String(wrong)))], [candidate()], bottle).fields, {});
  }
});
test("age numbers cannot stand in for explicit batch or cask qualifiers", () => {
  const base = "Example Reserve 12 Year Old";
  for (const [field, label] of [["batch", "Batch"], ["caskNumber", "Cask"]]) {
    const bottle = publicBottleIdentity({name: base, [field]: "12"});
    for (const underspecified of [base, `${base} | The Whisky Exchange`, `${base} ${label}`,
      `${base} ${label === "Batch" ? "Cask" : "Batch"} 12`, `${base} ${label} 123`]) {
      assert.deepEqual(verify([source("ABV: 46%", url, underspecified)], [candidate()], bottle).fields, {}, underspecified);
    }
    assert.equal(verify([source("ABV: 46%", url, `${base} ${label} 12`)], [candidate()], bottle).fields.abv.value, 46);
    for (const qualifier of [`${label} 12`, `${label} No. 12`, `${label} Number 12`, `${label} #12`]) {
      const qualified = `${base} ${qualifier}`, exact = publicBottleIdentity({name: qualified, [field]: "12"});
      assert.equal(verify([source("ABV: 46%", url, qualified)], [candidate()], exact).fields.abv.value, 46, qualified);
    }
  }
  const batchAndCask = publicBottleIdentity({name: `${base} Batch 12`, batch: "12", caskNumber: "12"});
  assert.deepEqual(verify([source("ABV: 46%", url, batchAndCask.name)], [candidate()], batchAndCask).fields, {});
  assert.equal(verify([source("ABV: 46%", url, `${batchAndCask.name} Cask 12`)], [candidate()], batchAndCask).fields.abv.value, 46);
});
test("other overlapping numeric values also require their own identity context", () => {
  for (const [field, value, name, suffix] of [
    ["release", "2024", "Example Reserve Distilled 2024", "release 2024"],
    ["distilledYear", 2012, "Example Reserve Bottled 2012", "distilled 2012"],
    ["bottledYear", 2012, "Example Reserve Distilled 2012", "bottled 2012"],
    ["volumeMl", 700, "Example Reserve Cask 700", "700ml"],
  ]) {
    const bottle = publicBottleIdentity({name, [field]: value});
    assert.deepEqual(verify([source("ABV: 46%", url, name)], [candidate()], bottle).fields, {});
    assert.equal(verify([source("ABV: 46%", url, `${name} ${suffix}`)], [candidate()], bottle).fields.abv.value, 46);
  }
});
test("recommendation sections and other product contexts cannot supply a fact", () => {
  for (const raw of [
    "## Related products\nABV: 46%", "You may also like\nABV: 46%",
    "## Other Bottle 18\nABV: 46%", "Other Bottle 18 ABV: 46%",
    "Another Bottle 18\nABV: 46%", "Customers who bought this also bought\nABV: 46%",
    "## Description\nCompare with another release\nABV: 46%",
    `${"x".repeat(1601)}\nABV: 46%`, "Previously ABV: 46%",
  ]) assert.deepEqual(verify([source(raw)], [candidate()]).fields, {}, raw.slice(0, 80));
  assert.deepEqual(verify([{...source(), raw_content: `## Recommended\n# ${name}\nABV: 46%`}], [candidate()]).fields, {});
});
test("one untrusted source is insufficient; independent source domains must agree", () => {
  const a = "https://shop-a.example/item", b = "https://shop-b.example/item";
  assert.deepEqual(verify([source("ABV: 46%", a)], [candidate("abv", 46, "ABV: 46%", a)]).fields, {});
  assert.equal(verify([source("ABV: 46%", a), source("ABV: 46%", b)],
    [candidate("abv", 46, "ABV: 46%", a), candidate("abv", 46, "ABV: 46%", b)]).fields.abv.value, 46);
  for (const [left, right] of [
    ["https://www.untrusted.example/item", "https://shop.untrusted.example/item"],
    ["https://one.github.io/item", "https://two.github.io/item"],
    ["https://one.co.uk/item", "https://two.co.uk/item"],
  ]) assert.deepEqual(verify([source("ABV: 46%", left), source("ABV: 46%", right)],
    [candidate("abv", 46, "ABV: 46%", left), candidate("abv", 46, "ABV: 46%", right)]).fields, {});
  for (const fake of ["https://thewhiskyexchange.com.attacker.example/item", "https://other.thewhiskyexchange.com/item"]) {
    assert.deepEqual(verify([source("ABV: 46%", fake)], [candidate("abv", 46, "ABV: 46%", fake)]).fields, {});
  }
});
test("conflicting evidence vetoes a trusted source even when the model omits the conflict", () => {
  const other = "https://independent.example/item";
  assert.deepEqual(verify([source(), source("ABV: 48%", other)], [candidate()]).fields, {});
  assert.deepEqual(verify([source("ABV: 46%\nABV: 48%")], [candidate()]).fields, {});
  assert.deepEqual(verify([source("Age: 12 years\nAge: NAS")], [candidate("ageYears", 12, "Age: 12 years")]).fields, {});
});
test("age and alcohol require contextual units, never cask counts or proof conversion", () => {
  for (const [line, field, value] of [
    ["Casks: 12 years", "ageYears", 12], ["Age: 12 casks", "ageYears", 12], ["Age: 12", "ageYears", 12],
    ["Distilled: 2012", "ageYears", 12], ["Proof: 100", "abv", 50], ["ABV: 100 proof", "abv", 50],
    ["ABV: 39%", "abv", 39], ["ABV: 90%", "abv", 90], ["Age: 150 years", "ageYears", 150],
    ["Age: 12.5 years", "ageYears", 12.5], ["Age: 0 years", "ageYears", 0],
  ]) assert.deepEqual(verify([source(line)], [candidate(field, value, line)]).fields, {});
  const years = verify([source("Age: 12 years")], [candidate("ageYears", 12, "Age: 12 years")]);
  assert.equal(years.fields.ageYears.value, 12); assert.equal(years.fields.ageStatement.value, "years");
  assert.equal(verify([source("Age (years): 12")], [candidate("ageYears", 12, "Age (years): 12")]).fields.ageYears.value, 12);
  assert.equal(verify([source("Age: No age statement")], [candidate("ageStatement", "nas", "No age statement")]).fields.ageStatement.value, "nas");
});
test("flavours use exact existing vocabulary in tasting context, not prose or negated flavours", () => {
  const fields = verify([source("Nose: pear and honey.")], [
    candidate("flavourTags", "pear", "pear"), candidate("flavourTags", "honey", "honey"),
    candidate("flavourTags", "magical", "magical"),
  ]).fields;
  assert.deepEqual(fields.flavourTags.value, ["honey", "pear"]);
  assert.deepEqual(fields.flavourSources.value, [url]);
  for (const [line, value] of [["Cask: sherry", "sherry"], ["Nose: without smoke", "smoke"], ["Nose: peatiness", "peat"],
    ["Nose: honey", "Honey"], ["Nose: magical sunshine", "magical sunshine"]]) {
    for (const quote of [line, value]) assert.deepEqual(verify([source(line)], [candidate("flavourTags", value, quote)]).fields, {});
  }
});
test("negative and exclusionary tasting contexts cannot become positive flavour tags", () => {
  for (const [line, word] of [
    ["Nose: no smoke", "smoke"], ["Nose: peat-free", "peat"], ["Nose: peat free", "peat"],
    ["Nose: peat\u2011free", "peat"], ["Nose: free of peat", "peat"], ["Nose: smoke is absent", "smoke"],
    ["Nose: absence of smoke", "smoke"], ["Nose: lacking smoke", "smoke"],
    ["Nose: neither peat nor smoke", "peat"], ["Nose: non-smoky", "smoky"],
    ["Nose: doesn't have smoke", "smoke"], ["Nose: isn\u2019t smoky", "smoky"],
    ["Nose: hardly any smoke", "smoke"], ["Nose: smoke is excluded", "smoke"],
    ["Nose: no smoke, but honey", "honey"],
  ]) {
    for (const quote of [word, line]) {
      assert.deepEqual(verify([source(line)], [candidate("flavourTags", word, quote)]).fields, {}, `${line}; quote=${quote}`);
    }
  }
  assert.deepEqual(verify([source("Nose: smoke and peat")], [
    candidate("flavourTags", "smoke", "smoke"), candidate("flavourTags", "peat", "peat"),
  ]).fields.flavourTags.value, ["peat", "smoke"]);
});
test("distilleries resolve exact catalog identities or become private suggestions, never guessed IDs", () => {
  const catalog = {distilleries: [{id: "d1", name: "Example Distillery", aliases: ["Exact Alias"]}]};
  assert.equal(verify([source("Distillery: Exact Alias")], [candidate("distillery", "Exact Alias", "Distillery: Exact Alias")],
    identity, catalog).fields.distilleryId.value, "d1");
  const unknown = verify([source("Distillery: Example Distiller")], [candidate("distillery", "Example Distiller", "Distillery: Example Distiller")], identity, catalog);
  assert.deepEqual(unknown.fields, {}); assert.equal(unknown.suggestions[0].value, "Example Distiller");
});
test("URLs and private research metadata are strictly isolated from safe output", () => {
  for (const bad of ["http://example.com", "https://user:password@example.com", "javascript:alert(1)",
    "https://localhost/path", "https://127.0.0.1/path", "https://example.com/#fragment",
    "https://example.com./path", "https://[::1]/path", "https://example.com:8443/path"]) assert.equal(httpsSource(bad), false);
  assert.equal(httpsSource(url), true);
  assert.deepEqual(stripPrivate({manualFields: ["abv"], bottle: {research: {quote: "private"}, fieldSources: {abv: url}, notes: "Manual notes", evidence: {abv: {quote: "private", value: "46"}}}}),
    {bottle: {fieldSources: {abv: url}, notes: "Manual notes", evidence: {abv: {value: "46"}}}});
});
test("Node public annotation validation matches field and vocabulary constraints", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/archive.json", import.meta.url)));
  const meeting = fixture.meetings[0], bottle = meeting.samples[0].bottle;
  Object.assign(bottle, {flavourTags: ["pear"], flavourSources: [url], fieldSources: {abv: url, flavourTags: url}, manualFields: ["abv"]});
  assert.doesNotThrow(() => validateMeeting(meeting, fixture));
  for (const change of [
    {flavourTags: ["made-up"]}, {flavourTags: ["pear"], flavourSources: []}, {flavourTags: ["pear", "pear"]},
    {flavourSources: ["http://example.com"]}, {fieldSources: {notes: url}}, {manualFields: ["name"]},
  ]) {
    const copy = structuredClone(meeting); Object.assign(copy.samples[0].bottle, change);
    assert.throws(() => validateMeeting(copy, fixture));
  }
});
