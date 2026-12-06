import { CanvasError, createCanvas, joinSession } from '@github/copilot-sdk/extension';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import declaration from './extension.json' with { type: 'json' };
import { createBlindTastingInstance } from './server.mjs';

const extensionDirectory = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(extensionDirectory, '..', '..', '..');
const instances = new Map();

function failure(code, message, error) {
  if (error instanceof CanvasError)
    return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new CanvasError(code, `${message}: ${detail}`);
}

function validateInstanceId(instanceId) {
  if (typeof instanceId !== 'string' || !instanceId.trim())
    throw new CanvasError('invalid_input', 'A non-empty instanceId is required.');
  return instanceId;
}

async function ensureInstance(rawInstanceId) {
  const instanceId = validateInstanceId(rawInstanceId);
  let pending = instances.get(instanceId);
  if (!pending) {
    pending = createBlindTastingInstance({ workspaceRoot, extensionDirectory });
    instances.set(instanceId, pending);
  }

  try {
    return await pending;
  } catch (error) {
    if (instances.get(instanceId) === pending)
      instances.delete(instanceId);
    throw error;
  }
}

async function openCanvas({ instanceId, input }) {
  if (input !== undefined && input !== null)
    throw new CanvasError('invalid_input', 'Blind Tasting Evidence does not accept open input.');

  const id = validateInstanceId(instanceId);
  const reused = instances.has(id);
  try {
    const instance = await ensureInstance(id);
    if (reused)
      await instance.refresh();
    return instance.url;
  } catch (error) {
    throw failure('analysis_unavailable', 'Unable to open Blind Tasting Evidence', error);
  }
}

const actionHandlers = {
  summarize_evidence: async ({ instanceId }) => {
    try {
      const instance = await ensureInstance(instanceId);
      return instance.summarize();
    } catch (error) {
      throw failure('analysis_unavailable', 'Unable to summarize blind-tasting evidence', error);
    }
  },
  select_meeting: async ({ instanceId, input }) => {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || typeof input.date !== 'string')
        throw new CanvasError('invalid_input', 'select_meeting requires an ISO date.');
      const instance = await ensureInstance(instanceId);
      return instance.selectMeeting(input.date);
    } catch (error) {
      throw failure('meeting_not_found', 'Unable to select the archived meeting', error);
    }
  },
  refresh_analysis: async ({ instanceId }) => {
    try {
      const instance = await ensureInstance(instanceId);
      return await instance.refresh();
    } catch (error) {
      throw failure('analysis_unavailable', 'Unable to refresh blind-tasting evidence', error);
    }
  },
};

const canvases = declaration.canvases.map(canvas => {
  const actions = canvas.actions?.map(action => {
    const handler = actionHandlers[action.name];
    if (!handler)
      throw new Error(`Blind Tasting Evidence is missing a handler for action ${action.name}.`);
    return { ...action, handler };
  });

  return createCanvas({
    ...canvas,
    ...(actions ? { actions } : {}),
    open: openCanvas,
    onClose: async ({ instanceId }) => {
      const pending = instances.get(instanceId);
      if (!pending)
        return;
      instances.delete(instanceId);
      try {
        const instance = await pending;
        await instance.stop();
      } catch (error) {
        if (instances.get(instanceId) !== pending)
          throw failure('close_failed', 'Unable to close Blind Tasting Evidence', error);
      }
    },
  });
});

await joinSession({ canvases });
