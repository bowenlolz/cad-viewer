// 進階修改與繪圖：偏移、修剪、延伸、圓角、倒角、陣列、分解、接合、填充、圖塊、拉伸、打斷。編輯模式用到才載入。
import { S, msg, esc, fmtN, theme, toScreen, entVisible, updateSelectionUI, typeName, LENK, lenText, areaText } from './app.js';
import { DxfDoc, readTags, get, getN, set, del, num, transformRec, stripLinks, xf } from './dxfdoc.js';
import * as G from './geom.js';
let C; // edit.js 的內部工具
export const bind = (core) => { C = core; };
const CIRC = Math.PI * 2, DEG = 180 / Math.PI, O = () => C.O(), K = () => C.K;
const pn = (t) => +t > 0 ? +t : null, pn0 = (t) => +t >= 0 && t !== '' ? +t : null;
const mem = {};
const recOf = (i) => { const e = S.D.ents[i]; return e && C.E.doc.recs.get(String(e.h).toUpperCase()); };
const locked = (i) => S.D.layers[S.D.ents[i].l]?.locked;
const clear = () => { S.sel.clear(); updateSelectionUI(); };

// ================================================================ 記錄 ↔ 曲線（座標相對 D.origin）
export function curve(r) { // → {segs, closed, t}；不支援回傳 null
  if (!r) return null; const all = C.E.doc.tagsOf(r), o = O();
  if (r.t === 'POLYLINE') {
    const P = DxfDoc.split(all), h = P[0], f = parseInt(get(h, 70) || '0'); if (f & (2 | 4 | 8 | 16 | 64) || !okZ(h)) return null; const z = getN(h, 230, 1) < 0 ? -1 : 1, dw0 = getN(h, 40), dw1 = getN(h, 41);
    return build(P.slice(1).filter(v => v[1].trim() === 'VERTEX').map(v => [getN(v, 10) * z - o[0], getN(v, 20) - o[1], getN(v, 42) * z, getN(v, 40, dw0), getN(v, 41, dw1)]), !!(f & 1), all);
  }
  const t = all; if (!okZ(t)) return null; const z = getN(t, 230, 1) < 0 ? -1 : 1;
  if (r.t === 'LINE') return { t, closed: false, segs: [{ k: 'L', a: [getN(t, 10) - o[0], getN(t, 20) - o[1]], b: [getN(t, 11) - o[0], getN(t, 21) - o[1]] }] };
  if (r.t === 'CIRCLE') return { t, closed: true, segs: [{ k: 'A', c: [getN(t, 10) * z - o[0], getN(t, 20) - o[1]], r: getN(t, 40), a0: 0, sw: CIRC }] };
  if (r.t === 'ARC') { const a = getN(t, 50) / DEG, b = getN(t, 51) / DEG, w = (((b - a) % CIRC) + CIRC) % CIRC || CIRC; return { t, closed: false, segs: [{ k: 'A', c: [getN(t, 10) * z - o[0], getN(t, 20) - o[1]], r: getN(t, 40), a0: z < 0 ? Math.PI - a : a, sw: z < 0 ? -w : w }] }; }
  if (r.t === 'LWPOLYLINE') { const V = [], cw = getN(t, 43); let v = null; for (let i = 2; i < t.length; i += 2) { const c = t[i], x = parseFloat(t[i + 1]); if (c === 10) V.push(v = [x * z - o[0], 0, 0, cw, cw]); else if (v) { if (c === 20) v[1] = x - o[1]; else if (c === 42) v[2] = x * z; else if (c === 40) v[3] = x; else if (c === 41) v[4] = x; else if (c >= 1000) break; } } return build(V, !!(parseInt(get(t, 70) || '0') & 1), t); }
  return null;
}
const okZ = (t) => Math.abs(getN(t, 210)) < 1e-6 && Math.abs(getN(t, 220)) < 1e-6;
function build(V, closed, t) {
  const segs = [], n = V.length; for (let i = 0; i < (closed ? n : n - 1); i++) { const p = V[i], q = V[(i + 1) % n]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9) continue; segs.push({ ...bseg(p, q, p[2]), w: p[3] || p[4] ? [p[3] || 0, p[4] || 0] : undefined }); }
  return segs.length ? { segs, closed, t } : null;
}
function bseg(p, q, b) { if (!b) return { k: 'L', a: [p[0], p[1]], b: [q[0], q[1]] }; const sw = 4 * Math.atan(b), d = Math.hypot(q[0] - p[0], q[1] - p[1]), r = d / 2 / Math.abs(Math.sin(sw / 2)), m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], h = (1 - b * b) / (4 * b) * 1, c = [m[0] - (q[1] - p[1]) * h, m[1] + (q[0] - p[0]) * h]; return { k: 'A', c, r, a0: Math.atan2(p[1] - c[1], p[0] - c[0]), sw }; }

