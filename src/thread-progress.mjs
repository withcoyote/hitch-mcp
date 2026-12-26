import { capyResponse, CapyError } from './capy.mjs';
import { fixed, observationHints, threadStates } from './read-observation.mjs';
import { eventPosition, messageSummary, observeThread, readMessagePage, threadFields } from './thread-reads.mjs';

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

async function streamRun(env, args, { path, live, deadline, context }) {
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
        if (data.threadId !== args.threadId) fixed('stream_thread_mismatch');
        if (!threadStates.has(data.status)) malformed();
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

// A page cursor can replay the last page. It never proves the run ended, and
// a backward fill here could mistake an earlier run's answer for this one.
async function snapshot(args, read, { path, deadline, context }, streamError) {
  const out = { source: 'transcript', streamError, state: 'incomplete', lastEventId: args.after ?? null,
    committed: 0, toolsStarted: null, latestReply: null, pagesRead: 0, retryAfterMs: 2000, taskOutcome: 'not_verified' };
  const seen = new Set([out.lastEventId]);
  let reply;
  while (out.pagesRead < 4 && Date.now() < deadline - 2500) {
    if (context?.signal?.aborted) fixed('request_cancelled');
    const page = await readMessagePage(read, path, { after: out.lastEventId });
    if (context?.signal?.aborted) fixed('request_cancelled');
    out.pagesRead++;
    if (page.cursor && seen.has(page.cursor)) return { ...out, state: 'unsettled' };
    out.committed += page.items.length;
    reply = page.items.findLast(row => row.source === 'assistant' && row.text.trim()) ?? reply;
    if (page.cursor === null) {
      return { ...out, state: 'snapshot', latestReply: reply ? messageSummary(reply, 8000) : null };
    }
    out.lastEventId = page.cursor;
    seen.add(page.cursor);
  }
  return out;
}

const recoverable = new Set(['capy_response_unreadable','capy_response_too_large','capy_unreachable','capy_unavailable']);
async function follow(env, args, read, access) {
  let reason;
  try {
    const result = await streamRun(env, args, access);
    if (!['interrupted','timeout'].includes(result.state) || result.committed || !threadStates.has(access.thread.status)) return result;
    reason = 'stream_' + result.state;
  } catch (error) {
    if (!(error instanceof CapyError) || !recoverable.has(error.reason) || !threadStates.has(access.thread.status)) throw error;
    reason = error.reason;
  }
  return snapshot(args, read, access, reason);
}

export const threadProgress = {
  name: 'bridge_thread_progress', annotations: observationHints,
  description: 'Follow one run up to 18 seconds from a send receipt or lastEventId. A broken stream can return a committed transcript snapshot. Resume incomplete reads with lastEventId. Replays can overlap. Explicit fromStart replays history. Verify the task outcome separately, even after done.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['threadId'], properties: {
    ...threadFields, fromStart: { type: 'boolean' }, waitMs: { type: 'integer', minimum: 250, maximum: 18000 },
  } },
  run: observeThread(follow),
};
