// The one page layout every human-facing page of this Worker uses: owner pages and the sign-in pages alike.
// Pages carry no script. Their one stylesheet is inline and allowed by its hash alone, fonts come from this Worker's
// own /assets/fonts/ routes, the only image is the tab icon written into the page, and every value a caller passes in
// body or lines must already be escaped with escapeHtml.
import { escapeHtml } from './html.mjs';

export const STYLE = "@font-face{font-family:\"Plex Sans\";font-weight:400;font-display:swap;src:url(/assets/fonts/plex-sans-400.4ef7942daa5d.woff2) format(\"woff2\")}\n@font-face{font-family:\"Plex Sans\";font-weight:600;font-display:swap;src:url(/assets/fonts/plex-sans-600.4db540f5c7df.woff2) format(\"woff2\")}\n@font-face{font-family:\"Plex Mono\";font-weight:500;font-display:swap;src:url(/assets/fonts/plex-mono-500.d91626d3019e.woff2) format(\"woff2\")}\n:root{--bg:#f3ead7;--field:#fbf6ea;--line:#d5cab0;--line2:#8f846b;--text:#1c1b18;--muted:#5a5548;--faint:#6e6857;--signal:#1e3557;--signal-hi:#2b4a75;--on:#f3ead7;--red:#d8432b;--ember:#b8341d;--ember-text:#a02c18;--fur:#8a6a42;--px:4px;--sans:\"Plex Sans\",ui-sans-serif,system-ui,sans-serif;--mono:\"Plex Mono\",ui-monospace,\"SF Mono\",Menlo,monospace;color-scheme:light}\n*{box-sizing:border-box}\nhtml{-webkit-text-size-adjust:100%;text-size-adjust:100%;background:var(--bg)}\nbody{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:400 16px/1.55 var(--sans);caret-color:var(--signal);-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}\n::selection{background:var(--signal);color:var(--on)}\na{color:var(--text);text-decoration:underline;text-decoration-color:var(--fur);text-underline-offset:.22em;text-decoration-thickness:1px}\na:hover{text-decoration-color:var(--red)}\n:focus-visible{outline:2px solid var(--signal);outline-offset:3px;border-radius:6px}\n.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 16px;padding:22px 32px 0;font-size:14px;color:var(--muted)}\n.mark{display:inline-flex;align-items:center;gap:10px;font:600 19px/1 var(--sans);letter-spacing:-.01em;color:var(--text)}\n.mark svg{width:32px;height:32px}\n.ctx{white-space:nowrap}\n.nav{display:inline-flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--line);border-radius:12px;background:rgba(28,27,24,.045)}\n.nav a{display:inline-flex;align-items:center;min-height:36px;padding:0 13px;border-radius:9px;font:600 14px/1 var(--sans);color:var(--muted);text-decoration:none;white-space:nowrap;transition:background-color .16s cubic-bezier(.16,1,.3,1),color .16s,box-shadow .16s}\n.nav a:hover{color:var(--text);background:rgba(28,27,24,.06)}\n.nav a[aria-current=page]{color:var(--text);background:var(--field);box-shadow:inset 0 0 0 1px var(--line2)}\n.trace{position:relative;height:calc(var(--px)*(40 + var(--up,0)));margin:10px 0 8px;overflow:hidden;background:repeating-conic-gradient(var(--bg) 0 25%,#4f7896 0 50%) 0 100%/calc(var(--px)*2) calc(var(--px)*2) repeat-x,repeating-conic-gradient(#9dbccb 0 25%,#4f7896 0 50%) 0 calc(100% - var(--px)*9)/calc(var(--px)*2) calc(var(--px)*2) repeat-x,repeating-conic-gradient(#cfdcd9 0 25%,#9dbccb 0 50%) 0 calc(100% - var(--px)*18)/calc(var(--px)*2) calc(var(--px)*2) repeat-x,linear-gradient(0deg,#4f7896 calc(var(--px)*9),#9dbccb 0 calc(var(--px)*18),#cfdcd9 0 calc(var(--px)*22),transparent 0)}\n.trace[data-up=\"8\"]{--up:8}\n.trace[data-up=\"16\"]{--up:16}\n.trace[data-up=\"24\"]{--up:24}\n.sc{position:absolute;top:0;left:calc(50% - var(--px)*500);left:round(down,calc(50% - var(--px)*500),var(--px));width:calc(var(--px)*1000);height:100%}\n.trace[data-s=live] .rain{animation:rain 4s steps(32) infinite}\n@keyframes rain{to{transform:translate(64px,160px)}}\n.trace[data-s=live] .fer{animation:bob 2s step-end infinite}\n@keyframes bob{50%{transform:translateY(1px)}}\n.sc .new{animation:drop 1s step-end .3s backwards}\n@keyframes drop{0%{transform:translateY(-64px)}12%{transform:translateY(-46px)}24%{transform:translateY(-32px)}36%{transform:translateY(-21px)}48%{transform:translateY(-13px)}60%{transform:translateY(-7px)}72%{transform:translateY(-3px)}84%{transform:translateY(-1px)}}\n.sc .hit{animation:dip .25s step-end 1.3s}\n@keyframes dip{0%{transform:translateY(1px)}}\n.sc text{font:500 4px var(--mono);fill:var(--text)}\n.ri{flex:none;order:-1;width:24px;height:28px}\n.sublist .row>span{flex:1}\nmain{width:100%;max-width:35rem;margin:0 auto;padding:8px 24px 72px}\nmain.wide{max-width:44rem}\nh1{font:600 clamp(1.85rem,1.35rem + 1.6vw,2.5rem)/1.08 var(--sans);letter-spacing:-.022em;margin:0 0 12px;text-wrap:balance}\nh2{font:600 13px/1.3 var(--sans);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:44px 0 12px}\n.lede{font-size:1.0625rem;color:var(--muted);margin:0 0 28px;max-width:62ch;text-wrap:pretty}\n.lede strong,main p strong{color:var(--text);font-weight:600}\nmain p{margin:0 0 14px;max-width:68ch;text-wrap:pretty}\n.codebox{display:flex;flex-direction:column;gap:6px;padding:22px 24px;border:1px solid var(--line2);border-radius:14px;background:var(--field);margin:0 0 20px}\n.codebox .label{font-size:13px;color:var(--muted)}\n.code{font:500 clamp(2.3rem,1.7rem + 2.6vw,3.3rem)/1.05 var(--mono);letter-spacing:.09em;white-space:nowrap}\n.code i{font-style:normal;color:var(--red);letter-spacing:0;padding:0 .08em}\n.status{display:flex;align-items:baseline;gap:10px;font-size:14px;color:var(--muted);margin-top:6px}\n.dot{width:8px;height:8px;border-radius:50%;background:var(--signal);flex:none;align-self:center;animation:ping 2s cubic-bezier(.16,1,.3,1) infinite}\n@keyframes ping{0%{box-shadow:0 0 0 0 rgba(30,53,87,.45)}70%,100%{box-shadow:0 0 0 9px rgba(30,53,87,0)}}\n.actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:24px 0 8px}\n.btn,main button{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:48px;padding:0 22px;border-radius:11px;border:1px solid transparent;font:600 16px/1 var(--sans);text-decoration:none;cursor:pointer;color:var(--on);background:var(--signal);transition:background-color .16s cubic-bezier(.16,1,.3,1),border-color .16s,transform .08s}\n.btn:active,main button:active{transform:translateY(1px)}\n.btn:hover,main button:hover{background:var(--signal-hi)}\n.btn svg{width:18px;height:18px}\n.btn-ghost,main button.btn-ghost{color:var(--text);background:none;border-color:var(--line2)}\n.btn-ghost:hover,main button.btn-ghost:hover{background:rgba(28,27,24,.05);border-color:var(--muted)}\nmain button.btn-danger{background:var(--ember);color:var(--on)}\nmain button.btn-danger:hover{background:var(--ember-text)}\nmain button.btn-sm{min-height:36px;padding:0 14px;font-size:14px;border-radius:9px}\n.link{font-size:15px;color:var(--muted)}\n.hint{font-size:14px;color:var(--muted);margin:14px 0 0}\n.flush{margin:0}\ncode,.mono{font:500 .95em/1.4 var(--mono);color:var(--text);overflow-wrap:anywhere}\n.facts{display:grid;grid-template-columns:minmax(8rem,auto) 1fr;margin:0 0 22px;border-top:1px solid var(--line)}\n.facts dt,.facts dd{margin:0;padding:13px 0;border-bottom:1px solid var(--line)}\n.facts dt{color:var(--muted);font-size:14px;padding-right:20px;padding-top:15px}\n.facts dd{min-width:0}\n.sub{display:block;font-size:14px;color:var(--muted);margin-top:3px}\n.verify{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;border-radius:12px;font-size:15px;border:1px solid}\n.verify svg{flex:none;width:20px;height:20px;margin-top:1px}\n.verify strong{display:block;font-weight:600}\n.verify span{color:var(--muted)}\n.v-ok{border-color:rgba(30,53,87,.4);background:rgba(79,120,150,.1)}\n.v-ok svg{color:var(--signal)}\n.v-warn{border-color:rgba(184,52,29,.5);background:rgba(216,67,43,.07)}\n.v-warn svg,.v-warn strong{color:var(--ember-text)}\n.stack{display:flex;flex-direction:column;gap:10px;margin:0 0 22px}\n.notice{font-size:14px;color:var(--muted);border-top:1px solid var(--line);padding-top:18px;margin-top:30px}\n.notice p{max-width:none}\n.notice strong,.notice b{color:var(--text);font-weight:600}\ndetails{border-top:1px solid var(--line);margin-top:4px}\nsummary{list-style:none;cursor:pointer;padding:14px 0;font-size:14px;color:var(--muted);display:flex;align-items:center;gap:8px}\nsummary::-webkit-details-marker{display:none}\nsummary::before{content:\"\";width:7px;height:7px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transition:transform .2s cubic-bezier(.16,1,.3,1);margin-left:2px}\ndetails[open]>summary::before{transform:rotate(45deg)}\nsummary:hover{color:var(--text)}\ndetails .facts{border-top:0;margin-bottom:8px}\nmain label{display:block;font-size:14px;color:var(--muted);margin:0 0 16px}\nmain label>input,main label>select{margin-top:8px}\nmain input:not([type=hidden]):not([type=checkbox]):not([type=radio]),main select{display:block;width:100%;min-height:52px;padding:0 16px;border-radius:11px;border:1px solid var(--line2);background:var(--field);color:var(--text);font:400 16px var(--sans);transition:border-color .16s}\nmain input:hover,main select:hover{border-color:var(--muted)}\nmain input:focus,main select:focus{outline:none;border-color:var(--signal);box-shadow:0 0 0 3px rgba(30,53,87,.18)}\nmain input::placeholder{color:#746c5a}\nmain input.codein{font:500 1.75rem/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;min-height:64px}\nmain input[aria-invalid=true]{border-color:var(--ember)}\nmain select{appearance:none;-webkit-appearance:none;padding-right:44px;cursor:pointer;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-position:calc(100% - 22px) 52%,calc(100% - 16px) 52%;background-size:6px 6px;background-repeat:no-repeat}\nmain label.check{display:flex;gap:12px;align-items:flex-start;font-size:15px;color:var(--text);cursor:pointer}\nmain input[type=checkbox]{appearance:none;-webkit-appearance:none;flex:none;width:20px;height:20px;margin:1px 0 0;border:1.5px solid var(--line2);border-radius:6px;background:var(--field);display:grid;place-content:center;cursor:pointer}\nmain input[type=checkbox]:checked{background:var(--signal);border-color:var(--signal)}\nmain input[type=checkbox]:checked::after{content:\"\";width:9px;height:5px;border-left:2px solid var(--on);border-bottom:2px solid var(--on);transform:translateY(-1px) rotate(-45deg)}\n.err{display:flex;gap:8px;align-items:center;color:var(--ember-text);font-size:14px;margin:-8px 0 0}\n.err svg{width:16px;height:16px;flex:none}\n.grid{display:grid;grid-template-columns:1fr 1fr;column-gap:16px}\n.pill{display:inline-flex;align-items:center;gap:8px;padding:6px 12px 6px 10px;border-radius:999px;border:1px solid var(--line2);font-size:14px;margin:0 0 22px}\n.pill .dot{width:7px;height:7px}\n.pill.quiet{color:var(--muted)}\n.pill.quiet .dot{background:var(--faint);animation:none}\n.list{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}\n.list>li{padding:16px 0;border-bottom:1px solid var(--line)}\n.row{display:flex;justify-content:space-between;align-items:center;gap:16px}\n.row form{margin:0;flex:none}\n.name{font-weight:600}\n.count{font-size:14px;color:var(--muted);white-space:nowrap}\n.sublist{list-style:none;margin:10px 0 0;padding:2px 14px;border-radius:10px;background:rgba(28,27,24,.04)}\n.sublist li{padding:8px 0}\n.nw{white-space:nowrap}\n.foot{display:flex;flex-wrap:wrap;gap:8px 20px;max-width:35rem;margin:0 auto;padding:0 24px 40px;font-size:13px;color:var(--faint)}\nmain.wide+.foot{max-width:44rem}\n.tag{display:inline-block;margin-left:8px;padding:0 8px;border-radius:999px;border:1px solid var(--line2);font:500 12px/1.7 var(--mono);color:var(--muted);vertical-align:1px;white-space:nowrap}\n.t-good{color:var(--signal);border-color:rgba(30,53,87,.4)}\n.t-bad{color:var(--ember-text);border-color:rgba(184,52,29,.5)}\n.t-wait{color:#7a5a30;border-color:rgba(138,106,66,.55)}\n.filters{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));column-gap:12px;margin:0 0 8px}\n.filters .actions{grid-column:1/-1;margin:0 0 22px}\n.log .row{flex-wrap:wrap;gap:2px 16px}\n.log .sub{overflow-wrap:anywhere}\n@media (max-width:720px){.ctx-more{display:none}}\n@media (max-width:560px){.top{padding:16px 20px 0;flex-wrap:wrap;row-gap:12px}.nav{order:3;display:flex;width:100%}.nav a{flex:1;justify-content:center;min-height:44px;padding:0 8px}:root{--px:3px}.trace{margin:6px 0 4px}main{padding:4px 20px 56px}.lede{margin-bottom:22px}.codebox{padding:18px}.facts{grid-template-columns:1fr}.facts dt{padding:12px 0 0;border-bottom:0}.facts dd{padding:2px 0 12px}.actions{flex-direction:column;align-items:stretch}.actions .link{text-align:center;padding:6px 0}.grid{grid-template-columns:1fr}.filters{grid-template-columns:1fr 1fr}.foot{padding:0 20px 32px}}\n.logging{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:16px 0 0}\n.logging label{display:flex;align-items:center;gap:6px;min-height:44px;margin:0;cursor:pointer;color:var(--text)}\n.logging input{accent-color:var(--signal);margin:0;width:18px;height:18px}\n.logging input:focus-visible{outline:2px solid var(--signal);outline-offset:3px}\n.logging+.hint{margin:4px 0 18px}\ncode.sub{overflow-wrap:anywhere}\n@media(max-width:560px){.sublist .sep{display:none}.sublist .nw{display:block;white-space:normal}.sublist .row>span{overflow-wrap:anywhere}.sublist button.btn-sm{min-height:44px}}\n@media(max-width:440px){.sublist .row{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px 12px;align-items:start}.sublist .row form{grid-column:2}.logging strong{flex-basis:100%}.logging{row-gap:0}.logging button{margin-left:auto}}\n@media (prefers-reduced-motion:reduce){*,::before,::after{animation:none!important;transition:none!important}}";
// sha256 of STYLE, base64. tests/layout.test.mjs checks that it still matches.
export const STYLE_HASH = 'DzkEXj0DEbiqqeTWzHyB8J9/L7SJ0DPI/ZBJUqOglcs=';
// The product's name. Every page shows it in its header and in the line under the page, which also says whose it
// is and that Capy did not make it. This is the only place in src/ that spells the name.
const PRODUCT_NAME = 'Hitch MCP';
const BYLINE = PRODUCT_NAME + ', an unofficial MCP gateway for Capy, by Coyote. Not made or endorsed by Capy.';
// Pixel art. Each picture is written as rows of cells, one letter for each colour of the illustration's sixteen and a
// dot for nothing, so a change to a picture reads in a diff. Each is turned into SVG once, when this module loads: a
// run of one colour in a row becomes a line one cell thick. Nothing here is an image file and no page loads one.
const COLOURS = { k: '#1c1b18', n: '#1e3557', w: '#4f7896', b: '#9dbccb', a: '#cfdcd9', p: '#f3ead7', r: '#d8432b', R: '#8f2a1e', f: '#b8935f', d: '#8a6a42',
  l: '#d2b27e', g: '#7d9db5', m: '#c5c8c2', t: '#8e9797', y: '#cdbc98' };