// 共用屬性（圖層、顏色、線型…）那一段，換成新類型
function head(r, type) { let t = stripLinks(DxfDoc.split(C.E.doc.tagsOf(r))[0]); t = t.slice(0, C.entEnd(t)); del(t, 66); t[1] = type; set(t, 5, C.E.doc.newHandle()); return t; }
const sub = (t, n) => { if (!C.E.doc.r12) t.push(100, n); return t; };
const W = (p) => [num(p[0] + O()[0]), num(p[1] + O()[1])];
const key = (t) => get(t, 5).trim().toUpperCase();
function make(r, segs, closed, keep) { // 依來源物件的屬性建立新物件；keep＝沿用原處理碼
  const s = segs[0], one = segs.length === 1 && !closed; let t;
  const finish = (t, ty) => { if (keep) set(t, 5, r.key); return { key: key(t), t: ty, tags: t, paper: r.paper }; };
  if (one && s.k === 'L' && r.t !== 'LWPOLYLINE' && r.t !== 'POLYLINE') { t = sub(head(r, 'LINE'), 'AcDbLine'); const a = W(s.a), b = W(s.b), z = r.t === 'LINE' ? C.E.doc.tagsOf(r) : null; t.push(10, a[0], 20, a[1], 30, z ? get(z, 30) || '0.0' : '0.0', 11, b[0], 21, b[1], 31, z ? get(z, 31) || '0.0' : '0.0'); return finish(t, 'LINE'); }
  if (segs.length === 1 && s.k === 'A' && r.t !== 'LWPOLYLINE' && r.t !== 'POLYLINE') {
    const full = Math.abs(s.sw) >= CIRC - 1e-9, c = W(s.c), ty = full ? 'CIRCLE' : 'ARC'; t = sub(head(r, ty), 'AcDbCircle'); t.push(10, c[0], 20, c[1], 30, '0.0', 40, num(s.r));
    if (!full) { sub(t, 'AcDbArc'); const [a, b] = s.sw > 0 ? [s.a0, s.a0 + s.sw] : [s.a0 + s.sw, s.a0], f = (x) => num(((x * DEG) % 360 + 360) % 360); t.push(50, f(a), 51, f(b)); } return finish(t, ty);
  }
  const vs = verts(segs, closed); if (C.E.doc.r12 || r.t === 'POLYLINE') {
    t = sub(head(r, 'POLYLINE'), 'AcDb2dPolyline'); t.push(66, '1', 10, '0.0', 20, '0.0', 30, '0.0', 70, closed ? '1' : '0'); const h = get(t, 5), L = get(t, 8), own = get(t, 330); if (keep) set(t, 5, r.key);
    for (const v of vs) { const w = W(v), q = [0, 'VERTEX', 5, C.E.doc.newHandle()]; if (own !== undefined) q.push(330, keep ? r.key : h); sub(q, 'AcDbEntity'); q.push(8, L); sub(q, 'AcDbVertex'); sub(q, 'AcDb2dVertex'); q.push(10, w[0], 20, w[1], 30, '0.0'); if (v[3] || v[4]) q.push(40, num(v[3]), 41, num(v[4])); if (v[2]) q.push(42, num(v[2])); t.push(...q); }
    const e = [0, 'SEQEND', 5, C.E.doc.newHandle()]; if (own !== undefined) e.push(330, keep ? r.key : h); sub(e, 'AcDbEntity'); e.push(8, L); t.push(...e); return { key: keep ? r.key : h.toUpperCase(), t: 'POLYLINE', tags: t, paper: r.paper };
  }
  t = sub(head(r, 'LWPOLYLINE'), 'AcDbPolyline'); const src = r.t === 'LWPOLYLINE' ? C.E.doc.tagsOf(r) : [], el = get(src, 38), gen = parseInt(get(src, 70) || '0') & 128, wid = vs.some(v => v[3] || v[4]); t.push(90, String(vs.length), 70, String((closed ? 1 : 0) | gen)); if (!wid) t.push(43, '0.0'); if (el !== undefined) t.push(38, el);
  for (const v of vs) { const w = W(v); t.push(10, w[0], 20, w[1]); if (wid) t.push(40, num(v[3] || 0), 41, num(v[4] || 0)); if (v[2]) t.push(42, num(v[2])); } return finish(t, 'LWPOLYLINE');
}
function verts(segs, closed) { const o = []; for (const s of segs) { if (s.k === 'A' && Math.abs(s.sw) > Math.PI * 1.9) { for (const h of [G.sub(s, 0, .5), G.sub(s, .5, 1)]) o.push(...verts([h], true)); continue; } const p = G.ptAt(s, 0); o.push([p[0], p[1], s.k === 'A' ? Math.tan(s.sw / 4) : 0, s.w?.[0], s.w?.[1]]); } if (!closed) { const e = G.ptAt(segs[segs.length - 1], 1); o.push([e[0], e[1], 0]); } return o; }

// 附近所有可當邊界的線（圖塊、雲形線用螢幕折線近似）
function cutters(bb, skip, cap = 60000) {
  const D = S.D, out = []; let n = 0;
  for (let e = 0; e < D.ents.length && n < cap; e++) {
    const q = 4 * e, B = D.entBB; if (B[q] > bb[2] || B[q + 2] < bb[0] || B[q + 1] > bb[3] || B[q + 3] < bb[1] || !entVisible(e)) { if (!/^(XLINE|RAY)$/.test(D.ents[e].t)) continue; if (!entVisible(e)) continue; }
    const t = D.ents[e].t; if (/^(HATCH|TEXT|MTEXT|DIMENSION|LEADER|MULTILEADER|ATTDEF|POINT)/.test(t)) continue; const r = recOf(e); if (r && r.key === skip) continue;
    const c = curve(r); if (c) { for (const s of c.segs) { out.push(s); n++; } continue; } if (D.entP0[e] < 0) continue;
    for (let i = D.entP0[e]; i < D.entP1[e]; i++) { if (D.pk[i] !== 0) continue; const s = D.ps[i], m = D.pn[i], P = D.pts, cl = D.pf[i] & 1; for (let j = 0; j < (cl ? m : m - 1); j++) { const a = 2 * (s + j), b = 2 * (s + (j + 1) % m); out.push({ k: 'L', a: [P[a], P[a + 1]], b: [P[b], P[b + 1]] }); n++; } }
  }
  return out;
}
const view = (pad = 0) => { const c = [[0, 0], [S.W, 0], [S.W, S.H], [0, S.H]].map(p => scr(p)); const x = c.map(p => p[0]), y = c.map(p => p[1]); return [Math.min(...x) - pad, Math.min(...y) - pad, Math.max(...x) + pad, Math.max(...y) + pad]; };
function scr([sx, sy]) { const v = S.view, r = v.r || 0, dx = (sx - S.W / 2) / v.s, dy = -(sy - S.H / 2) / v.s, c = Math.cos(r), n = Math.sin(r); return [v.cx + c * dx - n * dy, v.cy + n * dx + c * dy]; }
const boxOf = (segs) => { const P = G.tess(segs, .3); return [Math.min(...P.map(p => p[0])), Math.min(...P.map(p => p[1])), Math.max(...P.map(p => p[0])), Math.max(...P.map(p => p[1]))]; };
const TOL = () => 1e-6 / LENK();
function drawSegs(c, segs, col, w = 1.6) { const P = G.tess(segs).map(p => toScreen(p[0], p[1])); c.strokeStyle = col || theme().sel; c.lineWidth = w; c.beginPath(); P.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.stroke(); }

// 點選一個物件（可帶關鍵字）→ {i, r, p, cv} | {kw} | null
async function pick(prompt, keywords = [], need = true) {
  for (;;) {
    clear(); const r = await K().ask('select', prompt, { single: true, immediate: true, enterNull: true, keywords }); if (!r || (Array.isArray(r) && !r.length)) return null; if (r.kw) return r;
    const i = r[0], rec = recOf(i), p = S.lastClick, cv = curve(rec); clear(); if (locked(i)) { msg('這個物件在鎖定的圖層上。', 'err'); continue; }
    if (need && !cv) { msg(`${typeName(S.D.ents[i].t)}不支援這個操作，請選線、弧、圓或聚合線。`, 'err'); continue; } return { i, r: rec, p, cv };
  }
}
async function put(label, add, rm = []) { const tx = new C.Tx(label); for (const r of rm) if (!add.some(a => a.key === r.key)) tx.del(r.key); for (const a of add) tx.put({ ...a, asIs: 1 }); if (rm.length) { const g = C.E.gone ||= new Set(); for (const r of rm) g.add(r.key); } await C.commit(tx); }
const undo = () => C.step('undo', 'redo', 'a', '復原');

