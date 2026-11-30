const editable = new Set(["distilleryId", "ageStatement", "ageYears", "abv", "origin", "bottler", "cask", "notes"]);

export function markManual(bottle, ...fields) {
  if (fields.some(field => !editable.has(field))) throw new Error("Invalid manual research field.");
  bottle.manualFields = [...new Set([...(bottle.manualFields ?? []), ...fields])];
  for (const field of fields) {
    if (bottle.fieldSources) delete bottle.fieldSources[field];
  }
  if (fields.includes("notes")) {
    delete bottle.flavourTags;
    delete bottle.flavourSources;
    if (bottle.fieldSources) delete bottle.fieldSources.flavourTags;
  }
}

export function autoSource(bottle, field) {
  const value = bottle.fieldSources?.[field];
  if (value === undefined) return null;
  if (typeof value !== "string" || !URL.canParse(value)) throw new Error("Invalid automatic field source.");
  const url = new URL(value);
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error("Invalid automatic field source.");
  return {url: url.href, site: url.hostname};
}

export function reconcileSavedMeeting(current, submitted, saved) {
  if (current.id !== saved.id || submitted.id !== saved.id) throw new Error("Saved meeting identity changed.");
  current.revision = saved.revision;
  for (const accepted of saved.samples) {
    const sent = submitted.samples.find(sample => sample.id === accepted.id);
    const local = current.samples.find(sample => sample.id === accepted.id);
    if (!sent || !local || local.bottle.id !== sent.bottle.id || local.bottle.name !== sent.bottle.name) continue;
    const bottle = local.bottle, protectedFields = new Set(bottle.manualFields ?? []);
    if (protectedFields.has("distilleryId")) protectedFields.add("distilleryIds");
    if (protectedFields.has("bottler")) protectedFields.add("bottlerId");
    if (protectedFields.has("ageStatement") || protectedFields.has("ageYears")) {
      protectedFields.add("ageStatement"); protectedFields.add("ageYears");
    }
    if (protectedFields.has("notes")) {
      protectedFields.add("flavourTags"); protectedFields.add("flavourSources");
    }
    // Keep the same object: form listeners may still be editing it while the save completes.
    for (const key of new Set([...Object.keys(sent.bottle), ...Object.keys(accepted.bottle)])) {
      if (key === "id" || key === "manualFields" || key === "fieldSources" || protectedFields.has(key)) continue;
      if (JSON.stringify(bottle[key]) !== JSON.stringify(sent.bottle[key])) continue;
      if (Object.hasOwn(accepted.bottle, key)) bottle[key] = structuredClone(accepted.bottle[key]);
      else delete bottle[key];
    }
    bottle.id = accepted.bottle.id;
    for (const field of new Set([...Object.keys(sent.bottle.fieldSources ?? {}), ...Object.keys(accepted.bottle.fieldSources ?? {})])) {
      if (protectedFields.has(field)) {
        if (bottle.fieldSources) delete bottle.fieldSources[field];
      } else if (JSON.stringify(bottle[field]) === JSON.stringify(accepted.bottle[field])) {
        const source = accepted.bottle.fieldSources?.[field];
        if (source) (bottle.fieldSources ??= {})[field] = source;
        else if (bottle.fieldSources) delete bottle.fieldSources[field];
      }
    }
  }
}