function pixels(rows) {
  const lines = {};
  rows.forEach((row, y) => { for (const run of row.matchAll(/([^.])\1*/g)) lines[run[1]] = (lines[run[1]] ?? '') + 'M' + run.index + ' ' + y + '.5h' + run[0].length; });
  return Object.entries(lines).map(([colour, d]) => '<path stroke="' + COLOURS[colour] + '" d="' + d + '"/>').join('');
}
// The capybara, swimming left: 62 cells by 22. Its bottom row is the waterline.
const CAPYBARA = [
  '..................kkk.........................................',
  '.............kkk.kdddk........................................',
  '............kdddkkdddk........................................',
  '.........kkkklfffkdddk........................................',
  '......kkkllllfffffkkkkk.......................................',
  '...kkklllffffffffffffffkk.....................................',
  '.kklllfffffffffffffffffllkk................kkkkkk.............',
  '.kfffffffffkkkkkfffffffffllkk...........kkkllllllkkk..........',
  '.kfkkfffffffkkkffffffffffffllkkkkkkkkkkklllfffffflllkk........',
  '.kfkffffffffffffffffffffffffflllllllllllffffffffffffllk.......',
  '.kfffffffffffffffffffffffffffffffffffffffffffffffffffflk......',
  '.kffffffffffffffffffffffffffffffffffffffddffffffffffffflk.....',
  '.kffffffffffffffffffffffffffffddffffffffffffffffffffddfflk....',
  '.kkkkkffffffffffffffffffffffffffffffffffffffffdfffffffffflk...',
  '..kfffkkffffffffffffffdffffffffffffffffffffffdfffffffffffflk..',
  '..kkfffffffffffffffffdfffffffffffffffddfffffdffffffffffffffk..',
  '....kkkdddkffffffffffdffffffffffffffffffffffdfffffddffffffffk.',
  '...........kkddfffffffdffffddfffffffffffffffdfffffffffffffffk.',
  '.............kddffffffffffffffffffddfffffffffdffffffffffffffk.',
  '..............dffffffffffffffffffffffffffdddffffffffffffffddd.',
  '..............ddfdfdfdfdfdfdfdfdfdfdfdfdfdddddddddddddddddddd.',
  '...............dddddddddddddddddddddddddd...dddddddddddddd....',
];
// The foam it pushes, drawn over its last four rows.
const FOAM = [
  '.......nnn....................................................nn..',
  '.....nnpppn.................................................npppn.',
  '...nnpppppppnnn....nnnn.......nnn.........nnnn.........nnppppppn..',
  '..nppppppaapppppppppppppppppppppppppppppppppppppppppppppppaappppn.',
  '...nnpppppppppaapppppppppppppppappppppppppppppppppaappppppppppnn..',
  '.....nnnnnnppppppnnnnnnnpppppppppnnnnnnnnnpppppppnnnnnnnnnnnnn....',
  '...........nnnnnn.......nnnnnnnnn.........nnnnnnn.................',
];
// The far bank and the far ferry.
const HILLS = [
  '..............tt................................', '.....tt......tttt........ttt....................',
  '....tttt...mmtttmmmm....ttttt........mm.........', '..mmmttmmmmmmmmmmmmmmmmmmmtmmmmmmmmmmmmmmm......',
  'mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm',
];
const BOAT = [
  '....k...', '...kk...', 'kkkkkkkk', '.kkkkkk.',
];
// The riders: ten travellers, no two alike in outline or in their colours, so everyone aboard can be told apart.
// seat: the cell of the picture, across and down, that rests on whatever carries it, the capybara's back or another
// rider. head: the cell the next rider up rests its seat on.
const RIDERS = {
  bird: { seat: [4, 7], head: [3, 0], cells: [
    '..kkkk....', '.krrrrk...', 'ykrkrrrk..', '.krrrRRRk.', '.krrrrRRRk', '..krrrkkkk', '...kkk....', '...k.k....',
  ] },
  robot: { seat: [8, 13], head: [5, 0], cells: [
    '.....k......', '...kkrkk....', '.kkrrRrrkk..', 'krrRrrrRrrk.', 'kkkkdkkkkkk.', '....d...r...', '....dkkkkkkk',
    '....dkpppppk', '....dkpkpkpk', '....dkpppppk', '....dkkkkkkk', '...kkkkprpk.', '......kpppk.', '......kk.kk.',
  ] },
  frog: { seat: [5, 11], head: [5, 0], cells: [
    '..kkkkkkk..', '.kggwggwgk.', 'kgwgggwgggk', '.kkkkkkkwkk', '...kkk..w..', '..kgkgk.w..', '.kgggggkwk.',
    '.kkkgggggk.', '..kpppgggk.', '..kpppgggk.', '..kppkkggk.', '.kkpkkgkkk.',
  ] },
  heron: { seat: [5, 12], head: [4, 0], cells: [
    '...kkk....', '..kpkpkkk.', 'yykpppk...', '...kkpk...', '....kpk...', '...kpk....', '...kpmkkk.',
    '..kpmmmttk', '...kmmtttk', '....kkkkk.', '....k.k...', '....k.k...', '...kk.kk..',
  ] },
  pilgrim: { seat: [5, 11], head: [5, 0], cells: [
    '.....k.....', '....kyk....', '...kyyyk...', '..kyylyyk..', '.kyyylyyyk.', 'kkkkkkkkkkk', '..kkpkpkk..',
    '..kylylyk..', '.kylylylyk.', '.kyldldlyk.', '.kkkkkkkkk.', '...kk.kk...',
  ] },
  turtle: { seat: [7, 6], head: [7, 0], cells: [
    '.....kkkk..', '...kknwwnkk', '.kkknwnnwnk', 'klkknnwwnnk', 'kllkkkkkkkk', '.kk.klk.klk', '....kkk.kkk',
  ] },
  cat: { seat: [3, 8], head: [3, 2], cells: [
    '.k...k...', '.kk.kk..k', '.kkkkk..k', '.kpkpk.kk', '.kkkkk.k.', '..rrr.kk.', '.kkkkkkk.', '.kkkkkk..', '.kk.kk...',
  ] },
  owl: { seat: [4, 9], head: [4, 1], cells: [
    'kk.....kk', 'kdkkkkkdk', 'kpppdpppk', 'kpkpdpkpk', 'kpppfpppk', 'kddldlddk', 'kdldldldk', 'kddldlddk', '.kdddddk.', '..kk.kk..',
  ] },
  rabbit: { seat: [3, 11], head: [3, 3], cells: [
    'kk...kk', 'kpk.kpk', 'kpk.kpk', 'kpkkkpk', 'kpppppk', 'kpkpkpk', 'kppRppk', '.kkkkk.', 'knnnnnk', 'kpppppk', 'kpapapk', 'kkk.kkk',
  ] },
  octopus: { seat: [5, 8], head: [5, 0], cells: [
    '...kkkkk...', '..kRrRRRk..', '.kRRRRRRRk.', '.kRpkRpkRk.', '.kRRRRRRRk.', '..kRRrRRk..', '.kRkRkRkRk.', 'kRkkRkRkkRk', 'kk..k.k..kk',
  ] },
};
const KINDS = Object.keys(RIDERS);
// The mark beside the name and in the tab: the capybara with one red rider, drawn for a 16-cell square.
const MARK_CELLS = [
  '.nnnnnnnnnnnnnn.', 'nnnnnnnnnnnnnnnn', 'nnnnnnnnnnnnnnnn', 'nnnnnfnnnnrrnnnn', 'nnlllfdnnyrrrrnn',
  'nffffffnnnrrRRRn', 'nffkffflllllllln', 'nffffffffffffffn', 'nkfffffffffffffn', 'nffffffffffffffn',
  'nnfddddddddddddn', 'wpppppppppppppww', 'wwwppppppppppwww', 'wbbwwwwwwwwwwbbw', 'wwwwwwbbbwwwwwww',
  '.wwwwwwwwwwwwww.',
];
const MARK = '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">' + pixels(MARK_CELLS) + '</svg>';
// The tab icon is the same mark, written into the page as two small PNGs in data: addresses, so nothing is fetched for
// it: the 16-cell drawing above for ordinary screens, and a 32-cell drawing of the same scene for dense ones.
const TAB_ICONS = {
  16: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAMAAAAoLQ9TAAAAJFBMVEUAAACPKh6dvMuKakK4k18cGxjSsn4eNVfz6tfYQytPeJbNvJiH2iFhAAAAAXRSTlMAQObYZgAAAFVJREFUeNptykEOwCAIRNFREcr0/vctNWrU9i8IvADYFo475B/kHe4dVFWK2e3+Ekxa7SOl1KAGaG9+jALqCZ8Pk7Jk4LVGguR6B+TMWewY22CAW3gASOMGg/AjURIAAAAASUVORK5CYII=',
  32: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAAJ1BMVEUAAACPKh7P3NmdvMuKakK4k18cGxjSsn4eNVfz6tfYQytPeJbNvJi+MIpHAAAAAXRSTlMAQObYZgAAALxJREFUeNq1kVESgyAMBZ8WCCXe/7yFBAy0gF/dcUaGtyQRAcQNwCZnNWy9MOLaWAspJZticjKlzugEInldVwqdYQI5R12FpkCOFrxz3oSjUAXySha+jaMILVeGMVWQ/ZBRQ/td8lC8Bd/yERJhnjUDcZd7d7f4g1BuRYUQ7Bu73CrUi3gSpOgv+rNWqQrM7x0Myc9ZVjY5C0OJ8+zdnInAszZcAb8KPEH3wQ9gODCptahgLmSITYfMdgJ8AO/GHXhpe1nAAAAAAElFTkSuQmCC',
};
const ICON_LINKS = Object.entries(TAB_ICONS).map(([size, png]) => '<link rel="icon" type="image/png" sizes="' + size + 'x' + size + '" href="data:image/png;base64,' + png + '">').join('');
// img-src data: is there for one thing, the page's own tab icon. No image can be loaded from any address.
export const CONTENT_SECURITY_POLICY = "default-src 'none'; form-action 'self'; style-src 'sha256-" + STYLE_HASH + "'; font-src 'self'; img-src data:";

