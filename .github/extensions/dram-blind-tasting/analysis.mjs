import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_FILES = Object.freeze({
  snapshot: ['archive', 'baseline', 'approved-snapshot.json'],
  ratingSources: ['archive', 'baseline', 'rating_sources.csv'],
  responses: ['archive', 'baseline', 'sources', 'responses.csv'],
  legacy: ['archive', 'baseline', 'sources', 'legacy.csv'],
  decision: ['sources', 'blind-decisions.json'],
});

function dataError(message) {
  const error = new Error(message);
  error.name = 'BlindTastingDataError';
  return error;
}

function requiredRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw dataError(`${label} must be an object.`);
  return value;
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim())
    throw dataError(`${label} must be a non-empty string.`);
  return value;
}

function requiredIsoDate(value, label) {
  requiredString(value, label);
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw dataError(`${label} must be an ISO date.`);
  return value;
}

function csvMatrix(text) {
  if (typeof text !== 'string')
    throw dataError('CSV input must be text.');

  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records = [];
  let record = [];
  let field = '';
  let state = 'start';

  const finishField = () => {
    record.push(field);
    field = '';
    state = 'start';
  };
  const finishRecord = () => {
    finishField();
    if (record.length !== 1 || record[0] !== '')
      records.push(record);
    record = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];

    if (state === 'quoted') {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          state = 'afterQuote';
        }
      } else {
        field += character;
      }
      continue;
    }

    if (state === 'afterQuote') {
      if (character === ',') {
        finishField();
      } else if (character === '\n') {
        finishRecord();
      } else if (character === '\r' && source[index + 1] === '\n') {
        index += 1;
        finishRecord();
      } else {
        throw dataError('CSV quoted field is followed by an invalid character.');
      }
      continue;
    }

    if (character === '"' && state === 'start') {
      state = 'quoted';
    } else if (character === '"') {
      throw dataError('CSV contains an unexpected quote in an unquoted field.');
    } else if (character === ',') {
      finishField();
    } else if (character === '\n') {
      finishRecord();
    } else if (character === '\r' && source[index + 1] === '\n') {
      index += 1;
      finishRecord();
    } else {
      field += character;
      state = 'plain';
    }
  }

  if (state === 'quoted')
    throw dataError('CSV ends inside a quoted field.');
  if (state === 'afterQuote' || state === 'plain' || field.length || record.length)
    finishRecord();

  return records;
}

export function parseCsvTable(text) {
  const matrix = csvMatrix(text);
  if (!matrix.length)
    throw dataError('CSV is empty.');

  const headers = matrix[0];
  if (headers.some(header => !header.trim()))
    throw dataError('CSV headers cannot be blank.');
  if (new Set(headers).size !== headers.length)
    throw dataError('CSV headers must be unique.');

  const records = matrix.slice(1).map((row, index) => {
    if (row.length !== headers.length)
      throw dataError(`CSV record ${index + 2} has ${row.length} fields; expected ${headers.length}.`);
    return Object.fromEntries(headers.map((header, column) => [header, row[column]]));
  });

  return { headers, records };
}

export function parseCsv(text) {
  return parseCsvTable(text).records;
}

function parseApprovedSnapshot(text) {
  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch (error) {
    throw dataError(`Approved snapshot is not valid JSON: ${error.message}`);
  }
  if (snapshot?.schema !== 2)
    throw dataError(`Approved snapshot schema must be 2, received ${snapshot?.schema ?? 'missing'}.`);
  if (!Array.isArray(snapshot.meetings))
    throw dataError('Approved snapshot meetings must be an array.');
  return snapshot;
}

