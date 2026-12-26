import { capyResponse, CapyError } from './capy.mjs';
import { fixed, observationHints, threadStates } from './read-observation.mjs';
import { eventPosition, messageSummary, observeThread, threadFields } from './thread-reads.mjs';

const MAX_FRAME = 256_000, MAX_BYTES = 1_000_000, MAX_EVENTS = 256;
const KNOWN = new Set(['status', 'assistant', 'tool_call', 'turn', 'run', 'transcript', 'done', 'error']);
const malformed = () => fixed('capy_response_unreadable');

// Decode across byte and line boundaries. Only a blank line commits an SSE frame.
// A disconnected partial frame cannot advance the cursor or mark a run done.
async function* frames(reader, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, pending = '', previousCR = false;
  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done || signal.aborted) return;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) fixed('capy_response_too_large');
    let chunk;
    try { chunk = decoder.decode(value, { stream: true }); } catch { malformed(); }
    if (!chunk) continue;
    if (previousCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
    previousCR = chunk.endsWith('\r');
    pending += chunk.replace(/\r\n?/g, '\n');
    if (!chunk.includes('\n') && !chunk.includes('\r')) {
      if (pending.length > MAX_FRAME) fixed('capy_response_too_large');
      continue;
    }
    const blocks = pending.split('\n\n');
    pending = blocks.pop();
    for (const block of blocks) {
      if (block.length > MAX_FRAME) fixed('capy_response_too_large');
      let kind, id, retry;
      const lines = [];
      for (const line of block.split('\n')) {
        const colon = line.indexOf(':');
        if (colon < 1) continue;
        const field = line.slice(0, colon), content = line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') kind = content;
        if (field === 'id') id = content;
        if (field === 'data') lines.push(content);
        if (field === 'retry' && /^\d{1,6}$/.test(content)) retry = Number(content);
      }
      if (retry !== undefined) yield { kind: 'retry', retry };
      if (!KNOWN.has(kind)) continue;
      let data;
      try { data = JSON.parse(lines.join('\n')); } catch { malformed(); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) malformed();
      yield { kind, id, data };
    }
    if (pending.length > MAX_FRAME) fixed('capy_response_too_large');
  }
}

async function follow(env, args, read, { path, live, deadline, context }) {
  const { after, fromStart = false, waitMs = 8000 } = args;
  if (Boolean(after) === fromStart) fixed('invalid_arguments');
  const out = { state: 'interrupted', status: null, lastEventId: after ?? null, committed: 0, toolsStarted: 0,
    latestReply: null, previewDropped: false, retryAfterMs: 2000, taskOutcome: 'not_verified' };
  const seen = new Set([after]), controller = new AbortController();
  let reader, notifications = 0, lastNotice, events = 0;
  const stop = () => {
    controller.abort();
    reader?.cancel().catch(() => {});
  };
  const notice = async message => {
    if (!context?.progress || notifications >= 8 || lastNotice === message) return;
    await live();
    lastNotice = message;
    await context.progress(++notifications, message);
  };
  await live();
  if (context?.signal?.aborted) fixed('request_cancelled');
  const remaining = deadline - Date.now() - 2500;
  if (remaining <= 0) return { ...out, state: 'timeout' };
  const timer = setTimeout(stop, Math.min(remaining, waitMs));
  context?.signal?.addEventListener('abort', stop, { once: true });
  try {
    const response = await capyResponse(env, path + '/stream', { after, until: 'run' }, controller.signal, 'text/event-stream');
    if (!response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
      await response.body?.cancel();
      malformed();
    }
    reader = response.body.getReader();
    for await (const { kind, data, id, retry } of frames(reader, controller.signal)) {
      if (kind === 'retry') { out.retryAfterMs = retry; continue; }
      if (kind === 'error') {
        if (data.code === 'unauthorized') fixed('capy_unauthorized');
        if (data.code === 'forbidden') fixed('capy_forbidden');
        fixed('capy_unavailable');
      }
      if (++events > MAX_EVENTS) { out.state = 'event_limit'; break; }
      if (!out.status && kind !== 'status') malformed();
      if (kind === 'status') {
        if (data.threadId !== args.threadId || !threadStates.has(data.status)) malformed();
        out.status = data.status;
        await notice('Thread ' + out.status);
      } else if (kind === 'transcript') {
        if (!eventPosition(id)) malformed();
        if (seen.has(id)) continue;
        const message = messageSummary(data, 8000);
        seen.add(id);
        out.lastEventId = id;
        out.committed++;
        if (message.source === 'assistant' && data.text.trim()) {
          out.latestReply = message;
          await notice('Assistant reply recorded');
        }
      } else if (kind === 'tool_call') {
        out.toolsStarted++;
        await notice('Tool started');
      } else if (kind === 'assistant') {
        await notice('Assistant is replying');
      } else if (kind === 'turn' && data.outcome === 'dropped') {
        out.previewDropped = true;
      } else if (kind === 'run' && data.phase === 'end') {
        await notice('Run ended');
      } else if (kind === 'done') {
        out.state = 'done';
        break;
      }
    }
  } catch (e) {
    if (e instanceof CapyError) throw e;
    if (!reader && !controller.signal.aborted) fixed('capy_unreachable');
  } finally {
    clearTimeout(timer);
    context?.signal?.removeEventListener('abort', stop);
    if (context?.signal?.aborted) out.state = 'cancelled';
    else if (controller.signal.aborted) out.state = 'timeout';
    stop();
  }
  return out;
}

export const threadProgress = {
  name: 'bridge_thread_progress', annotations: observationHints,
  description: 'Follow a single thread run via Capy events for up to 18 seconds. Pass after from a send receipt or lastEventId. lastPageAfter can replay a page. Explicit fromStart replays history. Resume interruptions with lastEventId. Only committed replies are returned. A done frame is not proof of task success.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['threadId'], properties: {
    ...threadFields, fromStart: { type: 'boolean' }, waitMs: { type: 'integer', minimum: 250, maximum: 18000 },
  } },
  run: observeThread(follow),
};
