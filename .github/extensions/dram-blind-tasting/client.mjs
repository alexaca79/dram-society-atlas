const ui = {
  summary: document.querySelector('#summary'),
  caveat: document.querySelector('#caveat'),
  status: document.querySelector('#status'),
  list: document.querySelector('#meeting-list'),
  detail: document.querySelector('#meeting-detail'),
  filter: document.querySelector('#status-filter'),
  search: document.querySelector('#meeting-search'),
  resultCount: document.querySelector('#result-count'),
  refresh: document.querySelector('#refresh'),
  sourceNote: document.querySelector('#source-note'),
};

const state = {
  view: null,
  filter: 'all',
  search: '',
  requestPending: false,
};

const STATUS_LABELS = {
  'confirmed-blind': 'Confirmed blind',
  'cutover-blind': 'Blind by cutover',
  'coverage-gap': 'Coverage gap',
  'no-process-evidence': 'No blind marker',
  'possible-blind': 'Possible blind lead',
};

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className)
    element.className = className;
  if (text !== undefined)
    element.textContent = text;
  return element;
}

function formatDate(value) {
  if (!value)
    return 'Not available';
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}

function percent(value) {
  return value === null ? '—' : `${value.toFixed(1)}%`;
}

async function request(path, options) {
  const response = await fetch(path, {
    cache: 'no-store',
    ...options,
    headers: {
      accept: 'application/json',
      ...(options?.headers ?? {}),
    },
  });
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error ?? `Request failed with status ${response.status}.`);
  return body;
}

function clear(element) {
  element.replaceChildren();
}

function summaryCard(label, value, detail) {
  const card = node('article', 'summary-card');
  card.append(
    node('p', 'summary-card__label', label),
    node('p', 'summary-card__value', value),
    node('p', 'summary-card__detail', detail),
  );
  return card;
}

function renderSummary() {
  const { report } = state.view;
  const confirmed = report.confirmedEvents[0];
  const cutoff = report.cutover;
  const coverage = report.postCutover;
  clear(ui.summary);
  ui.summary.append(
    summaryCard(
      'Confirmed blind flight',
      confirmed ? formatDate(confirmed.date) : 'None found',
      confirmed
        ? `${confirmed.sampleCount} original labels explicitly include “Blind.”`
        : 'No original sample labels explicitly identify a blind pour.',
    ),
    summaryCard(
      'Best permanent cutover',
      cutoff ? formatDate(cutoff.date) : 'Unknown',
      cutoff
        ? 'Club-confirmed all-blind cutover, supported by Form evidence.'
        : 'No accepted Form provenance is available.',
    ),
    summaryCard(
      'Post-cutover meetings',
      `${coverage.meetingsWithFormEvidence}/${coverage.meetingCount}`,
      `${percent(coverage.meetingCoveragePercent)} of later meetings have accepted Form evidence.`,
    ),
    summaryCard(
      'Documented gaps',
      String(coverage.meetingsWithoutFormEvidence),
      coverage.gaps.length
        ? coverage.gaps.map(gap => formatDate(gap.date)).join(' · ')
        : 'No gaps after the blind cutover.',
    ),
  );
  const possible = report.possibleEvents?.[0];
  if (possible) {
    const card = summaryCard('Possible earlier lead', formatDate(possible.date), 'Raw worksheet note only; not a confirmed blind tasting.');
    const button = node('button', 'button button--quiet', 'Inspect raw note');
    button.type = 'button';
    button.addEventListener('click', () => selectMeeting(possible.date));
    card.append(button);
    ui.summary.append(card);
  }

  ui.caveat.textContent = cutoff
    ? report.decision.caveat
    : report.limitations.join(' ');
  ui.sourceNote.textContent =
    `Sources: ${report.dataSources.snapshot}, ${report.dataSources.ratingSources}, ` +
    `${report.dataSources.responses}, ${report.dataSources.legacy}; archive revision ${report.revision}.`;
}

