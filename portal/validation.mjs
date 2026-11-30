import vocabulary from "./vocabulary.json" with {type: "json"};
const flavourWords = new Set(Object.values(vocabulary).flatMap(words => words.split(" ")));
export class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export function check(ok, message, status = 400, code = "invalid_input") {
  if (!ok) throw new HttpError(status, code, message);
}
export function text(value, label, max = 200, empty = false) {
  check(typeof value === "string" && value.length <= max && (empty || value.trim()), `Invalid ${label}.`);
}
export const nameKey = value => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function meetingDate(value) {
  check(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value), "Use an ISO meeting date.");
  const parsed = new Date(`${value}T12:00:00Z`);
  check(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value, "Invalid meeting date.");
}
function sourceUrl(value) {
  text(value, "source URL", 2000);
  let parsed;
  try { parsed = new URL(value); } catch { throw new HttpError(400, "invalid_input", "Invalid source URL."); }
  check(parsed.protocol === "https:" && !parsed.username && !parsed.password, "Invalid source URL.");
}
export function validateProduct(bottle, catalog) {
  for (const [field, collection] of [["brandId", "brands"], ["bottlerId", "organizations"], ["bottledForId", "organizations"]]) {
    check(bottle[field] == null || (catalog[collection] ?? []).some(item => item.id === bottle[field]), `Unknown ${field}.`);
  }
  const ids = bottle.distilleryIds === undefined ? (bottle.distilleryId ? [bottle.distilleryId] : []) : bottle.distilleryIds;
  check(Array.isArray(ids) && new Set(ids).size === ids.length && ids.every(id => catalog.distilleries.some(item => item.id === id)), "Invalid contributing distilleries.");
  check(bottle.distilleryId == null || ids.includes(bottle.distilleryId), "Primary distillery missing from contributors.");
  check(bottlingTypes.includes(bottle.bottlingType ?? "unknown"), "Invalid bottling type.");
  check(categories.includes(bottle.category ?? "unknown"), "Invalid whisky category.");
  for (const field of ["country", "region", "finish", "batch", "release", "caskNumber"]) text(bottle[field] ?? "", field, 300, true);
  for (const [field, maximum] of [["distilledYear", 2200], ["bottledYear", 2200], ["volumeMl", 100000]]) {
    check(bottle[field] == null || (Number.isInteger(bottle[field]) && bottle[field] > 0 && bottle[field] <= maximum), `Invalid ${field}.`);
  }
  check(!bottle.distilledYear || !bottle.bottledYear || bottle.distilledYear <= bottle.bottledYear, "Bottled before distillation.");
  for (const field of ["aliases", "identityIssues"]) {
    check(bottle[field] === undefined || Array.isArray(bottle[field]), `Invalid ${field}.`);
    for (const value of bottle[field] ?? []) text(value, field, 10000);
  }
  check(bottle.evidence === undefined || (bottle.evidence && typeof bottle.evidence === "object" && !Array.isArray(bottle.evidence)), "Invalid evidence.");
  for (const [field, evidence] of Object.entries(bottle.evidence ?? {})) {
    check([...productFields, "origin", "bottler"].includes(field) && evidence && typeof evidence === "object", "Invalid evidence field.");
    text(evidence.value, "evidence value", 10000);
    check(["source-label", "reviewed-alias", "verified-relationship", "manual"].includes(evidence.kind ?? "source-label"), "Invalid evidence kind.");
    if (evidence.source) sourceUrl(evidence.source);
  }
  if (bottle.manualFields !== undefined) {
    const editable = ["distilleryId", "distilleryIds", "ageStatement", "ageYears", "abv", "origin", "bottler", "cask", "notes", "flavourTags"];
    check(Array.isArray(bottle.manualFields) && bottle.manualFields.length <= editable.length
      && bottle.manualFields.every(field => editable.includes(field)), "Invalid manual field ownership.");
  }
  if (bottle.flavourTags !== undefined) {
    check(Array.isArray(bottle.flavourTags) && bottle.flavourTags.length <= 30
      && new Set(bottle.flavourTags).size === bottle.flavourTags.length
      && bottle.flavourTags.every(tag => typeof tag === "string" && flavourWords.has(tag)), "Invalid researched flavour tags.");
    check(!bottle.flavourTags.length || bottle.flavourSources?.length > 0, "Researched flavour tags require sources.");
  }
  if (bottle.flavourSources !== undefined) {
    check(Array.isArray(bottle.flavourSources) && bottle.flavourSources.length <= 10, "Invalid flavour sources.");
    for (const source of bottle.flavourSources) sourceUrl(source);
  }
  if (bottle.fieldSources !== undefined) {
    check(bottle.fieldSources && typeof bottle.fieldSources === "object" && !Array.isArray(bottle.fieldSources), "Invalid field sources.");
    for (const [field, source] of Object.entries(bottle.fieldSources)) {
      check([...productFields, "origin", "flavourTags"].includes(field), "Invalid field source.");
      sourceUrl(source);
    }
  }
}
export function validateMeeting(meeting, catalog, publish = false) {
  check(meeting && typeof meeting === "object", "Missing meeting.");
  text(meeting.id, "meeting ID"); meetingDate(meeting.date);
  check(Number.isInteger(meeting.revision) && meeting.revision >= 0, "Invalid edit revision.");
  check(Array.isArray(meeting.samples) && meeting.samples.length <= 100, "Invalid samples.");
  check(!publish || meeting.samples.length > 0, "Add a sample before publishing.");
  const members = new Set(catalog.members.map(item => item.id));
  const distilleries = new Set(catalog.distilleries.map(item => item.id));
  if (meeting.attendeeIds !== undefined) {
    check(Array.isArray(meeting.attendeeIds) && new Set(meeting.attendeeIds).size === meeting.attendeeIds.length
      && meeting.attendeeIds.every(id => members.has(id)), "Invalid attendees.");
  }
  const ids = new Set(), numbers = new Set();
  for (const sample of meeting.samples) {
    text(sample.id, "sample ID");
    if (sample.sourceLabel !== undefined) text(sample.sourceLabel, "original whisky label", 10000);
    check(!ids.has(sample.id), "Duplicate sample ID."); ids.add(sample.id);
    check(Number.isInteger(sample.number) && sample.number > 0 && !numbers.has(sample.number), "Invalid sample number.");
    numbers.add(sample.number);
    const bottle = sample.bottle;
    check(bottle && typeof bottle === "object", "Missing bottle.");
    text(bottle.id, "bottle ID"); text(bottle.name, "whisky name", 300, !publish);
    check(bottle.distilleryId === null || distilleries.has(bottle.distilleryId), "Unknown distillery.");
    validateProduct(bottle, catalog);
    check(["unknown", "nas", "years"].includes(bottle.ageStatement), "Choose years, NAS or unknown.");
    check(bottle.ageStatement === "years" ? Number.isInteger(bottle.ageYears) && bottle.ageYears > 0 && bottle.ageYears <= 200 : bottle.ageYears === null, "Invalid age.");
    check(bottle.abv === null || (typeof bottle.abv === "number" && Number.isFinite(bottle.abv) && bottle.abv > 0 && bottle.abv <= 100), "Invalid ABV.");
    for (const field of ["origin", "bottler", "cask", "notes"]) text(bottle[field] ?? "", field, field === "notes" ? 10000 : 300, true);
    check(Array.isArray(sample.ratings) && sample.ratings.length <= 1000, "Invalid ratings.");
    const seen = new Set();
    for (const rating of sample.ratings) {
      check(members.has(rating.memberId) && !seen.has(rating.memberId), "Unknown or duplicate member.");
      seen.add(rating.memberId);
      check(typeof rating.score === "number" && Number.isFinite(rating.score) && rating.score >= 0 && rating.score <= 100, "Scores must be between 0 and 100.");
    }
    check(["ballots", "legacy"].includes(sample.averagePolicy ?? "ballots"), "Invalid average policy.");
    check(sample.legacyAvg == null || (typeof sample.legacyAvg === "number" && Number.isFinite(sample.legacyAvg) && sample.legacyAvg >= 0 && sample.legacyAvg <= 100), "Invalid legacy average.");
  }
  return meeting;
}
export function validateSnapshot(snapshot) {
  check(snapshot?.schema === 2, "Expected snapshot schema 2."); text(snapshot.revision, "publication revision");
  for (const collection of ["members", "distilleries", "brands", "organizations"]) {
    const rows = snapshot[collection] === undefined && ["brands", "organizations"].includes(collection) ? [] : snapshot[collection];
    check(Array.isArray(rows), `Missing ${collection}.`);
    const ids = new Set(), names = new Set();
    for (const item of rows) {
      text(item.id, "catalog ID"); text(item.name, "catalog name");
      check(!ids.has(item.id) && !names.has(nameKey(item.name)), "Duplicate catalog entry.");
      ids.add(item.id); names.add(nameKey(item.name));
      check(Array.isArray(item.aliases ?? []), "Invalid aliases.");
      for (const alias of item.aliases ?? []) text(alias, "alias");
      check(item.ownerId == null || (snapshot.organizations ?? []).some(owner => owner.id === item.ownerId), "Unknown owner.");
      if (item.source) sourceUrl(item.source);
    }
  }
  check(Array.isArray(snapshot.meetings) && snapshot.meetings.length > 0, "Missing historical meetings.");
  const meetings = new Set(), samples = new Set(), products = new Map();
  for (const meeting of snapshot.meetings) {
    validateMeeting(meeting, snapshot, true);
    check(!meetings.has(meeting.id), "Duplicate meeting ID."); meetings.add(meeting.id);
    for (const sample of meeting.samples) {
      check(!samples.has(sample.id), "Duplicate global sample ID."); samples.add(sample.id);
      const signature = productSignature(sample.bottle);
      check(!products.has(sample.bottle.id) || products.get(sample.bottle.id) === signature,
        "Conflicting whisky metadata: create a distinct release instead of changing a shared identity.");
      products.set(sample.bottle.id, signature);
    }
  }
  return snapshot;
}
// Everything a ballot is: who voted, what they scored, which tasting. Whisky facts are left out on purpose;
// `moved` maps a sample ID to the bottle ID it was originally filed under, so a merge reads as no change.
export function ballotCore(snapshot, moved = new Map()) {
  const pairs = rows => (rows ?? []).map(item => [item.id, item.name]).sort();
  return JSON.stringify({
    members: pairs(snapshot.members), brands: pairs(snapshot.brands), organizations: pairs(snapshot.organizations),
    meetings: snapshot.meetings.map(meeting => [
      meeting.id, meeting.date, meeting.revision,
      meeting.samples.map(sample => [
        sample.id, sample.number, moved.get(sample.id) ?? sample.bottle.id,
        sample.bottle.brandId ?? null, sample.bottle.bottlerId ?? null, sample.bottle.bottledForId ?? null,
        sample.averagePolicy ?? "ballots", sample.legacyAvg ?? null, sample.sourceLabel ?? null,
        sample.ratings.map(rating => [rating.memberId, rating.score]).sort(),
      ]).sort(),
    ]).sort(),
  });
}
export function ballotSignature(snapshot) {
  return JSON.stringify({
    members: snapshot.members.map(item => [item.id, item.name]).sort(),
    distilleries: snapshot.distilleries.map(item => [item.id, item.name]).sort(),
    brands: (snapshot.brands ?? []).map(item => [item.id, item.name]).sort(),
    organizations: (snapshot.organizations ?? []).map(item => [item.id, item.name]).sort(),
    meetings: snapshot.meetings.map(meeting => [
      meeting.id, meeting.date, meeting.revision,
      meeting.samples.map(sample => [
        sample.id, sample.number, sample.bottle.id, sample.bottle.distilleryId,
        sample.bottle.distilleryIds ?? [], sample.bottle.brandId ?? null, sample.bottle.bottlerId ?? null, sample.bottle.bottledForId ?? null,
        sample.averagePolicy ?? "ballots", sample.legacyAvg ?? null,
        sample.ratings.map(rating => [rating.memberId, rating.score]).sort(),
      ]).sort(),
    ]).sort(),
  });
}
import {bottlingTypes, categories, productFields, productSignature} from "./public/entities.mjs";
