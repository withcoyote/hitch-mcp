import { CapyError } from './capy.mjs';
import { MAX_PLAIN } from './report-cache.mjs';
import { fixed } from './read-observation.mjs';
import { eventPosition, readCheckedThread, readMessagePage } from './thread-reads.mjs';
import { observations, summarizeRecords } from './work-report.mjs';

const scope = (args, window) => [args.projectId ?? '*', window.days, args.to ?? 'rolling'];

// Revisit unfinished work before unchanged completed threads. On a cold run
// take one thread from each project before taking the next from any project.
export async function selectThreads(eligible, args, window, cache) {
  if (args.threadId || eligible.length <= args.limit) return { rows:eligible };
  const key = ['sampling', ...scope(args, window)];
  const visits = new Map(await cache?.get(key) ?? []);
  const ranks = new Map();
  const ordered = eligible.map(row => {
    const visit = visits.get(row.id);
    const done = visit?.complete && row.lastActivityAt && visit.activity === row.lastActivityAt;
    const rank = ranks.get(row.projectId) ?? 0;
    ranks.set(row.projectId, rank + 1);
    return { row, rank, done:Number(!!done), last:visit?.at ?? 0 };
  });
  ordered.sort((a,b) => a.done - b.done || a.last - b.last || a.rank - b.rank);
  const rows = ordered.slice(0, args.limit).map(v => v.row);
  const update = async results => {
    const at = Date.now();
    rows.forEach((row,i) => visits.set(row.id, { activity:row.lastActivityAt, complete:!results[i].gap, at }));
    await cache.put(key, eligible.filter(t => visits.has(t.id)).slice(0,500).map(t => [t.id,visits.get(t.id)]));
  };
  return { rows, update:cache ? update : null };
}

export async function readSample(row, args, window, { read, allowed, deadline, cache, budget }) {
  const threadId = row.id;
  const noTime = () => Date.now() >= deadline - 3500;
  const empty = reason => ({ gap:{ threadId, reason }, pagesRead:0, reused:0 });
  if (noTime()) return empty('time_budget');
  if (budget?.left === 0) return empty('page_budget');
  const key = ['transcript', ...scope(args,window), row.projectId, threadId, row.createdAt];
  const start = Date.parse(window.previousFrom);
  const result = await readCheckedThread({ threadId, projectId:row.projectId }, read, allowed, async path => {
    // Always read at least one live transcript page, even for an idle thread.
    // The last page can grow or change. Its starting cursor is the checkpoint.
    const saved = await cache?.get(key);
    const prior = saved?.start <= start && eventPosition(saved.cursor) ? saved : null;
    let cursor = args.after ?? prior?.cursor;
    const seen = new Set(prior?.ids), cursors = new Set(prior?.cursors);
    if (cursor) cursors.add(cursor);
    let prefix = prior?.records.filter(r => r[0] === null || r[0] >= start) ?? [];
    let reused = prior?.pages ?? 0, pagesRead = 0, checkpoint, sample;
    let restart = false, retained;
    for (let n = 0; n < args.pages; n++) {
      if (noTime() || budget?.left === 0) break;
      if (budget) budget.left--;
      pagesRead++;
      let page;
      try { page = await readMessagePage(read, path, cursor ? { after:cursor } : {}); }
      catch (error) {
        if (!reused || n !== 0 || !(error instanceof CapyError) || ![400,410,422].includes(error.status)) throw error;
      }
      if (reused && n === 0 && (!page || !page.items.length || page.cursor === cursor || page.items.some(r => seen.has(r.id)))) {
        // A rejected or inconsistent cursor is never evidence of completion.
        prefix = [];
        cursor = undefined;
        reused = 0;
        restart = true;
        seen.clear();
        cursors.clear();
        continue;
      }
      if (reused && !sample) {
        cache.stats.hits++;
        sample = summarizeRecords(threadId, prefix, window);
      }
      for (const item of page.items) {
        if (seen.has(item.id)) fixed('unverifiable_answer');
        seen.add(item.id);
      }
      const records = observations(page.items, start);
      sample = summarizeRecords(threadId, records, window, sample);
      cursor = page.cursor;
      if (cursor === null) break;
      if (cursors.has(cursor)) fixed('unverifiable_answer');
      cursors.add(cursor);
      if (cache && prefix) {
        // Keep counting even when this thread outgrows its checkpoint. These
        // records contain only numbers, ASCII tool names and canonical links.
        retained ??= JSON.stringify(prefix).length;
        retained += JSON.stringify(records).length;
        if (retained > MAX_PLAIN) {
          cache.stats.tooLarge++;
          prefix = null;
          continue;
        }
        for (const record of records) prefix.push(record);
        checkpoint = { start, cursor, pages:reused + pagesRead - Number(restart), records:prefix,
          ids:page.items.slice(-100).map(r => r.id) };
      }
    }
    if (checkpoint) checkpoint.cursors = [...cursors].slice(-64);
    const reason = noTime() ? 'time_budget' : budget?.left === 0 ? 'page_budget' : 'page_limit';
    const gap = !sample || cursor ? { threadId, reason, ...(cursor && { nextCursor:cursor }) } : null;
    return { sample, gap, pagesRead, reused:sample ? reused : 0, checkpoint, restart };
  });
  // readCheckedThread has now rechecked project ownership, and the store
  // rechecks the grant before committing any progress.
  if (result.checkpoint || result.restart) await cache.put(key, result.checkpoint ?? null);
  const { sample, gap, pagesRead, reused } = result;
  return { sample, gap, pagesRead, reused };
}
