// 道路管線工具：標樁號、縱斷面圖、節點編號、管線匯整表、測量點連線、測量成果表。用到才載入。
import { S, msg, esc, toScreen, theme, UNIT_M, LENK, fmtN, updateSelectionUI, drawToTWD97, zoomTo, app } from './app.js';
let K; const store = app.store;
export const perM = () => 1 / LENK();                       // 每公尺幾個圖面單位
const nice = (m) => { const neg = m < 0; m = Math.abs(m); let k = Math.floor((m + 5e-4) / 1000), r = m - k * 1000; if (r < 5e-4) r = 0; const i = Math.abs(r - Math.round(r)) < 5e-4; return `${neg ? '-' : ''}${k}K+${i ? String(Math.round(r)).padStart(3, '0') : r.toFixed(2).padStart(6, '0')}`; };
const paint = async (label) => (await K.loadEdit()).painter(K, label);
const V = (d, id) => d.el.querySelector(id);
const readable = (a) => { const r = S.view.r || 0, t = Math.cos(a - r); return t < -1e-6 ? a + Math.PI : a; };

// 表單：回傳欄位值；記住上次的設定
export const setKit = (k) => { K = k; };
export function form(title, key, html, foot, opts = {}) {
  return new Promise((res) => {
    let out = null; const d = K.dialog(title, `<div class="pform">${html}</div>`, foot || '<button class="btn" data-ok>確定</button><button class="btn" data-no>取消</button>', { width: opts.width || 440, onClose: () => res(out) });
    const last = store.get('pf:' + key, {}); const F = [...d.el.querySelectorAll('[name]')];
    for (const f of F) if (last[f.name] !== undefined && !f.dataset.nosave) { if (f.type === 'checkbox') f.checked = last[f.name]; else f.value = last[f.name]; }
    const read = () => Object.fromEntries(F.map(f => [f.name, f.type === 'checkbox' ? f.checked : f.value]));
    V(d, '[data-no]').onclick = d.close;
    V(d, '[data-ok]').onclick = () => { const v = read(); const er = opts.check && opts.check(v); if (er) { const e = V(d, '.perr'); if (e) e.textContent = er; else msg(er, 'err'); return; } out = v; const sv = {}; for (const f of F) if (!f.dataset.nosave) sv[f.name] = v[f.name]; store.set('pf:' + key, sv); d.close(); };
    opts.setup && opts.setup(d, read); d.place();
  });
}
export const num = (n, l, v, u = '', w = 80) => `<label class="pf">${l}<span><input type="text" name="${n}" value="${v}" inputmode="decimal" style="width:${w}px">${u}</span></label>`;
export const pos = (...n) => (v) => { for (const [k, l] of n) if (!(+v[k] > 0)) return `「${l}」請輸入大於 0 的數字`; return null; };

// ================================================================ 標樁號
async function centerline() {
  let L = S.D.sta; if (L && L.e >= 0) { const r = await K.getPoint(`使用目前中心線（起點 ${K.fmtSta(L.s0)}${L.rev ? '，反向' : ''}）？[重選(N)] <使用>:`, { keywords: ['N'], noSnap: true }); if (r && r.kw === 'N') L = null; } else L = null;
  if (!L) { L = await K.pickCenterline(); if (!L) return null; S.D.sta = L; }
  S.sel.clear(); updateSelectionUI(); return L;
}
const at = (L, sta) => { let d = (sta - L.s0) / LENK(); if (L.rev) d = L.total - d; return d; };
function frame(L, sta) { // 位置與前進方向
  const d = at(L, sta), e = Math.min(L.total / 2, 0.05 * perM()), p = K.pointAtS(L, d), a = K.pointAtS(L, d - e), b = K.pointAtS(L, d + e); let t = Math.atan2(b[1] - a[1], b[0] - a[0]); if (L.rev) t += Math.PI; return { p, t };
}
export async function stamark(k) {
  K = k; const L = await centerline(); if (!L) return; const len = L.total * LENK();
  const v = await form('自動標樁號', 'stamark', `<p class="small muted">${K.fmtSta(L.s0)} ～ ${K.fmtSta(L.s0 + len)}，全長 ${fmtN(len, 2)} m</p>` + num('step', '間距', 20, ' m') + num('h', '字高', 2, ' m') + num('tick', '刻度線長', 3, ' m') +
    '<label class="pf">標在<span><select name="side"><option value="L">左側</option><option value="R">右側</option></select></span></label><label class="pc"><input type="checkbox" name="ends" checked>起點、終點也標</label><label class="pc"><input type="checkbox" name="flip" data-nosave="1">樁號方向相反（從線的另一端起算）</label><p class="perr"></p>', null,
    { check: (v) => pos(['step', '間距'], ['h', '字高'], ['tick', '刻度線長'])(v) || (len / v.step > 5000 ? '間距太小，會超過 5,000 個樁號' : null) });
  if (!v) return; if (v.flip) L.rev = !L.rev;
  const s = []; const st = +v.step; for (let x = Math.ceil((L.s0 - 1e-6) / st) * st; x <= L.s0 + len + 1e-6; x += st) s.push(Math.round(x * 1e4) / 1e4);
  if (v.ends) for (const x of [L.s0, L.s0 + len]) if (!s.some(y => Math.abs(y - x) < 0.01)) s.push(x);
  const P = await paint(`標樁號 ${s.length} 處`); if (!P) return; const u = perM(), sg = v.side === 'L' ? 1 : -1, h = v.h * u, tk = v.tick * u;
  for (const x of s) {
    const { p, t } = frame(L, x), n = t + sg * Math.PI / 2, c = Math.cos(n), q = Math.sin(n), a = readable(n), same = Math.cos(a - n) > 0;
    P.line('樁號', 2, [p[0] - c * tk / 2, p[1] - q * tk / 2], [p[0] + c * tk / 2, p[1] + q * tk / 2]);
    P.text('樁號', 2, [p[0] + c * (tk / 2 + h * .5), p[1] + q * (tk / 2 + h * .5)], nice(x), h, a, same ? 0 : 2, 2);
  }
  await P.commit(); msg(`已標 ${s.length} 處樁號（圖層「樁號」）。不滿意可按復原。`, 'res');
}

