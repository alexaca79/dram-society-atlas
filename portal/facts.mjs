import {HttpError, check, nameKey, validateMeeting, validateSnapshot, ballotCore} from "./validation.mjs";
import {expandManual, stripPrivate} from "./research.mjs";

// The cleaning pass may rewrite whisky facts and cited flavour tags, nothing else. Ballots, ratings, IDs and revisions stay as the club recorded them.
const factFields = ["name", "distilleryId", "distilleryIds", "bottlingType", "ageStatement", "ageYears", "abv", "origin", "country", "region", "category",
  "identityIssues", "flavourTags", "flavourSources"];
const keyedFields = ["evidence", "fieldSources"];
const clone = value => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const conflict = message => new HttpError(409, "conflict", message);

function patchBottle(old, fresh) {
  const owned = expandManual(old.manualFields ?? []), bottle = clone(old);
  // The editor marks origin, country and region together as "origin" when Steve types any of them.
  if (owned.has("origin")) { owned.add("country"); owned.add("region"); }
  for (const field of factFields) {
    if (owned.has(field) || fresh[field] === undefined) continue;
    if (field === "identityIssues" && owned.has("distilleryId")) continue;
    // Steve's own tasting notes or hand-picked tags are never replaced by researched ones.
    if (field === "flavourSources" && owned.has("flavourTags")) continue;
    if (field === "abv" && old.abv != null && old.abv !== fresh.abv) throw conflict("A club-recorded ABV may not change.");
    bottle[field] = clone(fresh[field]);
  }
  for (const field of keyedFields) {
    if (fresh[field] === undefined) continue;
    bottle[field] = {...bottle[field]};
    for (const [key, value] of Object.entries(fresh[field])) if (!owned.has(key)) bottle[field][key] = clone(value);
  }
  return bottle;
}
function mergedBottle(old, fresh) {
  if ((old.manualFields ?? []).length) throw conflict("A hand-edited whisky cannot be merged automatically.");
  if (old.abv != null && old.abv !== fresh.abv) throw conflict("A club-recorded ABV may not change.");
  const bottle = clone(fresh);
  if (old.notes !== undefined) bottle.notes = old.notes;
  return bottle;
}
function patchMeeting(doc, fresh, moves) {
  const incoming = new Map(fresh.samples.map(sample => [sample.id, sample]));
  check(doc.samples.length === fresh.samples.length, "The cleaned meeting has different samples.", 409, "conflict");
  let changed = 0;
  const samples = doc.samples.map(sample => {
    const next = incoming.get(sample.id);
    check(next, "The cleaned meeting has different samples.", 409, "conflict");
    const move = moves.get(sample.id);
    let bottle;
    if (move && sample.bottle.id === move.from) {
      check(next.bottle.id === move.into, "A merge does not match the cleaned snapshot.", 409, "conflict");
      bottle = mergedBottle(sample.bottle, next.bottle);
    } else {
      check(sample.bottle.id === next.bottle.id, "A whisky identity differs from the cleaned snapshot.", 409, "conflict");
      bottle = patchBottle(sample.bottle, next.bottle);
    }
    if (!same(bottle, sample.bottle)) changed++;
    return {...sample, bottle};
  });
  return {doc: {...doc, samples}, changed};
}
function readMoves(merges) {
  check(Array.isArray(merges) && merges.length <= 500, "Invalid merges.");
  const moves = new Map();
  for (const item of merges) {
    check(item && [item.sampleId, item.from, item.into].every(value => typeof value === "string" && value) && item.from !== item.into && !moves.has(item.sampleId), "Invalid merge.");
    moves.set(item.sampleId, item);
  }
  return moves;
}

/**
 * Plans how a cleaned snapshot lands in D1 without touching it. `rows` are the stored meetings as
 * {id, revision, data, published}; `existing` is the stored catalog; `before` is the job's own snapshot.
 * Throws unless the result is exactly the stored history with better facts.
 */
export function planFacts({before, cleaned, merges, existing, rows}) {
  validateSnapshot(cleaned);
  const moves = readMoves(merges), original = new Map([...moves].map(([id, move]) => [id, move.from]));
  check(ballotCore(cleaned, original) === ballotCore(before, original), "Cleaning changed historical identities or ballots.", 409, "conflict");
  const names = new Map(cleaned.distilleries.map(item => [item.id, item.name]));
  for (const item of before.distilleries) check(names.get(item.id) === item.name, "Cleaning renamed or removed a distillery.", 409, "conflict");

  const stored = new Map(existing.distilleries.map(item => [item.id, item]));
  const keys = new Map(existing.distilleries.map(item => [nameKey(item.name), item.id]));
  const created = [];
  for (const item of cleaned.distilleries) {
    if (stored.has(item.id)) { check(stored.get(item.id).name === item.name, "A stored distillery was renamed.", 409, "conflict"); continue; }
    check(!keys.has(nameKey(item.name)), `The distillery “${item.name}” already exists under another ID.`, 409, "conflict");
    created.push(item);
  }

  const catalog = {...existing, distilleries: [...existing.distilleries, ...created]};
  const byId = new Map(rows.map(row => [row.id, row]));
  const patches = [];
  let samples = 0;
  for (const meeting of cleaned.meetings) {
    const row = byId.get(meeting.id);
    check(row, "A cleaned meeting is not stored.", 409, "conflict");
    const patch = {id: row.id, revision: meeting.revision};
    if (row.data.revision === meeting.revision) {
      const result = patchMeeting(row.data, meeting, moves);
      if (result.changed) { patch.data = result.doc; samples += result.changed; }
    }
    if (row.published?.revision === meeting.revision) {
      const result = patchMeeting(row.published, meeting, moves);
      if (result.changed) patch.published = result.doc;
    }
    if (patch.data || patch.published) patches.push(patch);
  }
  const patched = new Map(patches.map(patch => [patch.id, patch]));
  const published = rows.filter(item => item.published).map(item => stripPrivate(patched.get(item.id)?.published ?? item.published));
  validateSnapshot({schema: 2, revision: cleaned.revision, ...catalog, meetings: published});
  for (const patch of patches) if (patch.data) validateMeeting(patch.data, catalog);
  return {created, patches, snapshot: stripPrivate(cleaned), stats: {
    revision: cleaned.revision, meetings: patches.length, samples, distilleries: created.length,
    unchanged: !patches.length && !created.length && same(stripPrivate(cleaned), before)}};
}
