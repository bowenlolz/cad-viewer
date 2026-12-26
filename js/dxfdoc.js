// DXF 文件模型：以原始檔案的位元組為準，只重寫改動過的物件，其餘內容（圖層、樣式、配置、物件字典…）原封不動。
// 純運算，不碰畫面；由 edit.js 使用。
const LF = 10, CR = 13;
const latin = (u8, a, b) => { let s = ''; for (let i = a; i < b; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(b, i + 8192))); return s; };
const toBytes = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };

// 數字寫法：完整精度、不用科學記號
export function num(v) {
  if (!isFinite(v)) return '0.0';
  if (Object.is(v, -0)) v = 0;
  let s = String(v);
  if (/e/i.test(s)) s = v.toFixed(16).replace(/0+$/, '');
  return s.includes('.') ? (s.endsWith('.') ? s + '0' : s) : s + '.0';
}

// 從 u8[a..b) 讀出 [碼, 值, 碼, 值…]；值保留原始位元組（一字元一位元組）
export function readTags(u8, a, b) {
  const out = []; let p = a;
  while (p < b) {
    let e = p; while (e < b && u8[e] !== LF) e++;
    const c = parseInt(latin(u8, p, e), 10); p = e + 1;
    e = p; while (e < b && u8[e] !== LF) e++;
    let q = e; if (q > p && u8[q - 1] === CR) q--;
    if (Number.isNaN(c)) break;
    out.push(c, latin(u8, p, q)); p = e + 1;
  }
  return out;
}

