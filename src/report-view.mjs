import { escapeHtml as h } from './html.mjs';
import { reportMark } from './layout.mjs';
import { demoReport } from './report-demo.mjs';
import { reportStyle } from './report-style.mjs';
import { pullReference } from './work-report.mjs';

export const reportPolicy = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-3X1K+VbxgsgD56QQZqrDVQcWTAGnv/Rs3n3mQ6uvlOg='";
const dollars = n => n == null ? 'Unknown' : n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2);
const delta = (n, format = String) => n == null ? 'Unknown' : (n < 0 ? '−' : n > 0 ? '+' : '') + format(Math.abs(n));
const duration = n => n == null ? 'Unknown' : n < 1000 ? Math.round(n) + ' ms' : n < 60000 ? +(n / 1000).toFixed(1) + ' s' :
  (n >= 3600000 ? Math.floor(n/3600000) + 'h ' : '') + Math.floor((n/60000)%60) + 'm ' + Math.floor(n/1000%60) + 's';
const count = n => Number.isFinite(n) ? n.toLocaleString('en-US') : '—';
const quantity = (n, item) => count(n) + ' ' + item + (n === 1 ? '' : 's');
const plain = v => String(v).replaceAll('_',' ');
const reasons = { same_title:'Similar titles', same_issue:'Same issue', same_pull:'Same pull request', shared_file:'Same file' };
const states = { verified:'Verified', deployed:'Deployed', merged:'Merged', open:'Open', draft:'Draft', closed:'Closed', unverified:'Unverified' };
const period = r => r.window.from.slice(0,10) + ' to ' + r.window.to.slice(0,10) + ' UTC';
const summary = r => r.githubOnly ? 'Only supplied pull requests were checked.' :
  `${quantity(r.coverage.threads,'active thread')} · ${count(r.coverage.completed)} of ${quantity(r.coverage.eligible,'transcript')} complete` +
  (r.coverage.sampled > r.coverage.completed ? ` · ${count(r.coverage.sampled)} sampled` : '');
function evidence(r) {
  const c = r.coverage;
  if (r.githubOnly) return '';
  const lines = [];
  if (c.projectsEligible) lines.push(`Sampled ${c.projectsSampled} of ${quantity(c.projectsEligible,'eligible project')}.`);
  if (c.pagesRead !== undefined) lines.push(`${quantity(c.pagesRead,'page')} read, ${count(c.pagesReused)} reused.`);
  if (c.cache?.unavailable || c.cache?.rejected || c.cache?.tooLarge) lines.push('Some saved progress was unavailable. Check cache status before resuming.');
  if (c.timingComparison !== 'available') lines.push('Timing comparison withheld (' + plain(c.timingComparison) + ').');
  else lines.push(`Threads with timings · ${count(c.timedThreads)} this period, ${count(c.previousTimedThreads)} last period.`);
  return lines.join(' ');
}
const pull = p => p.repo + ' #' + p.number;
const title = t => t.title || t.threadId;
const check = p => p.checks === 'none' ? 'No checks reported' : p.checks ? 'Checks ' + p.checks : p.reason ? plain(p.reason) : '';
const warnings = {
  time_budget:'The report reached its time limit.',
  page_budget:'The report reached its page limit.',
  page_limit:'More messages available. Continue with this thread and cursor',
  link_limit:'Some pull request links or thread references exceed the display limit.',
  sample_limit:'The timing and link sample covers only part of the directory.',
  github_incomplete:'Some GitHub evidence is missing. Check the pull requests directly.',
  unattributed_charges:'The total includes charges that could not be matched to a visible thread.',
  usage_incomplete:'At least one billing window is unavailable.',
  continuation_only:'This sample starts after a cursor. Do not add the billing totals to another report.',
  missing_dates:'Records without a timestamp were excluded.'
};
const warning = g => warnings[g.reason] ?? plain(g.reason);
const scope = r => r.coverage.gaps.map(g => [warning(g),g.threadId ?? g.projectId,g.nextCursor].filter(Boolean).join(' · '));
const concentration = p => p.slowShare == null ? 'No positive timings in the sample.' :
  `${count(p.slow)} of ${quantity(p.timed,'measured call')} took over 10 seconds and used ${(100*p.slowShare).toFixed(1)}% of combined tool time.`;
const firstGroup = p => p.firstMedianMs === null ? 'No timed shell or read groups in this sample.' :
  `First timed shell or read in the sample · median ${duration(p.firstMedianMs)} · ${p.firstOverMinute} of ${p.firstTimedThreads} over a minute.`;