// The band under the header is one picture of the river, 40 cells tall, drawn 1000 cells wide and centred, so it is
// cut off at the sides of any window. What it shows says what state the page is in. live, while a sign-in waits: it
// rains and the capybara bobs. steady, once something succeeded, and quiet, on a working page: the same picture, still.
// flat, when something stopped: the river is empty and the rain is over. The rain repeats every four seconds and the
// bob every two, so the waiting page's four-second reload lands on the same frame.
const FAR = '<g id="hl" transform="translate(380 13)">' + pixels(HILLS) + '</g><use href="#hl" x="-170"/><use href="#hl" transform="matrix(-1 0 0 1 1012 0)"/>' +
  '<use href="#hl" transform="matrix(-1 0 0 1 1182 0)"/><g transform="translate(566 16)">' + pixels(BOAT) + '</g>';
const RAIN = '<pattern id="rn" width="64" height="40" patternUnits="userSpaceOnUse"><path stroke="#8e9797" d="M3.5 2v3M4.5 5v3M5.5 8v2M19.5 14v3M20.5 17v3M21.5 20v2M10.5 27v3M11.5 30v3' +
  'M38.5 6v3M39.5 9v3M40.5 12v2M52.5 22v3M53.5 25v3"/><path stroke="#cfdcd9" d="M27.5 31v3M28.5 34v2M13.5 6v3M14.5 9v2M46.5 33v3M47.5 36v3M58.5 3v3M59.5 6v2M31.5 16v3M32.5 19v2"/></pattern>' +
  '<rect class="rain" x="-64" y="-200" width="1128" height="240" fill="url(#rn)"/>';
