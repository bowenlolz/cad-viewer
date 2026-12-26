// 編輯模式：選取後移動、複製、旋轉、縮放、鏡射、刪除、夾點、屬性、文字、基本繪圖、復原、另存 DXF。
// 只有打開「編輯模式」才載入這個檔案；圖檔以 DXF 原文為準，只改寫動過的物件（見 dxfdoc.js）。
import {
  S, msg, fmt, lenText, theme, toScreen, requestRender, updateSelectionUI, refreshLayerUI, esc,
  callWorker, loading, loadBuffer, app, indexSet, typeName, recentSave, guessCrs, draftPut, draftGet, draftDel,
} from './app.js';
import { DxfDoc, readTags, get, getN, set, del, num, xf, transformRec, canTransform, stripLinks, MOVE } from './dxfdoc.js';

let K;            // commands.js 提供的輸入工具
let E = null;     // 目前的編輯狀態
const $ = app.$, store = app.store;
const fkey = () => S.file ? S.file.name + ':' + S.file.size : null;
const editing = () => !!(E && E.on && S.edit);

// ================================================================ 進出編輯模式
export async function toggle(k, want) {
  init(k);
  const on = want ?? !editing();
  if (on === editing()) return;
  if (!on) { leave(); msg(E?.dirty ? `已離開編輯模式。有 ${E.undo.length} 個修改還沒存檔，修改仍保留在畫面上；可再進入編輯模式繼續，或輸入 SAVE 另存 DXF。` : '已離開編輯模式，回到檢視。'); return; }
  if (!S.D) { msg('請先開啟圖檔，或輸入 NEW 新增空白圖。', 'err'); return; }
  if (S.layout != null) K.setLayout(null);
  if (!E || E.D !== S.D) await begin(null);
  enter();
  const n = S.D.ents.length;
  msg(`已進入編輯模式（${n.toLocaleString()} 個物件）。點物件後可用 移動 M、複製 CO、旋轉 RO、縮放 SC、鏡射 MI、刪除 Delete；點藍色夾點可拉伸；U 復原。原檔不會被改動，完成後「另存 DXF」。`, 'res');
}
async function begin(bytes) { // bytes：草稿或已轉好的 DXF
  loading(true, '準備編輯資料…');
  try {
    const f = S.file, D = S.D;
    let buf = bytes;
    if (!buf) {
      const u = new Uint8Array(f.buf, 0, Math.min(22, f.buf.byteLength));
      const bin = String.fromCharCode(...u.subarray(0, 18)) === 'AutoCAD Binary DXF';
      if (D.info.isDwg || bin) { const c = f.buf.slice(0); const m = await callWorker({ type: 'dxfout', buf: c }, [c]); buf = m.bytes.buffer; }
      else buf = f.buf;
    }
    const doc = new DxfDoc(buf);
    if (!doc.sections.some(s => s.name === 'ENTITIES')) throw new Error('這個檔案沒有可編輯的內容');
    const added = doc.ensureHandles();
    const ie = D.info.encoding, enc = ie === 'big5' || ie === 'gbk' ? ie : 'utf-8';
    E = { on: false, D, doc, enc, utf8: enc === 'utf-8' && doc.version >= 'AC1021', undo: [], redo: [], dirty: false, known: new Set(doc.order), q: Promise.resolve(), base: D.pts.length, erased: false, key: fkey(), cur: { layer: '0', color: 'bylayer', lt: 'ByLayer', lw: -1 } };
    // 畫面上的物件要能逐一對應到原文；舊格式沒有處理碼、或轉檔後對不上時，改用編輯資料重新顯示
    let miss = 0; for (const e of D.ents) if (!doc.recs.has(String(e.h).toUpperCase())) miss++;
    if (bytes || added || miss || D.info.isDwg || E.doc.u8.buffer !== f.buf) {
      const n0 = D.ents.length, had = new Map(); for (const e of D.ents) had.set(e.t, (had.get(e.t) || 0) + 1);
      await reload();
      if (!bytes && D.ents.length < n0) { const now = new Map(); for (const e of D.ents) now.set(e.t, (now.get(e.t) || 0) + 1); const lost = [...had].map(([t, n]) => [t, n - (now.get(t) || 0)]).filter(x => x[1] > 0); if (lost.length) msg(`⚠ ${D.info.isDwg ? 'DWG 轉成可編輯的 DXF' : '轉成可編輯的資料'}後，少了 ${lost.map(([t, n]) => `${typeName(t)} ${n} 個`).join('、')}。這些物件不會出現在另存的檔案裡，請留意。`, 'err'); }
    }
    readLayers();
  } finally { loading(false); }
}
function enter() {
  E.on = true;
  S.edit = { alias: ALIASES, gripPts, gripClick, dblclick, del: () => K.run('EERASE'), n: () => E.undo.length, idle: () => E ? E.q : null, save: () => K.run('ESAVE') };
  document.body.classList.add('editing');
  const t = document.querySelector('.rtab[data-rt="edit"]'); if (t && !document.body.classList.contains('rib-min')) t.click();
  const qb = $('#quickbar'); if (qb) qb.scrollLeft = 0;
  syncUI(); requestRender();
}
function leave() { if (E) E.on = false; S.edit = null; document.body.classList.remove('editing'); syncUI(); requestRender(); }
// 換檔、關檔之前：未存的修改先寫成草稿
export async function flush() { while (E) { const q = E.q; await q; if (!E || q === E.q) break; } if (E && E.dirty) { clearTimeout(E.dt); await saveDraft(E); } if (E) leave(); E = null; syncUI(); }
export const isDirty = () => !!(E && E.dirty);
export const isOpen = () => !!(E && E.D === S.D);

// 整份重新解析（座標原點維持不變，標註才不會跑掉）
async function reload() {
  const D = S.D, buf = E.doc.serialize().buffer;
  const m = await callWorker({ type: 'open', buf, name: 'edit.dxf', encoding: E.enc }, [buf]);
  const R = m.res; if (!R) throw new Error('重新讀取失敗');
  rebase(R, D.origin);
  const state = new Map(D.layers.map(l => [l.name.toUpperCase(), l]));
  for (const l of R.layers) { const o = state.get(l.name.toUpperCase()); if (o) { l.off = o.off; l.frozen = o.frozen; } }
  const info = D.info;
  const keep = ['pts', 'pk', 'pl', 'pc', 'plt', 'pls', 'plw', 'ps', 'pn', 'pf', 'pe', 'pb', 'pcx', 'pcy', 'prs', 'prn', 'rings', 'texts', 'ents', 'skipped', 'ext', 'pvs', 'pvi', 'ins', 'layers', 'ltypes', 'blockCount', 'entTotal'];
  for (const k of keep) D[k] = R[k];
  D.info = info;
  for (const L of D.layoutSets || []) if (!L.empty) { L.layers = D.layers; L.ltypes = D.ltypes; }
  S.sel.clear(); S.hover = -1; E.base = D.pts.length;
  indexSet(D); refreshLayerUI(); requestRender();
}
function rebase(R, o) {
  const dx = R.origin[0] - o[0], dy = R.origin[1] - o[1];
  for (let i = 0; i < R.pts.length; i += 2) { R.pts[i] += dx; R.pts[i + 1] += dy; }
  for (let i = 0; i < R.pb.length; i += 2) { R.pb[i] += dx; R.pb[i + 1] += dy; }
  for (let i = 0; i < R.pcx.length; i++) { R.pcx[i] += dx; R.pcy[i] += dy; }
  for (const t of R.texts) { t.x += dx; t.y += dy; t.bb[0] += dx; t.bb[1] += dy; t.bb[2] += dx; t.bb[3] += dy; }
  for (let i = 0; i < R.ins.length; i += 4) { R.ins[i] += dx; R.ins[i + 1] += dy; }
  R.ext = [R.ext[0] + dx, R.ext[1] + dy, R.ext[2] + dx, R.ext[3] + dy];
  R.origin = o.slice();
}

// ================================================================ 編碼與圖層名稱
const bytesOf = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };
const unU = (s) => s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
function dec(raw) { if (raw == null) return ''; return unU(/[\x80-\xff]/.test(raw) ? new TextDecoder(E.enc).decode(bytesOf(raw)) : raw); }
function enc(s) {
  if (/^[\x00-\x7f]*$/.test(s)) return s;
  if (E.utf8) { let o = ''; for (const b of new TextEncoder().encode(s)) o += String.fromCharCode(b); return o; }
  let o = ''; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); o += c < 128 ? s[i] : '\\U+' + c.toString(16).toUpperCase().padStart(4, '0'); } return o;
}
function readLayers() { // 顯示名稱 → 檔案內原始名稱
  const m = E.lay = new Map();
  for (const e of E.doc.tables.LAYER?.entries || []) { const x = E.doc.tableEdits.get('LAYER|' + e.name.toUpperCase()); if (x && !x.length) continue; const n = x ? get(x, 2) : e.name; m.set(dec(n).toUpperCase(), n); }
  for (const t of E.doc.tableAdds.LAYER) m.set(dec(get(t, 2)).toUpperCase(), get(t, 2));
  E.lts = (E.doc.tables.LTYPE?.entries || []).map(e => e.name).filter(n => !/^by(layer|block)$/i.test(n) && !/\|/.test(n));
  if (!m.has(E.cur.layer.toUpperCase())) E.cur.layer = '0';
}
// ---- 文字樣式：新寫的中文要用有中文字的字型，否則在 AutoCAD 會變成 ???
export const CJK_TTF = /kaiu|mingliu|msjh|msyh|simsun|simhei|simkai|simfang|標楷|明體|正黑|雅黑|宋体|黑体|noto.*(cjk|tc|sc)|arialuni|dfkai/i;
const hasCJK = (s) => /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u30FF]/.test(s);
export function styles() { // [{raw, name, font, big, tags}]
  const d = E.doc, L = (d.tables.STYLE?.entries || []).filter(e => e.name).map(e => d.tableEdits.get('STYLE|' + e.name.toUpperCase()) || readTags(d.u8, e.s, e.e)).concat(d.tableAdds.STYLE);
  return L.map(t => { let fam = ''; const i = t.findIndex((c, q) => q % 2 === 0 && c === 1000); if (i >= 0) fam = dec(t[i + 1]); return { raw: get(t, 2) || '', name: dec(get(t, 2) || ''), font: dec(get(t, 3) || '').trim() || fam, big: dec(get(t, 4) || '').trim(), flags: (parseInt(get(t, 70) || '0') & 1) | (parseInt(get(t, 70) || '0') & 4), tags: t }; }).filter(s => !(s.flags & 1));
}
const cjkOK = (s) => CJK_TTF.test(s.font) || /^chineset(\.shx)?$/i.test(s.big.split(/[\\/]/).pop());
function textStyle(tx, cur) { // 回傳可寫中文的樣式（原始名稱）；cur 本身可用就沿用
  const L = styles(), c = cur !== undefined && L.find(s => s.raw.toUpperCase() === cur.trim().toUpperCase()); if (c && cjkOK(c)) return c.raw;
  const g = L.filter(s => CJK_TTF.test(s.font) && !(s.flags & 4)).sort((a, b) => Math.abs(getN(a.tags, 41, 1) - 1) - Math.abs(getN(b.tags, 41, 1) - 1) || (getN(a.tags, 40) ? 1 : 0) - (getN(b.tags, 40) ? 1 : 0))[0] || L.find(s => cjkOK(s) && !(s.flags & 4)); if (g) return g.raw;
  const pend = tx.tabs?.b.STYLE.find(t => get(t, 2) === enc('中文')); if (pend) return get(pend, 2); if (!E.doc.tables.STYLE) return undefined;
  const base = E.doc.tables.STYLE.entries.find(e => /^standard$/i.test(e.name)) || E.doc.tables.STYLE.entries.find(e => e.name); if (!base) return undefined;
  let t = stripLinks(readTags(E.doc.u8, base.s, base.e)); const i = t.findIndex((c, q) => q % 2 === 0 && c >= 1000); if (i >= 0) t = t.slice(0, i); if (get(t, 5) !== undefined) set(t, 5, E.doc.newHandle()); set(t, 2, enc('中文')); set(t, 70, '0'); set(t, 40, '0.0'); set(t, 41, '1.0'); set(t, 50, '0.0'); set(t, 71, '0'); set(t, 3, 'kaiu.ttf'); set(t, 4, ''); tx.table('STYLE', t); return enc('中文');
}
function styled(tx, rec) { // 內含中文的文字物件：補上或改成有中文的樣式
  let ch = false; const P = DxfDoc.split(rec.tags).map(t => { const ty = t[1].trim(); if (!/^(TEXT|MTEXT|ATTRIB|ATTDEF)$/.test(ty)) return t; let s = ''; for (let i = 2; i < t.length; i += 2) if (t[i] === 1 || t[i] === 3) s += dec(t[i + 1]); if (!hasCJK(s)) return t; const c = get(t, 7), n = textStyle(tx, c === undefined ? 'Standard' : c); if (n === undefined || (c !== undefined && c.trim().toUpperCase() === n.toUpperCase())) return t; ch = true; t = t.slice(); if (c !== undefined) return set(t, 7, n); const i = (() => { for (let q = 2; q < t.length; q += 2) if (t[q] === 1) return q + 2; return t.length; })(); t.splice(i, 0, 7, n); return t; });
  return ch ? { ...rec, tags: P.flat() } : rec;
}
const rawLayer = (name) => E.lay.get(name.toUpperCase()) || enc(name);