const note = 'The longest timed call in each group estimates parallel work. Agents can overlap. Personal wait time is unknown.';

function action(a) {
  switch (a.kind) {
    case 'answer_request': return ['Answer a request', title(a)];
    case 'inspect_failure': return ['Check a failed thread', title(a)];
    case 'fix_pull': return ['Fix',
      [a.draft && 'Draft',a.conflict && 'Merge conflict',a.checks === 'failed' && 'Checks failed'].filter(Boolean).join(' · ')];
    case 'wait_for_pull': return ['Hold', 'Review ' + pull(pullReference(a.dependsOn)) + ' first.'];
    case 'review_pull': return ['Review', 'Checks passed' +
      (a.unblocks ? ' · ' + quantity(a.unblocks,'dependent pull request') : '')];
    case 'compare_work': return ['Compare overlapping work', a.key];
    case 'check_increase': return ['Check a ' + dollars(a.deltaUsd) + ' increase', title(a)];
    case 'inspect_slow_calls': return ['Inspect ' + a.tool + ' calls', duration(a.slowMs) + ' in calls over 10 seconds'];
  }
}

const actionTitle = (a, name) => a.url ? name + ' ' + pull(pullReference(a.url)) : name;
function actionText(a) {
  const [name, detail] = action(a);
  return actionTitle(a,name) + ' · ' + detail;
}