function matchesMeeting(meeting) {
  if (state.filter !== 'all' && meeting.status !== state.filter)
    return false;
  const query = state.search.trim().toLocaleLowerCase();
  if (!query)
    return true;
  return [
    meeting.date,
    meeting.evidenceLabel,
    ...meeting.samples.flatMap(sample => [sample.sourceLabel, sample.whiskyName]),
  ].some(value => value.toLocaleLowerCase().includes(query));
}

function renderMeetingList() {
  const meetings = state.view.report.meetings.filter(matchesMeeting).slice().reverse();
  clear(ui.list);
  ui.resultCount.textContent = `${meetings.length} meeting${meetings.length === 1 ? '' : 's'} shown`;

  if (!meetings.length) {
    ui.list.append(node('p', 'empty', 'No meetings match these filters.'));
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const meeting of meetings) {
    const button = node('button', 'meeting-option');
    button.type = 'button';
    button.dataset.date = meeting.date;
    button.setAttribute('aria-current', String(meeting.date === state.view.selectedDate));
    button.append(node('i', `meeting-dot meeting-dot--${meeting.status}`));

    const body = node('span', 'meeting-option__body');
    body.append(
      node('span', 'meeting-option__date', formatDate(meeting.date)),
      node('span', 'meeting-option__meta', meeting.evidenceLabel),
    );
    button.append(
      body,
      node('span', 'meeting-option__count', `${meeting.samples.length} samples`),
    );
    button.addEventListener('click', () => selectMeeting(meeting.date));
    fragment.append(button);
  }
  ui.list.append(fragment);
}

function calloutText(meeting, report) {
  if (meeting.status === 'possible-blind')
    return `${meeting.possible.note} (legacy CSV record ${meeting.possible.sourceRow}). ${meeting.possible.reason}`;
  if (meeting.status === 'confirmed-blind')
    return `${meeting.directBlindSampleCount} of ${meeting.samples.length} original sample labels explicitly contain “Blind.” This is direct archive evidence.`;
  if (meeting.date === report.cutover?.date)
    return 'This date is the club-confirmed all-blind cutover and is also the earliest meeting with accepted sample-number-only Form evidence.';
  if (meeting.status === 'cutover-blind')
    return 'This meeting is flagged blind by the club-confirmed cutover rule and also has accepted sample-number-only Form evidence.';
  if (meeting.status === 'coverage-gap')
    return 'This meeting is flagged blind by the cutover but has no accepted Form provenance in the frozen archive. Treat that as a documentation gap, not as proof that the tasting was not blind.';
  return 'This meeting predates the first accepted sample-number-only Form response and is not explicitly labeled blind.';
}

function metric(value, label) {
  const wrapper = node('div', 'metric');
  wrapper.append(
    node('span', 'metric__value', String(value)),
    node('span', 'metric__label', label),
  );
  return wrapper;
}

function sampleEvidencePill(sample) {
  if (sample.directBlind)
    return node('span', 'status-pill status-pill--direct', 'Explicit Blind label');
  if (sample.formEvidence.responseRows > 0)
    return node(
      'span',
      'status-pill',
      `${sample.formEvidence.acceptedBallots} Form ballot${sample.formEvidence.acceptedBallots === 1 ? '' : 's'}`,
    );
  return node('span', 'status-pill status-pill--none', 'No Form provenance');
}