// ================================================================ 縱斷面圖
const HEAD = { sta: /樁號|里程|站|STA/i, g: /地面|地盤|原地|GL|現況|路面/i, top: /管頂/, bot: /管底|渠底|底高|IL/i, note: /備註|設施|說明|人孔/ };
export function parseProfile(text) { // Excel 貼上的內容 → [{s,g,top,bot,note}]
  const rows = String(text).split(/\r?\n/).filter(l => l.trim()).map(l => (l.includes('\t') ? l.split('\t') : l.split(/[,，]|\s{1,}/)).map(c => c.trim()));
  if (!rows.length) return { rows: [], bad: 0 };
  let map = null; const h0 = rows[0]; let start = 0;
  if (K.parseSta(h0[0]) == null) { map = {}; h0.forEach((c, i) => { if (/深/.test(c)) return; for (const k in HEAD) if (map[k] === undefined && HEAD[k].test(c)) { map[k] = i; break; } }); start = 1; if (map.sta === undefined) map.sta = 0; }
  else { const n = Math.max(...rows.slice(0, 5).map(r => r.length)); map = n >= 4 ? { sta: 0, g: 1, top: 2, bot: 3, note: 4 } : { sta: 0, g: 1, bot: 2 }; }
  const out = []; let bad = 0; const f = (r, k) => { const c = map[k] === undefined ? '' : (r[map[k]] || '').replace(/,/g, ''); return c === '' || !isFinite(+c) ? null : +c; };
  for (const r of rows.slice(start)) { const s = K.parseSta(r[map.sta]); const o = { s, g: f(r, 'g'), top: f(r, 'top'), bot: f(r, 'bot'), note: map.note === undefined ? '' : r[map.note] || '' }; if (s == null || (o.g == null && o.top == null && o.bot == null)) { bad++; continue; } out.push(o); }
  out.sort((a, b) => a.s - b.s); const uq = out.filter((o, i) => !i || Math.abs(o.s - out[i - 1].s) > 1e-6); return { rows: uq, bad: bad + out.length - uq.length, map };
}
export async function profile(k) {
  K = k; const sv = S.survey && S.survey.pts.some(p => p.z != null && isFinite(p.z));
  const v = await form('縱斷面圖', 'profile', `<p class="small muted">從 Excel 複製後貼上。欄位：樁號、地面高、管頂高、管底高（有標題列會自動對應，缺的可留空）。</p>
    <textarea name="data" data-nosave="1" rows="8" placeholder="樁號&#9;地面高&#9;管頂高&#9;管底高&#10;0&#9;9.27&#9;&#9;7.27&#10;20&#9;9.20&#9;&#9;7.27"></textarea>
    <div class="pinfo small"></div>${sv ? `<div class="pf">測量點帶入地面高<span>距中心線 <input type="text" data-off value="3" style="width:50px"> m 內 <button class="btn" data-rtk>帶入</button></span></div>` : ''}
    <div class="pgrid">${num('od', '管外徑', 0.836, ' m')}${num('hs', '水平比例 1:', 500)}${num('vs', '垂直比例 1:', 100)}${num('len', '每段長度', 400, ' m')}${num('title', '圖名', '縱斷面圖', '', 130)}</div><p class="small muted">管外徑用來由管底推算管頂（或反過來）；不需要管線就把管頂、管底留空。</p><p class="perr"></p>`, null,
    { width: 560, check: (v) => { const r = parseProfile(v.data).rows; return r.length < 2 ? '至少要有兩個樁號的資料' : r.length > 3000 ? '一次最多 3,000 個樁號' : pos(['hs', '水平比例'], ['vs', '垂直比例'], ['len', '每段長度'])(v) || (r.some(o => (o.top == null) !== (o.bot == null)) && !(+v.od > 0) ? '有管底沒管頂時，請填管外徑' : null); },
      setup: (d) => {
        const ta = V(d, 'textarea'), inf = V(d, '.pinfo'); const upd = () => { const r = parseProfile(ta.value); inf.textContent = r.rows.length ? `讀到 ${r.rows.length} 個樁號：${nice(r.rows[0].s)} ～ ${nice(r.rows[r.rows.length - 1].s)}${r.bad ? `，略過 ${r.bad} 列（空白、重複或不是數字）` : ''}。欄位：${[['g', '地面高'], ['top', '管頂高'], ['bot', '管底高']].filter(([q]) => r.rows.some(o => o[q] != null)).map(x => x[1]).join('、')}` : ''; };
        ta.addEventListener('input', upd);
        const b = V(d, '[data-rtk]'); if (b) b.onclick = async () => {
          const L = S.D.sta; if (!L) { V(d, '.perr').textContent = '請先用「樁號」或「標樁號」選好中心線，再帶入測量點。'; return; } const lim = +V(d, '[data-off]').value || 3, r = [];
          for (const p of S.survey.pts) { if (p.z == null || !isFinite(p.z)) continue; const q = K.staAt(L, [p.x, p.y]); if (q.off <= lim) r.push([q.sta, p.z, p.id]); }
          if (!r.length) { V(d, '.perr').textContent = `中心線 ${lim} m 內沒有有高程的測量點。`; return; } r.sort((a, b) => a[0] - b[0]);
          ta.value = '樁號\t地面高\t管頂高\t管底高\t備註\n' + r.map(x => `${x[0].toFixed(2)}\t${x[1].toFixed(3)}\t\t\t${x[2]}`).join('\n'); upd(); };
      } });
  if (!v) return; const R = parseProfile(v.data).rows, od = +v.od || 0;
  for (const o of R) { if (o.top == null && o.bot != null) { o.top = o.bot + od; o.calc = 1; } else if (o.bot == null && o.top != null) { o.bot = o.top - od; o.calc = 1; } }
  const hs = +v.hs, vs = +v.vs, u = perM(), ve = hs / vs, mm = hs / 1000 * u, h = 2.5 * mm, hasP = R.some(o => o.bot != null), hasG = R.some(o => o.g != null);
  const rowsDef = [...(hasP ? [['坡度', null]] : []), ...(hasG ? [['地面高', o => o.g]] : []), ...(hasP ? [['管頂高', o => o.top], ['管底高', o => o.bot]] : []), ...(hasP && hasG ? [['挖深', o => o.g != null && o.bot != null ? o.g - o.bot : null]] : []), ['單距', (o, i, A) => i ? o.s - A[i - 1].s : 0], ['樁號', o => nice(o.s)]];
  const RH = 14 * mm, LW = 22 * mm; // 每列高、左側標題寬
  // 分段（前後段共用交界樁號）
  const segs = []; let i0 = 0; const LEN = +v.len; for (let i = 1; i < R.length; i++) if (R[i].s - R[i0].s >= LEN - 1e-6 || i === R.length - 1) { segs.push(R.slice(i0, i + 1)); i0 = i; }
  const info = segs.map(A => { const e = A.flatMap(o => [o.g, o.top, o.bot]).filter(x => x != null), lo = Math.floor(Math.min(...e)) - 1, hi = Math.ceil(Math.max(...e)) + 1; return { A, lo, hi, H: (hi - lo) * ve * u + rowsDef.length * RH + 30 * mm }; });
  const W0 = Math.max(...segs.map(A => (A[A.length - 1].s - A[0].s) * u)) + LW, HT = info.reduce((a, x) => a + x.H, 0);
  S.rubber = (c, p) => { K.rubberPoly(c, [p, [p[0] + W0, p[1]], [p[0] + W0, p[1] - HT], [p[0], p[1] - HT]], true); };
  const o0 = await K.getPoint(`指定縱斷面圖左上角（約 ${fmtN(W0 / u, 0)} × ${fmtN(HT / u, 0)} m，請點在圖面空白處）:`); S.rubber = null; if (!o0 || o0.kw) return;
  const P = await paint(`縱斷面圖（${R.length} 個樁號）`); if (!P) return;
  const FR = '縱斷面-框線', TX = '縱斷面-文字', GL = '縱斷面-地面線', PL = '縱斷面-管線'; let y = o0[1], thin = 0; const up = Math.PI / 2;
  for (const { A, lo, hi, H } of info) {
    const x0 = o0[0] + LW, s0 = A[0].s, X = (s) => x0 + (s - s0) * u, xe = X(A[A.length - 1].s), top = y - 14 * mm, yb = top - (hi - lo) * ve * u, Y = (e) => yb + (e - lo) * ve * u, pad = Math.min(8 * mm, LW);
    P.text(TX, 7, [(x0 + xe) / 2, y - 5 * mm], `${v.title}　${nice(s0)} ～ ${nice(A[A.length - 1].s)}`, h * 1.6, 0, 1, 2); P.text(TX, 7, [(x0 + xe) / 2, y - 11 * mm], `H=1:${hs}　V=1:${vs}`, h, 0, 1, 2);
    // 高程尺與水平格線
    P.line(FR, 8, [x0, yb], [x0, top]); P.line(FR, 8, [xe, yb], [xe, top]); const es = Math.max(1, Math.ceil((hi - lo) / 25));
    for (let e = lo; e <= hi; e += es) { P.line(FR, 8, [x0 - 1.5 * mm, Y(e)], [xe, Y(e)]); P.text(TX, 7, [x0 - 2.5 * mm, Y(e)], e.toFixed(1), h, 0, 2, 2); } P.text(TX, 7, [x0 - LW + mm, Y(hi)], 'EL.(m)', h, 0, 0, 2);
    // 線形
    const runs = (f) => { const o = []; let c = []; for (const q of A) { const z = f(q); if (z == null) { if (c.length > 1) o.push(c); c = []; } else c.push([X(q.s), Y(z)]); } if (c.length > 1) o.push(c); return o; };
    for (const r of runs(q => q.g)) P.poly(GL, 3, r); for (const r of runs(q => q.top)) P.poly(PL, 4, r); for (const r of runs(q => q.bot)) P.poly(PL, 4, r);
    // 表格
    rowsDef.forEach(([nm], j) => { const y1 = yb - (j + 1) * RH; P.line(FR, 8, [x0 - LW, y1], [xe + pad, y1]); P.text(TX, 7, [x0 - LW / 2 - 4 * mm, y1 + RH / 2], nm, h, 0, 1, 2); }); const yt = yb - rowsDef.length * RH;
    P.line(FR, 8, [x0 - LW, yb], [xe + pad, yb]); for (const x of [x0 - LW, x0 - 7 * mm, xe + pad]) P.line(FR, 8, [x, yb], [x, yt]);
    let lx = -Infinity; A.forEach((q, i) => {
      const x = X(q.s), last = i === A.length - 1, show = x - lx >= h * 1.25 && (last || xe - x >= h * 1.25 || i === 0) ; const zt = Math.max(...[q.g, q.top, q.bot].filter(z => z != null)); P.line(FR, 8, [x, yb], [x, isFinite(zt) ? Y(zt) : yb]);
      if (!show) { thin++; return; } lx = x;
      rowsDef.forEach(([nm, f], j) => { if (!f) return; let z = f(q, i, A); if (z == null) return; if (typeof z === 'number') z = z.toFixed(2); P.text(TX, nm === '挖深' && +z < 0 ? 1 : 7, [x, yb - (j + .5) * RH], z, h, up, 1, 2); });
      if (q.note) P.text(TX, 7, [x + h * .7, Y(zt) + 2 * mm], q.note, h, up, 0, 0);
    });
    if (hasP) { // 坡度：相同坡度的連續段合併
      let a = 0; const sl = (i) => A[i].bot == null || A[i + 1].bot == null ? null : (A[i + 1].bot - A[i].bot) / (A[i + 1].s - A[i].s), y1 = yb, y2 = yb - RH, eq = (p, q) => p === null || q === null ? p === q : Math.abs(p - q) < 2e-4;
      for (let i = 1; i <= A.length - 1; i++) if (i === A.length - 1 || !eq(sl(i), sl(a))) {
        const t = (() => { if (sl(a) === null) return null; const m = (A[i].bot - A[a].bot) / (A[i].s - A[a].s); return Math.abs(m) < 5e-5 ? '水平' : Math.abs(m) >= .1 ? (m * 100).toFixed(1) + '%' : `${m > 0 ? '+' : '-'}1/${Math.round(1 / Math.abs(m))}`; })();
        const xa = X(A[a].s), xb = X(A[i].s); if (a) P.line(FR, 8, [xa, y1], [xa, y2]); if (t) { const wide = xb - xa > t.length * h * .9; if (wide || xb - xa > h * 1.2) P.text(TX, 7, [(xa + xb) / 2, (y1 + y2) / 2], t, h, wide ? 0 : up, 1, 2); } a = i; }
    }
    y -= H;
  }
  await P.commit(); zoomTo([o0[0], o0[1] - HT, o0[0] + W0, o0[1]]);
  const dg = R.filter(o => o.g != null && o.bot != null).map(o => [o.g - o.bot, o.g - o.top, o.s]); let t = `已畫縱斷面圖：${R.length} 個樁號，分 ${segs.length} 段。`;
  if (dg.length) { const M = dg.reduce((a, b) => b[0] > a[0] ? b : a), C = dg.reduce((a, b) => b[1] < a[1] ? b : a); t += `最大挖深 ${M[0].toFixed(2)} m（${nice(M[2])}），最小覆土 ${C[1].toFixed(2)} m（${nice(C[2])}）。`; } msg(t, 'res');
  if (thin) msg(`⚠ 有 ${thin} 個樁號太密，線有畫但表格數字省略；把水平比例改大（例如 1:200）就會全部顯示。`, 'err');
}

