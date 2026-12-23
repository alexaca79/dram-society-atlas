import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  findMeeting,
  loadBlindTastingAnalysis,
  summarizeEvidence,
} from './analysis.mjs';

const LOOPBACK = '127.0.0.1';
const MAX_JSON_BODY = 8_192;
const PUBLIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/client.mjs', ['client.mjs', 'text/javascript; charset=utf-8']],
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

async function readJson(request) {
  const contentType = request.headers['content-type'] ?? '';
  if (!contentType.toLowerCase().startsWith('application/json'))
    throw new HttpError(415, 'Request body must use application/json.');

  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_JSON_BODY)
      throw new HttpError(413, 'Request body is too large.');
  }

  try {
    return JSON.parse(body || '{}');
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}

function selectionFor(report) {
  if (report.cutover?.date)
    return report.cutover.date;
  return report.confirmedEvents[0]?.date ?? report.meetings[0]?.date ?? null;
}

export async function createBlindTastingInstance({ workspaceRoot, extensionDirectory }) {
  let report = await loadBlindTastingAnalysis(workspaceRoot);
  let selectedDate = selectionFor(report);

  async function refresh() {
    const nextReport = await loadBlindTastingAnalysis(workspaceRoot);
    report = nextReport;
    if (selectedDate && !report.meetings.some(meeting => meeting.date === selectedDate)
      && !report.possibleEvents.some(event => event.date === selectedDate))
      selectedDate = selectionFor(report);
    return {
      refreshed: true,
      generatedAt: report.generatedAt,
      revision: report.revision,
      summary: summarizeEvidence(report),
    };
  }

  function selectMeeting(selector) {
    const meeting = findMeeting(report, selector);
    selectedDate = meeting.date;
    return meeting;
  }

  function currentView() {
    const selectedMeeting = selectedDate ? findMeeting(report, selectedDate) : null;
    return {
      report,
      selectedDate,
      selectedMeeting,
    };
  }

  async function serveAsset(response, pathname, headOnly) {
    const asset = PUBLIC_FILES.get(pathname);
    if (!asset)
      throw new HttpError(404, 'Not found.');
    const [filename, contentType] = asset;
    const body = await readFile(resolve(extensionDirectory, filename));
    response.writeHead(200, {
      'content-type': contentType,
      'content-length': body.byteLength,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
    });
    response.end(headOnly ? undefined : body);
  }

  async function route(request, response) {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const method = request.method ?? 'GET';

      if (PUBLIC_FILES.has(url.pathname)) {
        if (method !== 'GET' && method !== 'HEAD')
          throw new HttpError(405, 'Method not allowed.');
        await serveAsset(response, url.pathname, method === 'HEAD');
        return;
      }

      if (url.pathname === '/api/report' && method === 'GET') {
        sendJson(response, 200, currentView());
        return;
      }

      if (url.pathname === '/api/selection' && method === 'POST') {
        const input = await readJson(request);
        if (typeof input.date !== 'string')
          throw new HttpError(400, 'date must be a string.');
        try {
          selectMeeting(input.date);
        } catch (error) {
          throw new HttpError(400, error.message);
        }
        sendJson(response, 200, currentView());
        return;
      }

      if (url.pathname === '/api/refresh' && method === 'POST') {
        const result = await refresh();
        sendJson(response, 200, { ...result, selectedDate, selectedMeeting: selectedDate ? findMeeting(report, selectedDate) : null });
        return;
      }

      throw new HttpError(404, 'Not found.');
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError
        ? error.message
        : `Unable to load blind-tasting analysis: ${error instanceof Error ? error.message : String(error)}`;
      sendJson(response, status, { error: message });
    }
  }

  const server = createServer((request, response) => {
    void route(request, response);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, LOOPBACK, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string')
    throw dataUnavailable('The local canvas server did not expose a TCP port.');

  let stopped = false;
  return {
    url: `http://${LOOPBACK}:${address.port}/`,
    refresh,
    selectMeeting,
    summarize: () => ({
      ...summarizeEvidence(report),
      selectedDate,
    }),
    async stop() {
      if (stopped)
        return;
      stopped = true;
      await new Promise((resolveClose, rejectClose) => {
        server.close(error => error ? rejectClose(error) : resolveClose());
      });
    },
  };
}

function dataUnavailable(message) {
  const error = new Error(message);
  error.name = 'BlindTastingDataError';
  return error;
}
