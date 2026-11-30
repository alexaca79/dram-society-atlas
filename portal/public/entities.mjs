export const productFields = ["name", "distilleryId", "distilleryIds", "brandId", "bottlerId", "bottledForId", "bottler", "bottlingType",
  "ageStatement", "ageYears", "abv", "country", "region", "category", "cask", "finish", "batch",
  "release", "caskNumber", "distilledYear", "bottledYear", "volumeMl"];
export const categories = ["unknown", "single-malt", "blended-malt", "single-grain", "blended", "single-pot-still", "bourbon", "rye", "other"];
export const bottlingTypes = ["unknown", "official", "independent", "private-label"];
export const productSignature = bottle => JSON.stringify(productFields.map(field => bottle[field] ?? null));
export function catalogProduct(bottle) {
  const product = structuredClone(bottle);
  delete product.manualFields;
  product.notes = "";
  if (!product.source && !product.sourceDate) {
    delete product.profile; delete product.sourceKind;
  }
  return product;
}
export function forkChangedProduct(bottle, catalog, uuid = () => crypto.randomUUID()) {
  const existing = catalog.find(item => item.id === bottle.id);
  if (existing && productSignature(existing) !== productSignature(bottle)) {
    bottle.id = `whisky-${uuid()}`;
    bottle.aliases = [];
    bottle.evidence = {};
    for (const field of ["profile", "source", "sourceKind", "sourceDate", "flavourTags", "flavourSources", "fieldSources"]) delete bottle[field];
  }
}