function renderDetail() {
  const meeting = state.view.selectedMeeting;
  clear(ui.detail);
  if (!meeting) {
    ui.detail.append(node('p', 'empty', 'Choose a meeting to inspect its evidence.'));
    return;
  }

  const header = node('header', 'detail__header');
  const titleGroup = node('div');
  titleGroup.append(
    node('p', 'section-kicker', 'Selected meeting'),
    Object.assign(node('h2'), { id: 'detail-heading', className: 'detail__date', textContent: formatDate(meeting.date) }),
  );
  header.append(
    titleGroup,
    node('span', `badge badge--${meeting.status}`, STATUS_LABELS[meeting.status] ?? meeting.evidenceLabel),
  );

  const metrics = node('div', 'metrics');
  metrics.append(
    metric(meeting.samples.length, 'Samples'),
    metric(meeting.totalRatings, 'Accepted ratings'),
    metric(meeting.formBackedSampleCount, 'Samples with Form evidence'),
    metric(meeting.formResponseRows, 'Accepted Form sources'),
  );

  const callout = node('p', 'evidence-callout', calloutText(meeting, state.view.report));
  const tableHeading = node('h3', '', 'Sample evidence');
  const table = node('table', 'sample-table');
  table.append(node('caption', 'sr-only', `Sample evidence for ${formatDate(meeting.date)}`));

  const head = node('thead');
  const headingRow = node('tr');
  for (const label of ['Sample', 'Archived whisky', 'Ratings', 'Evidence'])
    headingRow.append(node('th', '', label));
  head.append(headingRow);

  const body = node('tbody');
  if (meeting.status === 'possible-blind') {
    const row = node('tr'), message = node('td', '', 'No named sample or accepted tasting is recorded for this raw note.');
    message.colSpan = 4;
    row.append(message);
    body.append(row);
  }
  for (const sample of [...meeting.samples].sort((left, right) => left.number - right.number)) {
    const row = node('tr');
    row.append(node('td', '', String(sample.number)));

    const nameCell = node('td');
    nameCell.append(
      node('strong', '', sample.whiskyName),
      node('span', 'sample-table__label', `Original label: ${sample.sourceLabel}`),
    );
    row.append(nameCell);
    row.append(
      node(
        'td',
        '',
        sample.average === null
          ? `${sample.ratingCount} ballots`
          : `${sample.ratingCount} ballots · ${sample.average.toFixed(1)} avg`,
      ),
    );

    const evidenceCell = node('td');
    evidenceCell.append(sampleEvidencePill(sample));
    row.append(evidenceCell);
    body.append(row);
  }

  table.append(head, body);
  ui.detail.append(header, callout, metrics, tableHeading, table);
}

function render() {
  renderSummary();
  renderMeetingList();
  renderDetail();
}

async function selectMeeting(date) {
  if (state.requestPending)
    return;
  state.requestPending = true;
  ui.status.textContent = `Selecting ${formatDate(date)}.`;
  try {
    state.view = await request('/api/selection', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ date }),
    });
    render();
    ui.status.textContent = `${formatDate(date)} selected.`;
  } catch (error) {
    showError(error);
  } finally {
    state.requestPending = false;
  }
}

async function loadView() {
  state.view = await request('/api/report');
  render();
}

function showError(error) {
  clear(ui.summary);
  clear(ui.list);
  clear(ui.detail);
  const message = error instanceof Error ? error.message : String(error);
  ui.summary.append(node('p', 'error', `Analysis unavailable: ${message}`));
  ui.detail.append(node('p', 'error', 'The meeting view could not be loaded.'));
  ui.status.textContent = `Analysis unavailable: ${message}`;
}

ui.filter.addEventListener('change', () => {
  state.filter = ui.filter.value;
  renderMeetingList();
});
ui.search.addEventListener('input', () => {
  state.search = ui.search.value;
  renderMeetingList();
});
ui.refresh.addEventListener('click', async () => {
  ui.refresh.disabled = true;
  ui.status.textContent = 'Reloading the frozen archive.';
  try {
    await request('/api/refresh', { method: 'POST' });
    await loadView();
    ui.status.textContent = 'Archive analysis refreshed.';
  } catch (error) {
    showError(error);
  } finally {
    ui.refresh.disabled = false;
  }
});

loadView().catch(showError);

window.setInterval(async () => {
  if (document.hidden || state.requestPending || !state.view)
    return;
  try {
    const nextView = await request('/api/report');
    if (nextView.report.generatedAt !== state.view.report.generatedAt
      || nextView.selectedDate !== state.view.selectedDate) {
      state.view = nextView;
      render();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ui.status.textContent = `Background status check failed: ${message}`;
  }
}, 5_000);