function parseBlindDecision(text) {
  let decision;
  try {
    decision = JSON.parse(text);
  } catch (error) {
    throw dataError(`Blind decision is not valid JSON: ${error.message}`);
  }
  if (decision?.schema !== 1)
    throw dataError(`Blind decision schema must be 1, received ${decision?.schema ?? 'missing'}.`);
  requiredIsoDate(decision.cutoverDate, 'Blind cutover date');
  if (!Array.isArray(decision.explicitDates))
    throw dataError('Blind explicit dates must be an array.');
  for (const [index, date] of decision.explicitDates.entries())
    requiredIsoDate(date, `Blind explicit date ${index + 1}`);
  requiredString(decision.caveat, 'Blind decision caveat');
  return {
    cutoverDate: decision.cutoverDate,
    explicitDates: [...decision.explicitDates].sort(),
    caveat: decision.caveat,
  };
}

function requireHeaders(table, required, label) {
  const missing = required.filter(header => !table.headers.includes(header));
  if (missing.length)
    throw dataError(`${label} is missing required columns: ${missing.join(', ')}.`);
}

function ratingAverage(ratings) {
  if (!ratings.length)
    return null;
  return ratings.reduce((total, rating) => total + rating.score, 0) / ratings.length;
}

function percent(numerator, denominator) {
  return denominator ? Math.round((numerator / denominator) * 1000) / 10 : null;
}