// ================================================================ 偏移
export async function offset(core) {
  C = core; const d0 = mem.off; const v = await K().getPoint(`偏移距離（圖面單位，或點兩點）${d0 ? ` <${+d0.toFixed(4)}>` : ''}:`, { parse: pn }); let d;
  if (!v) d = d0; else if (v.val) d = v.val; else { S.rubber = (c, p) => K().rubberLine(c, v, p, lenText(G.hyp(v, p))); const q = await K().getPoint('第二點:', { base: v }); S.rubber = null; if (!q || q.kw) return; d = G.hyp(v, q); }
  if (!(d > 0)) return; mem.off = d; let n = 0;
  for (;;) {
    const o = await pick(`選取要偏移的物件（距離 ${+d.toFixed(4)}）${n ? ' [復原(U)]' : ''} <結束>:`, n ? ['U'] : []); if (!o) break; if (o.kw) { await undo(); n--; continue; }
    const calc = (p) => { const l = G.locate(o.cv.segs, p); let s = l.i; const sd = side(o.cv, p, l); return G.offset(o.cv.segs, sd * d, o.cv.closed); void s; };
    S.rubber = (c, p) => { drawSegs(c, o.cv.segs, theme().sel, 2.4); const R = calc(p); if (R) drawSegs(c, R); }; const p = await K().getPoint('點要偏移到哪一側:', { noSnap: true, free: true }); S.rubber = null; if (!p || p.kw) break;
    const R = calc(p); if (!R) { msg('距離太大，這一側無法偏移（圖形會消失）。', 'err'); continue; } const bad = R.filter(s => G.locate(o.cv.segs, G.ptAt(s, .5)).d < d * (1 - 1e-6)).length;
    await put('偏移', [make(o.r, R, o.cv.closed)]); n++; if (bad) msg('⚠ 轉折太密，偏移結果有自相交，請檢查並修剪。', 'err');
  }
  if (n) C.done(`已偏移 ${n} 個物件，距離 ${lenText(d)}。`);
}
function side(cv, p, l) { // 點在路徑左側 1、右側 -1；靠近頂點時看相鄰兩段
  const s = cv.segs[l.i], n = cv.segs.length, e = l.t < 1e-9 ? (l.i ? l.i - 1 : cv.closed ? n - 1 : -1) : l.t > 1 - 1e-9 ? (l.i < n - 1 ? l.i + 1 : cv.closed ? 0 : -1) : -1; const a = G.sideOf(s, p); if (e < 0 || e === l.i) return a; const b = G.sideOf(cv.segs[e], p); if (a === b) return a;
  const [x, y] = l.t < .5 ? [cv.segs[e], s] : [s, cv.segs[e]], u = tan(x, 1), v = tan(y, 0); return u[0] * v[1] - u[1] * v[0] > 0 ? -1 : 1; // 凸角外側
}
const tan = (s, end) => { if (s.k === 'L') { const l = G.segLen(s); return [(s.b[0] - s.a[0]) / l, (s.b[1] - s.a[1]) / l]; } const a = s.a0 + (end ? s.sw : 0), g = s.sw < 0 ? -1 : 1; return [-Math.sin(a) * g, Math.cos(a) * g]; };

// ================================================================ 修剪、延伸、打斷
function trimAt(o) { // → {left:[segs…], gone} | null
  const { segs, closed } = o.cv, n = segs.length, u = G.locate(segs, o.p).u, c = G.cuts(segs, cutters(boxOf(segs), o.r.key), closed, TOL()); const T = 1e-9;
  if (closed) { if (c.length < 2) return null; let i = c.findIndex(x => x > u + T); const hi = i < 0 ? c[0] : c[i], lo = i <= 0 ? c[c.length - 1] : c[i - 1]; return { left: [G.slice(segs, hi, lo)], gone: G.slice(segs, lo, hi) }; }
  const C1 = c.filter(x => x > 1e-7 && x < n - 1e-7), hi = C1.find(x => x > u + T), lo = [...C1].reverse().find(x => x <= u + T); if (hi === undefined && lo === undefined) return null;
  const left = []; if (lo !== undefined) left.push(G.slice(segs, 0, lo)); if (hi !== undefined) left.push(G.slice(segs, hi, n)); return { left: left.filter(x => x.length), gone: G.slice(segs, lo ?? 0, hi ?? n) };
}
const pieces = (r, L) => L.map((s, i) => make(r, s, false, i === 0));
export async function trim(core) {
  C = core; let n = 0; msg('直接點要剪掉的那一段，會剪到最近的交點（畫面上所有線都是邊界）。');
  for (;;) {
    const o = await pick(`修剪：點要剪掉的部分${n ? ' [復原(U)]' : ''} <結束>:`, n ? ['U'] : []); if (!o) break; if (o.kw) { await undo(); n--; continue; }
    const t = trimAt(o); if (!t) { msg('這條線沒有和其他線相交，無法修剪；要整個刪掉請用刪除（E）。', 'err'); continue; } await put('修剪', pieces(o.r, t.left), [o.r]); n++;
  }
  if (n) C.done(`已修剪 ${n} 處。`);
}
export async function extend(core) {
  C = core; let n = 0;
  for (;;) {
    const o = await pick(`延伸：點靠近要延伸的那一端${n ? ' [復原(U)]' : ''} <結束>:`, n ? ['U'] : []); if (!o) break; if (o.kw) { await undo(); n--; continue; }
    if (o.cv.closed) { msg('封閉的圖形不能延伸。', 'err'); continue; } let segs = o.cv.segs; const L = segs.reduce((a, s) => a + G.segLen(s), 0), l = G.locate(segs, o.p); let at = 0; for (let i = 0; i < l.i; i++) at += G.segLen(segs[i]); at += G.segLen(segs[l.i]) * l.t; const flip = at < L / 2; if (flip) segs = segs.slice().reverse().map(G.rev);
    const e = segs[segs.length - 1], len = G.segLen(e), full = e.k === 'A' ? CIRC / Math.abs(e.sw) : Infinity; let best = Infinity;
    for (const c of cutters(view(), o.r.key)) for (const p of G.meet(e, c)) { const tc = G.param(c, p), tl = TOL() / (G.segLen(c) || 1); if (tc < -tl || tc > 1 + tl) continue; let t = G.param(e, p); if (e.k === 'A') while (t < 1) t += full; if (t * len > len + 10 * TOL() && t < best && t < full - 1e-9) best = t; }
    if (!isFinite(best)) { msg('這個方向在畫面內找不到可以延伸到的邊界。', 'err'); continue; } let R = [...segs.slice(0, -1), G.sub(e, 0, best)]; if (flip) R = R.reverse().map(G.rev); await put('延伸', [make(o.r, R, false, true)]); n++;
  }
  if (n) C.done(`已延伸 ${n} 處。`);
}
export async function brk(core) {
  C = core; const o = await pick('打斷：選取物件:'); if (!o) return; const { segs, closed } = o.cv, n = segs.length;
  const a = await K().getPoint('第一個打斷點:'); if (!a || a.kw) return; const b = await K().getPoint(`第二個打斷點${closed ? '' : '（Enter＝只在第一點斷開）'}:`, { base: a, free: true }); if (b && b.kw || (closed && !b)) return;
  const u = G.locate(segs, a).u, v = b ? G.locate(segs, b).u : u; let L; if (closed) { if (Math.abs(u - v) < 1e-9) return; L = [G.slice(segs, v, u)]; } else { const [x, y] = u < v ? [u, v] : [v, u]; L = [x > 1e-9 ? G.slice(segs, 0, x) : [], y < n - 1e-9 ? G.slice(segs, y, n) : []].filter(s => s.length); }
  if (!L.length) { msg('打斷後沒有剩下線段。', 'err'); return; } await put('打斷', pieces(o.r, L), [o.r]); C.done('已打斷。');
}