// ================================================================ 交易（復原／重做）
class Tx {
  constructor(label) { this.label = label; this.recs = new Map(); this.blocks = new Map(); this.tabs = null; this.edits = null; }
  put(r) { if (/^(TEXT|MTEXT|INSERT|ATTDEF)$/.test(r.t) && r.tags && !r.asIs) r = styled(this, r); const k = r.key; if (!this.recs.has(k)) this.recs.set(k, { a: E.doc.recs.get(k) || null, b: null }); this.recs.get(k).b = r; }
  del(k) { if (!this.recs.has(k)) this.recs.set(k, { a: E.doc.recs.get(k) || null, b: null }); this.recs.get(k).b = null; }
  cur(k) { return this.recs.has(k) ? this.recs.get(k).b : E.doc.recs.get(k); }
  block(name, b) { const k = name.toUpperCase(); if (!this.blocks.has(k)) this.blocks.set(k, { a: E.doc.blocks.get(k) || null, b: null }); this.blocks.get(k).b = b; }
  getBlock(name) { const k = name.toUpperCase(); return this.blocks.has(k) ? this.blocks.get(k).b : E.doc.blocks.get(k); }
  table(kind, tags) { const t = E.doc.tableAdds; this.tabs ||= { a: { ...t }, b: { LAYER: t.LAYER.slice(), BLOCK_RECORD: t.BLOCK_RECORD.slice(), STYLE: t.STYLE.slice(), DIMSTYLE: t.DIMSTYLE.slice() } }; this.tabs.b[kind].push(tags); }
}
function applyTx(tx, side) {
  const d = E.doc;
  for (const [k, v] of tx.recs) { const r = v[side]; if (r) { d.recs.set(k, r); if (!E.known.has(k)) { E.known.add(k); d.order.push(k); } } else d.recs.delete(k); }
  for (const [k, v] of tx.blocks) { const b = v[side]; if (b) { d.blocks.set(k, b); if (!d.blockOrder.includes(k)) d.blockOrder.push(k); } else d.blocks.delete(k); }
  if (tx.tabs) d.tableAdds = tx.tabs[side];
  if (tx.edits) d.tableEdits = tx.edits[side];
  if (tx.clayer) d.newClayer = tx.clayer[side];
}
function commit(tx) {
  const run = async () => {
    if (!tx.recs.size && !tx.tabs && !tx.edits) return [];
    applyTx(tx, 'b');
    try { await redraw(tx); }
    catch (err) { applyTx(tx, 'a'); await reload().catch(() => { }); readLayers(); throw new Error('修改沒有套用：' + (err.message || err)); }
    E.undo.push(tx); if (E.undo.length > 200) E.undo.shift(); E.redo = [];
    touched();
    return [...tx.recs.keys()];
  };
  const p = E.q.then(run); E.q = p.catch(() => { }); return p;
}
function step(from, to, side, word) { // 排隊執行：連按 Ctrl+Z 也不會交錯
  const st = E, run = async () => {
    const tx = st[from].pop(); if (!tx) { msg(`沒有可${word}的編輯。`); return; }
    applyTx(tx, side);
    try { await redraw(tx); } catch (err) { await reload(); }
    st[to].push(tx); touched(); msg(`${word}：${tx.label}`);
  };
  const p = st.q.then(run); st.q = p.catch(() => { }); return p;
}
function touched() {
  if (S.file?.blank && !S.crsSet && S.D.ents.length) { S.crs = guessCrs(S.D, S.units); K.crsChip(); }
  // 復原回到「上次存檔（或剛開檔）」的狀態就不算未存，草稿也一併清掉
  const n = E.savedAt || 0; E.dirty = !!E.restored || E.undo.length !== n || (n > 0 && E.undo[n - 1] !== E.savedTx); syncUI();
  const st = E; clearTimeout(st.dt);
  if (!st.dirty) { if (st.key) st.dp = (st.dp || Promise.resolve()).then(() => st.dirty ? 0 : draftDel(st.key)).catch(() => { }); return; }
  st.dt = setTimeout(() => saveDraft(st), st.doc.u8.length > 2e7 ? 15000 : 2500);
}

const redraw = async (tx) => { if (tx.full) { loading(true, '更新圖面…'); try { await reload(); readLayers(); } finally { loading(false); } } else await refresh([...tx.recs.keys()], !!tx.tabs); };
// ---- 只把動到的物件送去重算，再併回畫面資料
async function refresh(keys, tabs) {
  const D = S.D, doc = E.doc;
  const recs = keys.map(k => doc.recs.get(k)).filter(r => r && !r.paper);
  let R = null;
  if (recs.length || tabs) {
    if (recs.length > 3000) loading(true, `更新 ${recs.length.toLocaleString()} 個物件…`);
    try { const buf = doc.serialize(recs).buffer; const m = await callWorker({ type: 'open', buf, name: 'e.dxf', encoding: E.enc }, [buf]); R = m.res; } finally { loading(false); }
    if (!R) throw new Error('無法解析');
    rebase(R, D.origin);
  }
  if (tabs) readLayers();
  merge(D, R, new Set(keys));
  if (D.pts.length > 4 * E.base + 2e6) await reload();
}
function merge(D, R, changed) {
  const selH = new Set([...S.sel].map(i => D.ents[i].h));
  // 圖層、線型對照
  const li = new Map(D.layers.map((l, i) => [l.name.toUpperCase(), i])), lm = [], tm = [];
  if (R) {
    R.layers.forEach((l, i) => { const k = l.name.toUpperCase(); if (!li.has(k)) { li.set(k, D.layers.length); D.layers.push({ ...l, count: 0 }); } lm[i] = li.get(k); });
    const ti = new Map(D.ltypes.map((l, i) => [String(l.name).toUpperCase(), i]));
    R.ltypes.forEach((l, i) => { const k = String(l.name).toUpperCase(); if (!ti.has(k)) { ti.set(k, D.ltypes.length); D.ltypes.push(l); } tm[i] = ti.get(k); });
  }
  const H = (e) => String(e.h).toUpperCase();
  // 物件排列：原位取代；新物件排在它在檔案中的下一個物件之前（復原刪除時順序才會一樣）
  const newBy = new Map(); if (R) { indexSet(R); R.ents.forEach((e, i) => newBy.set(H(e), i)); }
  const seq = [], placed = new Set();
  D.ents.forEach((e, i) => { const h = H(e); if (!changed.has(h)) { seq.push(i); return; } if (newBy.has(h) && !placed.has(h)) { seq.push(~newBy.get(h)); placed.add(h); } });
  const rest = [...newBy.keys()].filter(h => !placed.has(h));
  if (rest.length) {
    const rs = new Set(rest), order = E.doc.order; let i = order.length - 1; const last = order.length - rest.length;
    let tail = true; for (let q = order.length - 1; q >= last && tail; q--) if (!rs.has(order[q])) tail = false;
    if (tail) for (const h of order.slice(last)) seq.push(~newBy.get(h));
    else {
      const pos = new Map(); seq.forEach((v, q) => pos.set(H(v < 0 ? R.ents[~v] : D.ents[v]), q));
      const at = new Map(); let next = seq.length;
      for (; i >= 0; i--) { const h = order[i]; if (rs.has(h)) { if (!at.has(next)) at.set(next, []); at.get(next).unshift(~newBy.get(h)); } else if (pos.has(h)) next = pos.get(h); }
      const s2 = []; for (let q = 0; q <= seq.length; q++) { if (at.has(q)) s2.push(...at.get(q)); if (q < seq.length) s2.push(seq[q]); }
      seq.length = 0; for (const v of s2) seq.push(v);
    }
  }
  // 重組陣列
  let n = 0; for (const v of seq) { const X = v < 0 ? R : D, e = v < 0 ? ~v : v; if (X.entP0[e] >= 0) n += X.entP1[e] - X.entP0[e]; }
  const N = { pk: new Uint8Array(n), pl: new Int32Array(n), pc: new Int32Array(n), plt: new Int32Array(n), pls: new Float64Array(n), plw: new Int16Array(n), ps: new Int32Array(n), pn: new Int32Array(n), pf: new Uint8Array(n), pe: new Int32Array(n), pb: new Float64Array(4 * n), pcx: new Float64Array(n), pcy: new Float64Array(n), prs: new Int32Array(n), prn: new Int32Array(n) };
  const po = D.pts.length / 2, ro = D.rings.length, vo = D.pvi.length;
  const copyK = ['pk', 'pc', 'pls', 'plw', 'pn', 'pf', 'pcx', 'pcy', 'prn'];
  const ents = [], texts = [], pvs = [], ins = [];
  const insOf = (X) => { const m = new Map(); for (let i = 0; i < X.ins.length; i += 4) m.set(X.ins[i + 3], i); return m; };
  const iD = insOf(D), iR = R && insOf(R);
  let w = 0;
  seq.forEach((v, ne) => {
    const isN = v < 0, X = isN ? R : D, e = isN ? ~v : v;
    const E0 = X.ents[e]; if (isN) E0.l = lm[E0.l] ?? E0.l; ents.push(E0);
    if (X.entP0[e] >= 0) for (let i = X.entP0[e]; i < X.entP1[e]; i++, w++) {
      for (const k of copyK) N[k][w] = X[k][i];
      N.pl[w] = isN ? lm[X.pl[i]] : X.pl[i]; N.plt[w] = isN ? (tm[X.plt[i]] ?? X.plt[i]) : X.plt[i];
      N.ps[w] = X.ps[i] + (isN ? po : 0); N.prs[w] = X.prs[i] < 0 ? -1 : X.prs[i] + (isN ? ro : 0); N.pe[w] = ne;
      for (let j = 0; j < 4; j++) N.pb[4 * w + j] = X.pb[4 * i + j];
      const pv = X.pvOf && X.pvOf.get(i); if (pv) pvs.push(w, pv[0] + (isN ? vo : 0), pv[1]);
    }
    if (X.entT0[e] >= 0) for (let i = X.entT0[e]; i < X.entT1[e]; i++) { const t = X.texts[i]; t.e = ne; if (isN) t.l = lm[t.l] ?? t.l; texts.push(t); }
    const q = (isN ? iR : iD).get(e); if (q !== undefined) ins.push(X.ins[q], X.ins[q + 1], isN ? lm[X.ins[q + 2]] : X.ins[q + 2], ne);
  });
  if (R && R.pts.length) {
    const cat = (T, a, b) => { const r = new T(a.length + b.length); r.set(a); r.set(b, a.length); return r; };
    N.pts = cat(Float64Array, D.pts, R.pts); N.rings = cat(Int32Array, D.rings, R.rings); N.pvi = cat(Int32Array, D.pvi, R.pvi);
  }
  Object.assign(D, N, { ents, texts, pvs: new Int32Array(pvs), ins: new Float64Array(ins) });
  // 範圍、圖層數量、圖塊統計
  const x = [Infinity, Infinity, -Infinity, -Infinity], g = (a, o) => { if (a[o] < x[0]) x[0] = a[o]; if (a[o + 1] < x[1]) x[1] = a[o + 1]; if (a[o + 2] > x[2]) x[2] = a[o + 2]; if (a[o + 3] > x[3]) x[3] = a[o + 3]; };
  for (let i = 0; i < n; i++) if (!(D.pf[i] & 20)) g(D.pb, 4 * i);
  for (const t of texts) g(t.bb, 0);
  if (isFinite(x[0])) D.ext = x;
  if (R) { // 建構線、射線：小檔的範圍太小，延伸長度改用整張圖的
    const big = Math.hypot(D.ext[2] - D.ext[0], D.ext[3] - D.ext[1]) * 20 || 2000;
    for (let i = 0; i < n; i++) if ((D.pf[i] & 20) && D.ps[i] >= po) {
      const s = 2 * D.ps[i], P = D.pts; let ax = P[s], ay = P[s + 1]; const dx = P[s + 2] - ax, dy = P[s + 3] - ay, d = Math.hypot(dx, dy) || 1, ux = dx / d * big, uy = dy / d * big;
      if (D.pf[i] & 4) { ax = (ax + P[s + 2]) / 2; ay = (ay + P[s + 3]) / 2; P[s] = ax - ux; P[s + 1] = ay - uy; }
      P[s + 2] = ax + ux; P[s + 3] = ay + uy;
      D.pb.set([Math.min(P[s], P[s + 2]), Math.min(P[s + 1], P[s + 3]), Math.max(P[s], P[s + 2]), Math.max(P[s + 1], P[s + 3])], 4 * i);
    }
  }
  for (const l of D.layers) l.count = 0;
  const bc = new Map();
  for (const e of ents) { if (D.layers[e.l]) D.layers[e.l].count++; if (e.t === 'INSERT' && e.p?.name && e.p.name[0] !== '*') bc.set(e.p.name, (bc.get(e.p.name) || 0) + 1); }
  D.blockCount = [...bc.entries()].sort((a, b) => b[1] - a[1]); D.entTotal = ents.length;
  indexSet(D);
  S.sel.clear(); ents.forEach((e, i) => { if (selH.has(e.h)) S.sel.add(i); });
  S.hover = -1; S.snap = null;
  refreshLayerUI(); requestRender();
}
function selectKeys(keys) { const s = new Set(keys); S.sel.clear(); S.D.ents.forEach((e, i) => { if (s.has(String(e.h).toUpperCase())) S.sel.add(i); }); updateSelectionUI(); syncUI(); }

