import test from "node:test";
import assert from "node:assert/strict";
import {attendees, exactMember, findMembers, newSample, parseScore, publicationProblems} from "../portal/public/model.mjs";

test("autocomplete uses reviewed aliases without conflating people", () => {
  const members = [{id: "a", name: "Alex C.", aliases: ["Alex"], frequency: 5}, {id: "b", name: "Alex A", aliases: [], frequency: 1}];
  assert.equal(exactMember(members, " alex ")[0].id, "a");
  assert.equal(exactMember(members, "Al").length, 0);
  assert.equal(findMembers(members, "Al").length, 2);
});
test("scores preserve zero and reject malformed input", () => {
  assert.equal(parseScore(""), null); assert.equal(parseScore("0"), 0); assert.equal(parseScore("98.5"), 98.5);
  for (const value of ["NaN", "Infinity", "-1", "101", "0x50", "80 points"]) assert.throws(() => parseScore(value));
});
test("samples, attendance and publishing remain explicit", () => {
  const meeting = {samples: [], attendeeIds: ["a"]};
  assert.ok(publicationProblems(meeting).length);
  const sample = newSample(meeting, () => "fixture");
  meeting.samples.push(sample);
  assert.equal(sample.number, 1);
  assert.deepEqual(attendees(meeting), ["a"]);
  sample.bottle.name = "Example"; sample.ratings.push({memberId: "b", score: 0});
  assert.deepEqual(attendees(meeting), ["a", "b"]);
  assert.deepEqual(publicationProblems(meeting), []);
  sample.bottle.ageStatement = "years";
  assert.ok(publicationProblems(meeting).length);
});