// ================================================================ 圓角、倒角
const corner = (kind) => async (core) => {
  C = core; const nm = kind === 'f' ? '圓角' : '倒角'; let r = kind === 'f' ? mem.r ?? 0 : mem.d ?? 1, n = 0;
  for (;;) {
    const a = await pick(`${nm}（${kind === 'f' ? '半徑' : '距離'} ${+r.toFixed(4)}）：選第一條線 [${kind === 'f' ? '半徑(R)' : '距離(D)'}/整條聚合線(P)${n ? '/復原(U)' : ''}] <結束>:`, [kind === 'f' ? 'R' : 'D', 'P', ...(n ? ['U'] : [])]); if (!a) break;
    if (a.kw === 'U') { await undo(); n--; continue; } if (a.kw === 'R' || a.kw === 'D') { const v = await K().getPoint(`輸入${kind === 'f' ? '半徑（0＝接成尖角）' : '倒角距離'}:`, { parse: kind === 'f' ? pn0 : pn, noSnap: true }); if (v && v.val !== undefined) { r = v.val; if (kind === 'f') mem.r = r; else mem.d = r; } continue; }
    if (a.kw === 'P') { const o = await pick('選聚合線:'); if (!o) continue; const R = allCorners(o.cv, r, kind); if (!R.n) { msg('沒有可以處理的轉角（半徑太大或只有一段）。', 'err'); continue; } await put(nm, [make(o.r, R.segs, o.cv.closed, true)]); n++; msg(`已處理 ${R.n} 個轉角${R.skip ? `，${R.skip} 個因長度不足略過` : ''}。`, 'res'); continue; }
    const b = await pick('選第二條線:'); if (!b || b.kw) continue; const la = G.locate(a.cv.segs, a.p), lb = G.locate(b.cv.segs, b.p);
    if (a.r.key === b.r.key) { const m = a.cv.segs.length; let [i, j] = [la.i, lb.i]; if ((j + 1) % m === i && !((i + 1) % m === j)) [i, j] = [j, i]; if ((i + 1) % m !== j || (!a.cv.closed && j < i)) { msg('同一條聚合線要選相鄰的兩段。', 'err'); continue; } const f = join2(a.cv.segs[i], a.cv.segs[j], r, kind); if (!f) { msg(`${kind === 'f' ? '半徑' : '距離'}太大，或這兩段不是直線。`, 'err'); continue; } const s = a.cv.segs.slice(); s[i] = [f[0], ...f.slice(1, -1)]; s[j] = f[f.length - 1]; await put(nm, [make(a.r, s.flat(), a.cv.closed, true)]); n++; continue; }
    if (a.r.t !== 'LINE' || b.r.t !== 'LINE') { msg(`${nm}可用在兩條線（LINE），或同一條聚合線的相鄰兩段。聚合線請先分解（X）。`, 'err'); continue; }
    const A = a.cv.segs[0], B = b.cv.segs[0], P = G.meet(A, B)[0]; if (!P) { msg('兩條線平行，沒有交點。', 'err'); continue; } // 留下點選的那一側
    const keep = (s, p) => { const t = G.param(s, P), u = G.param(s, p); return u < t ? { k: 'L', a: s.a, b: P, end: 1 } : { k: 'L', a: s.b, b: P, end: 0 }; }; const x = keep(A, a.p), y = keep(B, b.p), f = join2(x, G.rev(y), r, kind); if (!f) { msg(`${kind === 'f' ? '半徑' : '距離'}太大。`, 'err'); continue; }
    const back = (s, e) => e ? s : G.rev(s), add = [make(a.r, [back(f[0], x.end)], false, true), make(b.r, [back(G.rev(f[f.length - 1]), y.end)], false, true)]; if (f.length === 3) add.push(make(a.r, [f[1]], false)); await put(nm, add); n++;
  }
  if (n) C.done(`${nm}完成。`);
};
export const fillet = corner('f'), chamfer = corner('c');
function join2(s1, s2, r, kind) { // 兩段頭尾相接的直線 → [新段1, (弧／斜線), 新段2]
  if (s1.k !== 'L' || s2.k !== 'L') return null; const P = G.meet(s1, s2)[0]; if (!P) return null; const u = tan(s1), v = tan(s2), l1 = G.hyp(s1.a, P), l2 = G.hyp(P, s2.b), cr = u[0] * v[1] - u[1] * v[0], th = Math.atan2(cr, u[0] * v[0] + u[1] * v[1]); const d = kind === 'f' ? r * Math.tan(Math.abs(th) / 2) : r; if (d > l1 - 1e-9 * l1 || d > l2 - 1e-9 * l2) return null;
  const p1 = [P[0] - u[0] * d, P[1] - u[1] * d], p2 = [P[0] + v[0] * d, P[1] + v[1] * d], a = { ...s1, b: p1 }, b = { ...s2, a: p2 }; if (d < 1e-12) return [a, b]; if (kind !== 'f') return [a, { k: 'L', a: p1, b: p2 }, b]; const g = Math.sign(th), c = [p1[0] - u[1] * r * g, p1[1] + u[0] * r * g]; return [a, { k: 'A', c, r, a0: Math.atan2(p1[1] - c[1], p1[0] - c[0]), sw: th }, b];
}
function allCorners(cv, r, kind) { let segs = cv.segs.slice(), n = 0, skip = 0; const m = segs.length, cor = Array(m).fill(null); for (let i = 0; i < (cv.closed ? m : m - 1); i++) { const j = (i + 1) % m; if (segs[i].k !== 'L' || segs[j].k !== 'L') continue; if (!G.meet(segs[i], segs[j])[0]) continue; const f = join2(segs[i], segs[j], r, kind); if (!f || f.length < 3) { skip++; continue; } segs[i] = f[0]; segs[j] = f[2]; cor[i] = f[1]; n++; } return { segs: segs.flatMap((s, i) => cor[i] ? [s, cor[i]] : [s]), n, skip }; }

