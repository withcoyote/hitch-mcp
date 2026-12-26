import { reportWindow, sampleThread, summarize } from './work-report.mjs';

// The public demo has no environment, credentials or live readers.
export function demoReport() {
  const end = Date.parse('2026-11-16T00:00:00Z');
  const window = reportWindow(7, end);
  const ago = days => new Date(end - days * 86400000).toISOString();
  const projects = [{ projectId:'project_shop', name:'Storefront' }, { projectId:'project_ops', name:'Operations' }];
  const entries = [
    ['cart', 'Check tax rounding at checkout', 0, 2, 6.40, 0, 83, 'open'],
    ['mobile', 'Fix the mobile order summary', 0, 4, 3.24, 0, 85, 'draft'],
    ['exports', 'Rebuild the nightly catalog', 1, 12, 17.25, 4.35, 27, 'merged'],
    ['stock', 'Show stock on the product page', 0, 3, 1.63, 0, 81, 'verified'],
    ['orders', 'Restore the missing order emails', 1, 13, 0.45, 2.72, 18, 'deployed'],
    ['search', 'Repair the search fixture', 0, 5, 0.93, 0, null, null],
    ['cache', 'Refresh the preview cache', 1, 9, 0, 5.55, null, null]
  ];
  const threads = [], samples = [], receipts = new Map();
  const usage = i => ({ coverage: { complete:true }, groups: entries.map(row =>
    ({ dimensions:{threadId:row[0]}, dollars:{billedDollars:row[i]} })) });
  for (const [id, title, project, days, , , number, state] of entries) {
    const thread = { id, projectId: projects[project].projectId, title, createdAt: ago(days), lastActivityAt: ago(1),
      status: id === 'search' ? 'failed' : 'idle' };
    threads.push(thread);
    const rows = [];
    if (number) {
      const url = 'https://github.com/example/' + (project ? 'operations' : 'shop') + '/pull/' + number;
      rows.push({ source:'assistant', createdAt:ago(1), text:url });
      const receipt = { state, head:'a'.repeat(40), files:[] };
      if (state === 'open' || state === 'draft') {
        receipt.checks = state === 'open' ? 'passed' : 'pending';
        receipt.files = ['checkout/summary.ts'];
      } else {
        receipt.merge = 'b'.repeat(40);
        if (state !== 'merged') receipt.deployedAt = ago(1);
        if (state === 'verified') Object.assign(receipt, { check:'checks/stock smoke test', verifiedAt:ago(0.9) });
      }
      receipts.set(url,receipt);
    }
    const group = (day, ...calls) => rows.push({ source:'tool', createdAt:ago(day),
      calls:calls.map(([tool,durationMs]) => ({tool,durationMs})) });
    if (days > 7) group(8,['read',620],['bash',5200],['test',8500]);
    if (id === 'exports') group(1,['download',143000],['bash',47300]);
    if (id === 'search') group(1,['browser',24000],['browser',17000],['bash',null]);
    for (let i = 0; i < 6; i++) group(1,['read',120+i*50],['bash',420+i*170]);
    samples.push(sampleThread(id,rows,window));
  }
  for (const p of projects) p.active = threads.filter(t => t.projectId === p.projectId).length;
  return { demo:true, ...summarize({ window, threads, projects, samples, receipts, current:usage(4), previous:usage(5) }) };
}