export function reportText(r) {
  const { weekly:w, performance:p, delivery:d, costs:c, overlap:o } = r;
  const lines = [r.demo ? 'Hitch · Sample data' : 'Hitch · Work report', summary(r)];
  if (!r.githubOnly) lines.push(evidence(r), '', (r.window.days === 7 ? 'Weekly review' : 'Work review') + ' · ' + period(r));
  lines.push(...w.actions.map(actionText));
  if (!r.githubOnly) lines.push(r.coverage.directoryComplete ?
    'New threads ' + w.current.created + ' · previous ' + w.previous.created : 'Thread directory incomplete.');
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

const noteLine = text => text ? `<p class="note">${h(text)}</p>` : '';
const more = (n, item) => n ? noteLine(quantity(n,item) + ' omitted.') : '';
const heading = (name, aside = '') => `<div class="heading"><h2>${h(name)}</h2>${aside ? `<span>${h(aside)}</span>` : ''}</div>`;
const label = (name, detail = '') => `<span class="label"><strong>${h(name)}</strong>${detail ? `<span>${h(detail)}</span>` : ''}</span>`;
const meter = (value, total) => total > 0 && value >= 0 && value != null ?
  `<meter aria-hidden="true" max="${h(total)}" value="${h(value)}"></meter>` : '';
const amount = (value, format) => value == null ? '—' : h(format(value));
const toolTime = row => amount(row?.timed ? row.combinedMs : null,duration);

function link(r,url) {
  const pr = pullReference(url);
  if (!pr) return '';
  return r.demo ? h(pull(pr)) : `<a href="${h(pr.url)}" target="_blank" rel="noopener noreferrer">${h(pull(pr))}</a>`;
}

function projectNames(projects) {
  const names = new Map();
  for (const {projectId, name} of projects) {
    const others = projects.filter(p => p.name === name && p.projectId !== projectId);
    const suffix = projectId.slice(-5);
    const id = others.some(p => p.projectId.endsWith(suffix)) ? projectId : suffix;
    names.set(projectId, others.length && name ? name + ' · ' + id : name || projectId);
  }
  return id => names.get(id) ?? id;
}

function matchName(row, projectName) {
  if (row.reason === 'same_pull') return pull(pullReference(row.key));
  if (row.reason === 'same_title' || row.reason === 'same_issue') {
    const [id, ...key] = row.key.split(' / ');
    return projectName(id) + ' · ' + key.join(' / ');
  }
  return row.key;
}

function projectTable(r, projectName) {
  const costs = new Map(r.costs.projects.map(p => [p.projectId,p.billedUsd]));
  const times = new Map(r.performance.projects.map(p => [p.projectId,p]));
  const rows = r.projects.map(({projectId,active}) => ({
    name:projectName(projectId), active, spent:costs.get(projectId), time:times.get(projectId)
  })).sort((a,b) => (b.spent ?? 0) - (a.spent ?? 0) || (b.active ?? 0) - (a.active ?? 0));
  if (!rows.length) return '';
  const other = r.costs.unattributedUsd;
  return heading('By project') + `<table class="projects" aria-label="Project activity and matched charges">
    <thead><tr><th scope="col">Project</th><th scope="col">Active</th><th scope="col">Billed</th>
    <th scope="col">Tool time</th><th scope="col">Slow</th></tr></thead>
    <tbody>${rows.map(({name,active,spent,time}) => `<tr><th scope="row">${h(name)}</th><td>${count(active)}</td>
      <td>${meter(spent,r.costs.billedUsd)}${amount(spent,dollars)}</td><td>${toolTime(time)}</td>
      <td>${count(time?.timed ? time.slow : null)}</td></tr>`).join('')}</tbody></table>` +
    noteLine('Active threads, matched charges, combined tool time and calls over 10 seconds. A dash means no data.' +
      (other ? ' ' + dollars(other) + ' could not be matched to a project.' : ''));
}

function matchEvidence(r, item) {
  return `<p>${[...item.pullUrls.map(url => link(r,url)),...item.threadIds.map(h)].join('<br>')}</p>`;
}

function actionEvidence(r, a) {
  if (a.url) {
    const pr = r.delivery.items.find(p => p.url === a.url);
    return pr ? noteLine(pr.title) + pullEvidence(r, pr) : '';
  }
  if (a.kind === 'compare_work') return matchEvidence(r,a);
  if (a.kind === 'inspect_slow_calls') {
    const tool = r.performance.tools.find(t => t.tool === a.tool);
    return tool ? noteLine(`${quantity(tool.slow,'slow call')} · ${quantity(tool.timed,'timed call')} · ${duration(tool.combinedMs)} combined`) : '';
  }
  const cost = a.kind === 'check_increase' ? a : r.costs.threads.find(t => t.threadId === a.threadId);
  const time = r.performance.threads.find(t => t.threadId === a.threadId);
  return noteLine([`Thread ${a.threadId}`, cost?.billedUsd != null && dollars(cost.billedUsd) + ' billed',
    cost?.previousUsd != null && dollars(cost.previousUsd) + ' previous',
    time?.timed && duration(time.combinedMs) + ' combined tool time'].filter(Boolean).join(' · '));
}

function reviewRow(r, a, projectName) {
  const [name, detail] = action(a);
  const description = a.kind === 'compare_work' ? matchName(a, projectName) :
    [a.projectId && projectName(a.projectId),a.status === 'archived' && 'archived',detail].filter(Boolean).join(' · ');
  const content = label(actionTitle(a,name),description);
  const proof = actionEvidence(r,a);
  return `<li class="${h(a.kind)}">${proof ? `<details><summary>${content}</summary>${proof}</details>` : content}</li>`;
}

function pullSummary({ items, omitted }) {
  if (!items.length || omitted) return '';
  const totals = new Map();
  for (const { state } of items) totals.set(state,(totals.get(state) ?? 0) + 1);
  const counts = Object.keys(states).filter(state => totals.has(state));
  return heading('Pull requests',count(items.length) + ' linked') +
    `<ul class="states">${counts.map(state => `<li class="${state}">${count(totals.get(state))} ${state}</li>`).join('')}</ul>`;
}

function weekly(r,projectName) {
  const { current, previous, delta:change, actions, omittedActions } = r.weekly;
  const first = actions.map(a => reviewRow(r,a,projectName)).join('');
  const compare = (name,k,format) => (k === 'created' && !r.coverage.directoryComplete) ||
    (!['created','billedUsd'].includes(k) && r.coverage.timingComparison !== 'available') ? '' : `<tr><th scope="row">${h(name)}</th><td>${amount(current[k],format)}</td>
    <td>${amount(previous[k],format)}</td><td>${amount(change[k],n => delta(n,format))}</td></tr>`;
  const week = r.window.days === 7;
  const quiet = actions.length && !actions.some(a => a.kind === 'answer_request' || a.kind === 'inspect_failure');
  return `<div class="overview"><div>${heading('To review',quiet ? 'No requests or failed threads' : count(actions.length + omittedActions))}
    ${first ? `<ul class="actions">${first}</ul>` : noteLine('No actions surfaced in this sample.')}${more(omittedActions,'action')}</div>
    <div>${heading('What changed')}<table class="compare" aria-label="Comparison with the previous period">
    <thead><tr><th scope="col">Metric</th><th scope="col">${week ? 'This week' : 'Current'}</th><th scope="col">Previous</th><th scope="col">Change</th></tr></thead>
    <tbody>${compare('Billed','billedUsd',dollars)}${compare('New threads','created',count)}${compare('Timed calls','timed',count)}
    ${compare('Grouped time','groupMs',duration)}${compare('Slow calls','slow',count)}</tbody></table>
    ${noteLine(`Each period covers ${quantity(r.window.days,'day')}. Archived threads count toward billing only. The two periods can have different timing coverage.`)}
    ${pullSummary(r.delivery)}</div></div>
    ${projectTable(r,projectName)}`;
}

function pullEvidence(r,p) {
  const row = (name, value) => `<dt>${h(name)}</dt><dd>${h(value)}</dd>`;
  const commit = (name, sha) => sha ? `<dt>${h(name)}</dt><dd><code>${h(sha)}</code></dd>` : '';
  const date = iso => {
    const display = String(iso).replace(/T(\d\d:\d\d:\d\d)(?:\.000)?Z$/, ' $1 UTC');
    return `<time datetime="${h(iso)}" title="${h(iso)}">${h(display)}</time>`;
  };
  const events = [['Merged',p.mergedAt],['Deployed',p.deployedAt],['Verified',p.verifiedAt]]
    .filter(([,at]) => at).map(([name,at]) => `<dt>${name}</dt><dd>${date(at)}</dd>`).join('');
  const proof = [
    commit('Head',p.head),commit('Merge',p.merge),events,
    p.verifiedAt && row('Passed',p.check),
    p.production && row('Production',plain(p.production)),
    p.verification === 'not_confirmed' && row('Verification','Post-deploy check unconfirmed'),
    p.partial && row('Evidence','Incomplete'),
    ...p.threadIds.map(id => row('Thread',id))
  ].filter(Boolean).join('');
  return (r.demo ? '' : `<p>${link(r,p.url)}</p>`) + (proof ? `<dl>${proof}</dl>` : '') + more(p.omittedThreads,'thread');
}

function delivery(r) {
  const { items, omitted, unlinked, omittedUnlinked } = r.delivery;
  const list = items.map(p => {
    const detail = [p.title && pull(p),check(p),p.conflict && 'Merge conflict',
      p.dependsOn && 'After ' + pull(pullReference(p.dependsOn)),p.check].filter(Boolean).join(' · ');
    const tone = p.conflict || p.checks === 'failed' ? 'warn' : p.state;
    return `<details><summary>${label(p.title || pull(p),detail)}
      <b class="${h(tone)}">${h(states[p.state])}</b></summary>
      ${pullEvidence(r,p)}</details>`;
  }).join('');
  const queue = r.githubOnly ? r.weekly.actions.filter(a => a.url).map(a => noteLine(actionText(a))).join('') : '';
  return heading('Pull requests',count(items.length + omitted) + ' linked') + queue +
    (list ? noteLine('Verified means a production deployment and a later successful check on the same commit.') +
      list + more(omitted,'link') : noteLine('No pull requests found in the sample.')) +
    (unlinked.length ? `<details class="extra"><summary>${label('Threads without a linked pull request')}<b>${count(unlinked.length + omittedUnlinked)}</b></summary>
      ${unlinked.map(t => `<p>${label(title(t),t.threadId)}</p>`).join('')}${more(omittedUnlinked,'thread')}</details>` : '');
}

function costs(r, projectName) {
  const c = r.costs;
  const threads = c.threads.map(t => `<details><summary>${label(title(t),projectName(t.projectId) + ' · ' + plain(t.status))}
    <span class="change">${amount(t.deltaUsd,n => delta(n,dollars))}</span><b>${h(dollars(t.billedUsd))}</b></summary>
    ${noteLine('Previous ' + dollars(t.previousUsd) + ' · ' + (t.evidence.join(', ') || 'No linked result in sample') + ' · ' + t.threadId)}</details>`).join('');
  const total = `<div class="line total">${label('Total billed', 'Previous ' + dollars(c.previousUsd))}<b>${h(dollars(c.billedUsd))}</b></div>`;
  const projects = c.projects.map(p => `<div class="line">${label(projectName(p.projectId))}${meter(p.billedUsd,c.billedUsd)}<b>${h(dollars(p.billedUsd))}</b></div>`).join('');
  const unmatched = c.unattributedUsd ? `<div class="line">${label('Unmatched charges')}<b>${h(dollars(c.unattributedUsd))}</b></div>` : '';
  return `<div class="split"><div>${heading('By project')}${total}${projects}${unmatched}
    ${c.archiveLookup?.candidates ? noteLine(`${c.archiveLookup.matched} billed threads matched outside the active list. Checked ${c.archiveLookup.attempted} of ${c.archiveLookup.candidates} candidates across both periods.`) : ''}
    ${noteLine('Billed USD excludes subscription reference prices. Recent totals can change.')}</div>
    <div>${heading('By thread', 'Change / Billed')}${threads || noteLine(c.billedUsd === null ? plain(c.state) : 'No named charges.')}${more(c.omittedThreads,'thread')}</div></div>`;
}

function performance(r, projectName) {
  const p = r.performance;
  const tools = p.tools.map(t => `<tr><th scope="row">${h(t.tool).replaceAll('_','_<wbr>')}</th>
    <td>${count(t.timed)}</td><td>${count(t.untimed)}</td><td>${count(t.slow)}</td>
    <td>${meter(t.combinedMs,p.combinedMs)}${toolTime(t)}</td></tr>`).join('');
  const threads = p.threads.map(t => `<details><summary>${label(title(t),projectName(t.projectId))}<b>${toolTime(t)}</b></summary>
    ${noteLine('Grouped ' + duration(t.timed ? t.groupMs : null) + ' · First shell or read ' + duration(t.firstShellOrReadMs) + ' · ' + t.threadId)}</details>`).join('');
  const group = p.timed ? duration(p.combinedMs) + ' combined · ' + duration(p.groupMs) + ' grouped' : 'No measured time';
  return heading('Tool time', group) + noteLine(concentration(p)) + noteLine(firstGroup(p)) +
    (tools ? `<table aria-label="Time by tool" class="tools"><thead><tr><th scope="col">Tool</th><th scope="col">Timed</th>
      <th scope="col">Missing</th><th scope="col">Slow</th><th scope="col">Time</th></tr></thead><tbody>${tools}</tbody></table>` : '') +
    more(p.omittedTools,'tool') + noteLine(`${quantity(p.untimed,'call')} ${p.untimed === 1 ? 'lacks' : 'lack'} timings. ${note}`) +
    `<div class="split"><div>${heading('By project','Combined')}
    ${p.projects.map(t => `<div class="line">${label(projectName(t.projectId),quantity(t.slow,'slow call'))}<b>${toolTime(t)}</b></div>`).join('') || noteLine('No measurements.')}</div>
    <div>${heading('By thread','Combined')}${threads || noteLine('No measurements.')}${more(p.omittedThreads,'thread')}</div></div>`;
}

function overlap(r, projectName) {
  const o = r.overlap;
  const matches = o.items.map(i => {
    const text = [reasons[i.reason], i.threadCount && quantity(i.threadCount,'thread'),
      i.pullUrls.length && quantity(i.pullUrls.length,'pull request')].filter(Boolean);
    return `<details><summary>${label(matchName(i,projectName),text.join(' · '))}</summary>${matchEvidence(r,i)}</details>`;
  }).join('');
  return heading('Possible duplicate work',count(o.candidates) + (o.candidates === 1 ? ' match' : ' matches')) +
    (matches ? noteLine('A shared file or title can be intentional. Compare the assignments before starting another run.') +
    matches + more(o.omitted,'candidate') : noteLine('No overlaps surfaced in this sample.'));
}

function coverage(r) {
  const { gaps, omittedGaps, complete } = r.coverage;
  const { from, to, previousFrom } = r.window;
  const messages = [...new Set(gaps.map(warning))];
  const ids = gaps.filter(g => g.threadId || g.projectId);
  return `<footer><details${complete ? '' : ' open'}><summary>${label(complete ? 'Coverage and limits' : 'Partial coverage')}</summary>
    <p class="note" id="coverage" tabindex="-1">${h(summary(r))}</p>
    ${!r.githubOnly ? noteLine(`From ${from} until ${to} (exclusive). The previous period starts ${previousFrom}.`) : ''}
    ${messages.map(noteLine).join('')}${more(omittedGaps,'gap')}
    ${ids.length ? `<details><summary>${label('Affected records and cursors')}</summary>${ids.map(g =>
      noteLine([plain(g.reason),g.threadId ?? g.projectId,g.nextCursor].filter(Boolean).join(' · '))).join('')}</details>` : ''}
    </details>${noteLine((r.demo ? 'All data is fictional. This demo makes no requests.' : 'Keep this report private.') +
    ' Hitch is an independent project. Capy does not make or endorse it.')}</footer>`;
}

function viewControl([id,title,short], index) {
  const name = title.startsWith(short) ? title : title + ' (' + short + ')';
  return `<input type="radio" name="view" id="${id}" aria-label="${name}" aria-controls="${id}-view"${index === 0 ? ' checked' : ''}>` +
    `<label for="${id}"><span>${title}</span><span>${short}</span></label>`;
}

function dateRange({from, to}) {
  const dates = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  return dates.formatRange(new Date(from),new Date(Date.parse(to) - 1)).replaceAll('\u2009',' ');
}

const repo = 'https://github.com/withcoyote/hitch-mcp';
const start = `<aside id="start" tabindex="-1"><h2>Run your own report</h2>
  <p>Use Node.js 22.13 or newer. These commands run on your computer. The first check works without an account.</p>
  <pre><code>git clone ${repo}.git
cd hitch-mcp
node bin/hitch.mjs doctor</code></pre>
  <p>To check a public pull request, replace the example URL. Hitch sends the repository name and PR number to GitHub.</p>
  <pre><code>node bin/hitch.mjs report --public-pr https://github.com/example/shop/pull/42</code></pre>
  <p>For your own Capy projects, set <code>CAPY_API_KEY</code> in your local environment. Keep the key and report private.</p>
  <pre><code>node bin/hitch.mjs report --all --html ../week.html</code></pre>
  <p><a href="${repo}/blob/main/docs/reports.md">Report guide</a> · <a href="${repo}/blob/main/INSTALL.md">Connect ChatGPT or Claude</a></p>
</aside>`;

// No arguments or environment on the public path. Only the offline fixture can reach it.
export const homepage = () => renderReport(demoReport(), true);
export const reportHtml = report => renderReport(report, false);

function renderReport(r, home) {
  const projectName = projectNames(r.projects);
  const week = r.window.days === 7;
  const views = [
    ['weekly', week ? 'Weekly review' : 'Work review', week ? 'Week' : 'Review',weekly],
    ['delivery','Delivery','PRs',delivery],['costs','Costs','Costs',costs],
    ['performance','Performance','Tools',performance],['overlap','Overlap','Overlap',overlap]
  ].filter(([key]) => !r.githubOnly || key === 'delivery' || key === 'overlap');
  const name = home ? 'What shipped in Capy this week?' : r.githubOnly ? 'Pull request review' : week ? 'Your week in Capy' : 'Your Capy work report';
  const range = r.githubOnly ? 'GitHub' : dateRange(r.window);
  const nav = home
    ? `<span>Interactive sample</span><a href="${repo}">GitHub</a><a class="run" href="#start">Run your report</a>`
    : `<span>${r.demo ? 'Sample data' : 'Private report'}</span>
      <a href="#coverage"${r.coverage.complete ? '' : ' class="warn"'}>${r.coverage.complete ? 'Coverage' : 'Partial coverage'}</a>`;
  const intro = home ? '<p class="intro">Hitch connects your agents’ work to pull requests and billed costs. Try the report below to see which changes need a review.</p>' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="${h(reportPolicy)}"><meta name="referrer" content="no-referrer">
    ${home ? '<meta name="description" content="Try a weekly Capy report. See billed costs, blocked pull requests and slow tools across your projects.">' : ''}
    <title>${name} · Hitch</title><style>${reportStyle}</style></head><body${home ? ' class="home"' : ''}>
    <header><span class="brand">${reportMark()}Hitch</span>${nav}</header>
    <main><div class="head"><h1>${name}</h1><span>${home ? 'Fictional projects · ' : ''}${h(range)}</span></div>${intro}
    <p class="scope">${r.githubOnly ? h(summary(r)) :
      h([r.projects.length && quantity(r.projects.length,'project'), summary(r)].filter(Boolean).join(' · '))}</p>
    ${r.demo ? '' : noteLine(evidence(r))}
    <div role="radiogroup" aria-label="Report view" class="tabs">
    ${views.map(viewControl).join('')}</div>
    ${views.map(([id,title,,render]) => `<section id="${id}-view" aria-label="${title}" class="${id}">${render(r,projectName)}</section>`).join('')}
    ${home ? start : ''}</main>${coverage(r)}</body></html>`;
}