// ================================================================ 陣列
export async function array(core) {
  C = core; const recs = await C.pickRecs('選取要做陣列的物件:', { bx: 0, by: 0, dx: 1, dy: 1, k: 1, a: 0, m: 1, copy: true }); if (!recs) return; const F = await import('./pipe.js'); F.setKit(K()); const u = 1 / LENK();
  const v = await F.form('陣列', 'array', `<label class="pf">方式<span><select name="mode"><option value="R">矩形（列、行）</option><option value="P">環形（繞中心）</option><option value="L">沿線（路燈、人孔、標線）</option></select></span></label>
    <div data-m="R"><div class="pgrid">${F.num('nx', '橫向數量', 3)}${F.num('dx', '橫向間距', 5, ' m')}${F.num('ny', '縱向數量', 1)}${F.num('dy', '縱向間距', 5, ' m')}</div></div>
    <div data-m="P"><div class="pgrid">${F.num('cnt', '總數量', 6)}${F.num('ang', '涵蓋角度', 360, ' °')}</div><label class="pc"><input type="checkbox" name="rot" checked>物件跟著旋轉</label></div>
    <div data-m="L"><div class="pgrid">${F.num('gap', '間距', 20, ' m')}${F.num('max', '最多', 200, ' 個')}</div><label class="pc"><input type="checkbox" name="rotl" checked>跟著線的方向旋轉</label></div><p class="perr"></p>`, null,
    { check: (v) => { const L = v.mode === 'R' ? [['nx', '橫向數量'], ['ny', '縱向數量']] : v.mode === 'P' ? [['cnt', '總數量']] : [['gap', '間距'], ['max', '最多']]; const n = v.mode === 'R' ? v.nx * v.ny : v.mode === 'P' ? +v.cnt : +v.max; return F.pos(...L)(v) || (n * recs.length > 50000 ? '數量太多，請減少（上限 50,000 個物件）' : null); }, setup: (d) => { const s = d.el.querySelector('[name=mode]'), f = () => { for (const x of d.el.querySelectorAll('[data-m]')) x.hidden = x.dataset.m !== s.value; }; s.addEventListener('change', f); f(); } });
  if (!v) return; const mv = (x, y) => ({ bx: 0, by: 0, dx: x, dy: y, k: 1, a: 0, m: 1 }), T = [];
  if (v.mode === 'R') { const r = S.view.r || 0, c = Math.cos(r), s = Math.sin(r); for (let j = 0; j < Math.round(v.ny); j++) for (let i = 0; i < Math.round(v.nx); i++) if (i || j) { const x = i * v.dx * u, y = j * v.dy * u; T.push(mv(c * x - s * y, s * x + c * y)); } }
  else if (v.mode === 'P') { const p = await K().getPoint('指定環形中心:'); if (!p || p.kw) return; const n = Math.round(v.cnt), A = +v.ang / DEG, st = Math.abs(Math.abs(+v.ang) - 360) < 1e-9 ? A / n : A / Math.max(1, n - 1); let b = null; if (!v.rot) { b = await K().getPoint('指定物件的基準點:'); if (!b || b.kw) return; } for (let i = 1; i < n; i++) { const a = st * i; if (v.rot) T.push({ bx: p[0], by: p[1], dx: 0, dy: 0, k: 1, a, m: 1 }); else { const q = xf({ bx: p[0], by: p[1], dx: 0, dy: 0, k: 1, a, m: 1 }, b[0], b[1]); T.push(mv(q[0] - b[0], q[1] - b[1])); } } }
  else { const b = await K().getPoint('指定物件的基準點（會放在線上）:'); if (!b || b.kw) return; const o = await pick('選取要沿著排列的線:'); if (!o || o.kw) return; const L = o.cv.segs, tot = L.reduce((a, s) => a + G.segLen(s), 0), g = v.gap * u, h0 = (() => { const l = G.locate(L, b); return ang(L[l.i], l.t); })(); let i = 0, off = 0, k = 0; for (let d = 0; d <= tot + 1e-9 * tot && k < +v.max; d += g, k++) { while (i < L.length - 1 && d > off + G.segLen(L[i])) { off += G.segLen(L[i]); i++; } const t = Math.min(1, (d - off) / G.segLen(L[i])), p = G.ptAt(L[i], t); if (G.hyp(p, b) < 1e-6 * u) continue; T.push({ bx: b[0], by: b[1], dx: p[0] - b[0], dy: p[1] - b[1], k: 1, a: v.rotl ? ang(L[i], t) - h0 : 0, m: 1 }); } }
  if (!T.length) { msg('沒有要複製的位置。', 'err'); return; } await C.transformSel(recs, T, '陣列', true); C.done(`陣列完成，新增 ${T.length} 份。`);
}
const ang = (s, t) => s.k === 'L' ? Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]) : s.a0 + s.sw * t + (s.sw < 0 ? -1 : 1) * Math.PI / 2;

// ================================================================ 分解、接合
function common(t, r) { // 圖塊內容：圖層 0 → 圖塊的圖層；ByBlock → 圖塊的顏色、線型、線寬
  const e0 = C.entEnd(t), h = DxfDoc.split(C.E.doc.tagsOf(r))[0], hd = h.slice(0, C.entEnd(h)), lay = get(hd, 8), n = [];
  for (let i = 0; i < t.length; i += 2) { let [c, v] = [t[i], t[i + 1]]; if (i >= 2 && i < e0) { if (c === 8 && v.trim() === '0') v = lay; if (c === 62 && v.trim() === '0' || c === 6 && /^byblock$/i.test(v.trim()) || c === 370 && v.trim() === '-2') { const q = get(hd, c); if (q === undefined) continue; v = q; } } n.push(c, v); } return n;
}
function explodeRec(r) { // → [records] | null
  const d = C.E.doc, t = d.tagsOf(r); const cv = r.t === 'LWPOLYLINE' || r.t === 'POLYLINE' ? curve(r) : null; if (cv) return cv.segs.map(s => make({ ...r, t: 'X' }, [s], false));
  if (r.t !== 'INSERT' && r.t !== 'DIMENSION') return null; const b = d.blocks.get((get(t, 2) || '').trim().toUpperCase()); if (!b || !b.recs.length) return null; let T = { bx: 0, by: 0, dx: 0, dy: 0, k: 1, a: 0, m: 1 };
  if (r.t === 'INSERT') { const m = DxfDoc.split(t)[0], sx = getN(m, 41, 1), sy = getN(m, 42, 1), z = getN(m, 230, 1) < 0; if (!okZ(m) || Math.abs(Math.abs(sx) - Math.abs(sy)) > 1e-9 * Math.abs(sx) || getN(m, 70, 1) > 1 || getN(m, 71, 1) > 1) return null; const hd = b.tags || readTags(d.u8, b.s, b.headEnd), bx = getN(hd, 10), by = getN(hd, 20), a = getN(m, 50) / DEG + (sx < 0 ? Math.PI : 0), mm = Math.sign(sx * sy) || 1, ix = getN(m, 10) * (z ? -1 : 1); T = { bx, by, dx: ix - bx, dy: getN(m, 20) - by, k: Math.abs(sx), a: z ? Math.PI - a : a, m: z ? -mm : mm }; }
  const out = []; for (const q of b.recs) { if (q.t === 'ATTDEF' || q.t === 'VIEWPORT') continue; let x = transformRec(d.tagsOf(q), T); if (!x) return null; const P = DxfDoc.split(x); P[0] = common(P[0], r); x = C.rehandle(P.flat(), d.modelOwner); if (d.modelOwner && get(x, 330) !== undefined) set(x, 330, d.modelOwner); if (q.t === 'HATCH') x = C.hatchFree(x); if (get(DxfDoc.split(x)[0], 67) !== undefined) del(x, 67); out.push({ key: key(x), t: q.t, tags: x, paper: false }); }
  if (r.t === 'INSERT') for (const q of DxfDoc.split(t).slice(1)) if (q[1].trim() === 'ATTRIB' && !(parseInt(get(q, 70) || '0') & 1) && (get(q, 1) || '').trim()) { const h = head({ ...r, key: '' }, 'TEXT'); set(h, 8, get(q, 8) || '0'); for (const c of [6, 62, 420, 370]) { del(h, c); } const cl = get(q.slice(0, C.entEnd(q)), 62); if (cl !== undefined) h.push(62, cl); sub(h, 'AcDbText'); for (const c of [10, 20, 30, 40, 1, 50, 41, 51, 7, 71, 72, 11, 21, 31, 210, 220, 230]) { const v = get(q, c); if (v !== undefined) h.push(c, v); } sub(h, 'AcDbText'); if (get(q, 74) !== undefined) h.push(73, get(q, 74)); out.push({ key: key(h), t: 'TEXT', tags: h, paper: false }); }
  return out;
}
export async function explode(core) {
  C = core; const recs = await C.pickRecs('選取要分解的物件（聚合線、圖塊、標註）:'); if (!recs) return; const add = [], rm = []; let bad = 0; for (const r of recs) { const x = explodeRec(r); if (!x) { bad++; continue; } rm.push(r); for (const q of x) add.push(q); }
  if (bad) msg(`⚠ ${bad} 個物件不能分解，已略過（只支援聚合線、XY 等比例的圖塊、標註）。`, 'err'); if (!rm.length) return; await put(`分解 ${rm.length} 個物件`, add, rm); C.done(`已分解 ${rm.length} 個物件，變成 ${add.length} 個。`);
}
export async function join(core) {
  C = core; const recs = await C.pickRecs('選取要接合的線、弧、聚合線:'); if (!recs) return; const L = recs.map(r => ({ r, cv: curve(r) })).filter(x => x.cv && !x.cv.closed); if (L.length < 2) { msg('至少要選兩個沒有封閉的線、弧或聚合線。', 'err'); return; }
  const f = await K().getPoint(`端點間隙在多少以內也接起來（圖面單位）<${mem.fz ?? 0}>:`, { parse: pn0, noSnap: true }); const fz = f && f.val !== undefined ? f.val : mem.fz ?? 0; mem.fz = fz; const tol = Math.max(fz, 1e-6 / LENK()), left = L.slice(), add = [], rm = []; let made = 0;
  while (left.length) { const a = left.shift(); let s = a.cv.segs.slice(), used = [a], go = true; while (go) { go = false; const h = G.ptAt(s[0], 0), e = G.ptAt(s[s.length - 1], 1); if (used.length > 1 && G.hyp(h, e) <= tol) break; let b = null; left.forEach((x, i) => { const p = G.ptAt(x.cv.segs[0], 0), q = G.ptAt(x.cv.segs[x.cv.segs.length - 1], 1); [[e, p, 0], [e, q, 1], [h, q, 2], [h, p, 3]].forEach(([m, n, k]) => { const d = G.hyp(m, n); if (d <= tol && (!b || d < b.d)) b = { i, k, d }; }); }); if (!b) break; const x = left.splice(b.i, 1)[0]; let q = x.cv.segs; if (b.k === 1 || b.k === 3) q = q.slice().reverse().map(G.rev); s = b.k < 2 ? link(s, q) : link(q, s); used.push(x); go = true; }
    if (used.length < 2) continue; const cl = G.hyp(G.ptAt(s[0], 0), G.ptAt(s[s.length - 1], 1)) <= tol; add.push(make({ ...a.r, t: a.r.t === 'POLYLINE' ? 'POLYLINE' : 'LWPOLYLINE', src: 1 }, s, cl, true)); made++; for (const x of used) rm.push(x.r); }
  if (!made) { msg('選取的線端點沒有相接。可把間隙設大一點再試。', 'err'); return; } await put('接合', add, rm); C.done(`已把 ${rm.length} 個物件接成 ${made} 條聚合線${left.length ? '' : ''}。`);
}
const link = (a, b) => { const e = G.ptAt(a[a.length - 1], 1), h = G.ptAt(b[0], 0), l = a[a.length - 1], f = b[0]; if (G.hyp(e, h) < 1e-9) return [...a, ...b]; if (f.k === 'L') return [...a, { ...f, a: e }, ...b.slice(1)]; if (l.k === 'L') return [...a.slice(0, -1), { ...l, b: h }, ...b]; return [...a, { k: 'L', a: e, b: h }, ...b]; };