// ================================================================ 選取
async function pickRecs(prompt, T) { // → 可編輯的 records（鎖定圖層、不支援的物件會剔除並說明）
  await E.q;
  const sel = await K.getSelection(prompt);
  if (!sel || !sel.length) return null;
  const out = [], locked = new Set(), bad = new Map();
  for (const i of sel) {
    const e = S.D.ents[i]; if (!e) continue;
    const r = E.doc.recs.get(String(e.h).toUpperCase()); if (!r) { bad.set(e.t, (bad.get(e.t) || 0) + 1); continue; }
    if (S.D.layers[e.l]?.locked) { locked.add(S.D.layers[e.l].name); continue; }
    if (T && !canDo(r, T)) { bad.set(r.t, (bad.get(r.t) || 0) + 1); continue; }
    out.push(r);
  }
  if (locked.size) msg(`⚠ 鎖定圖層的物件已略過：${[...locked].slice(0, 4).join('、')}`, 'err');
  if (bad.size) msg(`⚠ 這些物件不支援此操作，已略過：${[...bad].map(([t, n]) => `${typeName(t)} ${n} 個`).join('、')}`, 'err');
  if (!out.length) { msg('沒有可編輯的物件。', 'err'); return null; }
  return out;
}
const canDo = (r, T) => canTransform(r.t, T) && !(T.copy && r.t === 'ACAD_TABLE');
const O = () => S.D.origin;
const absT = (T) => ({ ...T, bx: T.bx + O()[0], by: T.by + O()[1] });

// ---- 標註的圖形在專屬圖塊（*D…）裡，要一起變換；縮放時文字數值跟著改
function dimBlock(tx, tags, T, clone) {
  const nm = (get(tags, 2) || '').trim(); const b = nm && tx.getBlock(nm); if (!b) return tags;
  const type = parseInt(get(tags, 70) || '0') & 7;
  const recs = b.recs.map(r => {
    let t = transformRec(E.doc.tagsOf(r), T); if (!t) return r;
    if (T.k !== 1 && type !== 2 && type !== 5 && (r.t === 'MTEXT' || r.t === 'TEXT') && !/[^<> ]/.test(get(tags, 1) || '')) {
      const i = t.indexOf(1, 2); for (let q = 2; q < t.length; q += 2) if (t[q] === 1) { t[q + 1] = t[q + 1].replace(/(\\[A-Za-z][^;\\]*;)|(\d+(?:[.,]\d+)?)/g, (m, c, v) => { if (c) return c; const d = (v.split(/[.,]/)[1] || '').length; return (parseFloat(v.replace(',', '.')) * T.k).toFixed(d); }); break; } void i;
    }
    return { key: r.key, t: r.t, tags: t };
  });
  if (!clone) { tx.block(nm, { ...b, recs, dirty: true }); return tags; }
  const name = nextDim(), d = E.doc;
  const src = d.tables.BLOCK_RECORD?.entries?.find(x => x.name.toUpperCase() === nm.toUpperCase());
  const srcT = src ? readTags(d.u8, src.s, src.e) : d.tableAdds.BLOCK_RECORD.find(t => (get(t, 2) || '').toUpperCase() === nm.toUpperCase());
  let owner = null;
  if (srcT) { owner = d.newHandle(); const t = stripLinks(srcT); set(t, 5, owner); set(t, 2, name); del(t, 310); for (let i = 0; i < t.length; i += 2) if (t[i] === 340) t[i + 1] = '0'; tx.table('BLOCK_RECORD', t); }
  const headOf = (t0) => { const t = stripLinks(t0); if (get(t, 5) !== undefined) set(t, 5, d.newHandle()); if (owner && get(t, 330) !== undefined) set(t, 330, owner); return t; };
  const head = headOf(b.tags || readTags(d.u8, b.s, b.headEnd)); set(head, 2, name); if (get(head, 3) !== undefined) set(head, 3, name);
  const tail = headOf(b.tail || readTags(d.u8, b.tailS, b.e));
  const nrecs = recs.map(r => { const t = rehandle(r.tags || d.tagsOf(r), owner); return { key: get(t, 5).toUpperCase(), t: r.t, tags: t }; });
  tx.block(name, { name, tags: head, tail, recs: nrecs });
  set(tags, 2, name); return tags;
}
function nextDim() { let n = E.dimNo || 0; if (!n) for (const k of E.doc.blockOrder) { const m = /^\*D(\d+)$/.exec(k); if (m) n = Math.max(n, +m[1]); } E.dimNo = ++n; return '*D' + n; }
function rehandle(tags, owner) { // 複製：全部給新處理碼、去掉舊關聯
  let main = null; const out = [];
  for (const p0 of DxfDoc.split(tags)) {
    const p = stripLinks(p0), h = E.doc.newHandle();
    set(p, 5, h, [0]);
    if (main) { if (get(p, 330) !== undefined) set(p, 330, main); } else { main = h; if (owner && get(p, 330) !== undefined) set(p, 330, owner); }
    for (const v of p) out.push(v);
  }
  return out;
}
function hatchFree(t) { // 解除填充線與邊界物件的關聯
  if (t[1].trim() !== 'HATCH') return t;
  const out = []; let s = false;
  for (let i = 0; i < t.length; i += 2) {
    if (t[i] === 91) s = true;
    if (t[i] === 71 && !s) { out.push(71, '0'); continue; }
    if (s && t[i] === 97 && t[i + 2] === 330) { out.push(97, '0'); while (t[i + 2] === 330) i += 2; continue; }
    if (s && t[i] === 75) s = false;
    out.push(t[i], t[i + 1]);
  }
  return out;
}
const hatchRefs = (t) => { const r = []; let s = false; for (let i = 0; i < t.length; i += 2) { if (t[i] === 91) s = true; else if (t[i] === 75) s = false; else if (s && t[i] === 330) r.push(t[i + 1].trim().toUpperCase()); } return r; };

async function transformSel(recs, Trel, label, copy) { // Trel 可以是陣列：一次複製多份（陣列）
  const tx = new Tx(`${label} ${recs.length} 個物件`), keys = new Set(recs.map(r => r.key)), all = []; let bad = 0;
  for (const T1 of Array.isArray(Trel) ? Trel : [Trel]) { const T = absT(T1), map = new Map(), leaders = [];
  for (const r of recs) {
    const cur = E.doc.recs.get(r.key) || r;
    let t = transformRec(E.doc.tagsOf(cur), T); if (!t) { bad++; continue; }
    if (copy) t = rehandle(t);
    if (r.t === 'DIMENSION') t = dimBlock(tx, t, T, copy);
    if (r.t === 'HATCH' && (copy || hatchRefs(t).some(h => !keys.has(h)))) t = hatchFree(t);
    if (copy && r.t === 'IMAGE' && get(t, 360) !== undefined) set(t, 360, '0');
    const key = copy ? get(t, 5).toUpperCase() : r.key;
    const nr = { key, t: r.t, tags: t, paper: false, asIs: 1 }; map.set(r.key, key); if (copy && r.t === 'LEADER') leaders.push(nr);
    tx.put(nr);
  }
  for (const l of leaders) { const a = get(l.tags, 340); if (a !== undefined) { const m = map.get(a.trim().toUpperCase()); set(l.tags, 340, m || '0'); if (!m) set(l.tags, 73, '3'); } }
  all.push(...map.values()); }
  if (bad) msg(`⚠ ${bad} 個物件無法${label}，已略過（例如傾斜平面上的物件）。`, 'err');
  await commit(tx);
  return all;
}