export class DxfDoc {
  constructor(buf) {
    this.u8 = new Uint8Array(buf);
    this.recs = new Map();     // key（處理碼）→ {key, t, s, e, tags?, block?}
    this.order = [];           // 模型／圖紙空間物件的繪製順序（含已刪除的）
    this.blocks = new Map();   // 大寫名稱 → {name, s, e, tags?, recs:[rec]}
    this.blockOrder = [];
    this.tableAdds = { LAYER: [], BLOCK_RECORD: [], STYLE: [], DIMSTYLE: [] }; // 新增的表格項目（tags）
    this.tableEdits = new Map(); // 「表格|名稱（大寫）」→ 改過的 tags
    this.scan();
  }
  scan() {
    const u8 = this.u8, n = u8.length;
    let p = 0;
    if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) p = 3;
    this.nl = (() => { for (let i = 0; i < Math.min(n, 400); i++) if (u8[i] === LF) return u8[i - 1] === CR ? '\r\n' : '\n'; return '\n'; })();
    let sec = '', tab = '', cur = null, blk = null, comp = null, wantSec = false, header = '', recStart = 0, curT = '';
    this.sections = []; this.tables = {}; this.version = 'AC1009'; this.handseed = null; this.layers = [];
    this.noHandles = 0; let auto = 0, maxH = 0;
    const trimmed = (a, b) => { while (a < b && (u8[a] === 32 || u8[a] === 9)) a++; while (b > a && (u8[b - 1] === 32 || u8[b - 1] === CR || u8[b - 1] === 9)) b--; return latin(u8, a, b); };
    const code = (a, b) => { let v = 0, neg = false, any = false; for (let i = a; i < b; i++) { const c = u8[i]; if (c === 45) neg = true; else if (c >= 48 && c <= 57) { v = v * 10 + c - 48; any = true; } } return any ? (neg ? -v : v) : NaN; };
    let tabEntry = null;
    const closeRec = (at) => {
      if (tabEntry) { tabEntry.e = at; tabEntry = null; }
      if (!cur) return;
      cur.e = at;
      if (cur.endblk && !cur.endblk.reg) { const b = cur.endblk; b.reg = true; b.e = at; this.blocks.set(b.name.toUpperCase(), b); this.blockOrder.push(b.name.toUpperCase()); }
      if (cur.isBlockHead) { blk = { name: cur.name || '', s: cur.s, e: at, headEnd: at, recs: [], h: cur.h }; }
      cur = null;
    };
    const finish = () => { // 一個完整物件（含複合物件）結束
      if (!comp) return;
      const r = comp; comp = null;
      const rec = { key: '', t: r.t, s: r.s, e: r.e, paper: r.paper };
      if (r.h) { rec.key = r.h.toUpperCase(); } else { rec.key = '?' + (++auto); this.noHandles++; }
      if (r.inBlock) { r.inBlock.recs.push(rec); }
      else { this.recs.set(rec.key, rec); this.order.push(rec.key); }
    };
    while (p < n) {
      const l0 = p; let e = p; while (e < n && u8[e] !== LF) e++;
      const c = code(p, e); let v0 = e + 1, v1 = v0; while (v1 < n && u8[v1] !== LF) v1++;
      p = v1 + 1;
      if (Number.isNaN(c)) continue;
      if (c === 0) {
        const t = trimmed(v0, v1);
        closeRec(l0);
        if (t === 'SECTION') { wantSec = true; continue; }
        if (t === 'ENDSEC') { finish(); if (this.sections.length) { const s = this.sections[this.sections.length - 1]; s.end = l0; s.e = p; } sec = ''; continue; }
        if (t === 'EOF') { finish(); this.eof = l0; break; }
        if (sec === 'TABLES') {
          if (t === 'TABLE') { tab = '?'; }
          else if (t === 'ENDTAB') { if (this.tables[tab]) this.tables[tab].end = l0; tab = ''; }
          else if (tab === 'LAYER' || tab === 'BLOCK_RECORD' || tab === 'LTYPE' || tab === 'STYLE' || tab === 'DIMSTYLE') { tabEntry = { s: l0, e: 0, name: '', h: '' }; (this.tables[tab].entries ||= []).push(tabEntry); }
          continue;
        }
        if (sec === 'BLOCKS' || sec === 'ENTITIES') {
          const part = comp && !comp.closed && ((comp.t === 'POLYLINE' && (t === 'VERTEX' || t === 'SEQEND')) || (comp.attr && (t === 'ATTRIB' || t === 'SEQEND')));
          if (part) { cur = { s: l0, part: true }; curT = t; if (t === 'SEQEND') comp.closed = true; continue; }
          finish();
          if (sec === 'BLOCKS' && t === 'BLOCK') { cur = { s: l0, isBlockHead: true, name: '', h: '' }; curT = t; continue; }
          if (sec === 'BLOCKS' && t === 'ENDBLK') { if (blk) blk.tailS = l0; cur = { s: l0, endblk: blk }; curT = t; continue; }
          cur = { s: l0, main: true }; curT = t;
          comp = { t, s: l0, e: 0, h: '', inBlock: sec === 'BLOCKS' ? blk : null, attr: false, paper: false };
          continue;
        }
        continue;
      }
      if (wantSec && c === 2) { sec = trimmed(v0, v1); this.sections.push({ name: sec, s: l0, body: p, end: n, e: n }); wantSec = false; continue; }
      if (sec === 'HEADER') {
        if (c === 9) { header = trimmed(v0, v1); continue; }
        if (header === '$ACADVER' && c === 1) this.version = trimmed(v0, v1);
        if (header === '$CLAYER' && c === 8) this.clayer = { s: v0, e: v1, v: latin(u8, v0, v1).trim() };
        if (header === '$HANDSEED' && c === 5) this.handseed = { s: v0, e: v1, v: parseInt(trimmed(v0, v1), 16) || 1 };
        continue;
      }
      if (c === 5 || (c === 105 && sec === 'TABLES')) { const h = parseInt(trimmed(v0, v1), 16); if (h > maxH && h < 0xffffffffffff) maxH = h; }
      if (sec === 'TABLES') {
        if (tab === '?' && c === 2) { tab = trimmed(v0, v1); this.tables[tab] = { s: l0, end: 0, entries: [] }; continue; }
        if (tab && this.tables[tab] && !tabEntry && c === 5) this.tables[tab].h = trimmed(v0, v1);
        if (tab && this.tables[tab] && c === 70 && !tabEntry) { this.tables[tab].cnt = { s: v0, e: v1 }; }
        if (tabEntry) { if (c === 2 && !tabEntry.name) tabEntry.name = trimmed(v0, v1); if ((c === 5 && tab !== 'DIMSTYLE' || c === 105) && !tabEntry.h) tabEntry.h = trimmed(v0, v1); }
        continue;
      }
      if (cur) {
        if (cur.isBlockHead) { if (c === 2 && !cur.name) cur.name = trimmed(v0, v1); if (c === 5 && !cur.h) cur.h = trimmed(v0, v1); }
        if (comp && !cur.endblk) {
          comp.e = p;
          if (cur.main) {
            if (c === 5 && !comp.h) comp.h = trimmed(v0, v1);
            else if (c === 66 && curT === 'INSERT' && code(v0, v1) === 1) comp.attr = true;
            else if (c === 67 && code(v0, v1) === 1) comp.paper = true;
          }
        }
      }
    }
    finish();
    this.seed = Math.max(maxH + 1, this.handseed?.v || 1);
    this.r12 = this.version < 'AC1012';
    const br = this.tables.BLOCK_RECORD?.entries?.find(x => x.name.toUpperCase() === '*MODEL_SPACE');
    this.modelOwner = br?.h || null;
  }
  // 沒有處理碼的舊檔（R12）：補上處理碼，之後才能逐一對應物件
  ensureHandles() {
    if (!this.noHandles) return false;
    // 解析器會把 1～幾十號留給固定的表格物件；補上的處理碼從 100（十六進位）起跳，免得相撞而掉物件（例如唯一的圖塊參考）
    if (this.seed < 0x100) this.seed = 0x100;
    const fix = (rec) => {
      const parts = DxfDoc.split(this.tagsOf(rec)); let ch = false;
      for (const p of parts) if (get(p, 5) === undefined) { p.splice(2, 0, 5, this.newHandle()); ch = true; }
      return ch ? { ...rec, key: get(parts[0], 5).trim().toUpperCase(), tags: parts.flat() } : rec;
    };
    const m = new Map(); this.order = this.order.map(k => { const r = fix(this.recs.get(k)); m.set(r.key, r); return r.key; }); this.recs = m;
    for (const [k, b] of this.blocks) { let d = false; const recs = b.recs.map(r => { const q = fix(r); if (q !== r) d = true; return q; }); if (d) this.blocks.set(k, { ...b, recs, dirty: true }); }
    this.noHandles = 0; this.addHandling = !this.handseed;
    return true;
  }
  newHandle() { return (this.seed++).toString(16).toUpperCase(); }
  tagsOf(rec) { return rec.tags || readTags(this.u8, rec.s, rec.e); }
  // 複合物件（聚合線＋頂點、圖塊＋屬性）拆成各自的 tags 陣列
  static split(tags) { const out = []; for (let i = 0; i < tags.length; i += 2) { if (tags[i] === 0) out.push([]); out[out.length - 1].push(tags[i], tags[i + 1]); } return out; }
  layerTags(name) {
    const k = name.toUpperCase();
    if (this.tableEdits.has('LAYER|' + k)) return this.tableEdits.get('LAYER|' + k);
    const e = this.tables.LAYER?.entries?.find(x => x.name.toUpperCase() === k);
    if (e) return readTags(this.u8, e.s, e.e);
    return this.tableAdds.LAYER.find(t => (get(t, 2) || '').toUpperCase() === k) || null;
  }
  // ---- 輸出。only：只輸出這些物件（給畫面即時更新用的小檔）
  serialize(only) {
    const parts = [], nl = this.nl, u8 = this.u8;
    const txt = (s) => parts.push(toBytes(s));
    const raw = (a, b) => { if (b > a) parts.push(u8.subarray(a, b)); };
    const tagsTxt = (t) => { let s = ''; for (let i = 0; i < t.length; i += 2) s += String(t[i]).padStart(3) + nl + t[i + 1] + nl; return s; };
    const put = (r) => { if (r.tags) txt(tagsTxt(r.tags)); else raw(r.s, r.e); };
    let need = null;
    if (only) { // 只帶用得到的圖塊
      need = new Set();
      const visit = (r) => { for (const t of DxfDoc.split(this.tagsOf(r))) { const ty = t[1]; if (ty !== 'INSERT' && ty !== 'DIMENSION' && ty !== 'ACAD_TABLE' && !/DIMENSION/.test(ty)) { if (ty === 'LEADER' || ty === 'MULTILEADER') continue; if (ty !== 'INSERT') continue; } const nm = (get(t, 2) || '').trim().toUpperCase(); if (nm && !need.has(nm)) { need.add(nm); const b = this.blocks.get(nm); if (b) for (const q of b.recs) visit(q); } } };
      for (const r of only) visit(r);
    }
    let last = 0;
    for (const S of this.sections) {
      if (only && (S.name === 'OBJECTS' || S.name === 'THUMBNAILIMAGE' || S.name === 'ACDSDATA')) continue;
      if (!only) raw(last, S.s);
      else if (S.s > 0) txt('  0' + nl + 'SECTION' + nl);
      last = S.e;
      if (S.name === 'HEADER') {
        const ops = []; if (this.handseed) ops.push([this.handseed.s, this.handseed.e, this.seed.toString(16).toUpperCase()]); if (this.clayer && this.newClayer) ops.push([this.clayer.s, this.clayer.e, this.newClayer]);
        if (ops.length) { let at = S.s; ops.sort((a, b) => a[0] - b[0]); for (const [a, b, t] of ops) { raw(at, a); txt(t + nl); at = b + 1; } raw(at, S.e); }
        else if (this.addHandling) { raw(S.s, S.end); txt(`  9${nl}$HANDLING${nl} 70${nl}1${nl}  9${nl}$HANDSEED${nl}  5${nl}${this.seed.toString(16).toUpperCase()}${nl}`); raw(S.end, S.e); }
        else raw(S.s, S.e);
      } else if (S.name === 'TABLES') {
        let at = S.s;
        const ops = [];
        for (const T of ['LAYER', 'BLOCK_RECORD', 'STYLE', 'DIMSTYLE']) {
          const tb = this.tables[T]; if (!tb) continue;
          const add = this.tableAdds[T];
          const gone = T === 'LAYER' ? tb.entries.filter(en => this.tableEdits.get('LAYER|' + en.name.toUpperCase())?.length === 0).length : 0;
          if ((add.length || gone) && tb.cnt) { const v = parseInt(latin(u8, tb.cnt.s, tb.cnt.e), 10) || 0; ops.push([tb.cnt.s, tb.cnt.e, String(Math.max(0, v + add.length - gone))]); }
          if (T !== 'BLOCK_RECORD') for (const en of tb.entries) { const ed = this.tableEdits.get(T + '|' + en.name.toUpperCase()); if (ed) ops.push([en.s, en.e, tagsTxt(ed)]); }
          if (add.length) ops.push([tb.end, tb.end, add.map(tagsTxt).join('')]);
        }
        ops.sort((a, b) => a[0] - b[0]);
        for (const [a, b, s] of ops) { raw(at, a); txt(s); at = b; }
        raw(at, S.e);
      } else if (S.name === 'BLOCKS') {
        raw(S.s, S.body);
        for (const k of this.blockOrder) {
          const b = this.blocks.get(k); if (!b) continue;
          if (need && /^\*(MODEL|PAPER)_SPACE/.test(k) && !b.tags) { raw(b.s, b.headEnd); raw(b.tailS, b.e); continue; }
          if (need && !need.has(k)) continue;
          if (b.tags) { txt(tagsTxt(b.tags)); for (const r of b.recs) put(r); txt(tagsTxt(b.tail)); }
          else if (b.dirty) { raw(b.s, b.headEnd); for (const r of b.recs) put(r); raw(b.tailS, b.e); }
          else raw(b.s, b.e);
        }
        raw(S.end, S.e);
      } else if (S.name === 'ENTITIES') {
        raw(S.s, S.body);
        if (only) for (const r of only) put(r);
        else { // 連續未改動的物件一次複製
          let a = -1, b = -1;
          for (const k of this.order) {
            const r = this.recs.get(k); if (!r) continue;
            if (!r.tags && r.s === b) { b = r.e; continue; }
            if (a >= 0) raw(a, b); a = b = -1;
            if (r.tags) txt(tagsTxt(r.tags)); else { a = r.s; b = r.e; }
          }
          if (a >= 0) raw(a, b);
        }
        raw(S.end, S.e);
      } else raw(S.s, S.e);
    }
    if (only) txt('  0' + nl + 'EOF' + nl); else raw(last, u8.length);
    let size = 0; for (const x of parts) size += x.length;
    const out = new Uint8Array(size); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; }
    return out;
  }
}

