export const reportStyle = `
:root{color-scheme:light;--paper:#faf9f4;--night:#172f4b;--muted:#475e71;--edge:#d9dedc;--teal:#116556;--rust:#a53616}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--night);font:16px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
header{background:#deebef;border-bottom:1px solid #b9ced4}
header div,main,footer{width:min(1080px,92%);margin:auto}
header div,.head,summary,.line,.stats{display:flex;align-items:center;justify-content:space-between;gap:12px}
header div{height:78px}
.brand{display:flex;align-items:center;gap:13px;font-size:26px;font-weight:800;letter-spacing:-1px}
.brand svg{width:93px}
.eyebrow,.badge,small,.num,.tabs label{font:600 12px/1.4 ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase}
.badge,.tag{display:inline-block;background:#f5fbf8;border:1px solid #adc9bf;color:var(--teal);padding:4px 9px;border-radius:5px;white-space:nowrap}
.badge{background:#fff6df;color:#78551b;border-color:#d5c5a3}
.head{margin:36px 0 25px;align-items:end;flex-wrap:wrap}
h1,h2,p{margin:0}
h1,h2{letter-spacing:-.045em;line-height:1.08;text-wrap:balance}
h1{font-size:clamp(34px,5vw,52px)}
h2{font-size:25px;margin-bottom:12px}
p,small{color:var(--muted)}
.head p{margin-top:10px}
.num{color:var(--teal);min-width:22px}
small{font-size:11px}
a{color:#105791;text-underline-offset:3px}
:focus-visible{outline:3px solid #187396;outline-offset:4px}
.tabs{display:flex;flex-wrap:wrap;border-bottom:1px solid #afbec5;margin-bottom:25px;gap:4px 18px}
.tabs input{position:absolute;opacity:0;width:1px;height:1px}
.tabs label{padding:13px 4px;cursor:pointer;border-bottom:3px solid transparent;font-size:14px;letter-spacing:.01em;text-transform:none;color:var(--muted)}
.tabs label:hover{color:var(--rust)}
.tabs input:focus-visible+label{outline:3px solid #126b89;outline-offset:2px}
.tabs input:checked+label{color:var(--night);border-color:#cc502a}
section{display:none}
main:has(#weekly:checked) .weekly,main:has(#delivery:checked) .delivery,main:has(#costs:checked) .costs,main:has(#performance:checked) .performance,main:has(#overlap:checked) .overlap{display:block}
.grid{display:grid;grid-template-columns:1.25fr 1fr;gap:22px;align-items:start}
article{background:white;border:1px solid var(--edge);border-radius:12px;padding:25px;min-width:0;margin-bottom:16px}
article.accent{background:#e5f1ec;border-color:#bfd6cb}
.line,summary{padding:15px 0;border-top:1px solid var(--edge)}
details+details{border-top:1px solid var(--edge)}
details summary{cursor:pointer;list-style:none;border:0}
summary::-webkit-details-marker{display:none}
summary:after{content:'+';color:var(--muted);font-size:21px;line-height:1}
details[open]>summary:after{content:'−'}
details p{margin:0 0 16px;font-size:14px}
strong{font-weight:650}
.line>div,summary>div{flex:1;min-width:0}
.line p,summary p,.note{font-size:14px;margin-top:3px;text-wrap:pretty}
.note{margin:12px 0}
.line b{font-weight:650;white-space:nowrap}
.line:first-child{border:0}
article>p+.line,article>p+details{margin-top:20px}
.accent .line{border-color:#c0d8ce}
.tag{font-size:13px;font-weight:600}
.warn{background:#fff2e9;color:var(--rust);border-color:#efc5b4}
.stats{align-items:stretch;flex-wrap:wrap;margin:18px 0}
.stat{flex:1;min-width:130px;border-left:3px solid #80a8a5;padding-left:12px}
.stat strong{display:block;font-size:30px;letter-spacing:-1px}
meter{display:block;width:100%;height:14px;margin-top:5px;accent-color:var(--teal);border:0}
meter::-webkit-meter-bar{background:#e8eeed;border:0;border-radius:2px}
meter::-webkit-meter-optimum-value{background:#397f79;border-radius:2px}
footer{padding:3px 0 35px}
footer summary{border-top:1px solid #afbec5;font-size:14px}
body,details,summary,div,p,b,a{overflow-wrap:anywhere}
@media(max-width:740px){
  .grid{grid-template-columns:1fr;gap:0}.tabs{gap:0 13px;margin-bottom:17px}.tabs label{padding:9px 1px;font-size:13px}
  header div{height:62px}.brand{font-size:22px;gap:8px}.brand svg{width:64px}.badge{font-size:10px}
  .head{margin:25px 0 17px}.head p{font-size:14px}.head .eyebrow{font-size:11px}
  article{padding:18px}h2{font-size:22px}body{font-size:15px}.line,summary{gap:8px;padding:12px 0}.line p,summary p{font-size:13px}
  .line b{white-space:normal}.tag{font-size:12px;padding:3px 6px}.stats{gap:14px}.stat{min-width:110px}
}
@media(max-width:490px){.tabs{gap:0 16px}.tabs label{font:600 14px/1.5 system-ui,sans-serif}.tabs label:first-of-type{flex-basis:34%}}
@supports not selector(main:has(input:checked)){.tabs{display:none}section{display:block}}
@media print{.tabs{display:none}section{display:block}article{break-inside:avoid}.grid{display:block}header{background:white}}
`;