// ================================================================ 節點編號
const NODE = '節點編號';
function nodes() { const D = S.D, li = D.layers.findIndex(l => l.name === NODE); return li < 0 ? [] : D.ents.map((e, i) => [e, i]).filter(([e]) => e.l === li && e.t === 'TEXT').map(([, i]) => { const t = D.texts[D.entT0[i]]; return t && { n: t.s, x: (t.bb[0] + t.bb[2]) / 2, y: (t.bb[1] + t.bb[3]) / 2, px: t.x, py: t.y }; }).filter(Boolean); }
export async function pnode(k) {
  K = k; const ns = nodes().map(n => parseInt(n.n)).filter(isFinite); let no = ns.length ? Math.max(...ns) + 1 : 1; const h0 = store.get('pf:nodeh', 2), pn = (t) => +t > 0 ? +t : null;
  const r = await K.getPoint(`節點字高（公尺）<${h0}>:`, { parse: pn, noSnap: true }); const hm = r && r.val ? r.val : h0; store.set('pf:nodeh', hm); const h = hm * perM(); let c = 0;
  for (;;) {
    S.rubber = (g, p) => { const q = toScreen(p[0], p[1]); g.strokeStyle = theme().mk; g.fillStyle = theme().mk; g.beginPath(); g.arc(q[0], q[1], Math.max(6, h * S.view.s), 0, 7); g.stroke(); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(no, q[0], q[1]); };
    const p = await K.getPoint(`點選節點 ${no} 的位置（可鎖點）[改號碼(N)] <完成>:`, { keywords: ['N'] }); if (!p) break;
    if (p.kw) { const t = await K.getPoint('輸入下一個號碼:', { parse: (t) => /^\d+$/.test(t) ? +t : null, noSnap: true }); if (t && t.val !== undefined) no = t.val; continue; }
    const P = await paint(`節點 ${no}`); if (!P) return; P.circle(NODE, 1, p, h); P.text(NODE, 1, p, no, h * (no > 99 ? .7 : 1), S.view.r || 0, 1, 2); await P.commit(); no++; c++;
  }
  S.rubber = null; if (c) msg(`已標 ${c} 個節點（圖層「${NODE}」）。之後做「管線匯整表」會自動依節點分段，例如 1→2。`, 'res');
}