// Each kind of rider on a page is drawn once and named, so the band and the owner's list can both show it.
const named = kind => 'r' + String.fromCharCode(97 + KINDS.indexOf(kind));
const riderDefs = kinds => '<defs>' + KINDS.filter(kind => kinds.includes(kind)).map(kind => '<g id="' + named(kind) + '">' + pixels(RIDERS[kind].cells) + '</g>').join('') + '</defs>';
// The picture of a rider beside its connection in the owner's list, in a box the widest and the tallest both fit. The
// page's band must be given a rider of the same kind, so that the page draws it.
const BOX = [Math.max(...KINDS.map(kind => RIDERS[kind].cells[0].length)), Math.max(...KINDS.map(kind => RIDERS[kind].cells.length))];
export function riderIcon(kind) {
  const { cells } = RIDERS[kind];
  return '<svg class="ri" viewBox="0 0 ' + BOX.join(' ') + '" shape-rendering="crispEdges" aria-hidden="true"><use href="#' + named(kind) + '" x="' + Math.floor((BOX[0] - cells[0].length) / 2) +
    '" y="' + Math.floor((BOX[1] - cells.length) / 2) + '"/></svg>';
}
// Which rider each connection is. names: what each connection goes by, in the order they came aboard, the longest
// aboard first; two connections may go by one name. A name alone fixes the order in which it would choose among the
// kinds, so whoever goes by it is drawn the same on every page and every time it connects again. The newest SEATS have
// seats, and among those nobody is drawn twice: each takes the first of its choices that nobody longer aboard has, so
// someone coming aboard never changes who anyone else is. Those without a seat are only counted in the band, and are
// their own first choice in the owner's list. A choice order starts at one kind and steps round the ten by a stride
// that shares no factor with ten, so it names every kind once.
const SEATS = KINDS.length, STRIDES = [1, 3, 7, 9];
export function cast(names) {
  const taken = new Set();
  return names.map((name, place) => {
    let hash = 2166136261;
    for (const unit of String(name)) hash = Math.imul(hash ^ unit.codePointAt(0), 16777619) >>> 0;
    const choices = KINDS.map((_, turn) => KINDS[(hash % SEATS + turn * STRIDES[(hash >>> 8) % 4]) % SEATS]);
    if (place < names.length - SEATS) return choices[0];
    const kind = choices.find(choice => !taken.has(choice));
    taken.add(kind);
    return kind;
  });
}
// riders: [{ kind, title, fresh }], the one aboard longest first; kind is what cast gave it. title is plain text,
// escaped here. The newest SEATS ride and the rest are counted beside the capybara. One or two stand in the middle of
// its back. From three on, the first three stand along the back, the longest aboard in front, and the fourth stands
// on its brow: SPOTS, each wherever its seat falls. After that nobody moves when one more comes aboard. The rest
// climb: each stands on the head of the top rider of a column, in the order CLIMB gives, the middle of the back first.
// So ten ride three, three, two and two high, and no column is ever taller than three.
// A fresh rider drops in from above the band in whole cells, and the capybara dips a cell as it lands. sky: how many
// cells the pile rises above the band's top.
const SPOTS = [28, 40, 52, 10], CLIMB = [1, 0, 2, 3];
function aboard(riders) {
  const seated = riders.slice(-SEATS), spots = [[40], [34, 46]][seated.length - 1] ?? SPOTS, heads = [];
  let sky = 0;
  const drawn = seated.map((rider, place) => {
    const { seat, head } = RIDERS[rider.kind], column = place < SPOTS.length ? place : CLIMB[place % SPOTS.length];
    const [x, y] = (place < SPOTS.length ? [spots[place], CAPYBARA.findIndex(row => row[spots[place]] !== '.')] : heads[column]).map((at, axis) => at - seat[axis]);
    heads[column] = [x + head[0], y + head[1]];
    sky = Math.max(sky, -BACK - y);
    return '<use href="#' + named(rider.kind) + '" x="' + x + '" y="' + y + '"' + (rider.fresh ? ' class="new"' : '') + '><title>' + escapeHtml(rider.title) + '</title></use>';
  }).join('');
  return { sky, drawn: drawn + (riders.length > SEATS ? '<text x="66" y="9">+' + (riders.length - SEATS) + '</text>' : '') };
}
// The band is 40 cells tall, and the capybara's picture starts BACK cells down it. A pile that would leave the top
// grows the band upward in steps of 8 cells. The stylesheet has a height for each step up to 24, which no pile passes:
// a column is three riders at most, and nobody is in it twice.
const BACK = 9, STATES = ['live', 'steady', 'quiet'];
export function reportMark() {
  return '<svg viewBox="0 0 62 23" shape-rendering="crispEdges" aria-hidden="true">' +
    pixels(CAPYBARA) + '<g transform="translate(0 18)">' + pixels(FOAM) + '</g></svg>';
}
function trace(state, riders = null) {
  const kind = STATES.includes(state) ? state : 'flat', { sky, drawn } = aboard(kind === 'flat' ? [] : riders ?? []), up = Math.min(24, Math.ceil(sky / 8) * 8);
  return '<div class="trace" data-s=' + kind + (up ? ' data-up=' + up : '') + '><svg class="sc" viewBox="0 ' + -up + ' 1000 ' + (40 + up) + '" shape-rendering="crispEdges" aria-hidden="true">' +
    (riders ? riderDefs(riders.map(rider => rider.kind)) : '') + FAR +
    (kind === 'flat' ? '' : RAIN + '<g transform="translate(469 ' + BACK + ')"><g class="fer' + (riders?.some(rider => rider.fresh) ? ' hit' : '') + '">' + pixels(CAPYBARA) + drawn +
      '</g><g transform="translate(0 18)">' + pixels(FOAM) + '</g></g>') + '</svg></div>';
}

