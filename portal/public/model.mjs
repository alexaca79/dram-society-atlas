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
