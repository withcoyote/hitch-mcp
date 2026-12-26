import { escapeHtml as h } from './html.mjs';
import { reportMark } from './layout.mjs';
import { reportStyle } from './report-style.mjs';
import { pullReference } from './work-report.mjs';

export const reportPolicy = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-Z8RxTp5kf0qqY/mmkLBQlucqmkbZFC+Fx3ne6bCFITg='";
const dollars = n => n == null ? 'Unknown' : n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2);
const delta = (n, format = String) => n == null ? 'Unknown' : (n < 0 ? '−' : n > 0 ? '+' : '') + format(Math.abs(n));
const duration = n => n == null ? 'Unknown' : n < 1000 ? Math.round(n) + ' ms' : n < 60000 ? +(n / 1000).toFixed(1) + ' s' :
  (n >= 3600000 ? Math.floor(n/3600000) + 'h ' : '') + Math.floor((n/60000)%60) + 'm ' + Math.floor(n/1000%60) + 's';
const plain = v => String(v).replaceAll('_',' ');
const reasons = { same_title:'Similar titles', same_issue:'Same issue', same_pull:'Same pull request', shared_file:'Same file' };
const states = { open:'Open', draft:'Draft', closed:'Closed', unverified:'Unverified', merged:'Merged', deployed:'Deployed', verified:'Verified' };
const period = r => r.window.from.slice(0,10) + ' to ' + r.window.to.slice(0,10) + ' UTC';
const summary = r => r.githubOnly ? 'Only supplied pull requests were checked.' :
  `${r.coverage.threads} active threads · ${r.coverage.sampled} of ${r.coverage.eligible} transcripts sampled`;
const pull = p => p.repo + ' #' + p.number;
const title = t => t.title || t.threadId;
const check = p => p.checks === 'none' ? 'No checks reported' : p.checks ? 'Checks ' + p.checks : p.reason ? plain(p.reason) : '';
const warnings = {
  page_limit:'More messages available. Continue with this thread and cursor',
  sample_limit:'The timing and link sample covers only part of the directory.',
  github_incomplete:'Some GitHub evidence is missing. Check the pull requests directly.',
  unattributed_charges:'The total includes charges that could not be matched to a visible thread.',
  usage_incomplete:'At least one billing window is unavailable.',
  continuation_only:'This sample starts after a cursor. Do not add the billing totals to another report.',
  missing_dates:'Records without a timestamp were excluded.'
};
const scope = r => r.coverage.gaps.map(g => [warnings[g.reason] ?? plain(g.reason),g.threadId ?? g.projectId,g.nextCursor].filter(Boolean).join(' · '));
const concentration = p => p.slowShare == null ? 'No positive timings in the sample.' :
  `${p.slow} of ${p.timed} measured calls took over 10 seconds and used ${(100*p.slowShare).toFixed(1)}% of combined tool time.`;
const firstGroup = p => p.firstMedianMs === null ? 'No timed shell or read groups in this sample.' :
  `First timed shell or read in the sample · median ${duration(p.firstMedianMs)} · ${p.firstOverMinute} of ${p.firstTimedThreads} over a minute.`;
const note = 'The longest timed call in each group estimates parallel work. Agents can overlap. Personal wait time is unknown.';

function action(a) {
  switch (a.kind) {
    case 'answer_request': return ['Answer a request', title(a)];
    case 'inspect_failure': return ['Check a failed thread', title(a)];
    case 'review_pull': return ['Review ' + pull(pullReference(a.url)), 'Reported checks passed. The pull request is open.'];
    case 'compare_work': return ['Compare overlapping work', a.key];
    case 'check_increase': return ['Check a ' + dollars(a.deltaUsd) + ' increase', title(a)];
    case 'inspect_slow_calls': return ['Inspect ' + a.tool + ' calls', duration(a.slowMs) + ' in calls over 10 seconds'];
  }
}