// ================================================================ tags 工具
export const get = (t, code, from = 0) => { for (let i = from; i < t.length; i += 2) if (t[i] === code) return t[i + 1]; return undefined; };
export const getN = (t, code, d = 0) => { const v = get(t, code); return v === undefined ? d : parseFloat(v); };
export function set(t, code, val, afterCodes) { // 就地修改；沒有就插在指定碼之後
  for (let i = 0; i < t.length; i += 2) if (t[i] === code) { t[i + 1] = val; return t; }
  let at = t.length;
  if (afterCodes) for (let i = 0; i < t.length; i += 2) if (afterCodes.includes(t[i])) { at = i + 2; if (code !== 100) { /* 取第一個符合 */ } break; }
  t.splice(at, 0, code, val); return t;
}
export const del = (t, code) => { for (let i = t.length - 2; i >= 0; i -= 2) if (t[i] === code) t.splice(i, 2); return t; };

// ================================================================ 幾何變換
// T：{bx,by 基準點, dx,dy 位移, k 比例, a 角度(弧度), m 1|-1 鏡射}；p' = 基準 + 位移 + k·R(a)·diag(1,m)·(p − 基準)
export const MOVE = (dx, dy) => ({ bx: 0, by: 0, dx, dy, k: 1, a: 0, m: 1 });
export function xf(T, x, y) {
  if (T.a === 0 && T.m === 1 && T.k === 1) return [x + T.dx, y + T.dy];
  const u = x - T.bx, v = (y - T.by) * T.m, c = Math.cos(T.a), s = Math.sin(T.a);
  return [T.bx + T.dx + T.k * (c * u - s * v), T.by + T.dy + T.k * (s * u + c * v)];
}
export function xv(T, x, y, k = T.k) { const v = y * T.m, c = Math.cos(T.a), s = Math.sin(T.a); return [k * (c * x - s * v), k * (s * x + c * v)]; }
const flip = (T) => ({ ...T, bx: -T.bx, dx: -T.dx, a: -T.a }); // OCS 鏡射座標系
const R2D = 180 / Math.PI;
const nd = (a) => { a %= 360; if (a < 0) a += 360; return Math.abs(a) < 1e-12 || Math.abs(a - 360) < 1e-12 ? 0 : a; };
const isId = (T) => T.a === 0 && T.m === 1;