function legacyDate(value) {
  const match = value?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const [, first, second, year] = match;
  const [month, day] = Number(first) > 12 || (Number(second) <= 12 && Number(year) <= 2024)
    ? [second, first] : [first, second];
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

export function analyzeBlindTasting({
  snapshotText,
  ratingSourcesText,
  responsesText,
  decisionText,
  legacyText = '',
  generatedAt = new Date().toISOString(),
}) {
  const snapshot = parseApprovedSnapshot(snapshotText);
  const ratingSources = parseCsvTable(ratingSourcesText);
  const responses = parseCsvTable(responsesText);
  const decision = parseBlindDecision(decisionText);
  const legacy = legacyText ? parseCsvTable(legacyText) : null;
  if (legacy) requireHeaders(legacy, ['WHISKY', 'DATE', 'NOTES'], 'legacy.csv');

  requireHeaders(
    ratingSources,
    ['sample_id', 'member_id', 'source_kind', 'source_row', 'disposition'],
    'rating_sources.csv',
  );
  requireHeaders(
    responses,
    ['Timestamp', 'Name', 'Whiskey tasting sample number', 'Rating'],
    'responses.csv',
  );

  const sampleIndex = new Map();
  const meetingDates = new Set();
  const normalizedMeetings = [];

  for (const meeting of snapshot.meetings) {
    requiredRecord(meeting, 'Meeting');
    const meetingId = requiredString(meeting.id, 'Meeting id');
    const date = requiredIsoDate(meeting.date, `Meeting ${meetingId} date`);
    if (meetingDates.has(date))
      throw dataError(`Approved snapshot contains duplicate meeting date ${date}.`);
    meetingDates.add(date);
    if (!Array.isArray(meeting.samples))
      throw dataError(`Meeting ${date} samples must be an array.`);

    const samples = meeting.samples.map((sample, index) => {
      requiredRecord(sample, `Meeting ${date} sample ${index + 1}`);
      const sampleId = requiredString(sample.id, `Meeting ${date} sample id`);
      if (sampleIndex.has(sampleId))
        throw dataError(`Approved snapshot contains duplicate sample id ${sampleId}.`);
      if (!Number.isInteger(sample.number) || sample.number < 1)
        throw dataError(`Sample ${sampleId} number must be a positive integer.`);
      const sourceLabel = requiredString(sample.sourceLabel, `Sample ${sampleId} source label`);
      if (!Array.isArray(sample.ratings))
        throw dataError(`Sample ${sampleId} ratings must be an array.`);

      const ratings = sample.ratings.map((rating, ratingIndex) => {
        requiredRecord(rating, `Sample ${sampleId} rating ${ratingIndex + 1}`);
        requiredString(rating.memberId, `Sample ${sampleId} rating member id`);
        if (typeof rating.score !== 'number' || !Number.isFinite(rating.score)
          || rating.score < 0 || rating.score > 100)
          throw dataError(`Sample ${sampleId} rating score must be between 0 and 100.`);
        return { memberId: rating.memberId, score: rating.score };
      });

      const normalized = {
        id: sampleId,
        meetingId,
        meetingDate: date,
        number: sample.number,
        sourceLabel,
        whiskyName: typeof sample.bottle?.name === 'string' ? sample.bottle.name : sourceLabel,
        ratingCount: ratings.length,
        average: ratingAverage(ratings),
        directBlind: /\bblind\b/i.test(sourceLabel),
        blind: /\bblind\b/i.test(sourceLabel)
          || decision.explicitDates.includes(date)
          || date >= decision.cutoverDate,
        blindBasis: /\bblind\b/i.test(sourceLabel) || decision.explicitDates.includes(date)
          ? 'explicit'
          : date >= decision.cutoverDate ? 'cutover' : 'unflagged',
        formEvidence: {
          responseRows: 0,
          acceptedBallots: 0,
          memberIds: [],
        },
      };
      sampleIndex.set(sampleId, normalized);
      return normalized;
    });

    normalizedMeetings.push({
      id: meetingId,
      date,
      revision: meeting.revision,
      samples,
    });
  }

  const sourceKeys = new Set();
  const formMembersBySample = new Map();
  for (const row of ratingSources.records) {
    const sampleId = row.sample_id;
    if (!sampleId || !sampleIndex.has(sampleId))
      throw dataError(`rating_sources.csv references unknown sample ${sampleId || '(blank)'}.`);
    requiredString(row.member_id, `Rating source member id for sample ${sampleId}`);
    requiredString(row.source_kind, `Rating source kind for sample ${sampleId}`);
    if (!['legacy', 'response'].includes(row.source_kind))
      throw dataError(`rating_sources.csv contains unsupported source kind ${row.source_kind}.`);
    const sourceKey = [row.source_kind, row.source_row, sampleId, row.member_id].join('\0');
    if (sourceKeys.has(sourceKey))
      throw dataError(`rating_sources.csv contains duplicate source key for sample ${sampleId}.`);
    sourceKeys.add(sourceKey);

    if (row.source_kind !== 'response')
      continue;

    if (!/^\d+$/.test(row.source_row))
      throw dataError(`Form rating source for sample ${sampleId} has an invalid source_row.`);
    const responseRecord = Number(row.source_row);
    if (responseRecord < 2 || responseRecord > responses.records.length + 1)
      throw dataError(`Form rating source ${row.source_row} for sample ${sampleId} is outside responses.csv.`);

    const sample = sampleIndex.get(sampleId);
    sample.formEvidence.responseRows += 1;
    if (!formMembersBySample.has(sampleId))
      formMembersBySample.set(sampleId, new Set());
    formMembersBySample.get(sampleId).add(row.member_id);
  }

  for (const [sampleId, members] of formMembersBySample) {
    const evidence = sampleIndex.get(sampleId).formEvidence;
    evidence.acceptedBallots = members.size;
    evidence.memberIds = [...members].sort();
  }

  normalizedMeetings.sort((left, right) => left.date.localeCompare(right.date));

  const meetings = normalizedMeetings.map(meeting => {
    const directBlindSamples = meeting.samples.filter(sample => sample.directBlind);
    const formBackedSamples = meeting.samples.filter(sample => sample.formEvidence.responseRows > 0);
    return {
      ...meeting,
      directBlindSamples: directBlindSamples.map(sample => sample.id),
      directBlindSampleCount: directBlindSamples.length,
      formBackedSampleCount: formBackedSamples.length,
      formResponseRows: meeting.samples.reduce(
        (total, sample) => total + sample.formEvidence.responseRows,
        0,
      ),
      formAcceptedBallots: meeting.samples.reduce(
        (total, sample) => total + sample.formEvidence.acceptedBallots,
        0,
      ),
      totalRatings: meeting.samples.reduce((total, sample) => total + sample.ratingCount, 0),
    };
  });

  const firstFormMeeting = meetings.find(meeting => meeting.formResponseRows > 0);
  const cutoffDate = decision.cutoverDate;
  const cutoverMeeting = meetings.find(meeting => meeting.date === cutoffDate)
    ?? meetings.find(meeting => meeting.date > cutoffDate)
    ?? null;
  const confirmedEvents = meetings
    .filter(meeting => meeting.directBlindSampleCount > 0)
    .map(meeting => ({
      date: meeting.date,
      meetingId: meeting.id,
      sampleIds: meeting.directBlindSamples,
      sampleCount: meeting.directBlindSampleCount,
      labels: meeting.samples
        .filter(sample => sample.directBlind)
        .map(sample => sample.sourceLabel)
        .sort((left, right) => left.localeCompare(right)),
    }));
  const possibleEvents = (legacy?.records ?? []).flatMap((row, index) => {
    const date = legacyDate(row.DATE), note = row.NOTES.trim(), name = row.WHISKY.trim();
    if (!date || !/\b(?:mystery|blind)\b/i.test(note) || (name && /\bblind\b/i.test(name))) return [];
    const approved = meetings.find(meeting => meeting.date === date);
    return [{
      date, sourceRow: index + 2, name: name || null, note, approvedMeeting: Boolean(approved),
      reason: name ? 'Raw worksheet note; it does not establish bottle concealment.'
        : 'Raw worksheet note; the blank whisky label was not an approved tasting and does not establish bottle concealment.',
    }];
  });

  const postCutoverMeetings = cutoffDate
    ? meetings.filter(meeting => meeting.date >= cutoffDate)
    : [];
  const gaps = postCutoverMeetings
    .filter(meeting => meeting.formResponseRows === 0)
    .map(meeting => ({
      date: meeting.date,
      meetingId: meeting.id,
      sampleCount: meeting.samples.length,
      reason: 'No accepted rating in the archive has Form provenance for this meeting.',
    }));
  const withForm = postCutoverMeetings.length - gaps.length;
  const postCutoverSamples = postCutoverMeetings.reduce(
    (total, meeting) => total + meeting.samples.length,
    0,
  );
  const formBackedSamples = postCutoverMeetings.reduce(
    (total, meeting) => total + meeting.formBackedSampleCount,
    0,
  );
  const formResponseRows = postCutoverMeetings.reduce(
    (total, meeting) => total + meeting.formResponseRows,
    0,
  );
  const formAcceptedBallots = postCutoverMeetings.reduce(
    (total, meeting) => total + meeting.formAcceptedBallots,
    0,
  );

  for (const meeting of meetings) {
    if (meeting.directBlindSampleCount > 0) {
      meeting.status = 'confirmed-blind';
      meeting.evidenceLabel = 'Explicit archive label';
    } else if (cutoffDate && meeting.date >= cutoffDate) {
      if (meeting.formResponseRows > 0) {
        meeting.status = 'cutover-blind';
        meeting.evidenceLabel = 'Club-confirmed cutover + Form evidence';
      } else {
        meeting.status = 'coverage-gap';
        meeting.evidenceLabel = 'Club-confirmed cutover; no Form provenance';
      }
    } else {
      meeting.status = 'no-process-evidence';
      meeting.evidenceLabel = 'No blind-process marker';
    }
  }

  return {
    schema: 1,
    generatedAt,
    revision: snapshot.revision,
    dataSources: {
      snapshot: SOURCE_FILES.snapshot.join('/'),
      ratingSources: SOURCE_FILES.ratingSources.join('/'),
      responses: SOURCE_FILES.responses.join('/'),
      legacy: SOURCE_FILES.legacy.join('/'),
      decision: SOURCE_FILES.decision.join('/'),
      responseHeaders: responses.headers,
      rawResponseRecords: responses.records.length,
    },
    confirmedEvents,
    possibleEvents,
    decision,
    cutover: cutoffDate
      ? {
          date: cutoffDate,
          meetingId: cutoverMeeting?.id ?? null,
          confidence: 'club-confirmed',
          reason: 'Club-confirmed all-blind cutover; the first accepted Form sample-number evidence occurs on the same date.',
          firstFormDate: firstFormMeeting?.date ?? null,
        }
      : null,
    postCutover: {
      meetingCount: postCutoverMeetings.length,
      meetingsWithFormEvidence: withForm,
      meetingsWithoutFormEvidence: gaps.length,
      meetingCoveragePercent: percent(withForm, postCutoverMeetings.length),
      sampleCount: postCutoverSamples,
      samplesWithFormEvidence: formBackedSamples,
      sampleCoveragePercent: percent(formBackedSamples, postCutoverSamples),
      formResponseRows,
      formAcceptedBallots,
      gaps,
    },
    limitations: [
      'Form provenance proves that a score was recorded against a sample number, not that the bottle identity was hidden from every participant.',
      'Names and bottle identities are added later in the archive; they are not evidence of what members could see when they scored.',
      decision.caveat,
      'A meeting with no Form provenance is a documentation gap, not proof that the tasting was not blind.',
    ],
    meetings,
  };
}

export function summarizeEvidence(report) {
  requiredRecord(report, 'Blind-tasting report');
  return {
    confirmedBlindEvents: report.confirmedEvents.map(event => ({
      date: event.date,
      sampleCount: event.sampleCount,
      labels: event.labels,
    })),
    possibleBlindEvents: report.possibleEvents ?? [],
    blindCutover: report.cutover
      ? {
          date: report.cutover.date,
          confidence: report.cutover.confidence,
          reason: report.cutover.reason,
          firstFormDate: report.cutover.firstFormDate,
        }
      : null,
    postCutoverCoverage: report.postCutover,
    interpretation: report.cutover
      ? `The blind flag applies from ${report.cutover.date} under the club-confirmed all-blind cutover. Form evidence supports the date but is not direct proof of bottle concealment for every participant.`
      : 'The archive does not contain a blind-tasting cutover decision.',
    limitations: report.limitations,
  };
}

export function findMeeting(report, selector) {
  requiredRecord(report, 'Blind-tasting report');
  requiredString(selector, 'Meeting selector');
  const meeting = report.meetings.find(item => item.date === selector || item.id === selector);
  if (meeting) return meeting;
  const possible = (report.possibleEvents ?? []).find(item => item.date === selector);
  if (possible) return {
    id: `legacy-${possible.sourceRow}`, date: possible.date, status: 'possible-blind',
    evidenceLabel: 'Raw worksheet lead', samples: [], totalRatings: 0, formBackedSampleCount: 0, formResponseRows: 0,
    possible,
  };
  throw dataError(`No archived meeting matches ${selector}.`);
}

async function readRequiredFile(workspaceRoot, parts, label) {
  const path = resolve(workspaceRoot, ...parts);
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    throw dataError(`Cannot read ${label} from ${parts.join('/')}: ${error.message}`);
  }
}

export async function loadBlindTastingAnalysis(workspaceRoot) {
  const [snapshotText, ratingSourcesText, responsesText, decisionText, legacyText] = await Promise.all([
    readRequiredFile(workspaceRoot, SOURCE_FILES.snapshot, 'approved archive snapshot'),
    readRequiredFile(workspaceRoot, SOURCE_FILES.ratingSources, 'accepted rating provenance'),
    readRequiredFile(workspaceRoot, SOURCE_FILES.responses, 'Form response source'),
    readRequiredFile(workspaceRoot, SOURCE_FILES.decision, 'blind cutover decision'),
    readRequiredFile(workspaceRoot, SOURCE_FILES.legacy, 'raw legacy worksheet'),
  ]);
  return analyzeBlindTasting({
    snapshotText,
    ratingSourcesText,
    responsesText,
    decisionText,
    legacyText,
  });
}
