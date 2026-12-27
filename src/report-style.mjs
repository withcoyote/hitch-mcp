
export const reportStyle = `
:root{
  color-scheme:light;--ink:#1e2021;--muted:#626465;--accent:#006d63;--warn:#a73b2d;
  --edge:#e1e3e2;--quiet:#eff0f0;--paper:#fafafa;--hover:#e6e9e8;--mark:#b96c09;
  --bar:#008c80;--action:#056b60;--action-hover:#00584f;--selected:#c9e9e3;
  font:100%/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  color:var(--ink);background:var(--paper);font-variant-numeric:tabular-nums;
  scrollbar-color:var(--muted) var(--paper);caret-color:var(--accent)
}
@media screen and (prefers-color-scheme:dark){
  :root{color-scheme:dark;--ink:#f4f4f4;--muted:#b2b4b5;--accent:#66d6c6;--warn:#ff998e;
    --edge:#323435;--quiet:#202122;--paper:#141415;--hover:#2b2d2e;--mark:#edb14f;
    --bar:#41bfaf;--action:#08756a;--action-hover:#04675d;--selected:#17544e}
}
*{box-sizing:border-box}
::selection{background:var(--selected);color:var(--ink)}
body{width:min(68rem,91%);margin:auto;overflow-wrap:anywhere;font-size:.9375rem}
a{color:var(--accent);text-underline-offset:3px;text-decoration-thickness:1px}
a:hover{text-decoration-thickness:2px}
:focus-visible,.tabs input:focus+label{outline:2px solid var(--accent);outline-offset:2px}
header,.brand,.head,.heading,.tabs,.line,summary{display:flex;align-items:center;gap:16px}
header{padding:12px 0;border-bottom:1px solid var(--edge);font-size:.875rem;color:var(--muted)}
header>span+span{border-left:1px solid var(--edge);padding-left:16px}
header a{margin-left:auto;display:inline-flex;align-items:center;min-height:38px}
.home header a+a{margin-left:4px}
.run{background:var(--action);color:white;padding:0 14px;text-decoration:none;font-weight:560;border-radius:7px}
.run:hover{background:var(--action-hover)}
.intro{max-width:68ch;color:var(--muted);margin:7px 0 14px;text-wrap:pretty}
#start{margin:32px 0 8px;padding:24px 0 10px;border-top:1px solid var(--edge);scroll-margin-top:12px}
#start h2{font-size:1.2rem}
#start p{max-width:70ch;margin:10px 0}
#start pre{padding:14px 16px;background:var(--quiet);white-space:pre-wrap;word-break:break-word;border-radius:6px}
.brand{font-size:1.25rem;gap:8px;letter-spacing:-.035em;color:var(--ink);font-weight:690}
.brand svg{width:56px;flex:none}
.head,.heading{justify-content:space-between;align-items:baseline;color:var(--muted)}
.head{margin:26px 0 6px;flex-wrap:wrap;gap:6px 16px;font-size:.875rem}
h1,h2,p,ul{margin:0}
h1,h2{font-weight:600;line-height:1.23;letter-spacing:-.013em;color:var(--ink);text-wrap:balance}
h1{font-size:1.875rem;letter-spacing:-.032em}
h2{font-size:.9375rem}
.heading{padding:9px 12px;background:var(--quiet);border-radius:6px;margin-bottom:6px;font-size:.8125rem}
.heading span{text-align:right}
.scope,.note,.label>span,details p{color:var(--muted);font-size:.84375rem}
.note{margin:9px 0 0;text-wrap:pretty;max-width:76ch}
section .note,.states{margin-inline:12px}
.projects+.note{max-width:none}
.states li{white-space:nowrap}
.tabs{margin:18px 0 20px;gap:4px;position:relative;flex-wrap:wrap}
.tabs input{position:absolute;width:1px;height:1px;opacity:0}
.tabs label{display:flex;align-items:center;min-height:36px;cursor:pointer;font-weight:500;color:var(--muted);padding:0 13px;border-radius:6px;font-size:.875rem}
.tabs label span+span{display:none}
.tabs label:hover{color:var(--ink);background:var(--quiet)}
.tabs input:checked+label{color:var(--ink);background:var(--hover);font-weight:600}
section{display:none}
main:has(#weekly:checked) .weekly,main:has(#delivery:checked) .delivery,main:has(#costs:checked) .costs,
main:has(#performance:checked) .performance,main:has(#overlap:checked) .overlap{display:block}
.overview,.split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.06fr);gap:32px}
.split{grid-template-columns:minmax(0,2fr) minmax(0,3fr)}
.overview{margin-bottom:24px}
.performance .split,.overview .note+.heading{margin-top:24px}
ul{list-style:none;padding:0}
.states{display:flex;gap:5px 18px;flex-wrap:wrap;font-size:.875rem;margin-top:12px}
strong,b{font-weight:560}
.label,.label>span{display:block;min-width:0}
.label>span{margin-top:1px}
.actions li:not(:has(details)),.line,summary{padding:9px 12px;min-height:46px;gap:12px}
.actions li{--dot:var(--mark)}
.actions :is(.inspect_failure,.fix_pull){--dot:var(--warn)}
.actions .review_pull{--dot:var(--bar)}
.actions .inspect_slow_calls{--dot:var(--muted)}
.actions .label{padding-left:19px;position:relative}
.actions .label:before{content:"";position:absolute;top:.46em;left:0;border:4px solid var(--dot);border-radius:50%}
.actions details>:not(summary){margin-left:31px}
.line>.label,summary>.label{flex:1}
.line b,summary b{font-weight:600;text-align:right}
.verified{color:var(--accent);font-weight:600}
.warn,.unverified{color:var(--warn)}
.total b{font-size:1.2rem}
.change{font-size:14px;color:var(--muted)}
.costs summary b,.costs .line b{min-width:4.6em}
details summary{cursor:pointer;list-style:none;border-radius:6px}
summary::-webkit-details-marker{display:none}
summary:after{content:"";width:7px;height:7px;flex:none;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);margin:0 6px 0 0;color:var(--muted)}
details[open]>summary:after{transform:rotate(45deg)}
summary:hover,tbody tr:hover,details[open]>summary{background:var(--quiet)}
summary:active,.tabs label:active{background:var(--hover)}
details p,details .note{margin:8px 12px 12px}
details p a{display:inline-block;max-width:100%;padding:6px 0}
dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 20px;font-size:.875rem;margin:10px 12px 18px}
dt{color:var(--muted)}
dd{margin:0}
code{font-size:.92em}
.extra,.note+details{margin-top:19px}
table{width:100%;border-collapse:collapse;line-height:1.35;font-size:.875rem}
th,td{text-align:right;padding:9px 6px;border-bottom:1px solid var(--edge);font-weight:400}
th:first-child{text-align:left;padding-left:12px}
th:last-child,td:last-child{padding-right:12px}
thead th{color:var(--muted);font-weight:500;font-size:.8125rem;padding-top:7px;padding-bottom:7px}
tbody th,.compare td:first-of-type{font-weight:560}
.compare td:not(:first-of-type){color:var(--muted)}
.compare td{width:23%}
.projects td,.tools td{width:15%}
.projects td:nth-child(3),.tools td:last-child{width:27%}
.tools{margin-top:24px}
meter{height:6px;border:none;vertical-align:middle;background:var(--edge);border-radius:1px}
meter::-webkit-meter-bar{background:var(--edge);border:0;border-radius:1px;height:6px}
meter::-webkit-meter-optimum-value{background:var(--bar)}
meter::-moz-meter-bar{background:var(--bar)}
td meter{float:left;margin:.5em 8px 0 18%;width:44%}
.line meter{width:23%}
footer{margin:28px 0 24px;border-top:1px solid var(--edge)}
footer summary,footer .note{font-size:13px}
footer .note{max-width:none;margin-left:12px}
footer:has(:target) summary{color:var(--accent)}
@media(max-width:60rem){
  body{width:93%}
  .overview,.split{gap:3.5%}
  th,td{padding:9px 4px}
  .change{font-size:13px}
  .line,summary{gap:10px}
}
@media(max-width:52rem){
  .overview,.split{grid-template-columns:minmax(0,1fr);gap:24px}
  .compare td{width:22%}
  .line meter{width:30%}
  .tools meter,.projects meter{display:none}
  .projects td:nth-child(3){width:17%}
  .projects td:nth-child(4){width:23%}
  .projects td:last-child{width:11%}
}
@media(max-width:37rem){
  body{width:auto;margin:0 14px;font-size:.875rem}
  header{padding:8px 0;font-size:.8125rem;gap:10px;flex-wrap:wrap}
  header a{min-height:44px}
  header>span+span{padding-left:10px}
  .home header>span+span{display:none}
  .home header a+a{margin-left:0}
  .run{padding:0 10px}
  .brand{font-size:1.125rem;gap:6px}
  .brand svg{width:47px}
  .head,.heading{align-items:flex-start;flex-wrap:wrap;gap:5px 8px;font-size:.8125rem}
  .head{flex-direction:column;margin:19px 0 6px}
  h1{font-size:1.5rem}
  .intro{margin:10px 0}
  .scope,.note,.label>span,details p{font-size:.8125rem}
  .scope{text-wrap:pretty}
  dl{font-size:.8125rem;gap:5px 12px}
  dd code{display:block;max-width:23ch}
  .tabs{margin:12px 0;gap:0;justify-content:space-between}
  .tabs label{justify-content:center;padding:0 7px;min-height:44px;min-width:44px}
  details p a{padding-block:13px}
  .tabs:has(input:nth-of-type(2):last-of-type){justify-content:flex-start;gap:12px}
  .tabs label span{display:none}
  .tabs label span+span{display:inline}
  summary,.line,.heading{gap:8px;padding-inline:8px}
  .actions details>:not(summary){margin-left:27px}
  section .note,.states{margin-inline:8px}
  .states{gap:5px 14px;font-size:.8125rem}
  .compare th,.compare td,.projects th,.projects td,.tools th,.tools td{width:auto}
  th,td{font-size:.8125rem;padding:10px 3px}
  th:first-child{padding-left:6px}
  th:last-child,td:last-child{padding-right:6px}
  thead th{font-size:.75rem;vertical-align:bottom}
  tbody th{max-width:30vw}
  .projects td:nth-child(3),.projects td:nth-child(4),.projects td:last-child,.tools td:last-child{width:auto}
  .costs summary b{min-width:auto}
  .costs summary .change{font-size:12px}
  footer{margin-top:26px}
}
@media(max-width:23rem){
  body{margin:0 10px}
  header{gap:7px;font-size:.75rem}
  .tabs label{padding:0 4px;font-size:.8125rem}
  .projects th,.projects td,.tools th,.tools td{font-size:.75rem;padding-inline:2px}
  .brand svg{width:40px}
}
@media(forced-colors:active){.tabs input:checked+label{text-decoration:underline}}
@supports not selector(main:has(input:checked)){.tabs{display:none}section{display:block;margin-top:32px}}
@media print{
  body{width:100%;font-size:11pt;background:white}
  .tabs,header a,summary:after{display:none}
  section{display:block;margin:2em 0}
  .overview,.split{display:block}
  .overview>div+div,.split>div+div{margin-top:2em}
  .heading{break-after:avoid}
  tr,.line,details,li{break-inside:avoid}
}
`;