// ================================================================ 拖曳預覽
function ghost(recs) {
  const D = S.D, idx = new Map(); D.ents.forEach((e, i) => idx.set(String(e.h).toUpperCase(), i));
  const L = []; let tot = 0;
  for (const r of recs) {
    const e = idx.get(r.key); if (e == null) continue;
    if (D.entP0[e] >= 0) for (let i = D.entP0[e]; i < D.entP1[e] && tot < 9000; i++) { const a = [], st = D.ps[i], n = D.pn[i], sk = n > 72 ? Math.ceil(n / 72) : 1; for (let j = 0; j < n; j += sk) a.push(D.pts[2 * (st + j)], D.pts[2 * (st + j) + 1]); if (sk > 1) a.push(D.pts[2 * (st + n - 1)], D.pts[2 * (st + n - 1) + 1]); if (D.pf[i] & 1 || D.pk[i] === 1) a.push(a[0], a[1]); tot += a.length / 2; L.push(a); }
    if (D.entT0[e] >= 0) for (let i = D.entT0[e]; i < D.entT1[e] && tot < 9000; i++) { const b = D.texts[i].bb; L.push([b[0], b[1], b[2], b[1], b[2], b[3], b[0], b[3], b[0], b[1]]); tot += 5; }
  }
  return (c, T) => {
    c.strokeStyle = theme().sel; c.lineWidth = 1.2; c.beginPath();
    for (const a of L) for (let i = 0; i < a.length; i += 2) { const w = xf(T, a[i], a[i + 1]), p = toScreen(w[0], w[1]); i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); }
    c.stroke();
  };
}
const angOf = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const degTxt = (a) => { let d = a * 180 / Math.PI; d = ((d % 360) + 360) % 360; return d.toFixed(2) + '°'; };
function parseAng(t) { const m = /^(-?\d+(?:\.\d+)?)(?:[d°](\d+(?:\.\d+)?)'?(?:(\d+(?:\.\d+)?)"?)?)?$/i.exec(t); if (!m) return null; const s = m[1][0] === '-' ? -1 : 1; return s * (Math.abs(+m[1]) + (+m[2] || 0) / 60 + (+m[3] || 0) / 3600) * Math.PI / 180; }

// ================================================================ 指令
let ready = false;
const ALIASES = {
  M: 'EMOVE', MOVE: 'EMOVE', CO: 'ECOPY', CP: 'ECOPY', COPY: 'ECOPY', RO: 'EROTATE', ROTATE: 'EROTATE', SC: 'ESCALE', SCALE: 'ESCALE', MI: 'EMIRROR', MIRROR: 'EMIRROR',
  E: 'EERASE', ERASE: 'EERASE', DEL: 'EERASE', DELETE: 'EERASE', L: 'ELINE', LINE: 'ELINE', PL: 'EPLINE', PLINE: 'EPLINE', REC: 'ERECT', RECTANG: 'ERECT', RECTANGLE: 'ERECT', C: 'ECIRCLE', CIRCLE: 'ECIRCLE',
  A: 'EARC', ARC: 'EARC', T: 'ETEXT', DT: 'ETEXT', TEXT: 'ETEXT', DTEXT: 'ETEXT', MT: 'ETEXT', MTEXT: 'ETEXT', PO: 'EPOINT', POINT: 'EPOINT', ED: 'ETEXTEDIT', TEXTEDIT: 'ETEXTEDIT', DDEDIT: 'ETEXTEDIT',
  O: 'EOFFSET', OFFSET: 'EOFFSET', TR: 'ETRIM', TRIM: 'ETRIM', EX: 'EEXTEND', EXTEND: 'EEXTEND', F: 'EFILLET', FILLET: 'EFILLET', CHA: 'ECHAMFER', CHAMFER: 'ECHAMFER', AR: 'EARRAY', ARRAY: 'EARRAY',
  X: 'EEXPLODE', EXPLODE: 'EEXPLODE', J: 'EJOIN', JOIN: 'EJOIN', H: 'EHATCH', BH: 'EHATCH', HATCH: 'EHATCH', I: 'EINSERT', INSERT: 'EINSERT', B: 'EBLOCK', BLOCK: 'EBLOCK', S: 'ESTRETCH', STRETCH: 'ESTRETCH', BR: 'EBREAK', BREAK: 'EBREAK',
  DLI: 'RDLI', DIMLINEAR: 'RDLI', DAL: 'RDAL', DIMALIGNED: 'RDAL', DRA: 'RDRA', DIMRADIUS: 'RDRA', DDI: 'RDDI', DIMDIAMETER: 'RDDI', DAN: 'RDAN', DIMANGULAR: 'RDAN', QDIM: 'RQDIM', LE: 'RLE', LEADER: 'RLE', QLEADER: 'RLE', MLEADER: 'RLE',
  MA: 'EMATCH', MATCHPROP: 'EMATCH', U: 'EUNDO', UNDO: 'EUNDO', REDO: 'EREDO', SAVE: 'ESAVE', QSAVE: 'ESAVE', SAVEAS: 'ESAVE', DXFOUT: 'ESAVE', SAVEDXF: 'ESAVE',
};
export function init(k) {
  K = k; if (ready) return; ready = true;
  const def = (name, desc, fn) => K.def(name, [], async (args) => { if (!editing()) { msg('這是編輯功能，請先開啟編輯模式（輸入 EDIT）。', 'err'); return; } await E.q; await fn(args); syncUI(); }, true, desc);

  def('EMOVE', '移動物件', async () => {
    const recs = await pickRecs('選取要移動的物件:', MOVE(1, 1)); if (!recs) return;
    const b = await K.getPoint('指定基準點:'); if (!b || b.kw) return;
    const g = ghost(recs); S.rubber = (c, p) => { const q = K.ortho(p, b); g(c, MOVE(q[0] - b[0], q[1] - b[1])); K.rubberLine(c, b, q, lenText(Math.hypot(q[0] - b[0], q[1] - b[1]))); };
    const p = await K.getPoint('指定第二點，或輸入 @dx,dy、距離:', { base: b }); if (!p || p.kw) return;
    S.rubber = null; await transformSel(recs, MOVE(p[0] - b[0], p[1] - b[1]), '移動'); done(`已移動 ${recs.length} 個物件，距離 ${lenText(Math.hypot(p[0] - b[0], p[1] - b[1]))}。`);
  });
  def('ECOPY', '複製物件', async () => {
    const recs = await pickRecs('選取要複製的物件:', { ...MOVE(1, 1), copy: true }); if (!recs) return;
    const b = await K.getPoint('指定基準點:'); if (!b || b.kw) return;
    let n = 0; const g = ghost(recs);
    for (;;) {
      S.rubber = (c, p) => { const q = K.ortho(p, b); g(c, MOVE(q[0] - b[0], q[1] - b[1])); K.rubberLine(c, b, q, lenText(Math.hypot(q[0] - b[0], q[1] - b[1]))); };
      const p = await K.getPoint(n ? '指定下一個位置 [復原(U)] <結束>:' : '指定第二點，或輸入 @dx,dy、距離:', { base: b, keywords: n ? ['U'] : [] });
      if (!p) break;
      if (p.kw === 'U') { await step('undo', 'redo', 'a', '復原'); n--; continue; }
      await transformSel(recs, MOVE(p[0] - b[0], p[1] - b[1]), '複製', true); n++;
      msg(`已複製 ${n} 份，可繼續指定位置，按 Enter 結束。`);
    }
    S.rubber = null; if (n) done(`共複製 ${n} 份（每份 ${recs.length} 個物件）。`);
  });
  def('EROTATE', '旋轉物件', async () => {
    const recs = await pickRecs('選取要旋轉的物件:', { ...MOVE(0, 0), a: 1 }); if (!recs) return;
    const b = await K.getPoint('指定旋轉基準點:'); if (!b || b.kw) return;
    const g = ghost(recs); let copy = false, ref = 0;
    const T = (a) => ({ bx: b[0], by: b[1], dx: 0, dy: 0, k: 1, a, m: 1 });
    for (;;) {
      S.rubber = (c, p) => { const q = K.ortho(p, b), a = angOf(b, q) - ref; g(c, T(a)); K.rubberLine(c, b, q, degTxt(a)); };
      const p = await K.getPoint(`指定旋轉角度（逆時針為正，可輸入 45 或 45d30'15"）[複製(C)/參考(R)]${copy ? '（複製）' : ''}:`, { base: b, keywords: ['C', 'R'], parse: parseAng });
      if (!p) return;
      if (p.kw === 'C') { copy = !copy; continue; }
      if (p.kw === 'R') {
        S.rubber = null; const r1 = await K.getPoint('參考方向：指定第一點，或直接輸入角度:', { parse: parseAng }); if (!r1) return;
        if (r1.val !== undefined) ref = r1.val; else { S.rubber = (c, q) => K.rubberLine(c, r1, q, degTxt(angOf(r1, q))); const r2 = await K.getPoint('參考方向：指定第二點:', { base: r1 }); if (!r2 || r2.kw) return; ref = angOf(r1, r2); }
        continue;
      }
      const a = (p.val !== undefined ? p.val : angOf(b, p)) - ref;
      S.rubber = null; await transformSel(recs, T(a), '旋轉', copy); done(`已旋轉 ${recs.length} 個物件，角度 ${degTxt(a)}${copy ? '（保留原物件）' : ''}。`); return;
    }
  });
  def('ESCALE', '縮放物件', async () => {
    const recs = await pickRecs('選取要縮放的物件:', { ...MOVE(0, 0), k: 2 }); if (!recs) return;
    const b = await K.getPoint('指定縮放基準點:'); if (!b || b.kw) return;
    const g = ghost(recs); let copy = false; const T = (k) => ({ bx: b[0], by: b[1], dx: 0, dy: 0, k, a: 0, m: 1 }); const pn = (t) => /^\d*\.?\d+(\/\d*\.?\d+)?$/.test(t) ? t.split('/').map(Number).reduce((x, y) => x / y) : null;
    const u = Math.hypot(S.W, S.H) / S.view.s / 6; // 游標距離 → 比例（畫面 1/6 為 1 倍）
    for (;;) {
      S.rubber = (c, p) => { const k = Math.hypot(p[0] - b[0], p[1] - b[1]) / u; g(c, T(k)); K.rubberLine(c, b, p, '×' + k.toFixed(3)); };
      const p = await K.getPoint(`指定比例（例如 2、0.5、1/3）[複製(C)/參考(R)]${copy ? '（複製）' : ''}:`, { base: b, keywords: ['C', 'R'], parse: pn });
      if (!p) return;
      if (p.kw === 'C') { copy = !copy; continue; }
      let k;
      if (p.kw === 'R') {
        S.rubber = null; const r1 = await K.getPoint('原長：指定第一點，或輸入長度:', { parse: pn }); if (!r1) return; let l0 = r1.val;
        if (l0 === undefined) { S.rubber = (c, q) => K.rubberLine(c, r1, q, lenText(Math.hypot(q[0] - r1[0], q[1] - r1[1]))); const r2 = await K.getPoint('原長：指定第二點:', { base: r1 }); if (!r2 || r2.kw) return; l0 = Math.hypot(r2[0] - r1[0], r2[1] - r1[1]); }
        S.rubber = null; const l1 = await K.getPoint(`原長 ${fmt(l0, 4)}（圖面單位）。輸入新長度:`, { parse: pn }); if (!l1 || !(l1.val > 0) || !(l0 > 0)) { msg('長度無效。', 'err'); return; } k = l1.val / l0;
      } else k = p.val !== undefined ? p.val : Math.hypot(p[0] - b[0], p[1] - b[1]) / u;
      if (!(k > 0)) { msg('比例必須大於 0。', 'err'); continue; }
      S.rubber = null; await transformSel(recs, T(k), '縮放', copy); done(`已縮放 ${recs.length} 個物件，比例 ×${+k.toFixed(6)}。`); return;
    }
  });
  def('EMIRROR', '鏡射物件', async () => {
    const recs = await pickRecs('選取要鏡射的物件:', { ...MOVE(0, 0), m: -1 }); if (!recs) return;
    const a = await K.getPoint('指定鏡射線第一點:'); if (!a || a.kw) return;
    const g = ghost(recs), T = (p) => ({ bx: a[0], by: a[1], dx: 0, dy: 0, k: 1, a: 2 * angOf(a, p), m: -1 });
    S.rubber = (c, p) => { const q = K.ortho(p, a); g(c, T(q)); K.rubberLine(c, a, q); };
    const p = await K.getPoint('指定鏡射線第二點:', { base: a }); if (!p || p.kw) return;
    S.rubber = null; const r = await K.getPoint('刪除原來的物件？[是(Y)/否(N)] <N>:', { keywords: ['Y', 'N'], noSnap: true });
    const rm = !!(r && r.kw === 'Y'); await transformSel(recs, T(p), '鏡射', !rm); done(`已鏡射 ${recs.length} 個物件${rm ? '' : '（保留原物件）'}。`);
  });
  def('EERASE', '刪除物件', async () => {
    const recs = await pickRecs('選取要刪除的物件:'); if (!recs) return;
    const tx = new Tx(`刪除 ${recs.length} 個物件`), gone = new Set(recs.map(r => r.key));
    for (const r of recs) tx.del(r.key);
    for (const [k, r] of E.doc.recs) if (!gone.has(k)) { // 引用到被刪物件的填充、引線：解除關聯
      if (r.t === 'HATCH') { const t = E.doc.tagsOf(r); if (hatchRefs(t).some(h => gone.has(h))) tx.put({ ...r, tags: hatchFree(t) }); }
      else if (r.t === 'LEADER') { const t = E.doc.tagsOf(r), a = get(t, 340); if (a && gone.has(a.trim().toUpperCase())) { const n = t.slice(); set(n, 340, '0'); set(n, 73, '3'); tx.put({ ...r, tags: n }); } }
    }
    E.gone ||= new Set(); for (const k of gone) E.gone.add(k);
    await commit(tx); done(`已刪除 ${recs.length} 個物件（U 可復原）。`);
  });
  def('EUNDO', '復原編輯', async () => {
    if (!E.undo.length && S.markups.length) { await K.cmd('U'); return; }
    await step('undo', 'redo', 'a', '復原');
  });
  def('EREDO', '重做編輯', async () => { if (!E.redo.length && S.redo.length) { await K.cmd('REDO'); return; } await step('redo', 'undo', 'b', '重做'); });

  // ---- 屬性
  def('EPROP', '改圖層、顏色、線型、線寬', async (args) => {
    const [what, ...rest] = args, val = decodeURIComponent(rest.join(' '));
    const had = S.sel.size > 0; if (!had) { E.cur[what] = what === 'lw' ? +val : val; msg(`目前${PROP[what]}：${propText(what, val)}（之後畫的物件會用這個設定）。`); return; }
    const recs = await pickRecs('選取物件:'); if (!recs) return;
    await changeProp(recs, { [what]: what === 'lw' ? +val : val }, `改${PROP[what]}`); msg(`已把 ${recs.length} 個物件的${PROP[what]}改成 ${propText(what, val)}。`, 'res');
  });
  def('EMATCH', '複製性質（把來源物件的圖層、顏色、線型、線寬套到其他物件）', async () => {
    S.sel.clear(); updateSelectionUI();
    const s = await K.getSelection('選取來源物件:', true); if (!s || !s.length) return;
    const r = E.doc.recs.get(String(S.D.ents[s[0]].h).toUpperCase()); if (!r) return; const p = propsOf(E.doc.tagsOf(r));
    S.sel.clear(); updateSelectionUI();
    const recs = await pickRecs('選取要套用的物件，按 Enter 完成:'); if (!recs) return;
    await changeProp(recs, p, '複製性質'); done(`已套用到 ${recs.length} 個物件。`);
  });
  def('ENEWLAYER', '新增圖層', newLayer);
  def('EFONT', '字型檢查與替換（避免別台電腦變亂碼）', fontCheck);

  // ---- 文字
  def('ETEXTEDIT', '修改文字、圖塊屬性', async () => {
    await E.q; const s = S.sel.size === 1 ? [...S.sel] : await K.getSelection('選取要修改的文字或有屬性的圖塊:', true); if (!s || !s.length) return;
    await editText(s[0]);
  });
  def('ETEXT', '寫文字（真正的圖面物件）', async () => {
    const p = await K.getPoint('指定文字位置（左下角）:'); if (!p || p.kw) return;
    const h0 = E.cur.h || defH(); const r = await K.getPoint(`文字高度 <${+h0.toFixed(4)}>:`, { parse: (t) => +t > 0 ? +t : null, noSnap: true }); const h = r && r.val ? r.val : h0; E.cur.h = h;
    const t = await K.textDialog('新增文字', '內容（可換行）'); if (!t || !t.trim()) return;
    const a = S.view.r || 0, [x, y] = W(p); const lines = t.replace(/\s+$/, '').split('\n');
    if (lines.length === 1) await add('文字', ent('TEXT', [['AcDbText', 10, num(x), 20, num(y), 30, '0.0', 40, num(h), 1, enc(lines[0]), 50, num(a * 180 / Math.PI)], ['AcDbText']]));
    else if (E.doc.r12) { const tx = new Tx('文字'); lines.forEach((l, i) => { const e = ent('TEXT', [['AcDbText', 10, num(x + Math.sin(a) * h * 1.6 * i), 20, num(y - Math.cos(a) * h * 1.6 * i), 30, '0.0', 40, num(h), 1, enc(l), 50, num(a * 180 / Math.PI)], ['AcDbText']]); tx.put(e); }); await commit(tx); }
    else await add('多行文字', ent('MTEXT', [['AcDbMText', 10, num(x), 20, num(y), 30, '0.0', 40, num(h), 41, '0.0', 71, '1', 72, '5', ...mtx(t), 11, num(Math.cos(a)), 21, num(Math.sin(a)), 31, '0.0']]));
    done('已新增文字。');
  });

  // ---- 基本繪圖
  def('ELINE', '畫線（真正的圖面物件）', async () => {
    let a = await K.getPoint('線：指定第一點:'); if (!a || a.kw) return; const first = a; let n = 0; const pts = [a];
    for (;;) {
      S.rubber = (c, p) => { const q = K.ortho(p, a); K.rubberLine(c, a, q, lenText(Math.hypot(q[0] - a[0], q[1] - a[1]))); };
      const p = await K.getPoint(`指定下一點 [${n > 1 ? '閉合(C)/' : ''}復原(U)] <結束>:`, { base: a, keywords: n > 1 ? ['C', 'U'] : ['U'] });
      if (!p) break;
      if (p.kw === 'U') { if (!n) break; await step('undo', 'redo', 'a', '復原'); n--; pts.pop(); a = pts[pts.length - 1]; continue; }
      const q = p.kw === 'C' ? first : p; if (Math.hypot(q[0] - a[0], q[1] - a[1]) > 0) { const A = W(a), B = W(q); await add('線', ent('LINE', [['AcDbLine', 10, num(A[0]), 20, num(A[1]), 30, '0.0', 11, num(B[0]), 21, num(B[1]), 31, '0.0']])); n++; pts.push(q); }
      a = q; if (p.kw === 'C') break;
    }
    S.rubber = null; if (n) done(`已畫 ${n} 段線。`);
  });
  def('EPLINE', '畫聚合線（真正的圖面物件）', async () => {
    const pts = []; let closed = false;
    for (;;) {
      S.rubber = pts.length ? (c, p) => { K.rubberPoly(c, pts, false); const a = pts[pts.length - 1], q = K.ortho(p, a); K.rubberLine(c, a, q, lenText(Math.hypot(q[0] - a[0], q[1] - a[1]))); } : null;
      const p = await K.getPoint(pts.length ? `指定下一點 [${pts.length > 2 ? '閉合(C)/' : ''}復原(U)] <結束>:` : '聚合線：指定起點:', { base: pts[pts.length - 1], keywords: pts.length > 2 ? ['C', 'U'] : pts.length ? ['U'] : [] });
      if (!p) break;
      if (p.kw === 'U') { pts.pop(); if (!pts.length) break; continue; }
      if (p.kw === 'C') { closed = true; break; }
      const l = pts[pts.length - 1]; if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) > 0) pts.push([p[0], p[1]]);
    }
    S.rubber = null; if (pts.length < 2) return; await add('聚合線', poly(pts, closed)); done(`已畫聚合線（${pts.length} 個頂點${closed ? '，閉合' : ''}）。`);
  });
  def('ERECT', '畫矩形（真正的圖面物件）', async () => {
    const a = await K.getPoint('矩形：指定第一個角點:'); if (!a || a.kw) return; const r = S.view.r || 0, c0 = Math.cos(r), s0 = Math.sin(r);
    const box = (p) => { const dx = p[0] - a[0], dy = p[1] - a[1], u = c0 * dx + s0 * dy, v = c0 * dy - s0 * dx; return [a, [a[0] + c0 * u, a[1] + s0 * u], p, [a[0] - s0 * v, a[1] + c0 * v]]; };
    S.rubber = (c, p) => K.rubberPoly(c, box(p), true);
    const p = await K.getPoint('指定對角點，或輸入 @寬,高:', { base: a, free: true }); if (!p || p.kw) return; S.rubber = null;
    await add('矩形', poly(box(p), true)); done('已畫矩形。');
  });
  def('ECIRCLE', '畫圓（真正的圖面物件）', async () => {
    const a = await K.getPoint('圓：指定圓心:'); if (!a || a.kw) return;
    S.rubber = (c, p) => { const r = Math.hypot(p[0] - a[0], p[1] - a[1]), q = toScreen(a[0], a[1]); c.strokeStyle = theme().cross; c.beginPath(); c.arc(q[0], q[1], r * S.view.s, 0, 7); c.stroke(); K.rubberLine(c, a, p, 'R ' + lenText(r)); };
    const p = await K.getPoint(`指定半徑（圖面單位）[直徑(D)]${E.cur.r ? ` <${+E.cur.r.toFixed(4)}>` : ''}:`, { base: a, keywords: ['D'], parse: (t) => +t > 0 ? +t : null, free: true });
    let r; if (!p) r = E.cur.r; else if (p.kw === 'D') { const d = await K.getPoint('指定直徑:', { parse: (t) => +t > 0 ? +t : null, base: a, free: true }); if (!d) return; r = d.val !== undefined ? d.val / 2 : Math.hypot(d[0] - a[0], d[1] - a[1]) / 2; } else r = p.val !== undefined ? p.val : Math.hypot(p[0] - a[0], p[1] - a[1]);
    S.rubber = null; if (!(r > 0)) return; E.cur.r = r; const c = W(a); await add('圓', ent('CIRCLE', [['AcDbCircle', 10, num(c[0]), 20, num(c[1]), 30, '0.0', 40, num(r)]])); done(`已畫圓，半徑 ${lenText(r)}。`);
  });
  def('EARC', '畫弧（三點）', async () => {
    const a = await K.getPoint('弧：指定起點:'); if (!a || a.kw) return; S.rubber = (c, p) => K.rubberLine(c, a, p);
    const m = await K.getPoint('指定弧上第二點:', { base: a, free: true }); if (!m || m.kw) return;
    S.rubber = (c, p) => { const g = arc3(a, m, p); if (!g) { K.rubberLine(c, a, p); return; } c.strokeStyle = theme().cross; c.beginPath(); for (let i = 0; i <= 48; i++) { const t = g.a0 + g.sw * i / 48, q = toScreen(g.x + g.r * Math.cos(t), g.y + g.r * Math.sin(t)); i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); } c.stroke(); };
    const p = await K.getPoint('指定終點:', { base: m, free: true }); if (!p || p.kw) return; S.rubber = null;
    const g = arc3(a, m, p); if (!g) { msg('三點在一直線上，無法成弧。', 'err'); return; }
    const c = W([g.x, g.y]), D = 180 / Math.PI, [s, e] = g.sw > 0 ? [g.a0, g.a0 + g.sw] : [g.a0 + g.sw, g.a0]; const f = (v) => num(((v * D) % 360 + 360) % 360);
    await add('弧', ent('ARC', [['AcDbCircle', 10, num(c[0]), 20, num(c[1]), 30, '0.0', 40, num(g.r)], ['AcDbArc', 50, f(s), 51, f(e)]])); done(`已畫弧，半徑 ${lenText(g.r)}。`);
  });
  def('EPOINT', '畫點（真正的圖面物件）', async () => { let n = 0; for (;;) { const p = await K.getPoint('指定點位置 <結束>:'); if (!p || p.kw) break; const c = W(p); await add('點', ent('POINT', [['AcDbPoint', 10, num(c[0]), 20, num(c[1]), 30, '0.0']])); n++; } if (n) done(`已畫 ${n} 個點。`); });
  def('EGRIP', '', gripRun);
  // ---- 進階修改（用到才載入 modify.js）
  for (const [n, f, d] of [['EOFFSET', 'offset', '偏移（平行複製，路寬、管溝邊線）'], ['ETRIM', 'trim', '修剪（點要剪掉的部分）'], ['EEXTEND', 'extend', '延伸到最近的邊界'], ['EFILLET', 'fillet', '圓角（半徑 0＝接成直角）'], ['ECHAMFER', 'chamfer', '倒角'], ['EARRAY', 'array', '陣列（矩形、環形、沿線）'],
    ['EEXPLODE', 'explode', '分解（聚合線、圖塊、標註）'], ['EJOIN', 'join', '接合成聚合線'], ['EHATCH', 'hatch', '填充（點封閉區域內部）'], ['EINSERT', 'insert', '插入圖塊'], ['EBLOCK', 'mkblock', '建立圖塊'], ['ESTRETCH', 'stretch', '拉伸（框選頂點移動）'], ['EBREAK', 'brk', '打斷']]) def(n, d, async () => (await import('./modify.js'))[f](core));
  K.def('ESAVE', [], async () => { if (!E) { msg('目前沒有編輯內容。', 'err'); return; } await save(); }, true, '另存 DXF（含修改）');
  bindUI();
}
function done(t) { S.sel.clear(); updateSelectionUI(); syncUI(); msg(t, 'res'); }
const W = (p) => [p[0] + O()[0], p[1] + O()[1]];
const defH = () => { const v = S.D.texts.map(t => t.h).filter(h => h > 0).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 14 / S.view.s; };
async function add(label, rec) { const tx = new Tx(label); tx.put(rec); await commit(tx); }
function ent(type, subs, trailing) { // 建立新物件
  const d = E.doc, h = d.newHandle(), c = E.cur, t = [0, type, 5, h];
  if (!d.r12) { if (d.modelOwner) t.push(330, d.modelOwner); t.push(100, 'AcDbEntity'); }
  t.push(8, rawLayer(c.layer)); if (c.lt !== 'ByLayer') t.push(6, c.lt); { const k = String(c.color); if (k.startsWith('rgb')) t.push(420, k.slice(3)); else if (k === 'byblock') t.push(62, '0'); else if (k !== 'bylayer' && /^\d+$/.test(k)) t.push(62, k); } if (c.lw !== -1 && d.version >= 'AC1015') t.push(370, String(c.lw));
  for (const s of subs) { if (!d.r12) t.push(100, s[0]); for (let i = 1; i < s.length; i++) t.push(s[i]); }
  if (trailing) t.push(...trailing(h));
  return { key: h, t: type, tags: t, paper: false };
}
function poly(pts, closed) {
  if (E.doc.r12) return ent('POLYLINE', [['', 66, '1', 10, '0.0', 20, '0.0', 30, '0.0', 70, closed ? '1' : '0']], () => { const o = [], L = rawLayer(E.cur.layer); for (const p of pts) { const w = W(p); o.push(0, 'VERTEX', 5, E.doc.newHandle(), 8, L, 10, num(w[0]), 20, num(w[1]), 30, '0.0'); } o.push(0, 'SEQEND', 5, E.doc.newHandle(), 8, L); return o; });
  const s = ['AcDbPolyline', 90, String(pts.length), 70, closed ? '1' : '0', 43, '0.0']; for (const p of pts) { const w = W(p); s.push(10, num(w[0]), 20, num(w[1])); } return ent('LWPOLYLINE', [s]);
}
function arc3(a, m, b) {
  const ax = a[0] - b[0], ay = a[1] - b[1], bx = m[0] - b[0], by = m[1] - b[1], d = 2 * (ax * by - ay * bx); if (Math.abs(d) < 1e-9 * (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1)) return null;
  const A2 = ax * ax + ay * ay, B2 = bx * bx + by * by, x = b[0] + (by * A2 - ay * B2) / d, y = b[1] + (ax * B2 - bx * A2) / d, r = Math.hypot(a[0] - x, a[1] - y), P = 2 * Math.PI, w = (v) => ((v % P) + P) % P;
  const a0 = Math.atan2(a[1] - y, a[0] - x), am = Math.atan2(m[1] - y, m[0] - x), a1 = Math.atan2(b[1] - y, b[0] - x); const ccw = w(am - a0) < w(a1 - a0);
  return { x, y, r, a0, sw: ccw ? w(a1 - a0) : -w(a0 - a1) };
}

