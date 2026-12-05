export const key = value => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function findMembers(members, query) {
  const target = key(query);
  return members.filter(member => [member.name, ...(member.aliases ?? [])].some(name => key(name).includes(target)))
    .sort((a, b) => (b.frequency ?? 0) - (a.frequency ?? 0) || a.name.localeCompare(b.name));
}
export function exactMember(members, query) {
  const target = key(query);
  return members.filter(member => [member.name, ...(member.aliases ?? [])].some(name => key(name) === target));
}
export function parseScore(value) {
  if (!value.trim()) return null;
  if (!/^\d+(?:\.\d+)?$/.test(value.trim())) throw new Error("Enter a number from 0 to 100, or leave the score blank.");
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) throw new Error("Scores must be between 0 and 100.");
  return number;
}
function mentioned(items, text) {
  const padded = ` ${key(text)} `;
  let best = null;
  for (const item of items ?? []) {
    for (const value of new Set([item.name, ...(item.aliases ?? [])])) {
      const phrase = key(value);
      if (phrase.length < 3 || !padded.includes(` ${phrase} `)) continue;
      if (!best || phrase.length > best.length) best = {item, length: phrase.length, ambiguous: false};
      else if (phrase.length === best.length && item.id !== best.item.id) best.ambiguous = true;
    }
  }
  return best && !best.ambiguous ? best.item : null;
}
function sameValue(rows, property) {
  const values = [...new Set(rows.map(row => row[property]).filter(value => value !== "" && value != null))];
  return values.length === 1 ? values[0] : null;
}
export function parseBottleLabel(value, catalog = {}) {
  const label = String(value ?? "").trim(), bottle = {}, details = [];
  const manualFields = new Set();
  const add = (property, field, caption, fields = []) => {
    if (field === "" || field == null || field === "unknown") return;
    bottle[property] = field; details.push(caption);
    fields.forEach(value => manualFields.add(value));
  };
  const age = label.match(/\b(\d{1,3})[\s-]*(?:years?|yrs?)[\s-]*(?:old)?\b/i)
    ?? label.match(/\b(\d{1,3})\s*(?:yo|y\.?o\.?)\b/i);
  if (age && Number(age[1]) > 0 && Number(age[1]) <= 200) {
    add("ageStatement", "years", `${age[1]} years`, ["ageStatement", "ageYears"]);
    bottle.ageYears = Number(age[1]);
  } else if (/\b(?:n\.?a\.?s\.?|no age statement|non age stated)\b/i.test(label)) {
    add("ageStatement", "nas", "no age statement", ["ageStatement", "ageYears"]);
    bottle.ageYears = null;
  }
  const abv = label.match(/\b(\d{1,3}(?:\.\d{1,3})?)\s*%/i);
  if (abv && Number(abv[1]) > 0 && Number(abv[1]) <= 100)
    add("abv", Number(abv[1]), `${Number(abv[1])}% ABV`, ["abv"]);
  const batch = label.match(/\bbatch\s*(?:(?:no\.?|number|#)\s*)?([A-Za-z]*\d+[A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*)\b/i);
  if (batch) add("batch", batch[1], `batch ${batch[1]}`);
  const caskNumber = label.match(/\bcask\s*(?:(?:no\.?|number|#)\s*([A-Za-z]*\d+[A-Za-z0-9/-]*)|([A-Za-z]*\d+[A-Za-z0-9/-]*)(?![A-Za-z0-9/-]|\s*%))\b/i);
  if (caskNumber) add("caskNumber", caskNumber[1] ?? caskNumber[2], `cask ${caskNumber[1] ?? caskNumber[2]}`);
  const release = label.match(/\brelease\s*(?:no\.?|#)?\s*((?:18|19|20)\d{2})\b/i)
    ?? label.match(/\b((?:18|19|20)\d{2})\s+release\b/i);
  if (release) add("release", release[1], `${release[1]} release`);
  for (const [property, pattern] of [
    ["distilledYear", /\b(?:distilled|vintage)\s+((?:18|19|20)\d{2})\b/i],
    ["bottledYear", /\bbottled\s+((?:18|19|20)\d{2})\b/i],
  ]) {
    const year = label.match(pattern);
    if (year) add(property, Number(year[1]), `${property === "distilledYear" ? "distilled" : "bottled"} ${year[1]}`);
  }
  let volume = label.match(/\b(\d{2,5})\s*ml\b/i);
  let volumeMl = volume ? Number(volume[1]) : null;
  if (!volume) {
    const cl = label.match(/\b(\d{1,4})\s*cl\b/i);
    if (cl) volumeMl = Number(cl[1]) * 10;
  }
  if (!volume && volumeMl == null) {
    const litres = label.match(/\b(\d(?:\.\d+)?)\s*l(?:itres?)?\b/i);
    if (litres) volumeMl = Number(litres[1]) * 1000;
  }
  if (volumeMl > 0 && volumeMl <= 100000) add("volumeMl", volumeMl, `${volumeMl} ml`);
  const woods = "(?:oloroso(?: sherry)?|sherry|px(?: sherry)?|pedro xim[eé]nez|bourbon|port|madeira|bordeaux|red wine|white wine|rum|mizunara)";
  const casks = [...label.matchAll(new RegExp(`\\b((?:(?:ex-|first[- ]fill|second[- ]fill|refill)\\s*)?${woods}\\s+(?:casks?|hogsheads?|butts?|barrels?|barriques?|pipes?))\\b`, "ig"))]
    .map(match => match[1].trim()).filter((text, index, values) => values.indexOf(text) === index);
  if (casks.length) add("cask", casks.join("; "), casks.join(", "), ["cask"]);
  const finish = label.match(new RegExp(`\\b(${woods}(?:\\s+(?:cask|hogshead|barrel))?\\s+finish)\\b`, "i"));
  if (finish) add("finish", finish[1], finish[1]);
  const category = [
    [/\bblended[- ]malt\b/i, "blended-malt"],
    [/\bsingle[- ]pot[- ]still\b/i, "single-pot-still"],
    [/\bsingle[- ]malt\b/i, "single-malt"],
    [/\bsingle[- ]grain\b/i, "single-grain"],
    [/\bstraight rye\b|\brye (?:whisky|whiskey)\b/i, "rye"],
    [/\bblended (?:scotch|whisky|whiskey)\b/i, "blended"],
  ].find(([pattern]) => pattern.test(label));
  if (category) add("category", category[1], category[1].replaceAll("-", " "));
  else {
    const notMaturation = label.replace(/\bbourbon\s+(?:casks?|barrels?|hogsheads?|butts?|finish)\b/ig, "");
    if (/\bbourbon\b/i.test(notMaturation)) add("category", "bourbon", "bourbon");
  }
  const regions = [
    ["Islay", /\bislay\b/i], ["Speyside", /\bspeyside\b/i], ["Campbeltown", /\bcampbeltown\b/i],
    ["Lowland", /\blowlands?\b/i], ["Islands", /\bislands\b/i],
  ];
  if (!/\bhighland park\b/i.test(label)) regions.push(["Highland", /\bhighlands?\b/i]);
  const regionMatches = regions.filter(([, pattern]) => pattern.test(label));
  let region = regionMatches.length === 1 ? regionMatches[0][0] : null;
  let country = region ? "Scotland" : null;
  if (!country) {
    const countries = [
      ["Scotland", /\b(?:scotch|scotland|scottish)\b/i], ["Ireland", /\b(?:irish|ireland)\b/i],
      ["Canada", /\b(?:canadian|canada)\b/i], ["Japan", /\b(?:japanese|japan)\b/i],
      ["India", /\b(?:indian|india)\b/i], ["Taiwan", /\btaiwan(?:ese)?\b/i],
      ["Australia", /\baustralia(?:n)?\b/i], ["New Zealand", /\bnew zealand\b/i],
      ["France", /\bfrench|france\b/i], ["Sweden", /\bswedish|sweden\b/i],
      ["United States", /\bunited states|\bamerican (?:whisky|whiskey|single malt|bourbon|rye)\b/i],
    ];
    const matches = countries.filter(([, pattern]) => pattern.test(label));
    country = matches.length === 1 ? matches[0][0] : null;
  }
  if (!country && bottle.category === "bourbon") country = "United States";
  const distillery = mentioned(catalog.distilleries, label), brand = mentioned(catalog.brands, label);
  if (distillery) {
    add("distilleryId", distillery.id, `distillery ${distillery.name}`, ["distilleryId"]);
    bottle.distilleryIds = [distillery.id];
  } else if (brand) {
    const distilleries = [...new Set((catalog.bottles ?? []).filter(item => item.brandId === brand.id)
      .flatMap(item => item.distilleryIds ?? (item.distilleryId ? [item.distilleryId] : [])).filter(Boolean))];
    if (distilleries.length === 1) {
      add("distilleryId", distilleries[0], `distillery from ${brand.name}`, ["distilleryId"]);
      bottle.distilleryIds = distilleries;
    }
  }
  if (brand) add("brandId", brand.id, `brand ${brand.name}`);
  const related = (catalog.bottles ?? []).filter(item =>
    (bottle.distilleryId && (item.distilleryId === bottle.distilleryId || item.distilleryIds?.includes(bottle.distilleryId)))
    || (brand?.id && item.brandId === brand.id));
  if (!country) country = sameValue(related, "country");
  if (!region) region = sameValue(related, "region");
  if (country === "Scotland" && region) add("region", region, region);
  if (country) add("country", country, country);
  if (!bottle.category) {
    const relatedCategory = sameValue(related.filter(item => item.category !== "unknown"), "category");
    if (relatedCategory) add("category", relatedCategory, relatedCategory.replaceAll("-", " "));
  }
  const origin = country === "Scotland" ? region || "Scotland"
    : country === "United States" ? (bottle.category === "bourbon" ? "Bourbon" : "American") : country;
  if (origin) add("origin", origin, `origin ${origin}`, ["origin"]);
  return {bottle, details, manualFields: [...manualFields]};
}
export function attendees(meeting) {
  return [...new Set([...(meeting.attendeeIds ?? []), ...meeting.samples.flatMap(sample => sample.ratings.map(rating => rating.memberId))])];
}
export function newSample(meeting, uuid = () => crypto.randomUUID()) {
  return {id: `sample-${uuid()}`, number: Math.max(0, ...meeting.samples.map(sample => sample.number)) + 1,
    bottle: {id: `bottle-${uuid()}`, name: "", distilleryId: null, ageStatement: "unknown", ageYears: null,
      distilleryIds: [], brandId: null, bottlerId: null, bottledForId: null, bottlingType: "unknown", category: "unknown",
      abv: null, origin: "", country: "", region: "", bottler: "", cask: "", finish: "", batch: "", release: "",
      caskNumber: "", distilledYear: null, bottledYear: null, volumeMl: null, notes: ""},
    ratings: [], averagePolicy: "ballots"};
}
export function publicationProblems(meeting) {
  const problems = [];
  if (!meeting.samples.length) problems.push("Add a sample.");
  for (const sample of meeting.samples) {
    if (!sample.bottle.name.trim()) problems.push(`Reveal the whisky for sample ${sample.number}.`);
    if (sample.bottle.ageStatement === "years" && (!Number.isInteger(sample.bottle.ageYears) || sample.bottle.ageYears <= 0)) problems.push(`Enter the age for sample ${sample.number}.`);
  }
  if (!meeting.samples.some(sample => sample.ratings.length)) problems.push("Enter at least one rating.");
  return problems;
}