// ================================================================ Excel
const colN = (i) => { let s = ''; i++; while (i) { s = String.fromCharCode(65 + (i - 1) % 26) + s; i = Math.floor((i - 1) / 26); } return s; };
const xesc = (s) => esc(String(s)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
// sheets：[{name, widths, rows:[[值|{f,v}|{b:文字}]]}]；公式附上算好的值
export async function xlsx(sheets) {
  const cell = (c, r, i) => { const a = colN(i) + (r + 1); if (c == null || c === '') return ''; if (typeof c === 'object') { if (c.f) return `<c r="${a}" s="2"><f>${xesc(c.f)}</f><v>${c.v}</v></c>`; if (c.n3 !== undefined) return `<c r="${a}" s="3"><v>${c.n3}</v></c>`; if (c.int !== undefined) return `<c r="${a}"><v>${c.int}</v></c>`; return `<c r="${a}" s="1" t="inlineStr"><is><t xml:space="preserve">${xesc(c.b)}</t></is></c>`; } if (typeof c === 'number') return isFinite(c) ? `<c r="${a}" s="2"><v>${c}</v></c>` : ''; return `<c r="${a}" t="inlineStr"><is><t xml:space="preserve">${xesc(c)}</t></is></c>`; };
  const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', RL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PK = 'http://schemas.openxmlformats.org/package/2006/';
  const F = { '[Content_Types].xml': `${H}<Types xmlns="${PK}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${H}<Relationships xmlns="${PK}relationships"><Relationship Id="rId1" Type="${RL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${H}<workbook xmlns="${M}" xmlns:r="${RL}"><sheets>${sheets.map((s, i) => `<sheet name="${xesc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `${H}<Relationships xmlns="${PK}relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${RL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${RL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${H}<styleSheet xmlns="${M}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.000"/></numFmts><fonts count="2"><font><sz val="12"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="12"/><name val="Microsoft JhengHei"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` };
  sheets.forEach((s, i) => { F[`xl/worksheets/sheet${i + 1}.xml`] = `${H}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${(s.widths || s.rows[0].map(() => 12)).map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${s.rows.map((r, q) => `<row r="${q + 1}">${r.map((c, j) => cell(c, q, j)).join('')}</row>`).join('')}</sheetData></worksheet>`; });
  const z = await K.makeZip(Object.values(F).map(t => new Blob([t])), Object.keys(F)); return new Blob([z], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const base = () => S.file.name.replace(/\.(dwg|dxf)$/i, '');

// ================================================================ 管線匯整表
function pathsOf(e) { const D = S.D, o = []; if (D.entP0[e] < 0) return o; for (let i = D.entP0[e]; i < D.entP1[e]; i++) if (D.pk[i] === 0 && !(D.pf[i] & 20) && D.pn[i] > 1) o.push(i); return o; }
export async function pipetable(k) {
  K = k; const sel = await K.getSelection('選取管線（線、聚合線、弧），按 Enter 完成:'); if (!sel || !sel.length) return; const D = S.D, LK = LENK();
  const pipes = sel.filter(e => /^(LINE|ARC|LWPOLYLINE|POLYLINE|SPLINE|ELLIPSE)/.test(D.ents[e].t)).flatMap(e => pathsOf(e).map(i => ({ e, path: K.pathOfPrim(i) }))); if (!pipes.length) { msg('選取的物件裡沒有管線（線、聚合線、弧）。', 'err'); return; }
  const ns = nodes(); const v = await form('管線匯整表（匯出 Excel）', 'pipetable', `<p class="small muted">已選 ${pipes.length} 條線${ns.length ? `，圖上有 ${ns.length} 個節點，會自動依節點分段` : '。圖上還沒有節點編號，會一條線一列；想分成 1→2、2→3，請先用「節點編號」標好'}。深度、寬度先填預設值，匯出後可逐列修改，公式會重算。</p><div class="pgrid">` +
    num('dia', '管徑', '800mm') + num('od', '管外徑', 0.836, ' m') + num('dep', '管頂深', 1.2, ' m') + num('w', '管溝寬度', 2, ' m') + num('tape', '警示帶高度', 0.9, ' m') + num('tol', '節點離管線最多', 2, ' m') + '</div><p class="perr"></p>', '<button class="btn" data-ok>匯出 Excel</button><button class="btn" data-no>取消</button>',
    { check: (v) => pos(['od', '管外徑'], ['dep', '管頂深'], ['w', '管溝寬度'], ['tol', '節點離管線最多'])(v) || (!(+v.tape >= 0) ? '警示帶高度請輸入數字' : +v.tape > +v.dep + +v.od ? '警示帶高度不能超過管底深度' : null) }); if (!v) return;
  const seg = [], tol = v.tol / LK;
  for (const { e, path } of pipes) {
    const tot = path.cum[path.cum.length - 1], on = ns.map(n => { const a = K.projectPath(path, [n.px, n.py]), b = K.projectPath(path, [n.x, n.y]); const r = a.d < b.d ? a : b; return { n: n.n, d: r.d, s: r.s }; }).filter(n => n.d <= tol).sort((a, b) => a.s - b.s), ly = D.layers[D.ents[e].l].name;
    const cut = []; for (const n of on) if (!cut.length || n.s - cut[cut.length - 1].s > 1e-6 * tot) cut.push(n);
    if (!cut.length) { seg.push([D.ents[e].h ? `(${D.ents[e].h})` : '', tot * LK, ly]); continue; }
    if (cut[0].s * LK > .05) seg.push([`起點→${cut[0].n}`, cut[0].s * LK, ly]); for (let i = 1; i < cut.length; i++) seg.push([`${cut[i - 1].n}→${cut[i].n}`, (cut[i].s - cut[i - 1].s) * LK, ly]); const r = (tot - cut[cut.length - 1].s) * LK; if (r > .05) seg.push([`${cut[cut.length - 1].n}→終點`, r, ly]);
  }
  const od = +v.od, dep = +v.dep, w = +v.w, tp = +v.tape, J = dep + od - tp, rd = (x) => Math.round(x * 100) / 100, a = [], sum = { D: 0, K: 0, L: 0 };
  a.push(['日期', '節點位置', '管徑', '管線長', '另件長', '管頂深', '平面長度', '管溝寬度', '警示帶高度', '管溝深度\n(扣警示帶高)', '管溝體積', '管體積', 'CLSM數量', '圖層'].map(b => ({ b })));
  seg.forEach(([n, l, ly], i) => { const r = i + 2, L = rd(l), Kv = L * w * J, Lv = L * od * od * .785; sum.D += L; sum.K += Kv; sum.L += Lv; a.push(['', n, v.dia, L, '', dep, { f: `SUM(D${r}:E${r})`, v: L }, w, tp, { f: `F${r}+${od}-I${r}`, v: J }, { f: `G${r}*H${r}*J${r}`, v: Kv }, { f: `G${r}*${od}*${od}*0.785`, v: Lv }, { f: `K${r}-L${r}`, v: Kv - Lv }, ly]); });
  const z = seg.length + 1, S1 = (c, x) => ({ f: `SUM(${c}2:${c}${z})`, v: x }); a.push([{ b: '合計' }, '', '', S1('D', sum.D), S1('E', 0), '', S1('G', sum.D), '', '', '', S1('K', sum.K), S1('L', sum.L), S1('M', sum.K - sum.L), '']);
  // 第二、三張：全圖依圖層長度與圖塊數量
  const by = new Map(); D.ents.forEach((e, i) => { const q = by.get(e.l) || { n: 0, len: 0 }; q.n++; if (/^(LINE|ARC|CIRCLE|LWPOLYLINE|POLYLINE|SPLINE|ELLIPSE)/.test(e.t)) for (const p of pathsOf(i)) { const c = K.pathOfPrim(p).cum; q.len += c[c.length - 1] * LK; } by.set(e.l, q); });
  const b = [['圖層', '物件數', '線段總長(m)'].map(b => ({ b })), ...[...by].sort((x, y) => y[1].len - x[1].len).map(([l, q]) => [D.layers[l].name, { int: q.n }, rd(q.len)])], c = [['圖塊名稱', '數量'].map(b => ({ b })), ...(D.blockCount || []).map(([n, q]) => [n, { int: q }])];
  K.download(await xlsx([{ name: '管線匯整', rows: a, widths: [12, 18, 10, 10, 10, 10, 10, 10, 12, 14, 12, 12, 12, 16] }, { name: '圖層長度', rows: b, widths: [30, 10, 16] }, { name: '圖塊數量', rows: c, widths: [36, 10] }]), base() + '_管線匯整表.xlsx');
  S.sel.clear(); updateSelectionUI(); msg(`已匯出管線匯整表：${seg.length} 段，管線總長 ${fmtN(sum.D, 2)} m，CLSM ${fmtN(sum.K - sum.L, 2)} m³（依預設深度、寬度計算，請依實際修改）。`, 'res');
}

// ================================================================ 測量點
const needSv = () => { if (S.survey && S.survey.pts.length) return true; msg('請先用「測量點」（RTK）匯入測量點。', 'err'); return false; };
const COVER = /人孔|手孔|孔蓋|閥|栓|蓋|MH|VALVE|HYD|^H$|^V$/i;
const codeRow = (c, n, inner) => `<tr><td>${esc(c || '（無代碼）')}</td><td class="num">${n}</td><td>${inner}</td></tr>`;
const cnt = () => S.survey.codes.map(c => [c, S.survey.pts.filter(p => (p.code || '') === c).length]);
export async function rtkline(k) {
  K = k; if (!needSv()) return; const cs = cnt(); const v = await form('測量點連線成竣工圖', 'rtkline', `<p class="small muted">同一個代碼的點，依匯入順序連成線，圖層名稱就是代碼。</p><div class="tablebox" style="max-height:200px"><table class="ltab"><tr><th>代碼</th><th>點數</th><th>連線</th></tr>${cs.map(([c, n], i) => codeRow(c, n, `<input type="checkbox" name="c${i}" data-nosave="1" ${n > 1 && !COVER.test(c) ? 'checked' : ''}>`)).join('')}</table></div>` + num('gap', '相鄰兩點超過就斷開', 50, ' m') + num('h', '字高', 1, ' m') + '<label class="pc"><input type="checkbox" name="pt" checked>畫點位</label><label class="pc"><input type="checkbox" name="id" checked>標點號</label><label class="pc"><input type="checkbox" name="z" checked>標高程</label><p class="perr"></p>', null, { check: pos(['gap', '斷開距離'], ['h', '字高']) }); if (!v) return;
  const P = await paint('測量點連線'); if (!P) return; const h = v.h * perM(), gap = v.gap * perM(), r = S.view.r || 0, cc = Math.cos(r), ss = Math.sin(r), safe = (c) => (c || '測量點').replace(/[<>/\\":;?*|=,`]/g, '_'); let lines = 0, brk = 0, len = 0;
  cs.forEach(([c], ci) => { const col = [4, 2, 3, 1, 6, 5, 30, 140][ci % 8], pts = S.survey.pts.filter(p => (p.code || '') === c), ly = safe(c);
    if (v['c' + ci]) { let run = []; const end = () => { if (run.length > 1) { P.poly(ly, col, run); lines++; for (let i = 1; i < run.length; i++) len += Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]); } run = []; }; for (const p of pts) { const l = run[run.length - 1]; if (l) { const d = Math.hypot(p.x - l[0], p.y - l[1]); if (d < 1e-9) continue; if (d > gap) { end(); brk++; } } run.push([p.x, p.y]); } end(); }
    for (const p of pts) { if (v.pt) P.point(ly, col, [p.x, p.y], p.z != null && isFinite(p.z) ? p.z * perM() : 0); const T = [v.id ? p.id : null, v.z && p.z != null && isFinite(p.z) ? p.z.toFixed(2) : null].filter(x => x != null && x !== ''); T.forEach((t, i) => { const dx = h * .6, dy = h * (.4 - 1.5 * i); P.text('測量點文字', 7, [p.x + cc * dx - ss * dy, p.y + ss * dx + cc * dy], t, h, r); }); } });
  if (!P.n) { msg('沒有選要畫的內容。', 'err'); return; } await P.commit(); msg(`已連成 ${lines} 條線，總長 ${fmtN(len * LENK(), 2)} m${brk ? `；有 ${brk} 處兩點距離超過 ${v.gap} m，沒有相連` : ''}。`, 'res');
}
export async function presult(k) {
  K = k; if (!needSv()) return; const cs = cnt(); const v = await form('管線與孔蓋測量成果表', 'presult', `<p class="small muted">依台水規範分成「管線」「孔蓋」兩個 CSV，另附 Excel。座標為 TWD97。</p><div class="tablebox" style="max-height:200px"><table class="ltab"><tr><th>代碼</th><th>點數</th><th>歸類</th></tr>${cs.map(([c, n], i) => codeRow(c, n, `<select name="c${i}" data-nosave="1"><option value="P">管線</option><option value="C"${COVER.test(c) ? ' selected' : ''}>孔蓋、設施</option><option value="">不輸出</option></select>`)).join('')}</table></div>` + '<label class="pf">管線點距檢查<span><select name="lim"><option value="100">台水：直線 100 m</option><option value="12">中油：直線 12 m</option><option value="0">不檢查</option></select></span></label><p class="perr"></p>', '<button class="btn" data-ok>匯出</button><button class="btn" data-no>取消</button>'); if (!v) return;
  const kind = new Map(cs.map(([c], i) => [c, v['c' + i]])), P = [], C = [], lim = +v.lim, far = [], prev = new Map(); const u = UNIT_M[S.units], O = S.D.origin;
  for (const p of S.survey.pts) { const t = kind.get(p.code || ''); if (!t) continue; const q = drawToTWD97((p.x + O[0]) * u, (p.y + O[1]) * u); const [E, N] = Array.isArray(q) ? q : q ? [q.E, q.N] : [p.E, p.N]; const z = p.z != null && isFinite(p.z) ? p.z : null; let d = null;
    if (t === 'P') { const l = prev.get(p.code || ''); if (l) { d = Math.hypot(E - l.E, N - l.N); if (lim && d > lim) far.push([l.id, p.id, d]); } prev.set(p.code || '', { E, N, id: p.id }); } (t === 'P' ? P : C).push([p.id, p.code || '', E, N, z, d]); }
  if (S.crs === 'LOCAL') msg('⚠ 這張圖是局部座標，輸出的是匯入時的座標，不是 TWD97。', 'err');
  if (!P.length && !C.length) { msg('沒有要輸出的點。', 'err'); return; }
  const hd = (t) => ['點號', t === 'P' ? '管線代碼' : '設施代碼', '橫坐標E(m)', '縱坐標N(m)', '高程(m)', ...(t === 'P' ? ['與前點距離(m)'] : []), '埋設深度(m)', '道路邊距(m)', '備註'], f3 = (x) => x == null ? '' : x.toFixed(3), q = (s) => /[",\n]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s;
  const csv = (t, A) => new Blob(['\ufeff' + [hd(t), ...A.map(r => [q(r[0]), q(r[1]), f3(r[2]), f3(r[3]), f3(r[4]), ...(t === 'P' ? [f3(r[5])] : []), '', '', ''])].map(r => r.join(',')).join('\r\n') + '\r\n']), n3 = (x) => x == null ? '' : { n3: Math.round(x * 1000) / 1000 };
  const sh = (t, A) => ({ name: t === 'P' ? '管線' : '孔蓋設施', widths: [12, 14, 16, 16, 12, ...(t === 'P' ? [16] : []), 14, 14, 20], rows: [hd(t).map(b => ({ b })), ...A.map(r => [String(r[0]), r[1], n3(r[2]), n3(r[3]), n3(r[4]), ...(t === 'P' ? [n3(r[5])] : []), '', '', ''])] });
  const x = await xlsx([sh('P', P), sh('C', C)]); K.download(await K.makeZip([csv('P', P), csv('C', C), x], ['管線測量成果.csv', '孔蓋測量成果.csv', '測量成果表.xlsx']), base() + '_測量成果.zip');
  msg(`已匯出測量成果：管線 ${P.length} 點、孔蓋設施 ${C.length} 點。埋設深度、道路邊距欄留空，請自行填寫。`, 'res'); if (far.length) msg(`⚠ 有 ${far.length} 處管線點距超過 ${lim} m：${far.slice(0, 4).map(f => `${f[0]}→${f[1]} ${f[2].toFixed(1)} m`).join('、')}${far.length > 4 ? '…' : ''}。可能要補測。`, 'err');
}