// ================================================================ 屬性
const PROP = { layer: '圖層', color: '顏色', lt: '線型', lw: '線寬' };
const COLN = { bylayer: 'ByLayer', byblock: 'ByBlock', 1: '1 紅', 2: '2 黃', 3: '3 綠', 4: '4 青', 5: '5 藍', 6: '6 洋紅', 7: '7 白／黑', 8: '8 深灰', 9: '9 淺灰', 30: '30 橘', 40: '40 橙黃', 140: '140 天藍', 200: '200 紫' };
const lwName = (v) => +v === -1 ? 'ByLayer' : +v === -2 ? 'ByBlock' : +v === -3 ? '預設' : (v / 100).toFixed(2) + ' mm';
const propText = (w, v) => w === 'color' ? (COLN[v] || v) : w === 'lw' ? lwName(v) : v;
function entEnd(t) { let n = 0; for (let i = 2; i < t.length; i += 2) if (t[i] === 100 && ++n === 2) return i; if (n) return t.length; for (let i = 2; i < t.length; i += 2) if (t[i] === 10 || t[i] === 1 || t[i] === 2) return i; return t.length; }
function setCommon(t, code, val) { // 只動共用屬性那一段，避免改到後面同碼的資料
  const e = entEnd(t); for (let i = 2; i < e; i += 2) if (t[i] === code) { if (val === null) t.splice(i, 2); else t[i + 1] = val; return; }
  if (val === null) return; let at = 4; for (let i = 2; i < e; i += 2) if (t[i] === 8) at = i + 2; t.splice(at, 0, code, val);
}
function propsOf(t) { const e = entEnd(t), h = t.slice(0, e); const c = get(h, 62); return { layer: dec(get(h, 8) || '0'), color: get(h, 420) !== undefined ? 'rgb' + get(h, 420).trim() : c === undefined || c.trim() === '256' ? 'bylayer' : c.trim() === '0' ? 'byblock' : c.trim(), lt: (get(h, 6) || 'ByLayer').trim(), lw: get(h, 370) === undefined ? -1 : parseInt(get(h, 370)) }; }
async function changeProp(recs, p, label) {
  const tx = new Tx(`${label}（${recs.length} 個物件）`);
  for (const r of recs) {
    const parts = DxfDoc.split(E.doc.tagsOf(r)).map(x => x.slice()); const isP = r.t === 'POLYLINE';
    parts.forEach((t, i) => {
      if (i && !isP && t[1].trim() !== 'SEQEND') return; // 圖塊屬性維持原設定
      if (p.layer !== undefined) setCommon(t, 8, rawLayer(p.layer));
      if (i && !isP) return;
      if (p.color !== undefined) { setCommon(t, 420, null); setCommon(t, 430, null); const c = String(p.color); if (c.startsWith('rgb')) setCommon(t, 420, c.slice(3)); else setCommon(t, 62, c === 'bylayer' ? null : c === 'byblock' ? '0' : c); }
      if (p.lt !== undefined) setCommon(t, 6, /^bylayer$/i.test(p.lt) ? null : p.lt);
      if (p.lw !== undefined && E.doc.version >= 'AC1015') setCommon(t, 370, +p.lw === -1 ? null : String(p.lw));
    });
    tx.put({ key: r.key, t: r.t, tags: parts.flat(), paper: r.paper, asIs: 1 });
  }
  await commit(tx);
}
async function newLayer() {
  const v = await new Promise((res) => {
    let ok = null; const d = K.dialog('新增圖層', `<label>名稱<br><input type="text" id="nlN" style="width:100%;font-size:16px;margin:4px 0 10px" maxlength="120"></label><label>顏色 <select id="nlC">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 30, 40, 140, 200].map(c => `<option value="${c}"${c === 7 ? ' selected' : ''}>${COLN[c]}</option>`).join('')}</select></label>　<label>線型 <select id="nlL">${E.lts.map(n => `<option${/^continuous$/i.test(n) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`,
      '<button class="btn" data-ok>新增</button><button class="btn" data-no>取消</button>', { width: 380, onClose: () => res(ok) });
    const q = (s) => d.el.querySelector(s), go = () => { ok = { n: q('#nlN').value.trim(), c: q('#nlC').value, l: q('#nlL').value }; d.close(); };
    q('[data-ok]').onclick = go; q('[data-no]').onclick = d.close; q('#nlN').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } }); setTimeout(() => q('#nlN').focus(), 30);
  });
  if (!v || !v.n) return;
  if (/[<>/\\":;?*|=,`]/.test(v.n)) { msg('圖層名稱不能含有 < > / \\ " : ; ? * | = , `', 'err'); return; }
  if (E.lay.has(v.n.toUpperCase())) { msg(`圖層「${v.n}」已存在。`, 'err'); return; }
  const tx = new Tx(`新增圖層 ${v.n}`); tx.table('LAYER', layerTags(v.n, v.c, v.l)); await commit(tx);
  E.cur.layer = v.n; msg(`已新增圖層「${v.n}」並設為目前圖層。`, 'res'); syncUI();
}
function layerTags(name, color, lt) {
  const v = { n: name, c: String(color), l: lt };
  const base = E.doc.layerTags('0'); let t = base ? stripLinks(base) : [0, 'LAYER', 2, '0', 70, '0', 62, '7', 6, 'CONTINUOUS'];
  if (get(t, 5) !== undefined) set(t, 5, E.doc.newHandle()); set(t, 2, enc(v.n)); set(t, 70, '0'); set(t, 62, v.c); del(t, 420); set(t, 6, v.l || 'CONTINUOUS'); set(t, 290, '1', [6]); if (E.doc.r12) del(t, 290);
  const i = t.findIndex((c, q) => q % 2 === 0 && c >= 1000); if (i >= 0) t = t.slice(0, i);
  return t;
}
// ---- 給其他模組（道路管線工具）畫圖用：座標都是圖面座標（相對 D.origin）
async function start(k) { init(k); if (!editing()) { const t = document.querySelector('.rtab.on'); await toggle(k, true); if (t && !document.body.classList.contains('rib-min')) t.click(); } if (editing()) await E.q; return editing(); }
export async function withEdit(k, fn) { if (await start(k)) { await fn(core); syncUI(); } }
function onLayer(tx, name, color, fn) { // 在指定圖層畫（沒有就建立），不影響目前設定
  if (!E.lay.has(name.toUpperCase()) && !tx.tabs?.b.LAYER.some(t => dec(get(t, 2)).toUpperCase() === name.toUpperCase())) tx.table('LAYER', layerTags(name, color, 'Continuous'));
  const cur = E.cur; E.cur = { layer: name, color: 'bylayer', lt: 'ByLayer', lw: -1 }; try { return fn(); } finally { E.cur = cur; }
}
export async function painter(k, label) {
  if (!await start(k)) return null;
  await E.q; const tx = new Tx(label), made = new Set(), cur = E.cur;
  const on = (layer, color, fn) => {
    if (!E.lay.has(layer.toUpperCase()) && !made.has(layer)) { made.add(layer); tx.table('LAYER', layerTags(layer, color, 'Continuous')); }
    E.cur = { layer, color: 'bylayer', lt: 'ByLayer', lw: -1 }; let r; try { r = fn(); } finally { E.cur = cur; } tx.put(r); return r;
  };
  let n = 0;
  return {
    get n() { return n; },
    line(l, c, a, b) { n++; const A = W(a), B = W(b); on(l, c, () => ent('LINE', [['AcDbLine', 10, num(A[0]), 20, num(A[1]), 30, '0.0', 11, num(B[0]), 21, num(B[1]), 31, '0.0']])); },
    poly(l, c, pts, closed) { n++; on(l, c, () => poly(pts, !!closed)); },
    circle(l, c, p, r) { n++; const q = W(p); on(l, c, () => ent('CIRCLE', [['AcDbCircle', 10, num(q[0]), 20, num(q[1]), 30, '0.0', 40, num(r)]])); },
    point(l, c, p, z = 0) { n++; const q = W(p); on(l, c, () => ent('POINT', [['AcDbPoint', 10, num(q[0]), 20, num(q[1]), 30, num(z)]])); },
    // ha：0 左 1 中 2 右；va：0 基線 1 下 2 中 3 上
    text(l, c, p, t, h, a = 0, ha = 0, va = 0) { n++; const q = W(p), j = ha || va; on(l, c, () => ent('TEXT', [['AcDbText', 10, num(q[0]), 20, num(q[1]), 30, '0.0', 40, num(h), 1, enc(String(t)), 50, num(((a * 180 / Math.PI) % 360 + 360) % 360), ...(j ? [72, String(ha), 11, num(q[0]), 21, num(q[1]), 31, '0.0'] : [])], ['AcDbText', ...(j ? [73, String(va)] : [])]])); },
    async commit() { const k = await commit(tx); syncUI(); return k; },
  };
}

// ================================================================ 文字
const mtx = (s) => { const r = enc(s.replace(/\r/g, '').replace(/\n/g, '\\P')), o = []; let i = 0; const cut = (q) => { let e = Math.min(r.length, q + 240); if (e < r.length && !E.utf8) { const b = r.lastIndexOf('\\', e); if (b > q && e - b < 8) e = b; } return e; }; while (r.length - i > 240) { const e = cut(i); o.push(3, r.slice(i, e)); i = e; } o.push(1, r.slice(i)); return o; };
async function editText(ei) {
  const e = S.D.ents[ei], r = e && E.doc.recs.get(String(e.h).toUpperCase()); if (!r) return;
  if (S.D.layers[e.l]?.locked) { msg('這個物件在鎖定的圖層上。', 'err'); return; }
  const parts = DxfDoc.split(E.doc.tagsOf(r)).map(x => x.slice());
  const f = []; // {label, value, multi, put}
  const single = (t, label) => f.push({ label, value: dec(get(t, 1) || ''), put: (v) => { set(t, 1, enc(v.replace(/\n/g, ' ')), [40]); } });
  if (r.t === 'TEXT') single(parts[0], '內容');
  else if (r.t === 'ATTDEF') single(parts[0], '預設值');
  else if (r.t === 'MTEXT') {
    const t = parts[0], em = t.indexOf(101), end = em >= 0 && em % 2 === 0 ? em : t.length; let s = ''; for (let i = 2; i < end; i += 2) if (t[i] === 3 || t[i] === 1) s += t[i + 1];
    f.push({ label: /[{}]|\\[A-OQ-Za-z]/.test(s.replace(/\\U\+/g, '')) ? '內容（{ } 與反斜線是格式碼，請保留）' : '內容', value: dec(s).replace(/\\P/g, '\n'), multi: true, put: (v) => { const n = []; let put = false; for (let i = 0; i < t.length; i += 2) { if (i < end && i >= 2 && (t[i] === 3 || t[i] === 1)) { if (!put) { n.push(...mtx(v)); put = true; } continue; } n.push(t[i], t[i + 1]); } parts[0] = n; } });
  } else if (r.t === 'INSERT') parts.forEach(t => { if (t[1].trim() === 'ATTRIB') single(t, dec(get(t, 2) || '屬性')); });
  if (!f.length) { msg('這個物件沒有可修改的文字。', 'err'); return; }
  const ok = await new Promise((res) => {
    let o = false; const d = K.dialog(r.t === 'INSERT' ? '修改圖塊屬性' : '修改文字', f.map((x, i) => `<label style="display:block;margin-bottom:8px">${esc(x.label)}<br>${x.multi ? `<textarea rows="5" data-i="${i}" style="width:100%;font-size:16px;margin-top:4px"></textarea>` : `<input type="text" data-i="${i}" style="width:100%;font-size:16px;margin-top:4px">`}</label>`).join(''), '<button class="btn" data-ok>確定</button><button class="btn" data-no>取消</button>', { width: 420, onClose: () => res(o) });
    const els = [...d.el.querySelectorAll('[data-i]')]; els.forEach((x, i) => { x.value = f[i].value; });
    const go = () => { o = true; els.forEach((x, i) => { f[i].nv = x.value; }); d.close(); };
    d.el.querySelector('[data-ok]').onclick = go; d.el.querySelector('[data-no]').onclick = d.close;
    for (const x of els) x.addEventListener('keydown', ev => { if (ev.key === 'Enter' && (x.tagName === 'INPUT' || ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); go(); } }); setTimeout(() => { els[0].focus(); els[0].select?.(); }, 30);
  });
  if (!ok) return; const ch = f.filter(x => x.nv !== x.value); if (!ch.length) return; for (const x of ch) x.put(x.nv);
  const tx = new Tx('修改文字'); tx.put({ key: r.key, t: r.t, tags: parts.flat(), paper: r.paper }); await commit(tx); msg('已修改文字。', 'res');
}
function dblclick(ei) { const t = S.D.ents[ei]?.t; if (/^(TEXT|MTEXT|ATTDEF)$/.test(t) || (t === 'INSERT' && S.D.ents[ei].p?.attrs?.length)) { S.sel.clear(); S.sel.add(ei); updateSelectionUI(); K.run('ETEXTEDIT'); return true; } return false; }

// ================================================================ 字型檢查
const SHX_IN = /^(txt|monotxt|simplex|complex|italic[cht]?|roman[cdst]|script[cs]|gothic[egi]|greek[cs]|isocp\d?|isoct\d?|iso|syastro|symap|symath|symeteo|symusic|gdt|amgdt|ltypeshp|chineset|gbcbig|bigfont|extfont2?|whgtxt|whgdtxt|whtgtxt|whtmtxt|special|gbenor|gbeitc|dim|)$/i;
const TTF_IN = /^(arial|calibri|cambria|times|tahoma|verdana|cour|consola|segoe|symbol|wingdings|webdings|kaiu|mingliu|msjh|msyh|simsun|simhei|gdt|isocp|romans?|simplex|txt)/i;
const bn = (f) => f.split(/[\\/]/).pop();
function risk(s, cj) { const f = bn(s.font), b = bn(s.big), ttf = /\.(ttf|ttc|otf)$/i.test(f) || (!/\.shx$/i.test(f) && CJK_TTF.test(f)), n = f.replace(/\.\w+$/, ''), m = b.replace(/\.\w+$/, '');
  if (ttf) return TTF_IN.test(n) || CJK_TTF.test(n) ? (cj && !CJK_TTF.test(n) ? ['w', '字型沒有中文，AutoCAD 會自動找字代替'] : ['ok', '沒問題']) : ['bad', '不是 Windows 內建字型，別台電腦可能會變樣'];
  if (b && !SHX_IN.test(m)) return ['bad', `${b} 不是 AutoCAD 內建，沒裝的電腦會變亂碼`]; if (!SHX_IN.test(n)) return ['bad', `${f} 不是 AutoCAD 內建，沒裝的電腦會變樣`]; if (cj && !b) return ['bad', '沒有中文字型，中文會變成 ???']; return ['ok', '沒問題']; }
async function fontCheck() {
  await E.q; const d = E.doc, use = new Map(); const see = (r) => { if (!/^(TEXT|MTEXT|INSERT|ATTDEF)$/.test(r.t)) return; for (const t of DxfDoc.split(d.tagsOf(r))) { if (!/^(TEXT|MTEXT|ATTRIB|ATTDEF)$/.test(t[1].trim())) continue; const k = (get(t, 7) || 'Standard').trim().toUpperCase(), u = use.get(k) || { n: 0, c: 0 }; u.n++; let s = ''; for (let i = 2; i < t.length; i += 2) if (t[i] === 1 || t[i] === 3) s += t[i + 1]; if (hasCJK(dec(s))) u.c++; use.set(k, u); } };
  for (const r of d.recs.values()) see(r); for (const b of d.blocks.values()) for (const r of b.recs) see(r);
  const L = styles().map(s => { const u = use.get(s.raw.trim().toUpperCase()) || { n: 0, c: 0 }; return { s, u, r: risk(s, u.c > 0) }; }).filter(x => x.u.n).sort((a, b) => (b.r[0] === 'bad') - (a.r[0] === 'bad') || b.u.n - a.u.n); const bad = L.filter(x => x.r[0] === 'bad').length;
  if (!L.length) { msg('這張圖沒有文字。'); return; } const FT = [['', '不換'], ['kaiu.ttf', '標楷體'], ['msjh.ttc', '微軟正黑體'], ['mingliu.ttc', '細明體']];
  const v = await new Promise((res) => { let o = null; const x = K.dialog('字型檢查', `<p style="margin:0 0 6px">${bad ? `有 ${bad} 個文字樣式用到別台電腦可能沒有的字型。換成 Windows 內建字型後另存，別人開圖就不會變亂碼。` : '這張圖用到的字型都沒問題。'}</p><div class="tablebox" style="max-height:46vh"><table class="ltab"><tr><th>樣式</th><th>字型</th><th>文字數</th><th>狀況</th><th>換成</th></tr>${L.map((y, i) => `<tr><td>${esc(y.s.name)}</td><td>${esc([bn(y.s.font), bn(y.s.big)].filter(Boolean).join('＋') || '（未設定）')}</td><td class="num">${y.u.n.toLocaleString()}</td><td${y.r[0] === 'bad' ? ' style="color:#fb923c"' : ''}>${esc(y.r[1] + (y.r[0] === 'bad' && y.s.flags & 4 ? '（直書，換字型會變橫書，建議在 AutoCAD 處理）' : ''))}</td><td><select data-i="${i}">${FT.map(([f, t]) => `<option value="${f}"${(y.r[0] === 'bad' && !(y.s.flags & 4) ? 'kaiu.ttf' : '') === f ? ' selected' : ''}>${t}</option>`).join('')}</select></td></tr>`).join('')}</table></div><p class="small muted" style="margin:6px 0 0">只改文字樣式，文字內容、位置、字高都不變；字寬可能略有不同。</p>`, `<button class="btn" data-ok>${bad ? '替換' : '套用'}</button><button class="btn" data-no>關閉</button>`, { width: 720, onClose: () => res(o) }); x.el.querySelector('[data-ok]').onclick = () => { o = [...x.el.querySelectorAll('[data-i]')].map(q => [L[+q.dataset.i], q.value]).filter(q => q[1]); x.close(); }; x.el.querySelector('[data-no]').onclick = x.close; });
  if (!v || !v.length) return; const tx = new Tx(`替換 ${v.length} 個文字樣式的字型`), ed = new Map(d.tableEdits);
  for (const [{ s }, f] of v) { let t = s.tags.slice(); const i = t.findIndex((c, q) => q % 2 === 0 && c >= 1000); if (i >= 0) t = t.slice(0, i); set(t, 3, f); set(t, 4, ''); const ad = d.tableAdds.STYLE.indexOf(s.tags); if (ad >= 0) { tx.tabs ||= { a: { ...d.tableAdds }, b: { ...d.tableAdds, STYLE: d.tableAdds.STYLE.slice() } }; tx.tabs.b.STYLE[ad] = t; } else ed.set('STYLE|' + s.raw.toUpperCase(), t); }
  tx.edits = { a: d.tableEdits, b: ed }; await commit(tx); msg(`已替換 ${v.length} 個文字樣式的字型。按 Ctrl+S 另存 DXF 後，再給別人開。`, 'res');
}

// ================================================================ 夾點
let gCache = { sel: null, g: [] };
function gripsOf(r) { // 世界座標；fn(nx, ny) → 新 tags（世界座標）
  const t = E.doc.tagsOf(r), z = getN(t, 230, 1) < 0 ? -1 : 1, G = [], clone = () => t.slice();
  const mv = (x, y) => G.push({ x, y, move: true });
  const ptAt = (T, i, nx, ny, s) => { T[i + 1] = num(nx * s); T[i + 3] = num(ny); return T; };
  switch (r.t) {
    case 'LINE': { const i = t.indexOf(10), j = t.indexOf(11), a = [getN(t, 10), getN(t, 20)], b = [getN(t, 11), getN(t, 21)]; void i; void j;
      G.push({ x: a[0], y: a[1], fn: (x, y) => set(set(clone(), 10, num(x)), 20, num(y)), from: b }, { x: b[0], y: b[1], fn: (x, y) => set(set(clone(), 11, num(x)), 21, num(y)), from: a }); mv((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); break; }
    case 'LWPOLYLINE': for (let i = 0; i < t.length; i += 2) if (t[i] === 10 && t[i + 2] === 20) G.push({ x: parseFloat(t[i + 1]) * z, y: parseFloat(t[i + 3]), fn: (x, y) => ptAt(clone(), i, x, y, z) }); break;
    case 'POLYLINE': { let v = false; for (let i = 0; i < t.length; i += 2) { if (t[i] === 0) v = t[i + 1].trim() === 'VERTEX'; if (v && t[i] === 10 && t[i + 2] === 20) G.push({ x: parseFloat(t[i + 1]) * z, y: parseFloat(t[i + 3]), fn: (x, y) => ptAt(clone(), i, x, y, z) }); } break; }
    case 'SPLINE': { const cs = t.includes(11) ? null : 10; if (cs) for (let i = 0; i < t.length; i += 2) if (t[i] === 10 && t[i + 2] === 20) G.push({ x: parseFloat(t[i + 1]), y: parseFloat(t[i + 3]), fn: (x, y) => ptAt(clone(), i, x, y, 1) }); break; }
    case 'CIRCLE': { const x = getN(t, 10) * z, y = getN(t, 20), R = getN(t, 40); mv(x, y); for (const [a, b] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) G.push({ x: x + a * R, y: y + b * R, from: [x, y], rad: true, fn: (p, q) => { const n = Math.hypot(p - x, q - y); return n > 0 ? set(clone(), 40, num(n)) : null; } }); break; }
    case 'ARC': { const x = getN(t, 10), y = getN(t, 20), R = getN(t, 40), a0 = getN(t, 50) * Math.PI / 180, a1 = getN(t, 51) * Math.PI / 180, sw = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI, at = (a) => [x + R * Math.cos(a), y + R * Math.sin(a)]; const P = [at(a0), at(a0 + sw / 2), at(a1)]; mv(x * z, y);
      P.forEach((p, i) => G.push({ x: p[0] * z, y: p[1], fn: (nx, ny) => { const Q = P.slice(); Q[i] = [nx * z, ny]; const g = arc3(...Q); if (!g) return null; const f = (v) => num(((v * 180 / Math.PI) % 360 + 360) % 360), [s, e] = g.sw > 0 ? [g.a0, g.a0 + g.sw] : [g.a0 + g.sw, g.a0]; const n = clone(); set(n, 10, num(g.x)); set(n, 20, num(g.y)); set(n, 40, num(g.r)); set(n, 50, f(s)); set(n, 51, f(e)); return n; } })); break; }
    case 'TEXT': case 'ATTDEF': { const j = getN(t, 72) || getN(t, r.t === 'TEXT' ? 73 : 74); mv((j && getN(t, 72) !== 3 && getN(t, 72) !== 5 ? getN(t, 11) : getN(t, 10)) * z, j && getN(t, 72) !== 3 && getN(t, 72) !== 5 ? getN(t, 21) : getN(t, 20)); break; }
    case 'INSERT': mv(getN(t, 10) * z, getN(t, 20)); break;
    case 'MTEXT': case 'POINT': case 'ELLIPSE': case 'XLINE': case 'RAY': case 'IMAGE': case 'TOLERANCE': mv(getN(t, 10), getN(t, 20)); break;
    case 'LEADER': for (let i = 0; i < t.length; i += 2) if (t[i] === 10 && t[i + 2] === 20) G.push({ x: parseFloat(t[i + 1]), y: parseFloat(t[i + 3]), fn: (x, y) => ptAt(clone(), i, x, y, 1) }); break;
    case 'SOLID': case 'TRACE': case '3DFACE': for (const c of [10, 11, 12, 13]) if (get(t, c) !== undefined) { const s = r.t === '3DFACE' ? 1 : z; G.push({ x: getN(t, c) * s, y: getN(t, c + 10), fn: (x, y) => set(set(clone(), c, num(x * s)), c + 10, num(y)) }); } break;
    default:
  }
  // 聚合線頂點：拉伸時畫出相鄰兩段
  if (/POLYLINE$/.test(r.t)) { const cl = (parseInt(get(t, 70) || '0') & 1) === 1, n = G.length; G.forEach((g, i) => { g.nb = [i || cl ? G[(i + n - 1) % n] : null, i < n - 1 || cl ? G[(i + 1) % n] : null].filter(Boolean); }); }
  for (const g of G) { g.r = r; g.x -= O()[0]; g.y -= O()[1]; if (g.from) g.from = [g.from[0] - O()[0], g.from[1] - O()[1]]; }
  return G;
}
function gripPts() {
  if (!editing() || S.layout != null || !S.sel.size || S.sel.size > 30) return [];
  const k = [...S.sel].join(',') + '|' + E.undo.length + '|' + E.redo.length + '|' + S.D.pk.length;
  if (gCache.sel !== k) { const g = []; for (const i of S.sel) { const e = S.D.ents[i], r = e && E.doc.recs.get(String(e.h).toUpperCase()); if (r && !S.D.layers[e.l]?.locked) g.push(...gripsOf(r)); if (g.length > 2000) break; } gCache = { sel: k, g }; }
  return gCache.g;
}
let active = null;
function gripClick(sx, sy, touch) {
  const ap = touch ? 16 : 7; let best = null, bd = ap;
  for (const g of gripPts()) { const p = toScreen(g.x, g.y), d = Math.hypot(p[0] - sx, p[1] - sy); if (d < bd) { bd = d; best = g; } }
  if (!best) return false; active = best; K.run('EGRIP'); return true;
}
async function gripRun() {
  const g = active; active = null; if (!g) return; const b = [g.x, g.y];
  if (g.move) {
    const recs = [g.r].filter(r => canTransform(r.t, MOVE(1, 1))), gh = ghost(recs);
    S.rubber = (c, p) => { const q = K.ortho(p, b); gh(c, MOVE(q[0] - b[0], q[1] - b[1])); K.rubberLine(c, b, q, lenText(Math.hypot(q[0] - b[0], q[1] - b[1]))); };
    const p = await K.getPoint('移動：指定新位置（可輸入 @dx,dy 或距離）:', { base: b }); if (!p || p.kw) return; S.rubber = null;
    await transformSel(recs, MOVE(p[0] - b[0], p[1] - b[1]), '移動'); return;
  }
  S.rubber = (c, p) => { const q = K.ortho(p, b); if (g.nb) K.rubberPoly(c, [g.nb[0], [q[0], q[1]], g.nb[1]].filter(Boolean).map(v => Array.isArray(v) ? v : [v.x, v.y]), false, null, theme().sel); K.rubberLine(c, g.from || b, q, lenText(Math.hypot(q[0] - (g.from || b)[0], q[1] - (g.from || b)[1]))); };
  const p = await K.getPoint(g.rad ? '指定新的半徑（點位置或輸入數字）:' : '拉伸：指定新位置（可輸入 @dx,dy 或距離）:', { base: b, parse: g.rad ? (t) => +t > 0 ? +t : null : undefined }); if (!p || p.kw) return; S.rubber = null;
  const w = p.val !== undefined ? W([g.from[0] + p.val, g.from[1]]) : W(p), t = g.fn(w[0], w[1]); if (!t) { msg('無法拉伸到這個位置。', 'err'); return; }
  const tx = new Tx('拉伸'); tx.put({ key: g.r.key, t: g.r.t, tags: t, paper: g.r.paper }); await commit(tx);
}

// ================================================================ 存檔與草稿
function output() { // 刪除的物件若還被群組、繪圖順序表引用，一併清掉
  const u = E.doc.serialize(), gone = new Set([...(E.gone || [])].filter(k => !E.doc.recs.has(k))); if (!gone.size) return u;
  const d = new DxfDocLite(u); return d.clean(gone);
}
class DxfDocLite {
  constructor(u) { this.u = u; }
  clean(gone) {
    const u = this.u, S0 = '\nOBJECTS'; let at = -1;
    for (let i = u.length - 9; i > 0; i--) if (u[i] === 10 && u[i + 1] === 79) { let ok = true; for (let k = 0; k < S0.length; k++) if (u[i + k] !== S0.charCodeAt(k)) { ok = false; break; } if (ok) { at = i + 1; break; } }
    if (at < 0) return u; while (u[at] !== 10) at++; at++;
    const t = readTags(u, at, u.length), out = []; let ty = '', ch = false;
    for (let i = 0; i < t.length; i += 2) {
      if (t[i] === 0) ty = t[i + 1].trim();
      const v = t[i + 1].trim().toUpperCase();
      if (ty === 'GROUP' && t[i] === 340 && gone.has(v)) { ch = true; continue; }
      if (ty === 'SORTENTSTABLE' && t[i] === 331 && gone.has(v)) { ch = true; if (t[i + 2] === 5) i += 2; continue; }
      out.push(t[i], t[i + 1]);
    }
    if (!ch) return u; let s = ''; for (let i = 0; i < out.length; i += 2) s += String(out[i]).padStart(3) + '\r\n' + out[i + 1] + '\r\n';
    const b = bytesOf(s), r = new Uint8Array(at + b.length); r.set(u.subarray(0, at)); r.set(b, at); return r;
  }
}
async function save() {
  await E.q; const f = S.file, base = f.name.replace(/\.(dwg|dxf)$/i, '').replace(/_編輯$/, ''), name = base + (f.blank ? '' : '_編輯') + '.dxf', u = output();
  K.download(new Blob([u], { type: 'application/dxf' }), name);
  E.dirty = false; E.restored = false; E.savedAt = E.undo.length; E.savedTx = E.undo[E.undo.length - 1] || null; clearTimeout(E.dt); await draftDel(E.key); syncUI();
  recentSave({ name, size: u.length, buf: u.buffer.slice(0) });
  msg(`已另存 ${name}（${(u.length / 1048576).toFixed(2)} MB，AutoCAD ${VER[E.doc.version] || E.doc.version} DXF）。原檔沒有改動；需要 DWG 時，在 AutoCAD 開啟這個 DXF 再另存 DWG。`, 'res');
}
const VER = { AC1009: 'R12', AC1012: 'R13', AC1014: 'R14', AC1015: '2000', AC1018: '2004', AC1021: '2007', AC1024: '2010', AC1027: '2013', AC1032: '2018' };
async function saveDraft(st) {
  if (!st.dirty || !st.key) return;
  const prev = E; E = st; let u; try { u = output(); } catch { return; } finally { E = prev; }
  st.dp = (st.dp || Promise.resolve()).then(() => st.dirty ? draftPut(st.key, u.buffer, { n: st.undo.length, dwg: !!st.D.info.isDwg }) : 0).catch(() => { }); await st.dp;
}
export async function offerDraft(k, meta) {
  init(k); const key = fkey(), when = new Date(meta.t);
  const a = await new Promise((res) => {
    let r = 'later'; const d = K.dialog('有未儲存的編輯', `<p style="margin:0 0 6px">「${esc(S.file.name)}」上次有 ${meta.n || ''} 個修改沒有存檔（${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}）。</p><p class="small muted" style="margin:0">要接著編輯嗎？原檔沒有被改動。</p>`, '<button class="btn" data-a="yes">還原修改</button><button class="btn" data-a="del">捨棄修改</button><button class="btn" data-a="later">先看原圖</button>', { width: 400, onClose: () => res(r) });
    d.el.querySelectorAll('[data-a]').forEach(b => { b.onclick = () => { r = b.dataset.a; d.close(); }; });
  });
  if (fkey() !== key) return;
  if (a === 'del') { await draftDel(key); msg('已捨棄未儲存的修改。'); return; }
  if (a !== 'yes') { msg('仍保留未儲存的修改，下次開啟這個檔案時會再詢問。'); return; }
  const rec = await draftGet(key); if (!rec) { msg('找不到草稿資料。', 'err'); return; }
  await begin(rec.buf); E.restored = true; E.dirty = true; enter(); msg('已還原上次的修改，可繼續編輯；記得「另存 DXF」。', 'res');
}
export async function newDrawing(k) {
  init(k); const txt = (await import('./blank.js')).default, buf = new TextEncoder().encode(txt).buffer, d = new Date(), p = (v) => String(v).padStart(2, '0');
  const name = `新圖_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.dxf`;
  if (!await loadBuffer(false, { name, size: buf.byteLength, buf, blank: true })) return;
  await begin(null); enter(); msg('已新增空白圖（單位公尺，已建好道路邊線、中心線、管線、人孔、標註文字圖層）。可直接輸入 L 畫線、PL 聚合線、T 文字，座標可用「E,N」輸入。', 'res');
}

// ================================================================ 介面
function opt(v, t, sel) { return `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(t)}</option>`; }
export function syncUI() {
  const on = editing(), chip = $('#editChip');
  if (chip) { chip.hidden = !E; if (E) { chip.textContent = (on ? '編輯中' : '有編輯') + (E.dirty ? `・未存 ${E.undo.length || ''}`.trimEnd() : ''); chip.classList.toggle('dirty', E.dirty); } }
  for (const b of document.querySelectorAll('[data-cmd="EDIT"]')) { b.classList.toggle('on', on); const s = b.querySelector('span'); if (s && b.dataset.lab) s.textContent = on ? '結束編輯' : b.dataset.lab; }
  for (const x of document.querySelectorAll('#epLayer,#epColor,#epLt,#epLw')) x.disabled = !on;
  if (!on) return;
  let p = E.cur; const ids = [...S.sel];
  if (ids.length) { // 顯示選取物件的共同屬性
    const ps = ids.slice(0, 200).map(i => { const r = E.doc.recs.get(String(S.D.ents[i]?.h).toUpperCase()); return r && propsOf(DxfDoc.split(E.doc.tagsOf(r))[0]); }).filter(Boolean);
    if (ps.length) { p = { ...ps[0] }; for (const q of ps) for (const k of ['layer', 'color', 'lt', 'lw']) if (String(q[k]).toUpperCase() !== String(p[k]).toUpperCase()) p[k] = null; }
  }
  const many = (v) => v === null ? opt('', '（多個不同）', true) : '';
  const names = S.D.layers.map(l => l.name).filter(n => E.lay.has(n.toUpperCase())).sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  $('#epLayer').innerHTML = many(p.layer) + names.map(n => opt(n, n, p.layer && n.toUpperCase() === p.layer.toUpperCase())).join('');
  const cols = ['bylayer', 'byblock', 1, 2, 3, 4, 5, 6, 7, 8, 9, 30, 40, 140, 200].map(String), pc = p.color === null ? null : String(p.color);
  $('#epColor').innerHTML = many(p.color) + (pc && !cols.includes(pc) ? opt(pc, pc.startsWith('rgb') ? '全彩' : '色號 ' + pc, true) : '') + cols.map(c => opt(c, COLN[c], c === pc)).join('') + opt('?', '其他色號…');
  $('#epLt').innerHTML = many(p.lt) + ['ByLayer', ...E.lts].map(n => opt(n, n, p.lt && n.toUpperCase() === p.lt.toUpperCase())).join('');
  $('#epLw').innerHTML = many(p.lw) + [-1, -3, 0, 13, 18, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 140, 200].map(v => opt(v, lwName(v), v === p.lw)).join('');
}
function bindUI() {
  for (const [id, w] of [['#epLayer', 'layer'], ['#epColor', 'color'], ['#epLt', 'lt'], ['#epLw', 'lw']]) $(id)?.addEventListener('change', async (e) => {
    let v = e.target.value; if (v === '') return;
    if (v === '?') { const t = await K.textDialog('其他色號', '輸入 AutoCAD 色號 1～255'); v = String(parseInt(t)); if (!(+v >= 1 && +v <= 255)) { if (t) msg('色號要在 1～255 之間。', 'err'); syncUI(); return; } }
    await K.run(`EPROP ${w} ${encodeURIComponent(v)}`); e.target.blur();
  });
  document.addEventListener('selchanged', () => { if (editing()) syncUI(); });
  window.addEventListener('beforeunload', (e) => { if (E && E.dirty) { saveDraft(E); e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && E && E.dirty) { clearTimeout(E.dt); saveDraft(E); } });
}
export const _t = { get E() { return E; }, output: () => output() }; // 測試用

// 給 modify.js 用的內部工具
const core = {
  get K() { return K; }, get E() { return E; }, Tx, commit, W, O, ent, poly, enc, dec, rawLayer, entEnd, transformSel, pickRecs, ghost, step, done, rehandle, hatchFree, arc3, angOf, nextDim, onLayer, styles, textStyle, layerTags, mtx, propsOf, readLayers, syncUI,
};