const WCS = new Set(['LINE', 'POINT', 'ELLIPSE', 'SPLINE', 'MTEXT', '3DFACE', 'XLINE', 'RAY', 'LEADER', 'DIMENSION', 'MLINE', 'IMAGE', 'WIPEOUT', 'TOLERANCE', 'MULTILEADER', 'ACAD_TABLE', 'HELIX']);
const OCS = new Set(['CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'TEXT', 'ATTRIB', 'ATTDEF', 'INSERT', 'SOLID', 'TRACE', 'HATCH', 'VERTEX', 'SHAPE']);
const MOVE_ONLY = new Set(['MULTILEADER', 'ACAD_TABLE']);
export function canTransform(t, T) {
  if (t === 'ARC_DIMENSION' || t === 'LARGE_RADIAL_DIMENSION') return false;
  if (!WCS.has(t) && !OCS.has(t)) return false;
  return !(MOVE_ONLY.has(t) && !(isId(T) && T.k === 1));
}
// 成對座標：codes 裡的 x 碼與 x+10 的 y 碼
function pts(t, xs, fn) {
  for (let i = 0; i < t.length; i += 2) if (xs.includes(t[i])) {
    let j = i + 2; if (t[j] !== t[i] + 10) { j = -1; for (let q = i + 2; q < t.length && q < i + 8; q += 2) if (t[q] === t[i] + 10) { j = q; break; } }
    if (j < 0) continue;
    const r = fn(parseFloat(t[i + 1]), parseFloat(t[j + 1]), t[i]);
    if (r) { t[i + 1] = num(r[0]); t[j + 1] = num(r[1]); }
  }
}
const scaleCodes = (t, cs, k) => { if (k !== 1) for (let i = 0; i < t.length; i += 2) if (cs.includes(t[i])) t[i + 1] = num(parseFloat(t[i + 1]) * k); };

// 單一物件（非複合）→ 新的 tags；不支援回傳 null
export function transformTags(src, T0, parentZ) {
  const t = src.slice(), type = t[1].trim();
  const ez = parentZ ?? getN(t, 230, 1), ex = getN(t, 210, 0), ey = getN(t, 220, 0);
  if (!canTransform(type, T0)) return null;
  if (OCS.has(type) && (Math.abs(ex) > 1e-6 || Math.abs(ey) > 1e-6)) return null;
  const T = OCS.has(type) && ez < 0 ? flip(T0) : T0;
  const P = (x, y) => xf(T, x, y), V = (x, y) => xv(T, x, y), U = (x, y) => xv(T, x, y, 1);
  const ang = (a) => nd(T.a * R2D + T.m * a), k = T.k;
  switch (type) {
    case 'LINE': pts(t, [10, 11], P); break;
    case 'POINT': pts(t, [10], P); break;
    case '3DFACE': case 'SOLID': case 'TRACE': pts(t, [10, 11, 12, 13], P); break;
    case 'XLINE': case 'RAY': pts(t, [10], P); pts(t, [11], U); break;
    case 'CIRCLE': pts(t, [10], P); scaleCodes(t, [40], k); break;
    case 'ARC': {
      pts(t, [10], P); scaleCodes(t, [40], k);
      const a0 = getN(t, 50), a1 = getN(t, 51);
      if (!isId(T)) { set(t, 50, num(T.m > 0 ? ang(a0) : ang(a1))); set(t, 51, num(T.m > 0 ? ang(a1) : ang(a0))); }
      break;
    }
    case 'LWPOLYLINE':
      pts(t, [10], P); scaleCodes(t, [40, 41, 43], k);
      if (T.m < 0) for (let i = 0; i < t.length; i += 2) if (t[i] === 42) t[i + 1] = num(-parseFloat(t[i + 1]));
      break;
    case 'POLYLINE': scaleCodes(t, [40, 41], k); break;
    case 'VERTEX':
      pts(t, [10], P); scaleCodes(t, [40, 41], k);
      for (let i = 0; i < t.length; i += 2) { if (t[i] === 42 && T.m < 0) t[i + 1] = num(-parseFloat(t[i + 1])); if (t[i] === 50 && !isId(T)) t[i + 1] = num(ang(parseFloat(t[i + 1]))); }
      break;
    case 'TEXT': case 'ATTRIB': case 'ATTDEF': {
      const em = t.indexOf(101);
      if (em >= 0 && em % 2 === 0) { // 多行屬性：後面內嵌一份多行文字
        const hd = transformTags(t.slice(0, em), T0, parentZ), tl = transformTags([0, 'MTEXT', ...t.slice(em + 2)], T0);
        return [...hd, t[em], t[em + 1], ...tl.slice(2)];
      }
      const hj = getN(t, 72), vj = getN(t, type === 'TEXT' ? 73 : 74), just = hj !== 0 || vj !== 0;
      pts(t, [10], P); if (just || getN(t, 11) || getN(t, 21)) pts(t, [11], P);
      scaleCodes(t, [40], k);
      if (!isId(T)) {
        let a = ang(getN(t, 50));
        if (T.m < 0) { // 鏡射後文字仍正向可讀：方向轉 180°，左右對齊互換
          a = nd(a + 180);
          if (hj === 0 || hj === 2) {
            const nj = hj === 0 ? 2 : 0, x = get(t, just ? 11 : 10), y = get(t, just ? 21 : 20);
            set(t, 72, String(nj), [50, 40]);
            if (nj === 0 && vj === 0) { set(t, 10, x); set(t, 20, y); }
            else { set(t, 11, x, [72]); set(t, 21, y, [11]); set(t, 31, '0.0', [21]); }
          }
        }
        set(t, 50, num(a), [40]);
      }
      break;
    }
    case 'MTEXT': {
      const em = t.indexOf(101); // 2018 版多行文字後面另附一份內嵌資料（10＝方向、11＝插入點）
      if (em >= 0 && em % 2 === 0) {
        const tail = t.slice(em), hd = transformTags(t.slice(0, em), T0);
        pts(tail, [11], P); scaleCodes(tail, [40, 41, 42, 43, 44, 45, 46], k);
        if (!isId(T)) { const x = [getN(hd, 11), getN(hd, 21)]; pts(tail, [10], () => x); if (T.m < 0) set(tail, 71, get(hd, 71)); }
        return [...hd, ...tail];
      }
      pts(t, [10], P); scaleCodes(t, [40, 41, 42, 43, 46], k);
      if (!isId(T)) {
        let v;
        if (get(t, 11) !== undefined) v = [getN(t, 11), getN(t, 21)];
        else { const a = getN(t, 50) / R2D; v = [Math.cos(a), Math.sin(a)]; }
        v = U(v[0], v[1]);
        if (T.m < 0) { v = [-v[0], -v[1]]; const at = Math.round(getN(t, 71, 1)); set(t, 71, String(at + [0, 2, 0, -2, 2, 0, -2, 2, 0, -2][at])); }
        del(t, 50);
        if (get(t, 11) !== undefined) { set(t, 11, num(v[0])); set(t, 21, num(v[1])); } else { set(t, 11, num(v[0]), [7, 1]); set(t, 21, num(v[1]), [11]); set(t, 31, '0.0', [21]); }
      }
      break;
    }
    case 'INSERT': {
      pts(t, [10], P);
      if (!isId(T)) set(t, 50, num(ang(getN(t, 50))), [43, 42, 41, 30]);
      if (k !== 1 || T.m < 0) {
        const sx = getN(t, 41, 1) * k, sy = getN(t, 42, 1) * k * T.m, sz = getN(t, 43, 1) * k;
        set(t, 41, num(sx), [30]); set(t, 42, num(sy), [41]); set(t, 43, num(sz), [42]);
        scaleCodes(t, [44], k); scaleCodes(t, [45], k * T.m);
      }
      break;
    }
    case 'ELLIPSE': {
      pts(t, [10], P); pts(t, [11], V);
      if (T.m < 0) { const a = getN(t, 41), b = getN(t, 42, 2 * Math.PI), W = 2 * Math.PI; if (Math.abs(b - a - W) > 1e-9) { set(t, 41, num(W - b)); set(t, 42, num(W - a)); } }
      break;
    }
    case 'SPLINE': pts(t, [10, 11], P); pts(t, [12, 13], U); break;
    case 'LEADER': pts(t, [10], P); pts(t, [211], U); pts(t, [212, 213], V); break;
    case 'TOLERANCE': pts(t, [10], P); pts(t, [11], U); break;
    case 'IMAGE': case 'WIPEOUT': pts(t, [10], P); pts(t, [11, 12], V); break;
    case 'MLINE': pts(t, [10, 11], P); pts(t, [12, 13], U); if (k !== 1) scaleCodes(t, [40, 41], k); break;
    case 'DIMENSION': {
      pts(t, [10, 13, 14, 15, 16], P);
      const To = ez < 0 ? flip(T0) : T0; pts(t, [11], (x, y) => xf(To, x, y));
      if (!isId(T)) for (const c of [50, 53]) { const v = get(t, c); if (v !== undefined) set(t, c, num(ang(parseFloat(v)))); else if (c === 50 && (parseInt(get(t, 70)) & 7) === 0) { const i = lastSub(t, 'AcDbRotatedDimension'); t.splice(i < 0 ? t.length : i, 0, 50, num(ang(0))); } }
      scaleCodes(t, [40, 42], k);
      break;
    }
    case 'ACAD_TABLE': { let seen = false; for (let i = 0; i < t.length; i += 2) if (t[i] === 10 && !seen) { seen = true; const j = i + 2; const r = P(parseFloat(t[i + 1]), parseFloat(t[j + 1])); t[i + 1] = num(r[0]); t[j + 1] = num(r[1]); } break; }
    case 'MULTILEADER': { // 只支援位移
      let ctx = 0;
      for (let i = 0; i < t.length; i += 2) {
        if (t[i] === 300 && /CONTEXT_DATA/.test(t[i + 1])) ctx = 1; else if (t[i] === 301) ctx = 0;
        if (ctx && (t[i] === 10 || t[i] === 12 || t[i] === 110 || t[i] === 15) && t[i + 2] === t[i] + 10) { t[i + 1] = num(parseFloat(t[i + 1]) + T.dx); t[i + 3] = num(parseFloat(t[i + 3]) + T.dy); }
        if (ctx && t[i] === 296 && t[i + 1].trim() === '1') return null; // 圖塊內容的引線含矩陣
      }
      break;
    }
    case 'HATCH': return hatchXf(t, T);
    default: return null;
  }
  return t;
}
const lastSub = (t, name) => { for (let i = 0; i < t.length; i += 2) if (t[i] === 100 && t[i + 1].trim() === name) return i; return -1; };

// 填充線：依邊界結構逐段處理
function hatchXf(t, T) {
  let i = 0; const n = t.length, k = T.k;
  const f = (j) => parseFloat(t[j + 1]);
  const P = () => { const r = xf(T, f(i), f(i + 2)); t[i + 1] = num(r[0]); t[i + 3] = num(r[1]); i += 4; };
  const V = () => { const r = xv(T, f(i), f(i + 2)); t[i + 1] = num(r[0]); t[i + 3] = num(r[1]); i += 4; };
  const to = (c) => { while (i < n && t[i] !== c) i += 2; };
  to(91); const np = Math.round(f(i)); i += 2;
  const arcAng = (a0, a1, cw) => { // 73：1 逆時針、0 順時針（角度以負值存）
    const d = T.a * R2D;
    if (T.m > 0) return cw ? [a0 - d, a1 - d] : [a0 + d, a1 + d];
    return cw ? [d + a0, d + a1] : [a0 - d, a1 - d];
  };
  for (let p = 0; p < np && i < n; p++) {
    to(92); const flag = Math.round(f(i)); i += 2;
    if (flag & 2) {
      let bulge = false;
      while (i < n && t[i] !== 93) { if (t[i] === 72) bulge = f(i) !== 0; i += 2; }
      const nv = Math.round(f(i)); i += 2;
      for (let q = 0; q < nv && i < n; q++) { to(10); P(); if (bulge && t[i] === 42) { if (T.m < 0) t[i + 1] = num(-f(i)); i += 2; } }
    } else {
      to(93); const ne = Math.round(f(i)); i += 2;
      for (let q = 0; q < ne && i < n; q++) {
        to(72); const ty = Math.round(f(i)); i += 2;
        if (ty === 1) { to(10); P(); to(11); P(); }
        else if (ty === 2 || ty === 3) {
          to(10); P(); if (ty === 3) { to(11); V(); to(40); i += 2; } else { to(40); t[i + 1] = num(f(i) * k); i += 2; }
          const i0 = i, i1 = i + 2, i2 = i + 4, cw = f(i2) === 0;
          if (ty === 2) { let [a, b] = arcAng(f(i0), f(i1), cw); const sh = Math.floor(a / 360) * 360; if (!isId(T)) { a -= sh; b -= sh; t[i0 + 1] = num(a); t[i1 + 1] = num(b); } }
          if (T.m < 0) t[i2 + 1] = cw ? '1' : '0';
          i += 6;
        } else if (ty === 4) {
          to(95); const nk = Math.round(f(i)); i += 2; to(96); const nc = Math.round(f(i)); i += 2;
          for (let c = 0; c < nk; c++) { to(40); i += 2; }
          for (let c = 0; c < nc; c++) { to(10); P(); if (t[i] === 42) i += 2; }
          if (t[i] === 97) { const nf = Math.round(f(i)); i += 2; for (let c = 0; c < nf; c++) { to(11); P(); } if (nf) { if (t[i] === 12) V(); if (t[i] === 13) V(); } }
        }
      }
    }
    if (t[i] === 97) { const ns = Math.round(f(i)); i += 2 + 2 * ns; }
  }
  for (; i < n; i += 2) {
    const c = t[i];
    if (c === 52 && !isId(T)) t[i + 1] = num(nd(T.a * R2D + T.m * f(i)));
    else if (c === 41 || c === 49) { if (k !== 1) t[i + 1] = num(f(i) * k); }
    else if (c === 53 && !isId(T)) t[i + 1] = num(nd(T.a * R2D + T.m * f(i)));
    else if (c === 43 && t[i + 2] === 44) { const r = xf(T, f(i), f(i + 2)); t[i + 1] = num(r[0]); t[i + 3] = num(r[1]); i += 2; }
    else if (c === 45 && t[i + 2] === 46) { const r = xv(T, f(i), f(i + 2)); t[i + 1] = num(r[0]); t[i + 3] = num(r[1]); i += 2; }
    else if (c === 98) { const ns = Math.round(f(i)); i += 2; for (let q = 0; q < ns && t[i] === 10; q++) P(); i -= 2; }
    else if (c === 1000 || c === 450) break;
  }
  return t;
}

// 複合物件一起變換
export function transformRec(tags, T) {
  const out = [];
  let ez;
  for (const s of DxfDoc.split(tags)) {
    const ty = s[1].trim();
    if (ty === 'SEQEND') { out.push(...s); continue; }
    if (ty === 'POLYLINE') ez = getN(s, 230, 1);
    const r = transformTags(s, T, ty === 'VERTEX' ? ez : undefined); if (!r) return null;
    for (const v of r) out.push(v);
  }
  return out;
}
// 去掉反應器、擴充字典（複製出來的物件不能沿用原物件的關聯）
export function stripLinks(t) {
  const out = []; let skip = false;
  for (let i = 0; i < t.length; i += 2) {
    if (t[i] === 102 && t[i + 1].trim().startsWith('{')) { skip = true; continue; }
    if (skip) { if (t[i] === 102 && t[i + 1].trim() === '}') skip = false; continue; }
    out.push(t[i], t[i + 1]);
  }
  return out;
}