// Icons drawn for these pages, one stroke weight.
export const ICONS = {
  check: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="8.25" stroke="currentColor" stroke-width="1.5"/><path d="M6.5 10.2l2.3 2.3 4.7-4.9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 2.8l7.6 13.4H2.4L10 2.8z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8v3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="10" cy="14" r=".95" fill="currentColor"/></svg>',
  arrow: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 10h11.5M11 5.5l4.5 4.5-4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true" width="15" height="15"><rect x="4" y="8.5" width="12" height="8.5" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8.5V6.3a3 3 0 016 0v2.2" stroke="currentColor" stroke-width="1.5"/></svg>',
};
// A boxed line that says whether something checked out (ok) or needs care (warn). title and text are escaped HTML.
export const verdict = (kind, title, text) => '<div class="verify ' + (kind === 'ok' ? 'v-ok' : 'v-warn') + '">' + (kind === 'ok' ? ICONS.check : ICONS.warn) +
  '<div><strong>' + title + '</strong>' + (text ? '<span>' + text + '</span>' : '') + '</div></div>';

// title: plain text, escaped here. body: escaped HTML. state: the band's state. owner: the page is the owner's,
// behind Cloudflare Access; ownerLinks adds the owner's navigation to the header ('recovery' also adds Recovery).
// section marks the current owner page in that navigation. refresh: a same-site address to load after refreshSeconds.
// wide: a working page with forms side by side. riders: the band carries these riders (see aboard).
const OWNER_NAV = [['connections', '/approve', 'Connections'], ['logs', '/owner/logs', 'Logs'], ['recovery', '/owner-recovery', 'Recovery']];
export function layout({ title, body, state = 'quiet', owner = false, ownerLinks = false, section = '', status = 200, refresh = null, refreshSeconds = 4, wide = false, host = '', riders = null }) {
  const links = owner && ownerLinks ? OWNER_NAV.filter(([key]) => key !== 'recovery' || ownerLinks === 'recovery') : [];
  const nav = links.length ? '<nav class="nav" aria-label="Owner pages">' + links.map(([key, href, name]) =>
    '<a href="' + href + '"' + (section === key ? ' aria-current="page"' : '') + '>' + name + '</a>').join('') + '</nav>' : '';
  const top = '<header class=top><span class=mark>' + MARK + PRODUCT_NAME + '</span>' + nav +
    (owner ? '<span class="ctx"><span>Owner</span><span class="ctx-more"> · Cloudflare Access</span></span>' : '<span class="ctx">' + escapeHtml(host) + '</span>') + '</header>';
  const foot = '<footer class="foot"><span>' + BYLINE + '</span></footer>';
  return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="color-scheme" content="light">' + ICON_LINKS +
    (refresh ? '<meta http-equiv="refresh" content="' + Math.max(0, Math.floor(Number(refreshSeconds)) || 0) + ';url=' + escapeHtml(refresh) + '">' : '') + '<title>' + escapeHtml(title) + '</title><style>' + STYLE + '</style></head>' +
    '<body>' + top + trace(state, riders) + '<main' + (wide ? ' class="wide"' : '') + '>' + body + '</main>' + foot + '</body></html>',
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } });
}