export function reportText(r) {
  const { weekly:w, performance:p, delivery:d, costs:c, overlap:o } = r;
  const lines = [r.demo ? 'Hitch · Sample data' : 'Hitch · Work report', summary(r)];
  if (!r.githubOnly) lines.push('', (r.window.days === 7 ? 'Weekly review' : 'Work review') + ' · ' + period(r), ...w.actions.map(a => action(a).join(' · ')),
    'New threads ' + w.current.created + ' · previous ' + w.previous.created);
  lines.push('', 'Delivery', ...d.items.map(i => [states[i.state],i.url,check(i),i.check,i.merge ?? i.head].filter(Boolean).join(' · ')));
  if (!d.items.length) lines.push('No linked pull requests in the sample.');
  if (!r.githubOnly) lines.push(...d.unlinked.map(t => 'No PR in sample · ' + title(t)),
    '', 'Costs · billed ' + dollars(c.billedUsd) + ' · previous ' + dollars(c.previousUsd),
    ...c.threads.map(t => [dollars(t.billedUsd),title(t),t.status,t.threadId].join(' · ')),
    'Unattributed ' + dollars(c.unattributedUsd), '', 'Performance',
    `${p.timed} timed calls · ${p.untimed} untimed · ${p.slow} over 10 seconds`,
    `${duration(p.combinedMs)} combined · ${duration(p.groupMs)} grouped`,
    ...p.tools.map(t => [t.tool,duration(t.combinedMs),t.slow+' slow'].join(' · ')), concentration(p), firstGroup(p), note);
  lines.push('', 'Overlap · ' + o.candidates + ' possible matches',
    ...o.items.map(i => [reasons[i.reason],i.key,...i.threadIds,...i.pullUrls].join(' · ')),
    '', 'Coverage · ' + (r.coverage.complete ? 'Within stated scope' : 'Partial'), ...scope(r));
  return lines.join('\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g,'');
}

const line = (label, detail, amount = '') => `<div class="line"><div><strong>${h(label)}</strong><p>${h(detail)}</p></div><b>${h(amount)}</b></div>`;
const stat = (name, value) => `<div class="stat"><small>${h(name)}</small><strong>${h(value)}</strong></div>`;
const article = (title, body, accent = false) => `<article${accent?' class="accent"':''}><h2>${h(title)}</h2>${body}</article>`;
const empty = message => `<p>${h(message)}</p>`;
const tag = (text, warning) => `<span class="tag${warning?' warn':''}">${h(text)}</span>`;
const meter = (value, max) => `<meter aria-label="Share of measured total" min="0" max="${Math.max(1,max)}" value="${Math.max(0,value)}"></meter>`;
function link(r,url) {
  const pr = pullReference(url);
  if (!pr) return '';
  return r.demo ? h(pull(pr)) : `<a href="${h(pr.url)}" target="_blank" rel="noopener noreferrer">${h(pull(pr))}</a>`;
}

function weekly(r) {
  const { current, previous, delta:change, actions, omittedActions } = r.weekly;
  const first = actions.map((a,i) => {
    const [label, detail] = action(a);
    const extra = a.url && !r.demo ? link(r,a.url) : a.threadId && !r.demo ? h(a.threadId) : '';
    return `<div class="line"><span class="num">${String(i+1).padStart(2,'0')}</span><div><strong>${h(label)}</strong><p>${h(detail)}</p>${extra ? '<p>'+extra+'</p>' : ''}</div></div>`;
  }).join('');
  const compare = (name,k,format) => line(name, (previous[k] == null ? 'Previous unknown' : format(previous[k]) + ' previously') +
    ' · ' + delta(change[k],format),current[k] == null ? 'Unknown' : format(current[k]));
  return `<div class="grid">${article('Start here', (first || empty('No actions surfaced in this sample.')) +
    (omittedActions ? empty(omittedActions + ' more actions in scope. Narrow the project.') : ''))}
    ${article('What changed',compare('Billed usage','billedUsd',dollars) + compare('New threads','created',String) +
      compare('Grouped time','groupMs',duration) + compare('Slow calls','slow',String) +
      '<p class="note">Each period covers ' + r.window.days + ' days. Timing covers sampled work only.</p>', true)}</div>`;
}

function delivery(r) {
  const list = r.delivery.items.map(p => {
    const evidence = [p.head && 'Head ' + p.head, p.merge && 'Merge ' + p.merge, p.deployedAt && 'Production ' + p.deployedAt,
      p.verifiedAt && p.check + ' passed ' + p.verifiedAt, p.production && plain(p.production), p.partial && 'Evidence incomplete',
      p.verification === 'not_confirmed' && 'Post-deploy check unconfirmed',
      ...p.threadIds].filter(Boolean);
    return `<details><summary><div><strong>${h(p.title || pull(p))}</strong><p>${h([p.title && pull(p),check(p),p.check].filter(Boolean).join(' · '))}</p></div>
      ${tag(states[p.state],p.state === 'unverified' || p.checks === 'failed')}</summary>
      <p>${link(r,p.url)}<br>${evidence.map(h).join('<br>')}</p></details>`;
  }).join('');
  return article('What shipped?', '<p>Open a row for the commit and deployment evidence.</p>' +
    (list || empty('No pull requests found in the sample.')) + (r.delivery.omitted ? empty(r.delivery.omitted + ' more links omitted.') : '')) +
    empty('Verified requires a matching production deployment and a later successful check on that commit. A link alone proves neither.') +
    (r.delivery.unlinked.length ? article('No pull request in the sample',
      empty('Some work needs no pull request. Check the original threads for other results.') +
      r.delivery.unlinked.map(t => line(title(t),t.threadId)).join('') +
      (r.delivery.omittedUnlinked ? empty(r.delivery.omittedUnlinked+' more threads omitted.') : '')) : '');
}

function costs(r, projectName) {
  const c = r.costs;
  const threads = c.threads.map(t => `<details><summary><div><strong>${h(title(t))}</strong>
    <p>${h(projectName(t.projectId))} · ${h(t.status)} · ${h(delta(t.deltaUsd,dollars))}</p></div><b>${h(dollars(t.billedUsd))}</b></summary>
    <p>${h(t.threadId)} · ${h(t.evidence.join(', ') || 'No linked result in sample')} · Previous ${h(dollars(t.previousUsd))}</p></details>`).join('');
  return `<div class="grid">${article('Billed by thread', (threads || empty(c.billedUsd === null ? plain(c.state) : 'No named charges.')) +
    (c.omittedThreads ? empty(c.omittedThreads+' more threads in the total.') : ''))}
    ${article('Billed by project', line('Total','Previous ' + dollars(c.previousUsd),dollars(c.billedUsd)) +
    c.projects.map(p => line(projectName(p.projectId),'Matched threads',dollars(p.billedUsd))).join('') +
    line('Unattributed','Private or unmatched charges',dollars(c.unattributedUsd)) +
    '<p class="note">Billed USD only. Recent totals can change. Reference prices for subscriptions are excluded.</p>',true)}</div>`;
}

function performance(r, projectName) {
  const p = r.performance;
  const stats = stat('Timed calls',p.timed) + stat('Missing times',p.untimed) + stat('Combined',duration(p.combinedMs)) +
    stat('Grouped',duration(p.groupMs)) + stat('Over 10 sec',p.slow);
  const tools = p.tools.map(t => `<div class="line"><div><strong>${h(t.tool)}</strong>
    <p>${t.timed} timed · ${t.slow} slow · ${t.untimed} missing</p>${meter(t.combinedMs,p.combinedMs)}</div><b>${duration(t.combinedMs)}</b></div>`).join('');
  const threads = p.threads.map(t => line(title(t),projectName(t.projectId) + ' · grouped ' + duration(t.groupMs) +
    ' · first shell or read ' + duration(t.firstShellOrReadMs), duration(t.combinedMs))).join('');
  return article('Tool time', `<p>${h(concentration(p))}</p><div class="stats">${stats}</div><p>${h(firstGroup(p))}</p><p class="note">${note}</p>`, true) +
    `<div class="grid"><div>${article('By tool',tools || empty('No tool groups in the sample.'))}
      ${article('By project',p.projects.map(t => line(projectName(t.projectId), t.slow + ' slow calls',duration(t.combinedMs))).join('') || empty('No measurements.'))}
      </div>${article('By thread',threads || empty('No measurements.'))}</div>`;
}

function overlap(r) {
  const o = r.overlap;
  return article('Possible duplicate work', '<p>Compare the assignments before starting another run. A shared file or title can be intentional.</p>' +
    (o.items.map(i => `<div class="line"><div><small>${h(reasons[i.reason])}</small><br><strong>${h(i.key)}</strong>
    <p>${i.pullUrls.map(url => link(r,url)).join(' · ')}</p><p>${i.threadIds.map(h).join(' · ')}</p></div></div>`).join('') ||
    empty('No overlaps surfaced in this sample.')) + (o.omitted ? empty(o.omitted + ' more candidates.') : ''));
}

export function reportHtml(r) {
  const projectName = id => r.projects.find(p => p.projectId === id)?.name ?? id;
  const views = { weekly:[r.window.days === 7 ? 'Weekly review' : 'Work review',weekly], delivery:['Delivery',delivery], costs:['Costs',costs],
    performance:['Performance',performance], overlap:['Overlap',overlap] };
  const entries = Object.entries(views).filter(([key]) => !r.githubOnly || ['delivery','overlap'].includes(key));
  const name = r.githubOnly ? 'Pull request review' : r.window.days === 7 ? 'Your week in Capy' : 'Your Capy work report';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="${h(reportPolicy)}"><meta name="referrer" content="no-referrer">
    <title>${name} · Hitch</title><style>${reportStyle}</style></head><body>
    <header><div><span class="brand">${reportMark()}Hitch</span><span class="badge">${r.demo?'Sample data':'Private report'}</span></div></header>
    <main><div class="head"><div><h1>${name}</h1><p>${h(summary(r))} ${r.coverage.complete ? '' : '<a href="#coverage">Partial results</a>'}</p></div>
    <span class="eyebrow">${r.githubOnly?'GitHub':h(period(r))}</span></div>
    <div role="radiogroup" aria-label="Report view" class="tabs">
    ${entries.map(([id,[name]],i) => `<input type="radio" name="view" id="${id}"${i===0?' checked':''}><label for="${id}">${name}</label>`).join('')}</div>
    ${entries.map(([id,[name,render]]) => `<section aria-label="${name}" class="${id}">${render(r,projectName)}</section>`).join('')}
    </main><footer id="coverage"><details${r.coverage.complete?'':' open'}><summary><strong>${r.coverage.complete?'Coverage and limits':'Partial results · review coverage'}</strong></summary>
    <p>${h(summary(r))} ${r.demo?'All data is fictional. This demo makes no requests.':'Keep this report private.'}</p>
    <p>${scope(r).map(h).join('<br>')}</p><p>${r.githubOnly?'':h(r.window.from + ' through ' + r.window.to + ' (exclusive). Previous period starts ' + r.window.previousFrom + '.')}</p></details>
    <p class="note">Hitch is an independent project. Capy does not make or endorse it.</p></footer></body></html>`;
}