// ================================================================ 填充
const PAT = { SOLID: '實心', ANSI31: '斜線', ANSI37: '交叉斜線', LINE: '水平線', NET: '方格' };
function hatchTags(loops, pat, gap, a) { // loops：[{v:[[x,y,bulge]…]}]
  const s = ['AcDbHatch', 10, '0.0', 20, '0.0', 30, '0.0', 210, '0.0', 220, '0.0', 230, '1.0', 2, pat, 70, pat === 'SOLID' ? '1' : '0', 71, '0', 91, String(loops.length)];
  loops.forEach((l, i) => { const b = l.some(v => v[2]); s.push(92, i ? '18' : '3', 72, b ? '1' : '0', 73, '1', 93, String(l.length)); for (const v of l) { const w = W(v); s.push(10, w[0], 20, w[1]); if (b) s.push(42, num(v[2] || 0)); } s.push(97, '0'); }); s.push(75, '0', 76, '1');
  if (pat !== 'SOLID') { const g = { ANSI31: [45], ANSI37: [45, 135], LINE: [0], NET: [0, 90] }[pat], w = W([0, 0]); s.push(52, num(a * DEG), 41, num(gap), 77, '0', 78, String(g.length)); for (const q of g) { const r = q / DEG + a; s.push(53, num(((q + a * DEG) % 360 + 360) % 360), 43, w[0], 44, w[1], 45, num(-Math.sin(r) * gap), 46, num(Math.cos(r) * gap), 79, '0'); } }
  s.push(98, '1', ...(() => { const w = W(loops[0][0]); return [10, w[0], 20, w[1]]; })()); return s;
}
export async function hatch(core) {
  C = core; if (C.E.doc.r12) { msg('這張圖是 R12 格式，沒有填充物件。請在 AutoCAD 另存成 2000 以上版本再填充。', 'err'); return; } let pat = mem.pat || 'ANSI31', gap = mem.gap || 1 / LENK(), n = 0, sum = 0; const pre = [...S.sel].map(recOf).map(r => curve(r)).filter(c => c && c.closed); clear();
  const doIt = async (loops, ar) => { const tx = new C.Tx('填充'); tx.put(C.ent('HATCH', [hatchTags(loops, pat, gap, S.view.r || 0)])); await C.commit(tx); n++; sum += ar; msg(`已填充，面積 ${areaText(ar)}。`, 'res'); }; const loopOf = (cv) => verts(cv.segs, true);
  if (pre.length) { for (const c of pre) await doIt([loopOf(c)], Math.abs(G.area(G.tess(c.segs)))); }
  for (;;) {
    const p = await K().getPoint(`填充（${PAT[pat]}${pat === 'SOLID' ? '' : `，線距 ${+gap.toFixed(3)}`}）：點封閉區域內部 [圖樣(P)/線距(S)${n ? '/復原(U)' : ''}] <結束>:`, { noSnap: true, keywords: ['P', 'S', ...(n ? ['U'] : [])] }); if (!p) break; if (p.kw === 'U') { await undo(); n--; continue; }
    if (p.kw === 'S') { const v = await K().getPoint('輸入線距（圖面單位）:', { parse: pn, noSnap: true }); if (v && v.val) mem.gap = gap = v.val; continue; }
    if (p.kw === 'P') { const F = await import('./pipe.js'); F.setKit(K()); const v = await F.form('填充圖樣', 'hpat', `<label class="pf">圖樣<span><select name="pat">${Object.entries(PAT).map(([k, t]) => `<option value="${k}"${k === pat ? ' selected' : ''}>${t}</option>`).join('')}</select></span></label><p class="perr"></p>`); if (v) mem.pat = pat = v.pat; continue; }
    // 先找包住這一點的最小封閉物件；沒有再由畫面上的線圍出區域
    const cl = []; for (let e = 0; e < S.D.ents.length; e++) { const B = S.D.entBB, q = 4 * e; if (!/^(LWPOLYLINE|POLYLINE|CIRCLE)/.test(S.D.ents[e].t) || !(B[q] <= B[q + 2]) || !entVisible(e)) continue; const c = (B[q] <= p[0] && B[q + 2] >= p[0] && B[q + 1] <= p[1] && B[q + 3] >= p[1]) || cl.length < 0 ? curve(recOf(e)) : null; if (c && c.closed) { const P = G.tess(c.segs).slice(0, -1); if (G.inside(P, p)) cl.push({ c, P, a: Math.abs(G.area(P)) }); } }
    cl.sort((x, y) => x.a - y.a); const v = view(), lim = cl[0] ? boxOf(cl[0].c.segs) : v, CT = cutters(lim, null, 6000).flatMap(s => { const P = G.tess([s], Math.PI / 36); return P.slice(1).map((q, i) => [P[i], q]); }), R = CT.length <= 12000 ? G.region(CT, p, TOL() * 10) : null;
    if (cl[0] && (!R || (R.area >= cl[0].a * (1 - 2e-3) && !R.holes.length))) { await doIt([loopOf(cl[0].c)], cl[0].a); continue; }
    if (!R) { msg(CT.length > 12000 ? '畫面裡的線太多，請先拉近再點一次。' : '找不到封閉區域。請確認四周的線有接在一起，而且整個範圍都在畫面內。', 'err'); continue; } await doIt([R.pts, ...R.holes], R.area);
  }
  if (n) C.done(`已填充 ${n} 處，合計 ${areaText(sum)}。`);
}

