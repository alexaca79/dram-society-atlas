/** Adapt the public, ID-keyed member snapshot to the existing analytics model. */
export function matchMembers(data, tastings, revision) {
  if (data?.schema !== 1 || !revision || data.revision !== revision || !Array.isArray(data.members) || !Array.isArray(data.ratings))
    throw new Error('Member data belongs to a different archive release. Reload the page and try again.');
  const memberIds = new Map(), tastingIds = new Map();
  for (const [index, member] of data.members.entries()) {
    if (typeof member.id !== 'string' || !member.id || memberIds.has(member.id) || typeof member.name !== 'string' || !member.name.trim())
      throw new Error('Invalid or duplicate member identity.');
    memberIds.set(member.id, index);
  }
  for (const [index, tasting] of tastings.entries()) {
    if (!tasting.id || tastingIds.has(tasting.id)) throw new Error('Invalid or duplicate tasting identity.');
    tastingIds.set(tasting.id, index);
  }
  const matched = tastings.map((_, index) => [index, Array(data.members.length).fill('')]);
  for (const rating of data.ratings) {
    const member = memberIds.get(rating.memberId), tasting = tastingIds.get(rating.tastingId);
    if (member === undefined || tasting === undefined || typeof rating.score !== 'number' || !Number.isFinite(rating.score) || rating.score < 0 || rating.score > 100)
      throw new Error('Invalid member rating or reference.');
    if (matched[tasting][1][member] !== '') throw new Error('Duplicate member rating.');
    matched[tasting][1][member] = String(rating.score);
  }
  return {members: data.members.map(member => member.name), matched, newer: 0};
}
