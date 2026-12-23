import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeBlindTasting,
  findMeeting,
  loadBlindTastingAnalysis,
  parseCsvTable,
  summarizeEvidence,
} from '../.github/extensions/dram-blind-tasting/analysis.mjs';

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('archive evidence identifies the explicit flight and club-confirmed cutover', async () => {
  const report = await loadBlindTastingAnalysis(workspaceRoot);
  const summary = summarizeEvidence(report);

  assert.equal(report.schema, 1);
  assert.equal(report.confirmedEvents.length, 1);
  assert.equal(report.confirmedEvents[0].date, '2016-01-28');
  assert.equal(report.confirmedEvents[0].sampleCount, 6);
  assert.deepEqual(report.possibleEvents, [{
    date: '2017-01-26', sourceRow: 111, name: null, note: 'Mystery bottle tasting event, no new bottles',
    approvedMeeting: false, reason: 'Raw worksheet note; the blank whisky label was not an approved tasting and does not establish bottle concealment.',
  }]);
  assert.equal(report.cutover.date, '2023-03-03');
  assert.equal(report.cutover.confidence, 'club-confirmed');
  assert.equal(report.cutover.firstFormDate, '2023-03-03');
  assert.equal(report.postCutover.meetingCount, 44);
  assert.equal(report.postCutover.meetingsWithFormEvidence, 42);
  assert.equal(report.postCutover.meetingsWithoutFormEvidence, 2);
  assert.equal(report.postCutover.sampleCount, 121);
  assert.equal(report.postCutover.samplesWithFormEvidence, 110);
  assert.deepEqual(
    report.postCutover.gaps.map(gap => gap.date),
    ['2023-06-24', '2025-06-20'],
  );
  assert.deepEqual(report.dataSources.responseHeaders, [
    'Timestamp',
    'Name',
    'Whiskey tasting sample number',
    'Rating',
  ]);
  assert.equal(summary.blindCutover.date, '2023-03-03');
  assert.match(summary.interpretation, /not direct proof/i);
  assert.equal(summary.possibleBlindEvents[0].date, '2017-01-26');
});

test('meeting lookup exposes explicit, cutover, and gap evidence states', async () => {
  const report = await loadBlindTastingAnalysis(workspaceRoot);

  const confirmed = findMeeting(report, '2016-01-28');
  assert.equal(confirmed.status, 'confirmed-blind');
  assert.equal(confirmed.directBlindSampleCount, 6);
  assert.equal(confirmed.samples.filter(sample => sample.directBlind).length, 6);

  const cutover = findMeeting(report, '2023-03-03');
  assert.equal(cutover.status, 'cutover-blind');
  assert.ok(cutover.formResponseRows > 0);
  assert.ok(cutover.samples.every(sample => sample.blind && sample.blindBasis === 'cutover'));

  const gap = findMeeting(report, '2025-06-20');
  assert.equal(gap.status, 'coverage-gap');
  assert.equal(gap.formResponseRows, 0);
  assert.ok(gap.samples.every(sample => sample.blind && sample.blindBasis === 'cutover'));
  assert.throws(() => findMeeting(report, '1900-01-01'), /No archived meeting/);
  assert.equal(findMeeting(report, '2017-01-26').status, 'possible-blind');
});

test('CSV parsing preserves quoted commas, quotes, and embedded newlines', () => {
  const parsed = parseCsvTable(
    '\ufeffname,note,value\r\n"Alex, Jr.","said ""blind""\nand scored",88\r\n',
  );

  assert.deepEqual(parsed.headers, ['name', 'note', 'value']);
  assert.deepEqual(parsed.records, [{
    name: 'Alex, Jr.',
    note: 'said "blind"\nand scored',
    value: '88',
  }]);
  assert.throws(() => parseCsvTable('a,b\n"broken,2'), /ends inside a quoted field/);
});

test('malformed archive references fail explicitly', () => {
  const snapshotText = JSON.stringify({
    schema: 2,
    revision: 'test',
    meetings: [{
      id: 'meeting-test',
      date: '2023-03-03',
      revision: 1,
      samples: [{
        id: 'sample-test',
        number: 1,
        sourceLabel: 'Known sample',
        bottle: { name: 'Known sample' },
        ratings: [{ memberId: 'member-test', score: 80 }],
      }],
    }],
  });
  const responsesText = 'Timestamp,Name,Whiskey tasting sample number,Rating\n'
    + '3/3/2023 20:00:00,Alex,1,80\n';
  const decisionText = JSON.stringify({
    schema: 1,
    cutoverDate: '2023-03-03',
    explicitDates: ['2016-01-28'],
    caveat: 'Test caveat.',
  });

  assert.throws(
    () => analyzeBlindTasting({
      snapshotText,
      ratingSourcesText: 'sample_id,member_id,source_kind,source_row,disposition\n'
        + 'sample-missing,member-test,response,2,added\n',
      responsesText,
      decisionText,
    }),
    /references unknown sample/,
  );
  assert.throws(
    () => analyzeBlindTasting({
      snapshotText: JSON.stringify({ schema: 1, meetings: [] }),
      ratingSourcesText: 'sample_id,member_id,source_kind,source_row,disposition\n',
      responsesText,
      decisionText,
    }),
    /schema must be 2/,
  );
});