// ================================================================ 圖塊
// 圖塊參照（含屬性）。vals 依屬性定義的順序；opt.fit(i, 值, tags)＝字寬係數
export function buildInsert(core, b, p, k, a, vals, opt = {}) {
  C = core; const d = C.E.doc, defs = b.recs.filter(r => r.t === 'ATTDEF').map(r => d.tagsOf(r)).filter(t => !(parseInt(get(t, 70) || '0') & 2)), hd = b.tags || readTags(d.u8, b.s, b.headEnd), bx = getN(hd, 10), by = getN(hd, 20), w = W(p), T = { bx, by, dx: p[0] + O()[0] - bx, dy: p[1] + O()[1] - by, k, a, m: 1 };
  const r = C.ent('INSERT', [['AcDbBlockReference', ...(defs.length ? [66, '1'] : []), 2, b.name, 10, w[0], 20, w[1], 30, '0.0', 41, num(k), 42, num(k), 43, num(k), 50, num(((a * DEG) % 360 + 360) % 360)]]);
  if (defs.length) { defs.forEach((t, i) => { let q = transformRec(t, T); if (!q) return; q = stripLinks(q); q[1] = 'ATTRIB'; set(q, 5, d.newHandle(), [0]); if (get(q, 330) !== undefined) set(q, 330, r.key); del(q, 3); for (let z = 0; z < q.length; z += 2) if (q[z] === 100 && q[z + 1].trim() === 'AcDbAttributeDefinition') q[z + 1] = 'AcDbAttribute'; const e = C.entEnd(q), v = vals[i] ?? ''; for (let z = e; z < q.length; z += 2) if (q[z] === 1) { q[z + 1] = C.enc(v); break; } if (opt.fit) { const f = opt.fit(i, v); if (f) set(q, 41, num(f), [50, 1]); } if (get(q, 8)?.trim() === '0') set(q, 8, get(r.tags, 8)); r.tags.push(...q); }); r.tags.push(0, 'SEQEND', 5, d.newHandle(), ...(d.r12 ? [] : [330, r.key, 100, 'AcDbEntity']), 8, get(r.tags, 8)); }
  return r;
}
// 新圖塊（定義寫進交易）；recs 的處理碼與擁有者由 own 決定
export function newBlock(core, tx, name, base, make, anon) {
  C = core; const d = C.E.doc, nm = C.enc(name), br = d.tables.BLOCK_RECORD?.entries?.find(x => /^\*MODEL_SPACE$/i.test(x.name)); let own = null;
  if (br) { own = d.newHandle(); let t = stripLinks(readTags(d.u8, br.s, br.e)); const i = t.findIndex((c, q) => q % 2 === 0 && c >= 1000); if (i >= 0) t = t.slice(0, i); set(t, 5, own); set(t, 2, nm); del(t, 310); if (get(t, 340) !== undefined) set(t, 340, '0'); tx.table('BLOCK_RECORD', t); }
  const h = (n) => { const t = [0, n, 5, d.newHandle()]; if (own) t.push(330, own); if (!d.r12) t.push(100, 'AcDbEntity'); t.push(8, '0'); return t; }, recs = make(own), hd = h('BLOCK'); if (!d.r12) hd.push(100, 'AcDbBlockBegin'); hd.push(2, nm, 70, String((anon ? 1 : 0) | (recs.some(r => r.t === 'ATTDEF') ? 2 : 0)), 10, num(base[0]), 20, num(base[1]), 30, '0.0', 3, nm, 1, ''); const tl = h('ENDBLK'); if (!d.r12) tl.push(100, 'AcDbBlockEnd');
  const b = { name: nm, tags: hd, tail: tl, recs }; tx.block(nm, b); return b;
}
export async function insert(core) {
  C = core; const d = C.E.doc, B = [...d.blocks.values()].filter(b => b.recs.length && !/^\*/.test(b.name) && !/\|/.test(b.name)).map(b => ({ b, n: C.dec(b.name) })).sort((a, b) => a.n.localeCompare(b.n, 'zh-Hant')); if (!B.length) { msg('這張圖沒有可插入的圖塊。可先用「建立圖塊」（B）。', 'err'); return; }
  const F = await import('./pipe.js'); F.setKit(K()); const one = S.sel.size === 1 ? S.D.ents[[...S.sel][0]] : null, cur = one?.t === 'INSERT' ? one.p?.name : mem.blk; clear();
  const v = await F.form('插入圖塊', 'insert', `<label class="pf">圖塊<span><select name="i" data-nosave="1" style="max-width:240px">${B.map((x, i) => `<option value="${i}"${x.n === cur ? ' selected' : ''}>${esc(x.n)}</option>`).join('')}</select></span></label><div class="pgrid">${F.num('k', '比例', 1)}${F.num('a', '旋轉角度', 0, ' °')}</div><p class="small muted">共 ${B.length} 個圖塊。先選取圖上的圖塊再執行，會直接帶入那一個。</p><p class="perr"></p>`, null, { check: F.pos(['k', '比例']) }); if (!v) return;
  const { b, n } = B[+v.i]; mem.blk = n; const defs = b.recs.filter(r => r.t === 'ATTDEF').map(r => d.tagsOf(r)).filter(t => !(parseInt(get(t, 70) || '0') & 2)), k = +v.k, a = (+v.a || 0) / DEG + (S.view.r || 0); let c = 0, vals = null;
  for (;;) {
    S.rubber = (g, p) => { const q = toScreen(p[0], p[1]); g.fillStyle = theme().sel; g.fillText(n, q[0] + 12, q[1] - 10); }; const p = await K().getPoint(`指定「${n}」插入點${c ? ' [復原(U)]' : ''} <結束>:`, { keywords: c ? ['U'] : [] }); S.rubber = null; if (!p) break; if (p.kw) { await undo(); c--; continue; }
    if (defs.length) { const f = await F.form('圖塊屬性', 'attr', defs.map((t, i) => `<label class="pf">${esc(C.dec(get(t, 3) || get(t, 2) || '屬性'))}<span><input type="text" name="v${i}" data-nosave="1" style="width:180px" value="${esc(vals ? vals['v' + i] : C.dec(get(t, 1) || ''))}"></span></label>`).join('')); if (!f) break; vals = f; }
    const r = buildInsert(C, b, p, k, a, defs.map((t, i) => vals['v' + i]));
    const tx = new C.Tx(`插入圖塊 ${n}`); tx.put(r); await C.commit(tx); c++;
  }
  if (c) C.done(`已插入 ${c} 個「${n}」。`);
}
export async function mkblock(core) {
  C = core; const recs = await C.pickRecs('選取要做成圖塊的物件:'); if (!recs) return; const d = C.E.doc, F = await import('./pipe.js'); F.setKit(K());
  const v = await F.form('建立圖塊', 'mkblk', '<label class="pf">圖塊名稱<span><input type="text" name="n" data-nosave="1" style="width:200px" maxlength="80"></span></label><p class="perr"></p>', null, { check: (v) => !v.n.trim() ? '請輸入名稱' : /[<>/\\":;?*|=,`]/.test(v.n) ? '名稱不能含有 < > / \\ " : ; ? * | = , `' : d.blocks.has(C.enc(v.n.trim()).toUpperCase()) ? '已經有同名的圖塊' : null }); if (!v) return; const p = await K().getPoint('指定圖塊基準點:'); if (!p || p.kw) return;
  const nm = C.enc(v.n.trim()), tx = new C.Tx(`建立圖塊 ${v.n.trim()}`), w = W(p);
  newBlock(C, tx, v.n.trim(), [p[0] + O()[0], p[1] + O()[1]], (own) => recs.map(r => { let t = C.rehandle(d.tagsOf(r), own); if (r.t === 'HATCH') t = C.hatchFree(t); return { key: key(t), t: r.t, tags: t }; })); for (const r of recs) tx.del(r.key); const g = C.E.gone ||= new Set(); for (const r of recs) g.add(r.key);
  tx.put(C.ent('INSERT', [['AcDbBlockReference', 2, nm, 10, w[0], 20, w[1], 30, '0.0', 41, '1.0', 42, '1.0', 43, '1.0', 50, '0.0']])); await C.commit(tx); mem.blk = v.n.trim(); C.done(`已建立圖塊「${v.n.trim()}」（${recs.length} 個物件）。要再放請用插入圖塊（I）。`);
}

// ================================================================ 拉伸
export async function stretch(core) {
  C = core; clear(); const a = await K().getPoint('拉伸：框選要移動的端點，指定第一角:', { noSnap: true }); if (!a || a.kw) return; S.rubber = (c, p) => K().rubberPoly(c, [a, [p[0], a[1]], p, [a[0], p[1]]], true, null, '#6c6'); const b = await K().getPoint('對角:', { noSnap: true, free: true, base: a }); S.rubber = null; if (!b || b.kw) return;
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]), o = O(), In = (x, y) => x - o[0] >= x0 && x - o[0] <= x1 && y - o[1] >= y0 && y - o[1] <= y1, B = S.D.entBB, J = []; let lk = 0;
  for (let e = 0; e < S.D.ents.length; e++) { const q = 4 * e; if (B[q] > x1 || B[q + 2] < x0 || B[q + 1] > y1 || B[q + 3] < y0 || !entVisible(e)) continue; const r = recOf(e); if (!r) continue; if (locked(e)) { lk++; continue; } const all = B[q] >= x0 && B[q + 2] <= x1 && B[q + 1] >= y0 && B[q + 3] <= y1; const t = C.E.doc.tagsOf(r), z = getN(t, 230, 1) < 0 ? -1 : 1, xs = { LINE: [10, 11], LWPOLYLINE: [10], POLYLINE: [10], SPLINE: [10, 11], LEADER: [10], SOLID: [10, 11, 12, 13], TRACE: [10, 11, 12, 13], '3DFACE': [10, 11, 12, 13] }[r.t]; const zz = /^(LINE|SPLINE|LEADER|3DFACE)$/.test(r.t) ? 1 : z;
    if (all) { J.push({ r, all: 1 }); continue; } if (xs) { const at = []; let v = r.t !== 'POLYLINE'; for (let i = 0; i < t.length; i += 2) { if (t[i] === 0 && r.t === 'POLYLINE') v = t[i + 1].trim() === 'VERTEX'; if (t[i] >= 1000) break; if (v && xs.includes(t[i]) && t[i + 2] === t[i] + 10 && In(parseFloat(t[i + 1]) * zz, parseFloat(t[i + 3]))) at.push(i); } if (at.length) J.push({ r, at, zz }); } else if (/^(INSERT|TEXT|MTEXT|POINT|CIRCLE|ATTDEF)$/.test(r.t) && In(getN(t, 10) * z, getN(t, 20))) J.push({ r, all: 1 }); }
  if (lk) msg(`⚠ 鎖定圖層的 ${lk} 個物件已略過。`, 'err'); if (!J.length) { msg('框選範圍內沒有端點。', 'err'); return; } const s = await K().getPoint(`框到 ${J.length} 個物件。指定基準點:`); if (!s || s.kw) return; const g = C.ghost(J.filter(j => j.all).map(j => j.r)); S.rubber = (c, p) => { const q = K().ortho(p, s); g(c, { bx: 0, by: 0, dx: q[0] - s[0], dy: q[1] - s[1], k: 1, a: 0, m: 1 }); K().rubberLine(c, s, q, lenText(G.hyp(s, q))); };
  const p = await K().getPoint('指定第二點，或輸入 @dx,dy、距離:', { base: s }); S.rubber = null; if (!p || p.kw) return; const dx = p[0] - s[0], dy = p[1] - s[1], tx = new C.Tx(`拉伸 ${J.length} 個物件`); let bad = 0;
  for (const j of J) { let t; if (j.all) { if (j.r.t === 'DIMENSION') { bad++; continue; } t = transformRec(C.E.doc.tagsOf(j.r), { bx: 0, by: 0, dx, dy, k: 1, a: 0, m: 1 }); if (!t) { bad++; continue; } } else { t = C.E.doc.tagsOf(j.r).slice(); for (const i of j.at) { t[i + 1] = num(parseFloat(t[i + 1]) + dx * j.zz); t[i + 3] = num(parseFloat(t[i + 3]) + dy); } if (j.r.t === 'LEADER') { /* 頂點已移動 */ } } tx.put({ key: j.r.key, t: j.r.t, tags: t, paper: j.r.paper, asIs: 1 }); }
  await C.commit(tx); C.done(`已拉伸 ${J.length - bad} 個物件${bad ? `，${bad} 個標註不支援，請用移動` : ''}。`);
}
