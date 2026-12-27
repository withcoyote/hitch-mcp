
export const reportStyle = `
:root{
  color-scheme:light;--ink:#182c2b;--muted:#526865;--accent:#06695c;--warn:#96451f;
  --edge:#dbe4e1;--quiet:#f3f7f5;--paper:#fff;
  font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  color:var(--ink);background:var(--paper);font-variant-numeric:tabular-nums;
  scrollbar-color:#829a95 var(--quiet);caret-color:var(--accent)
}
*{box-sizing:border-box}
::selection{background:#d0ebe4;color:var(--ink)}
body{width:min(1040px,90%);margin:auto;overflow-wrap:anywhere}
a{color:var(--accent);text-underline-offset:3px;text-decoration-thickness:1px}
a:hover{text-decoration-thickness:2px}
:focus-visible,.tabs input:focus-visible+label{outline:2px solid var(--accent);outline-offset:3px}
header,.brand,.head,.heading,.tabs,.line,summary{display:flex;align-items:center;gap:16px}
header{padding:19px 0;border-bottom:1px solid var(--edge);font-size:14px;color:var(--muted)}
header a{margin-left:auto}
.home header{border:0}
.home header a+a{margin-left:6px}
.home header a{display:inline-flex;align-items:center;min-height:44px}
.home .run{background:var(--accent);color:white;padding:0 16px;text-decoration:none;font-weight:590;border-radius:5px}
.home .run:hover{background:#084c45}
.intro{margin:22px 0 30px}
.intro h1{font-size:clamp(2rem,4.4vw,3.7rem);line-height:1.08}
.intro p{max-width:62ch;color:var(--muted);font-size:1.16rem;margin-top:13px;line-height:1.45;text-wrap:pretty}
.example{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;border-top:1px solid var(--edge);padding:15px 0 4px}
.example strong{color:var(--accent)}
.example span{color:var(--muted);font-size:14px}
#start{margin:36px 0 8px;padding:24px 0 10px;border-top:1px solid var(--edge);scroll-margin-top:12px}
#start p{max-width:70ch;margin:10px 0}
#start pre{padding:14px 17px;background:var(--quiet);white-space:pre-wrap;word-break:break-word}
@media(max-width:560px){
  .home header a+a{margin-left:0}
  .home .run{padding:0 10px}
  .intro{margin:12px 0 22px}
  .intro p{font-size:1rem;margin-top:9px}
  .example span{font-size:13px}
}
.brand{font-size:21px;gap:9px;letter-spacing:-.04em;color:var(--ink);font-weight:720}
.brand svg{width:66px;flex:none}
.head,.heading{justify-content:space-between;align-items:baseline;color:var(--muted)}
.head{margin:29px 0 4px}
h1,h2,p,ul{margin:0}
h1,h2{font-weight:660;line-height:1.24;letter-spacing:-.025em;color:var(--ink);text-wrap:balance}
h1{font-size:2.15rem;letter-spacing:-.036em}
h2{font-size:1.21rem}
.heading{margin-bottom:12px;font-size:14px}
.heading span{text-align:right}
.scope,.note,.label>span,.actions li>span:not(.label),details p{color:var(--muted);font-size:14px}
.note{margin:10px 0 0;text-wrap:pretty;max-width:80ch}
.tabs{margin:20px 0 28px;border-bottom:1px solid #c9d7d3;gap:28px;position:relative}
.tabs input{position:absolute;width:1px;height:1px;opacity:0}
.tabs label{display:flex;align-items:center;min-height:45px;cursor:pointer;font-weight:560;color:var(--muted);border-bottom:2px solid transparent;margin-bottom:-1px}
.tabs label span+span{display:none}
.tabs input:checked+label{color:var(--accent);border-color:currentColor;font-weight:660}
.tabs label:hover{color:var(--accent)}
section{display:none}
main:has(#weekly:checked) .weekly,main:has(#delivery:checked) .delivery,main:has(#costs:checked) .costs,
main:has(#performance:checked) .performance,main:has(#overlap:checked) .overlap{display:block}
.overview,.split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.06fr);gap:5%}
.split{grid-template-columns:minmax(0,2fr) minmax(0,3fr)}
.overview{margin-bottom:35px}
.performance .split{margin-top:35px}
ul{list-style:none;padding:0}
strong,b{font-weight:610}
.label,.label>span,.actions li>span:not(.label){display:block;min-width:0}
.label>span,.actions li>span:not(.label){margin-top:1px}
.actions li+li,.line+.line,details+details,.actions li:first-child,.heading+.line,.heading+details,.note+details,footer{border-top:1px solid var(--edge)}
.actions li:not(:has(details)),.line,summary{padding:10px 0;min-height:46px}
.line>.label,summary>.label{flex:1}
.line b,summary b{font-weight:600;text-align:right}
.delivery summary b{color:var(--accent)}
.warn,.delivery summary .warn{color:var(--warn)}
.total b{font-size:1.2rem}
.change{font-size:14px;color:var(--muted)}
.costs summary b,.costs .line b{min-width:4.6em}
details summary{cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
summary:after{content:"";width:7px;height:7px;flex:none;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);margin:0 6px 0 0;color:var(--muted)}
details[open]>summary:after{transform:rotate(45deg)}
summary:hover,tbody tr:hover{background:var(--quiet)}
details p,details .note{margin:0 0 12px}
dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 20px;font-size:14px;margin:2px 0 18px}
dt{color:var(--muted)}
dd{margin:0}
code{font-size:.92em}
.extra,.note+details{margin-top:19px}
table{width:100%;border-collapse:collapse;line-height:1.35}
th,td{text-align:right;padding:11px 6px;border-bottom:1px solid var(--edge);font-weight:450}
th:first-child{text-align:left;padding-left:0}
th:last-child,td:last-child{padding-right:0}
thead th{color:var(--muted);font-weight:500;font-size:13px;padding-top:0;padding-bottom:8px}
tbody th,.compare td:first-of-type{font-weight:600}
.compare td:not(:first-of-type){color:var(--muted)}
.compare td{width:23%}
.projects td,.tools td{width:15%}
.projects td:nth-child(3),.tools td:last-child{width:27%}
.tools{margin-top:24px}
meter{width:clamp(45px,10vw,118px);height:5px;border:none;vertical-align:middle;background:var(--quiet);border-radius:0}
meter::-webkit-meter-bar{background:var(--quiet);border:0;border-radius:0;height:5px}
meter::-webkit-meter-optimum-value{background:var(--accent)}
meter::-moz-meter-bar{background:var(--accent)}
td meter{margin-right:16px}
td:has(meter){white-space:nowrap}
.projects td:has(meter),.tools td:has(meter){position:relative}
@media(min-width:811px){
  td meter{position:absolute;top:calc(50% - 2px);right:5.5em;margin:0;width:clamp(55px,10vw,118px)}
  .tools td meter{right:7em}
}
.line meter{width:23%}
footer{margin:35px 0 24px}
footer summary,footer .note{font-size:13px}
footer .note{max-width:none}
footer:has(:target) summary{color:var(--accent)}
@media(max-width:920px){
  body{width:93%}
  .overview,.split{gap:3.5%}
  th,td{font-size:14px;padding:10px 4px}
  .change{font-size:13px}
  .line,summary{gap:10px}
}
@media(max-width:810px){
  .overview,.split{grid-template-columns:1fr;gap:28px}
  .compare td{width:22%}
  .heading{margin-bottom:10px}
  .overview,.tabs{margin-bottom:24px}
  .line meter{width:30%}
  .tools meter,.projects meter{display:none}
  td:has(meter){white-space:normal}
  .projects td:nth-child(3){width:17%}
  .projects td:nth-child(4){width:23%}
  .projects td:last-child{width:11%}
}
@media(max-width:560px){
  body{width:auto;margin:0 16px;font-size:14px}
  header{padding:12px 0;font-size:12px;gap:10px}
  .brand{font-size:18px;gap:6px}
  .brand svg{width:47px}
  .head,.heading{align-items:flex-start;flex-wrap:wrap;gap:4px 8px;font-size:13px}
  .head{flex-direction:column;margin:20px 0 2px}
  h1{font-size:1.72rem}
  h2{font-size:1.15rem}
  .scope,.note,.label>span,.actions li>span:not(.label),details p{font-size:13px}
  .scope{text-wrap:balance}
  dl{font-size:13px;gap:5px 12px}
  .tabs{margin:10px 0 20px;gap:0;justify-content:space-between}
  .tabs label{font-size:14px;justify-content:center;min-width:42px}
  .tabs:has(input:nth-of-type(2):last-of-type){justify-content:flex-start;gap:24px}
  .tabs label span{display:none}
  .tabs label span+span{display:inline}
  summary,.line{gap:8px}
  .compare th,.compare td,.projects th,.projects td,.tools th,.tools td{width:auto}
  th,td{font-size:13px;padding:10px 3px}
  thead th{font-size:12px;vertical-align:bottom}
  td{overflow-wrap:normal}
  tbody th{max-width:31vw}
  .projects td:nth-child(3),.projects td:nth-child(4),.projects td:last-child,.tools td:last-child{width:auto}
  .costs summary b{min-width:auto}
  .costs summary .change{font-size:12px}
  footer{margin-top:26px}
}
@media(max-width:365px){
  body{margin:0 11px}
  header{gap:7px;font-size:11.5px}
  .tabs label,td,tbody th{font-size:12.5px}
  .tools thead th,.projects thead th{font-size:11.5px}
  .brand svg{width:40px}
}
@supports not selector(main:has(input:checked)){.tabs{display:none}section{display:block;margin-top:32px}}
@media print{
  body{width:100%;font-size:11pt}
  .tabs,header a,summary:after{display:none}
  section{display:block;margin:2em 0}
  .overview,.split{display:block}
  .overview>div+div,.split>div+div{margin-top:2em}
  .heading{break-after:avoid}
  tr,.line,details,li{break-inside:avoid}
}
`;
