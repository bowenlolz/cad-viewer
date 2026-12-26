// 解析 DWG / DXF 並轉成可繪製的幾何資料（在背景執行緒執行，不卡畫面）
import { LibreDwg, Dwg_File_Type } from '../vendor/libredwg/dist/libredwg-web.js';
import createModule from '../vendor/libredwg/wasm/libredwg-web.js';
import { ACI } from './aci.js';
import { DxfDoc, readTags, get, getN } from './dxfdoc.js';

let libPromise = null;
function getLib() {
  if (!libPromise && self.__CADV_WASM_B64) {
    // 離線單檔版：解析元件以 base64 內嵌，不需讀取其他檔案
    const s = atob(self.__CADV_WASM_B64);
    const bin = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bin[i] = s.charCodeAt(i);
    self.__CADV_WASM_B64 = null;
    libPromise = createModule({ wasmBinary: bin }).then(inst => LibreDwg.createByWasmInstance(inst));
  }
  if (!libPromise) {
    const base = new URL('../vendor/libredwg/wasm', import.meta.url).href.replace(/\/$/, '');
    libPromise = LibreDwg.create(base);
  }
  return libPromise;
}

const post = (type, data, transfer) => self.postMessage({ type, ...data }, transfer || []);
const progress = (msg) => post('progress', { msg });

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'open') {
      const res = await openFile(m.buf, m.name, m.encoding || 'auto');
      post('result', { id: m.id, res: res.data }, res.transfer);
    } else if (m.type === 'dxfout') {
      progress('轉換 DXF 中…');
      let copy;
      if (isBinaryDxf(m.buf)) copy = new Uint8Array(binaryDxfToText(m.buf));
      else {
        const lib = await getLib();
        const out = lib.dwg_write_dxf(m.buf);
        if (!out) throw new Error('DWG 轉 DXF 失敗');
        copy = fixEmbedded(new Uint8Array(out), true).slice();
      }
      post('dxf', { id: m.id, bytes: copy }, [copy.buffer]);
    }
  } catch (err) {
    post('error', { id: m.id, msg: (err && err.message) || String(err) });
  }
};

// ---------------------------------------------------------------- 文字編碼
const CP1252_REV = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };

// 函式庫把位元組當成 cp1252 讀進來；先還原成原始位元組
function toBytes(s) {
  let hi = false;
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) out[i] = c;
    else if (c < 0x100) { out[i] = c; hi = true; }
    else { const b = CP1252_REV[c]; if (b === undefined) return null; out[i] = b; hi = true; }
  }
  return hi ? out : null;
}

function collectStrings(root) {
  const refs = []; // [obj, key]
  const seen = new Set();
  const walk = (o) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return;
    if (ArrayBuffer.isView(o)) return;
    seen.add(o);
    if (Array.isArray(o)) {
      for (let i = 0; i < o.length; i++) {
        const v = o[i];
        if (typeof v === 'string') { if (v.length) refs.push([o, i]); } else if (v && typeof v === 'object') walk(v);
      }
    } else {
      for (const k in o) {
        const v = o[k];
        if (typeof v === 'string') { if (v.length) refs.push([o, k]); } else if (v && typeof v === 'object') walk(v);
      }
    }
  };
  walk(root);
  return refs;
}

// ---- 自己解碼：解析元件會照檔頭的 DWGCODEPAGE 解文字，但檔頭常常和內容不符
// （台灣 AutoCAD 2007 以後存的 DXF 內容是 UTF-8，檔頭仍寫 ANSI_950），一旦解錯就無法還原。
// 所以先把每個高位元組原封不動保留成 U+DC80–U+DCFF，整張圖讀完後再判斷編碼。
const rawDecoder = {
  encoding: 'raw',
  decode(b) {
    if (!(b instanceof Uint8Array)) b = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b);
    let n = b.length; while (n && b[n - 1] === 0) n--;
    let s = '';
    for (let i = 0; i < n; i++) { const c = b[i]; s += String.fromCharCode(c < 0x80 ? c : 0xDC00 + c); }
    return s;
  },
};
const RAW_RE = /[\uDC80-\uDCFF]/;
const isHi = (c) => c >= 0xDC80 && c <= 0xDCFF;
// 只含 ASCII 與原始位元組的連續片段 → 位元組；其餘（\U+、\M+ 已轉好的字）維持原樣
function mapRaw(s, fn) {
  if (!RAW_RE.test(s)) return s;
  let out = '', i = 0;
  while (i < s.length) {
    let j = i; const ok = (c) => c < 0x80 || isHi(c);
    if (!ok(s.charCodeAt(i))) { while (j < s.length && !ok(s.charCodeAt(j))) j++; out += s.slice(i, j); i = j; continue; }
    while (j < s.length && ok(s.charCodeAt(j))) j++;
    const b = new Uint8Array(j - i);
    for (let k = i; k < j; k++) b[k - i] = s.charCodeAt(k) & 0xff;
    out += fn(b); i = j;
  }
  return out;
}
const strictDec = new Map(), looseDec = new Map();
function decStrict(enc, b) {
  if (!strictDec.has(enc)) strictDec.set(enc, new TextDecoder(enc, { fatal: true }));
  try { return strictDec.get(enc).decode(b); } catch { return null; }
}
function decLoose(enc, b) {
  if (!looseDec.has(enc)) looseDec.set(enc, new TextDecoder(enc));
  return looseDec.get(enc).decode(b);
}
// 常用字比例：Big5 常用字首位元組 A4–C6；GB2312 一級字 B0–D7 且尾位元組 ≥ A1
function cjkScore(b, st) {
  for (let i = 0; i < b.length; i++) {
    if (b[i] < 0x80) continue;
    const h = b[i], l = b[i + 1];
    if (l === undefined || l < 0x40 || l === 0x7f || l === 0xff || h === 0x80 || h === 0xff) { st.lone++; continue; }
    st.pairs++;
    if (h >= 0xA4 && h <= 0xC6 && (l <= 0x7e || l >= 0xA1)) st.big5++;
    if (h >= 0xB0 && h <= 0xD7 && l >= 0xA1) st.gbk++;
    if (h >= 0xA1 && h <= 0xA3) { st.big5 += l <= 0x7e || l >= 0xA1 ? 0.8 : 0; st.gbk += l >= 0xA1 ? 0.8 : 0; }
    i++;
  }
}
const CP_ENC = { 936: 'gbk', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr' };
function pickEncoding(list, declared) {
  let u8ok = 0, u8bad = 0; const st = { pairs: 0, lone: 0, big5: 0, gbk: 0 };
  const step = Math.max(1, Math.floor(list.length / 4000));
  for (let i = 0; i < list.length; i += step) {
    if (decStrict('utf-8', list[i]) !== null) u8ok++; else u8bad++;
    cjkScore(list[i], st);
  }
  if (u8ok && u8ok / (u8ok + u8bad) > 0.8) return 'utf-8';
  if (declared === 'shift_jis' || declared === 'euc-kr') return declared;
  if (!st.pairs) return declared || 'windows-1252';
  const b5 = st.big5 / st.pairs + (declared === 'big5' ? 0.1 : 0), gb = st.gbk / st.pairs + (declared === 'gbk' ? 0.1 : 0);
  if (Math.max(b5, gb) < 0.45 && !declared) return 'windows-1252';
  return gb > b5 ? 'gbk' : 'big5';
}
// 單一字串：主要編碼 → UTF-8 → 西文單一符號（°±Ø…）→ 仍有壞位元組時只讓壞掉的那個字變 □，其餘照常顯示
function decodeOne(b, base, auto) {
  let r = decStrict(base, b);
  if (r !== null) return r;
  if (auto) {
    if (base !== 'utf-8') { r = decStrict('utf-8', b); if (r !== null) return r; }
    else for (const e of ['big5', 'gbk']) { const st = { pairs: 0, lone: 0, big5: 0, gbk: 0 }; cjkScore(b, st); if (st.pairs && !st.lone && st[e] / st.pairs > 0.7) { r = decStrict(e, b); if (r !== null) return r; } }
    let adj = false; for (let i = 1; i < b.length; i++) if (b[i] >= 0x80 && b[i - 1] >= 0x80) { adj = true; break; }
    if (!adj) return decLoose('windows-1252', b);
  }
  return decLoose(base, b);
}
function fixEncoding(db, mode, codepage) {
  const refs = collectStrings(db).filter(([o, k]) => RAW_RE.test(o[k]) || /[\x80-\xff\u0152-\u2122]/.test(o[k]));
  const raw = [], uni = [];
  for (const r of refs) (RAW_RE.test(r[0][r[1]]) ? raw : uni).push(r);
  const auto = mode === 'auto';
  let enc = mode === 'none' ? 'windows-1252' : mode;
  if (auto) {
    if (!raw.length) enc = 'unicode';
    else { const list = []; for (const [o, k] of raw) mapRaw(o[k], (b) => { if (b.some(x => x >= 0x80)) list.push(b); return ''; }); enc = pickEncoding(list, CP_ENC[codepage] || null); }
  }
  const one = (s) => mapRaw(s, (b) => decodeOne(b, enc, auto));
  let n = 0;
  for (const [o, k] of raw) { o[k] = one(o[k]); n++; }
  // 圖檔本身已存成亂碼（Big5 被當成西文存進 Unicode 檔）→ 還原
  for (const [o, k] of uni) {
    if (mode === 'none') break;
    const b = toBytes(o[k]); if (!b) continue;
    if (!auto) { const r = decStrict(enc, b); if (r !== null) { o[k] = r; n++; } continue; }
    const st = { pairs: 0, lone: 0, big5: 0, gbk: 0 }; cjkScore(b, st);
    if (st.pairs < 2 || st.lone) continue;
    const u8 = decStrict('utf-8', b);
    if (u8 !== null) { o[k] = u8; n++; } else if (st.big5 / st.pairs >= 0.8) { const r = decStrict('big5', b); if (r !== null) { o[k] = r; n++; } }
  }
  return { used: mode === 'none' ? 'none' : enc, count: n, one };
}

// DXF 的「關閉」圖層以負的顏色碼記錄，解析元件會遺失這個資訊，這裡直接讀 TABLES 補回
function fixDxfLayerState(buf, db, one) {
  const u8 = new Uint8Array(buf);
  if (u8.length > 22 && String.fromCharCode(...u8.subarray(0, 18)) === 'AutoCAD Binary DXF') return;
  const limit = Math.min(u8.length, 60 * 1024 * 1024);
  let text = new TextDecoder('windows-1252').decode(u8.subarray(0, limit));
  const ei = text.search(/\r?\n\s*2\r?\nENTITIES\r?\n/);
  if (ei > 0) text = text.slice(0, ei);
  const lines = text.split(/\r?\n/);
  const states = new Map();
  let inLayerTable = false, cur = null;
  // 名稱用和圖面相同的方式解碼，才對得上
  const dec = (s) => { const b = toBytes(s); return b ? one(rawDecoder.decode(b)) : s; };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim(), val = lines[i + 1];
    if (code === '0') {
      if (cur && cur.name != null) states.set(dec(cur.name).toUpperCase(), cur);
      cur = null;
      if (val.trim() === 'TABLE') { inLayerTable = (lines[i + 3] || '').trim() === 'LAYER'; continue; }
      if (val.trim() === 'ENDTAB') { if (inLayerTable) break; continue; }
      if (inLayerTable && val.trim() === 'LAYER') cur = { name: null, color: null, flags: 0 };
    } else if (cur) {
      if (code === '2') cur.name = val.trim();
      else if (code === '62') cur.color = parseInt(val, 10);
      else if (code === '70') cur.flags = parseInt(val, 10);
    }
  }
  if (cur && cur.name != null) states.set(dec(cur.name).toUpperCase(), cur);
  for (const l of db.tables.LAYER?.entries || []) {
    const s = states.get((l.name || '').toUpperCase());
    if (!s) continue;
    if (s.color != null && s.color < 0) { l.off = true; l.colorIndex = -s.color; }
    if (s.flags & 1) l.frozen = true;
    if (s.flags & 4) l.locked = true;
  }
}

// ---------------------------------------------------------------- 主流程
// 二進位 DXF → 文字 DXF（解析元件只讀文字 DXF）；字串保持原始位元組，後面的中文編碼判斷照常運作
const BIN_DXF = 'AutoCAD Binary DXF\r\n\x1a\0';
function isBinaryDxf(buf) {
  if (buf.byteLength < 24) return false;
  const h = new Uint8Array(buf, 0, 22);
  for (let i = 0; i < 22; i++) if (h[i] !== BIN_DXF.charCodeAt(i)) return false;
  return true;
}
function binaryDxfToText(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let p = 22;
  // R13 以後群組碼 2 bytes；R12 以前 1 byte（255 表示後面接 2 bytes）
  const wide = u8[22] === 0 && u8[23] === 0;
  const out = []; let size = 0, chunk = [];
  const enc = new TextEncoder();
  const flush = () => { if (chunk.length) { const b = enc.encode(chunk.join('')); out.push(b); size += b.length; chunk = []; } };
  const pushBytes = (b) => { flush(); out.push(b); size += b.length; };
  const kind = (c) => {
    if (c >= 310 && c <= 319 || c === 1004) return 'bin';
    if (c >= 290 && c <= 299) return 'bool';
    if ((c >= 10 && c <= 59) || (c >= 110 && c <= 149) || (c >= 210 && c <= 239) || (c >= 460 && c <= 469) || (c >= 1010 && c <= 1059)) return 'dbl';
    if ((c >= 60 && c <= 79) || (c >= 170 && c <= 179) || (c >= 270 && c <= 289) || (c >= 370 && c <= 389) || (c >= 400 && c <= 409) || (c >= 1060 && c <= 1070)) return 'i16';
    if ((c >= 90 && c <= 99) || (c >= 420 && c <= 429) || (c >= 440 && c <= 459) || c === 1071) return 'i32';
    if (c >= 160 && c <= 169) return 'i64';
    return 'str';
  };
  while (p < u8.length) {
    let code;
    if (wide) { code = dv.getInt16(p, true); p += 2; }
    else { code = u8[p++]; if (code === 255) { code = dv.getInt16(p, true); p += 2; } }
    const k = kind(code);
    chunk.push(String(code), '\n');
    if (k === 'str') {
      let e = p; while (e < u8.length && u8[e] !== 0) e++;
      flush(); pushBytes(u8.subarray(p, e)); chunk.push('\n'); p = e + 1;
      if (code === 0 && e - p === 0) { /* noop */ }
    } else if (k === 'dbl') { chunk.push(String(dv.getFloat64(p, true)), '\n'); p += 8; }
    else if (k === 'i16') { chunk.push(String(dv.getInt16(p, true)), '\n'); p += 2; }
    else if (k === 'i32') { chunk.push(String(dv.getInt32(p, true)), '\n'); p += 4; }
    else if (k === 'i64') { chunk.push(String(dv.getBigInt64(p, true)), '\n'); p += 8; }
    else if (k === 'bool') { chunk.push(String(u8[p]), '\n'); p += 1; }
    else { const n = u8[p++]; let hx = ''; for (let i = 0; i < n; i++) hx += u8[p + i].toString(16).padStart(2, '0').toUpperCase(); chunk.push(hx, '\n'); p += n; }
    if (chunk.length > 4096) flush();
  }
  flush();
  const res = new Uint8Array(size); let o = 0;
  for (const b of out) { res.set(b, o); o += b.length; }
  return res.buffer;
}
// 圖檔目前的使用者座標系統（UCS）；與世界座標相同時回傳 null
function ucsOf(H) {
  const o = H?.UCSORG, x = H?.UCSXDIR;
  if (!o || !x || !isFinite(o.x) || !isFinite(x.x)) return null;
  const a = Math.atan2(x.y, x.x);
  if (Math.hypot(o.x, o.y) < 1e-9 && Math.abs(a) < 1e-9) return null;
  return { x: o.x, y: o.y, a };
}
// 2018 版起，多行文字後面會多附一段「Embedded Object」（10＝文字方向、11＝插入點），解析元件會誤當成文字本身的
// 插入點，文字跑到原點附近。讀檔前把這段拿掉（本文前半已有完整資料）。
// out＝true：函式庫自己輸出的 DXF 這段 10/11 寫反了；沒有分欄的整段拿掉，有分欄的改回正確順序。
function fixEmbedded(u8, out = false) {
  const n = u8.length, KEY = 'Embedded Object'; let parts = null, last = 0, type = '';
  const eol = (p) => { while (p < n && u8[p] !== 10) p++; return p; };
  const str = (a, b) => { let s = ''; for (let i = a; i < b; i++) s += String.fromCharCode(u8[i]); return s.trim(); };
  for (let i = u8.indexOf(69); i >= 0 && i < n; i = u8.indexOf(69, i + 1)) { // 'E'
    if (u8[i + 1] !== 109 || u8[i + 9] !== 79) continue;
    let ok = true; for (let k = 0; k < KEY.length; k++) if (u8[i + k] !== KEY.charCodeAt(k)) { ok = false; break; }
    if (!ok) continue;
    let a = i - 1; while (a > 0 && u8[a] !== 10) a--; a--; while (a >= 0 && u8[a] !== 10) a--; a++; // 101 那一行開頭
    if (str(a, eol(a)) !== '101') continue;
    // 往前找這個物件的類型與本文的對齊
    let q = a, attach = '1'; type = '';
    for (let g = 0; g < 4000 && q > 0; g++) { // 一次退兩行
      let v = q - 1, s = v; while (s > 0 && u8[s - 1] !== 10) s--; const val = str(s, v); let c1 = s - 1, c0 = c1; while (c0 > 0 && u8[c0 - 1] !== 10) c0--;
      const code = str(c0, c1); q = c0; if (code === '71') attach = val; if (code === '0') { type = val; break; }
    }
    if (type !== 'MTEXT') continue;
    let e = eol(i) + 1; const tags = [];
    while (e < n) { const l = eol(e), v = eol(l + 1), c = parseInt(str(e, l), 10); if (c === 0 || c >= 1000 || Number.isNaN(c)) break; tags.push([c, str(l + 1, v)]); e = v + 1; }
    (parts ||= []).push(u8.subarray(last, a)); last = e;
    const c71 = tags.find(t => t[0] === 71), c72 = tags.find(t => t[0] === 72);
    if (out && c71 && +c71[1] > 0 && +(c72?.[1] ?? 0) > 1) { // 只有一欄等於沒分欄，不寫；型式只有 0～2 有效
      if (+c71[1] > 2) c71[1] = '2';
      const sw = { 10: 11, 20: 21, 30: 31, 11: 10, 21: 20, 31: 30 };
      const P = tags.filter(t => t[0] in sw).map(t => [sw[t[0]], t[1]]).sort((x, y) => x[0] % 10 - y[0] % 10 || 0);
      const by = (c) => P.find(t => t[0] === c);
      const seq = [[101, KEY], [70, attach], by(10), by(20), by(30), by(11), by(21), by(31), ...tags.filter(t => !(t[0] in sw) && t[0] !== 70)].filter(Boolean);
      parts.push(new TextEncoder().encode(seq.map(t => t[0] + '\r\n' + t[1] + '\r\n').join('')));
    }
    i = e - 1;
  }
  if (!parts) return u8;
  parts.push(u8.subarray(last));
  let sz = 0; for (const p of parts) sz += p.length; const r = new Uint8Array(sz); let o = 0; for (const p of parts) { r.set(p, o); o += p.length; }
  return r;
}

// 解析元件讀 DXF 時會漏掉表格、把多重引線的文字讀成亂碼：這兩種直接從原文補
function addDxfExtras(buf, db) {
  const u8 = new Uint8Array(buf), has = (w) => { const c0 = w.charCodeAt(0), c1 = w.charCodeAt(1), c5 = w.charCodeAt(5); for (let i = u8.indexOf(c0); i >= 0; i = u8.indexOf(c0, i + 1)) if (u8[i + 1] === c1 && u8[i + 5] === c5 && u8[i - 1] === 10) { let ok = true; for (let k = 0; k < w.length; k++) if (u8[i + k] !== w.charCodeAt(k)) { ok = false; break; } if (ok && u8[i - 2] !== 0) return true; } return false; };
  const tb = has('ACAD_TABLE'), ml = has('MULTILEADER'), ld = has('LEADER'); if (!tb && !ml && !ld) return;
  const doc = new DxfDoc(buf), byH = new Map(), str = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return rawDecoder.decode(b); };
  const known = new Set((db.entities || []).map(e => String(e.handle).toUpperCase()));
  for (const r of doc.recs.values()) {
    if (r.t === 'ACAD_TABLE' && !known.has(r.key)) {
      const t = readTags(u8, r.s, r.e), col = get(t, 62);
      const e = { type: 'ACAD_TABLE', handle: r.key, ownerBlockRecordSoftId: (get(t, 330) || '').trim(), layer: str(get(t, 8) || '0').trim(), colorIndex: col === undefined ? 256 : parseInt(col), colorName: '', lineType: '', lineweight: 29, lineTypeScale: 1, isVisible: true, isInPaperSpace: r.paper, xdata: [], startPoint: { x: getN(t, 10), y: getN(t, 20), z: 0 }, directionVector: { x: getN(t, 11, 1), y: getN(t, 21), z: 0 }, blockName: str(get(t, 2) || '').trim() };
      db.entities.push(e); for (const b of db.tables.BLOCK_RECORD?.entries || []) if (String(b.handle).toUpperCase() === e.ownerBlockRecordSoftId.toUpperCase() && b.entities && b.entities !== db.entities) b.entities.push(e);
    } else if (r.t === 'MULTILEADER') { const t = readTags(u8, r.s, r.e); const i = t.findIndex((c, q) => q % 2 === 0 && c === 304 && !/^LEADER_LINE\{/.test(t[q + 1])); if (i >= 0) byH.set(r.key, str(t[i + 1])); }
  }
  if (ld) { // 引線：箭頭開關與標註型式名稱
    const L = new Map(), see = (r) => { if (r.t === 'LEADER' && r.s !== undefined) { const t = readTags(u8, r.s, r.e); L.set(r.key, [str(get(t, 3) || '').trim(), (get(t, 71) || '1').trim() !== '0']); } }; for (const r of doc.recs.values()) see(r); for (const b of doc.blocks.values()) for (const r of b.recs) see(r);
    const fx = (l) => { for (const e of l || []) if (e.type === 'LEADER') { const q = L.get(String(e.handle).toUpperCase()); if (q) { e.styleName = q[0]; e.isArrowheadEnabled = q[1]; } } }; fx(db.entities); for (const b of db.tables.BLOCK_RECORD?.entries || []) if (b.entities !== db.entities) fx(b.entities);
  }
  if (byH.size) { const fix = (l) => { for (const e of l || []) if (e.type === 'MULTILEADER') { const s = byH.get(String(e.handle).toUpperCase()); if (s !== undefined) e.textContent = s; } }; fix(db.entities); for (const b of db.tables.BLOCK_RECORD?.entries || []) if (b.entities !== db.entities) fix(b.entities); }
}

// 圖檔裡登記的外部參考（XREF）：圖塊名稱與檔案路徑
function xrefBlocks(lib, ptr, dxf) {
  const out = [];
  try {
    if (dxf) {
      const u8 = new Uint8Array(dxf); let hit = false; // 沒有任何 .dwg / .dxf 路徑就不必細看
      for (let i = u8.indexOf(46); i >= 0 && !hit; i = u8.indexOf(46, i + 1)) { const a = u8[i + 1] | 32, b = u8[i + 2] | 32, c = u8[i + 3] | 32; if (a === 100 && ((b === 119 && c === 103) || (b === 120 && c === 102))) hit = true; }
      if (!hit) return out;
      const str = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return rawDecoder.decode(b); };
      for (const b of new DxfDoc(dxf).blocks.values()) { const t = b.tags || readTags(u8, b.s, b.headEnd); if (parseInt(get(t, 70) || '0') & 4) out.push({ name: str(get(t, 2) || '').trim(), path: str(get(t, 1) || '').trim() }); }
    } else {
      const n = lib.dwg_get_num_objects(ptr);
      for (let i = 0; i < n; i++) {
        const o = lib.dwg_get_object(ptr, i); if (!o || lib.dwg_object_get_fixedtype(o) !== 49) continue;
        const t = lib.dwg_object_to_object_tio(o); if (!t) continue;
        if (lib.dwg_dynapi_entity_data(t, 'blkisxref') || lib.dwg_dynapi_entity_data(t, 'xrefoverlaid')) out.push({ name: lib.dwg_dynapi_entity_data(t, 'name') || '', path: lib.dwg_dynapi_entity_data(t, 'xref_pname') || '' });
      }
    }
  } catch { }
  return out;
}
async function openFile(buf, name, encoding) {
  progress('載入解析元件…');
  const lib = await getLib();
  if (isBinaryDxf(buf)) { progress('轉換二進位 DXF…'); buf = binaryDxfToText(buf); }
  const head = new Uint8Array(buf, 0, Math.min(6, buf.byteLength));
  const magic = String.fromCharCode(...head);
  const isDwg = /^AC\d{4}/.test(magic) || /\.dwg$/i.test(name);
  progress(isDwg ? '解析 DWG 中…' : '解析 DXF 中…');
  const t0 = performance.now();
  if (!isDwg) { const f = fixEmbedded(new Uint8Array(buf)); if (f.buffer !== buf) buf = f.buffer; }
  let ptr;
  try {
    ptr = lib.dwg_read_data(buf, isDwg ? Dwg_File_Type.DWG : Dwg_File_Type.DXF);
  } catch (e) {
    throw new Error('檔案讀取失敗：' + (e.message || e));
  }
  if (ptr == null || ptr === 0) throw new Error('無法讀取此檔案，可能是不支援的版本或檔案已損壞');
  let version = '';
  try { version = lib.dwg_get_version_type(ptr)?.name || ''; } catch { }
  progress('整理圖面資料…');
  // 不讓解析元件依檔頭解碼（見 rawDecoder）
  Object.defineProperty(lib, 'decoder', { configurable: true, get: () => rawDecoder, set() { } });
  let codepage = 0;
  try { codepage = { 23: 950, 41: 950, 31: 936, 39: 936, 22: 932, 38: 932, 24: 949, 40: 949 }[lib.dwg_get_codepage(ptr)] || 0; } catch { }
  const db = lib.convert(ptr);
  db.xrefs = xrefBlocks(lib, ptr, isDwg ? null : buf);
  try { lib.dwg_free(ptr); } catch { }
  if (!isDwg) { try { addDxfExtras(buf, db); } catch { } }
  const tParse = performance.now() - t0;
  progress('處理中文編碼…');
  const encInfo = fixEncoding(db, encoding, codepage);
  if (!isDwg) { try { fixDxfLayerState(buf, db, encInfo.one); } catch { } }
  progress('建立圖形…');
  const built = build(db);
  built.data.info = {
    name, isDwg, version, encoding: encInfo.used, tParse: Math.round(tParse),
    insunits: db.header.INSUNITS ?? 0, insbase: db.header.INSBASE ? [db.header.INSBASE.x || 0, db.header.INSBASE.y || 0] : [0, 0], codepage: db.header.DWGCODEPAGE || (codepage ? 'ANSI_' + codepage : ''), ucs: ucsOf(db.header),
  };
  return built;
}

// ---------------------------------------------------------------- 符號字型對照
const symKind = (f) => { f = f.split(/[\\/]/).pop().replace(/\.\w+$/, '').toLowerCase(); return f === 'symbol' ? 'S' : f === 'wingdings' || f === 'wingding' ? 'W' : /^(am|ai)?gdt(shp)?$/.test(f) ? 'G' : null; };
const SYM = {
  S: Object.fromEntries([...'ABGDEZHQIKLMNXOPRSTUFCYW'].map((c, i) => [c, 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ'[i]]).concat([...'abgdezhqiklmnxoprstufcywVJ'].map((c, i) => [c, 'αβγδεζηθικλμνξοπρστυφχψως\u03d1'[i]]))),
  W: { '\u00fc': '✓', '\u00fe': '☑', '\u00a8': '□', '\u00fd': '☒', '\u00fb': '✗', n: '■', l: '●', u: '◆', q: '❑', o: '□', '\u00a1': '○', '\u00a7': '▪', '\u00e0': '→', '\u00df': '←', '\u00e1': '↑', '\u00e2': '↓', '\u00d8': '➢', J: '☺', '(': '☎', v: '❖' },
  G: { n: '⌀', a: '∠', b: '⟂', c: '⏥', d: '⌓', e: '○', f: '∥', g: '⌭', h: '↗', i: '⌯', j: '⌖', k: '⌒', l: 'Ⓛ', m: 'Ⓜ', o: '□', p: 'Ⓟ', q: '℄', r: '◎', s: 'Ⓢ', t: '⌰', u: '⏤', v: '⌴', w: '⌵', x: '↧', y: '⌲', z: '⌳' },
};
const symChar = (k, c) => { const x = c.charCodeAt(0); if (x >= 0xf020 && x <= 0xf0ff) c = String.fromCharCode(x - 0xf000); return SYM[k][c] || c; };

// ---------------------------------------------------------------- 幾何建立
const LW_TABLE = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];
function lwValue(v) {
  if (v == null) return -1;
  if (v >= 0 && v <= 23) return LW_TABLE[v];
  if (v === 29 || v === -1) return -1; // ByLayer
  if (v === 30 || v === -2) return -2; // ByBlock
  if (v === 31 || v === -3) return -3; // Default
  return v;
}

function build(db) {
  const H = db.header || {};
  const LTSCALE = H.LTSCALE || 1;
  // 每公尺多少圖面單位（只用來決定弧線切多細）：座標像台灣 TM2 就以座標為準，否則看檔頭
  const perM = (() => {
    const a = H.EXTMIN, b = H.EXTMAX;
    if (a && b) for (const k of [1, 1000, 100]) for (const p of [a, b]) { const E = p.x / k, N = p.y / k; if (E > 140000 && E < 360000 && N > 2400000 && N < 2820000) return k; }
    return { 1: 39.37, 2: 3.2808, 4: 1000, 5: 100, 6: 1 }[H.INSUNITS] || 1;
  })();
  // 弧線一整圈切幾段：弦與弧的最大距離約 0.5 mm（大半徑彎道才加密，小弧維持 360）
  const arcDiv = (r) => Math.max(360, Math.min(2880, Math.ceil(2 * Math.PI / Math.sqrt(0.004 / Math.max(1e-9, Math.abs(r) / perM)))));
  // 圖層
  const layers = [];
  const layerIdx = new Map();
  const addLayer = (name, l) => {
    const key = name.toUpperCase();
    if (layerIdx.has(key)) return layerIdx.get(key);
    const ci = l ? l.colorIndex : 7;
    const aci = Math.abs(ci) || 7;
    layers.push({
      name, aci: aci > 255 ? 7 : aci,
      rgb: aci === 7 ? -7 : ACI[aci] ?? 0xffffff,
      off: l ? (!!l.off || ci < 0) : false,
      frozen: l ? !!l.frozen : false, locked: l ? !!l.locked : false,
      lt: l ? (l.lineType || 'Continuous') : 'Continuous',
      lw: l ? lwValue(l.lineweight) : -3, plot: l ? l.plotFlag !== 0 : true,
      count: 0,
    });
    layerIdx.set(key, layers.length - 1);
    return layers.length - 1;
  };
  for (const l of db.tables.LAYER?.entries || []) addLayer(l.name, l);
  addLayer('0', null);
  // 線型
  const ltypes = [{ name: 'Continuous', pat: null }];
  const ltIdx = new Map([['CONTINUOUS', 0]]);
  for (const t of db.tables.LTYPE?.entries || []) {
    const key = (t.name || '').toUpperCase();
    if (ltIdx.has(key)) continue;
    let pat = null;
    if (t.pattern && t.pattern.length > 1 && t.totalPatternLength > 0) {
      pat = t.pattern.map(p => p.elementLength);
    }
    ltypes.push({ name: t.name, pat });
    ltIdx.set(key, ltypes.length - 1);
  }
  const ltOf = (name) => ltIdx.get((name || '').toUpperCase()) ?? 0;
  // 圖塊
  const blocks = new Map(), blocksByHandle = new Map();
  for (const b of db.tables.BLOCK_RECORD?.entries || []) {
    blocks.set((b.name || '').toUpperCase(), b);
    if (b.handle) blocksByHandle.set(String(b.handle).toUpperCase(), b);
  }

  // 輸出緩衝
  // （每個圖面集合——模型、各配置——各自一組，由 runSet 重設）
  let pts, pk, pl, pc, plt, pls, plw, ps, pn, pf, pe, pcx, pcy, prs, prn, rings, texts, ents, pvs, pvi, ins;
  const resetBuffers = () => {
    pts = []; pk = []; pl = []; pc = []; plt = []; pls = []; plw = []; ps = []; pn = []; pf = []; pe = [];
    pcx = []; pcy = []; prs = []; prn = []; rings = []; texts = []; ents = []; pvs = []; pvi = []; ins = [];
  };
  const blockCount = new Map();
  const xrefs = new Map((db.xrefs || []).filter(x => x.name).map(x => [x.name.toUpperCase(), { name: x.name, path: x.path, at: [] }]));
  let countBlocks = true;

  let cur = null; // 目前頂層物件的繪製資訊

  const DEG = 180 / Math.PI;
  const apply = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
  const mul = (A, B) => [
    A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
    A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
  ];
  const ID = [1, 0, 0, 1, 0, 0];
  const ocs = (e, M) => (e.extrusionDirection && e.extrusionDirection.z < -0.5) ? mul(M, [-1, 0, 0, 1, 0, 0]) : M;
  const mScale = (M) => Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;

  // 樣式（圖層/顏色/線型/線寬）解析
  function style(e, ctx) {
    let lname = e.layer || '0';
    let li;
    if (ctx.inBlock && lname === '0') li = ctx.layer;
    else li = layerIdx.has(lname.toUpperCase()) ? layerIdx.get(lname.toUpperCase()) : addLayer(lname, null);
    const L = layers[li];
    let color;
    const ci = e.colorIndex ?? 256;
    if (typeof e.color === 'number' && e.color >= 0 && ci === 256) color = e.color; // 真彩
    else if (ci === 256) color = L.rgb;
    else if (ci === 0) color = ctx.color;
    else { const a = Math.abs(ci); color = a === 7 ? -7 : (ACI[a] ?? 0xffffff); }
    let lt;
    const ln = (e.lineType || '').toUpperCase();
    if (!ln || ln === 'BYLAYER') lt = ltOf(L.lt);
    else if (ln === 'BYBLOCK') lt = ctx.lt;
    else lt = ltOf(ln);
    let lw = lwValue(e.lineweight);
    if (lw === -1) lw = L.lw;
    else if (lw === -2) lw = ctx.lw;
    const lts = (e.lineTypeScale || 1) * ctx.lts;
    return { li, color, lt, lw, lts };
  }

  function bboxUpdate(b, x, y) {
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }

  // 加入折線（local 座標 → M）
  function addPoly(local, closed, M, st, opts = {}) {
    const n = local.length / 2;
    if (n < 1) return;
    if (opts.vi) { pvs.push(pk.length, pvi.length, opts.vi.length); for (const q of opts.vi) pvi.push(q); }
    const start = pts.length / 2;
    for (let i = 0; i < local.length; i += 2) {
      const x = local[i], y = local[i + 1];
      pts.push(M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]);
    }
    pk.push(opts.kind ?? 0); pl.push(st.li); pc.push(st.color); plt.push(st.lt); pls.push(st.lts * LTSCALE); plw.push(st.lw);
    ps.push(start); pn.push(n);
    pf.push((closed ? 1 : 0) | (opts.real ? 2 : 0) | (opts.xline ? 4 : 0) | (opts.alpha ? 8 : 0) | (opts.ray ? 16 : 0));
    pe.push(cur.ent);
    if (opts.center) { const c = apply(M, opts.center[0], opts.center[1]); pcx.push(c[0]); pcy.push(c[1]); } else { pcx.push(NaN); pcy.push(NaN); }
    prs.push(-1); prn.push(0);
    layers[st.li].count++;
  }
  function addFill(ringsLocal, M, st, alpha) {
    if (!ringsLocal.length) return;
    const start = pts.length / 2;
    const rs = rings.length;
    let total = 0;
    for (const r of ringsLocal) {
      const n = r.length / 2;
      if (n < 3) continue;
      for (let i = 0; i < r.length; i += 2) {
        const x = r[i], y = r[i + 1];
        pts.push(M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]);
      }
      rings.push(n); total += n;
    }
    if (!total) return;
    pk.push(1); pl.push(st.li); pc.push(st.color); plt.push(0); pls.push(1); plw.push(st.lw);
    ps.push(start); pn.push(total); pf.push(1 | (alpha ? 8 : 0)); pe.push(cur.ent);
    pcx.push(NaN); pcy.push(NaN); prs.push(rs); prn.push(rings.length - rs);
    layers[st.li].count++;
  }

  // 幾何工具
  function arcPts(cx, cy, r, a0, a1, ccw = true, out = []) {
    let sweep = ccw ? a1 - a0 : a0 - a1;
    while (sweep <= 1e-12) sweep += Math.PI * 2;
    if (sweep > Math.PI * 2 + 1e-9) sweep = Math.PI * 2;
    // 圓用 128 段；弧（管線彎段常用）用較細的 360 段，沿線量測誤差約 1 mm / 40 m
    const full = sweep > Math.PI * 2 - 1e-9;
    const n = Math.max(4, Math.ceil(sweep / (Math.PI * 2) * (full ? 128 : arcDiv(r))));
    for (let i = 0; i <= n; i++) {
      const a = ccw ? a0 + sweep * i / n : a0 - sweep * i / n;
      out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
    return out;
  }
  function bulgePts(x1, y1, x2, y2, b, out) {
    // 不含起點，含終點
    if (!b || Math.abs(b) < 1e-9) { out.push(x2, y2); return; }
    const th = 4 * Math.atan(b);
    const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy);
    if (d < 1e-12) { out.push(x2, y2); return; }
    const h = d / (2 * Math.tan(th / 2));
    const cx = (x1 + x2) / 2 - dy / d * h, cy = (y1 + y2) / 2 + dx / d * h;
    const a0 = Math.atan2(y1 - cy, x1 - cx);
    const rr = Math.hypot(x1 - cx, y1 - cy);
    const n = Math.max(1, Math.ceil(Math.abs(th) / (Math.PI * 2) * arcDiv(rr) / 2)) * 2; // 偶數段：中間點就是弧的中點
    for (let i = 1; i < n; i++) {
      const a = a0 + th * i / n;
      out.push(cx + rr * Math.cos(a), cy + rr * Math.sin(a));
    }
    out.push(x2, y2);
  }
  function bulgeLen(x1, y1, x2, y2, b) {
    const d = Math.hypot(x2 - x1, y2 - y1);
    if (!b || Math.abs(b) < 1e-9) return d;
    const th = 4 * Math.atan(b);
    const r = d / (2 * Math.sin(Math.abs(th) / 2));
    return Math.abs(r * th);
  }
  function bulgeSegArea(x1, y1, x2, y2, b) {
    // 弓形面積（帶號），加到多邊形面積
    if (!b || Math.abs(b) < 1e-9) return 0;
    const th = 4 * Math.atan(b);
    const d = Math.hypot(x2 - x1, y2 - y1);
    const r = d / (2 * Math.sin(Math.abs(th) / 2));
    const seg = 0.5 * r * r * (Math.abs(th) - Math.sin(Math.abs(th)));
    return Math.sign(th) * seg;
  }
  function vertsPath(verts, closed, vi) { // vi：記下每個真正頂點在折線中的位置（鎖點用）
    const out = [];
    if (!verts.length) return out;
    out.push(verts[0].x, verts[0].y); if (vi) vi.push(0);
    const n = verts.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = verts[i], b = verts[(i + 1) % n];
      bulgePts(a.x, a.y, b.x, b.y, a.bulge || 0, out);
      if (vi) vi.push(out.length / 2 - 1);
    }
    return out;
  }
  function vertsLenArea(verts, closed) {
    let len = 0, area = 0;
    const n = verts.length;
    const last = closed ? n : n - 1;
    const X0 = n ? verts[0].x : 0, Y0 = n ? verts[0].y : 0; // 以第一點為原點，避免大座標相減損失精度
    for (let i = 0; i < last; i++) {
      const a = verts[i], b = verts[(i + 1) % n];
      len += bulgeLen(a.x, a.y, b.x, b.y, a.bulge || 0);
    }
    for (let i = 0; i < n; i++) {
      const a = verts[i], b = verts[(i + 1) % n];
      area += (a.x - X0) * (b.y - Y0) - (b.x - X0) * (a.y - Y0);
      area += 2 * bulgeSegArea(a.x, a.y, b.x, b.y, a.bulge || 0);
    }
    return { len, area: Math.abs(area / 2) };
  }
  function ellipsePts(cx, cy, mx, my, ratio, t0, t1) {
    const out = [];
    let sweep = t1 - t0;
    while (sweep <= 1e-12) sweep += Math.PI * 2;
    if (sweep > Math.PI * 2 + 1e-9) sweep = Math.PI * 2;
    const n = Math.max(4, Math.ceil(sweep / (Math.PI * 2) * 180)) * 2;
    const nx = -my * ratio, ny = mx * ratio;
    for (let i = 0; i <= n; i++) {
      const t = t0 + sweep * i / n;
      const c = Math.cos(t), s = Math.sin(t);
      out.push(cx + mx * c + nx * s, cy + my * c + ny * s);
    }
    return out;
  }
  function nurbs(degree, knots, cps, weights, samples) {
    const n = cps.length;
    const p = degree;
    if (!knots || knots.length !== n + p + 1) return null;
    const out = [];
    const lo = knots[p], hi = knots[n];
    if (!(hi > lo)) return null;
    for (let s = 0; s <= samples; s++) {
      let u = lo + (hi - lo) * s / samples;
      if (s === samples) u = hi - 1e-10 * (hi - lo);
      let k = p;
      while (k < n - 1 && u >= knots[k + 1]) k++;
      const d = [];
      for (let j = 0; j <= p; j++) {
        const c = cps[k - p + j], w = weights ? (weights[k - p + j] ?? 1) : 1;
        d.push([c.x * w, c.y * w, w]);
      }
      for (let r = 1; r <= p; r++) {
        for (let j = p; j >= r; j--) {
          const i = k - p + j;
          const den = knots[i + p - r + 1] - knots[i];
          const a = den === 0 ? 0 : (u - knots[i]) / den;
          d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1], (1 - a) * d[j - 1][2] + a * d[j][2]];
        }
      }
      const q = d[p];
      out.push(q[0] / q[2], q[1] / q[2]);
    }
    return out;
  }
  // 只有擬合點的雲形線（DWG）：弦長參數、C2 連續的三次內插，端點用檔案記錄的切線方向（與 AutoCAD 相同作法）
function fitSpline(F, t0, t1) {
  const P = [F[0]]; for (const q of F) { const l = P[P.length - 1]; if (Math.hypot(q.x - l.x, q.y - l.y) > 1e-12) P.push(q); }
  const n = P.length - 1; if (n < 2) return null;
  const h = []; for (let i = 0; i < n; i++) h.push(Math.hypot(P[i + 1].x - P[i].x, P[i + 1].y - P[i].y));
  const solve = (k) => { // 一階導數 m：三對角方程
    const a = new Array(n + 1).fill(0), b = new Array(n + 1).fill(0), c = new Array(n + 1).fill(0), d = new Array(n + 1).fill(0);
    const s = (i) => (P[i + 1][k] - P[i][k]) / h[i], T0 = t0 && Math.hypot(t0.x, t0.y) > 1e-9, T1 = t1 && Math.hypot(t1.x, t1.y) > 1e-9;
    if (T0) { b[0] = 1; d[0] = t0[k] / Math.hypot(t0.x, t0.y); } else { b[0] = 2; c[0] = 1; d[0] = 3 * s(0); }
    if (T1) { b[n] = 1; d[n] = t1[k] / Math.hypot(t1.x, t1.y); } else { b[n] = 2; a[n] = 1; d[n] = 3 * s(n - 1); }
    for (let i = 1; i < n; i++) { a[i] = h[i]; b[i] = 2 * (h[i - 1] + h[i]); c[i] = h[i - 1]; d[i] = 3 * (h[i] * s(i - 1) + h[i - 1] * s(i)); }
    for (let i = 1; i <= n; i++) { const m = a[i] / b[i - 1]; b[i] -= m * c[i - 1]; d[i] -= m * d[i - 1]; }
    const m = new Array(n + 1); m[n] = d[n] / b[n]; for (let i = n - 1; i >= 0; i--) m[i] = (d[i] - c[i] * m[i + 1]) / b[i]; return m;
  };
  const mx = solve('x'), my = solve('y'), out = [], K = 24;
  for (let i = 0; i < n; i++) for (let j = i ? 1 : 0; j <= K; j++) {
    const t = j / K, t2 = t * t, t3 = t2 * t, a = 2 * t3 - 3 * t2 + 1, b = t3 - 2 * t2 + t, c = 3 * t2 - 2 * t3, d = t3 - t2;
    out.push(a * P[i].x + b * h[i] * mx[i] + c * P[i + 1].x + d * h[i] * mx[i + 1], a * P[i].y + b * h[i] * my[i] + c * P[i + 1].y + d * h[i] * my[i + 1]);
  }
  return out;
}

function catmull(fp, closed) {
    const out = [];
    const n = fp.length;
    if (n < 2) return out;
    const P = (i) => closed ? fp[(i + n) % n] : fp[Math.max(0, Math.min(n - 1, i))];
    const segs = closed ? n : n - 1;
    out.push(fp[0].x, fp[0].y);
    for (let i = 0; i < segs; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      for (let t = 1; t <= 16; t++) {
        const s = t / 16, s2 = s * s, s3 = s2 * s;
        out.push(
          0.5 * (2 * p1.x + (-p0.x + p2.x) * s + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * s2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * s3),
          0.5 * (2 * p1.y + (-p0.y + p2.y) * s + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * s2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * s3));
      }
    }
    return out;
  }
  function polyLen(a) { let l = 0; for (let i = 2; i < a.length; i += 2) l += Math.hypot(a[i] - a[i - 2], a[i + 1] - a[i - 1]); return l; }
  function polyArea(a) { let s = 0; const n = a.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n; s += a[2 * i] * a[2 * j + 1] - a[2 * j] * a[2 * i + 1]; } return Math.abs(s / 2); }

  // ---- 文字
  function plainText(s) {
    if (!s) return '';
    s = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
    s = s.replace(/\^([IJM ])/g, (m, c) => c === ' ' ? '^' : c === 'M' ? '' : ' ');
    s = s.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoOkK]/g, '').replace(/%%(\d{3})/g, (m, d) => { d = +d; return { 127: '°', 128: '±', 129: 'Ø', 130: 'Φ', 131: 'Φ', 132: 'Φ', 133: 'Φ' }[d] || (d < 32 || (d > 126 && d < 160) || d > 255 ? '□' : String.fromCharCode(d)); }).replace(/%%%/g, '%');
    return s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  }
  // 引線箭頭大小：物件的標註型式（含個別覆寫），沒有才用檔頭的設定
  const dimSt = new Map(); for (const y of db.tables.DIMSTYLE?.entries || []) dimSt.set(String(y.name || '').toUpperCase(), y);
  const dimAsz = (e) => {
    let oS, oA; for (const x of e.xdata || []) { const v = x.value || []; if (!v.some(q => q.value === 'DSTYLE')) continue; for (let i = 0; i + 1 < v.length; i++) if (v[i].code === 1070 && v[i + 1].code === 1040) { if (v[i].value === 40) oS = v[i + 1].value; if (v[i].value === 41) oA = v[i + 1].value; } }
    const y = dimSt.get(String(e.styleName || '').toUpperCase()); if (oS || oA) return (oA ?? y?.DIMASZ ?? 2.5) * (oS ?? y?.DIMSCALE ?? 1); if (!y) return (H.DIMASZ || 2.5) * (H.DIMSCALE || 1); return (y.DIMASZ ?? H.DIMASZ ?? 2.5) * ((y.DIMSCALE ?? H.DIMSCALE) || 1); };
  // 符號字型（Symbol、Wingdings、GDT）：檔案裡存的是英文字母，沒套用該字型就會看到不相干的字 → 換成對應的符號
  const fontOf = new Map(); for (const y of db.tables.STYLE?.entries || []) { fontOf.set(String(y.name || '').toUpperCase(), symKind(String(y.font || ''))); }
  function mtextPlain(s, sty) {
    if (!s) return '';
    let kind = sty ? fontOf.get(String(sty).toUpperCase()) : null; const stk = [];
    s = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') {
        const n = s[i + 1];
        if (n === undefined) break;
        if (n === 'P') { out += '\n'; i++; }
        else if (n === 'N') { out += '\n'; i++; }
        else if (n === '~') { out += ' '; i++; }
        else if (n === '\\' || n === '{' || n === '}') { out += n; i++; }
        else if ('LlOoKkX'.includes(n)) { i++; }
        else if (n === 'S') {
          const j = s.indexOf(';', i);
          const body = s.slice(i + 2, j < 0 ? s.length : j);
          out += body.replace(/[\^#]/g, '/').replace(/\/\s*$/, '');
          i = j < 0 ? s.length : j;
        } else {
          const j = s.indexOf(';', i);
          if ((n === 'f' || n === 'F') && j > 0) kind = symKind(s.slice(i + 2, j).split('|')[0]);
          i = j < 0 ? i + 1 : j;
        }
      } else if (ch === '{') stk.push(kind);
      else if (ch === '}') { if (stk.length) kind = stk.pop(); }
      else out += kind ? symChar(kind, ch) : ch;
    }
    return plainText(out);
  }
  const charW = (c) => c > 0x2e80 ? 1.0 : 0.62;
  function estWidth(s, h, wf) { let w = 0; for (let i = 0; i < s.length; i++) w += charW(s.charCodeAt(i)); return w * h * wf; }

  function addText(t, M, st) {
    // t: {s, x, y, h, r, wf, ax, ay, lines?, mtext, ww, ls, att, fit}
    const [x, y] = apply(M, t.x, t.y);
    const sc = mScale(M);
    const rotM = Math.atan2(M[1], M[0]);
    const flipped = M[0] * M[3] - M[1] * M[2] < 0;
    const h = t.h * sc;
    if (!(h > 0) || !t.s) return;
    const r = (flipped ? -t.r : t.r) + rotM;
    const lines = t.s.split('\n');
    let wmax = 0;
    for (const l of lines) wmax = Math.max(wmax, estWidth(l, h, t.wf));
    if (t.ww > 0) wmax = Math.min(wmax, t.ww * sc);
    if (t.fit) wmax = t.fit * sc;
    const lh = h * 1.6667 * (t.ls || 1);
    const tot = h + (lines.length - 1) * lh;
    // 文字外框（區域座標）：左下角到右上角
    let x0 = -t.ax * wmax, x1 = x0 + wmax;
    let yTop;
    if (t.mtext) yTop = t.att <= 3 ? 0 : t.att <= 6 ? tot / 2 : tot;
    else yTop = h - t.ay * h; // ay: 0 baseline,0.5 middle,1 top ...
    const y0 = yTop - tot - 0.25 * h, y1 = yTop;
    const c = Math.cos(r), s = Math.sin(r);
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [px, py] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) bboxUpdate(bb, x + px * c - py * s, y + px * s + py * c);
    texts.push({
      s: t.s, x, y, h, r, wf: t.wf || 1, ax: t.ax, ay: t.ay, mt: t.mtext ? 1 : 0, att: t.att || 0,
      ww: t.ww > 0 ? t.ww * sc : 0, ls: t.ls || 1, fit: t.fit ? t.fit * sc : 0,
      l: st.li, c: st.color, e: cur.ent, bb,
    });
    layers[st.li].count++;
  }

  function textEntity(e, tx, M, st) {
    // tx: 含 text, startPoint, endPoint, textHeight, rotation, xScale, halign, valign
    let s = plainText(tx.text ?? e.text);
    if (!s) return;
    { const k = fontOf.get(String(tx.styleName || e.styleName || '').toUpperCase()); if (k) s = [...s].map(c => symChar(k, c)).join(''); }
    const ha = tx.halign || 0, va = tx.valign || 0;
    let p = tx.startPoint || { x: 0, y: 0 };
    const ep = tx.endPoint || e.alignmentPoint;
    let ax = 0, ay = 0, fit = 0, r = tx.rotation || 0;
    if ((ha || va) && ep && !(ha === 3 || ha === 5)) p = ep;
    if (ha === 1) ax = 0.5; else if (ha === 2) ax = 1; else if (ha === 4) { ax = 0.5; ay = 0.5; }
    if (va === 1) ay = -0.25; else if (va === 2) ay = 0.5; else if (va === 3) ay = 1;
    if ((ha === 3 || ha === 5) && ep) {
      const d = Math.hypot(ep.x - p.x, ep.y - p.y);
      if (d > 0) { fit = d; r = Math.atan2(ep.y - p.y, ep.x - p.x); }
    }
    addText({ s, x: p.x, y: p.y, h: tx.textHeight || 1, r, wf: tx.xScale || 1, ax, ay, fit }, M, st);
  }

  function mtextEntity(e, M, st) {
    const s = mtextPlain(e.text, e.styleName);
    if (!s.trim()) return;
    const att = e.attachmentPoint || 1;
    let r = e.rotation || 0;
    if (e.direction && (e.direction.x || e.direction.y)) r = Math.atan2(e.direction.y, e.direction.x);
    const ax = [0, 0, 0.5, 1, 0, 0.5, 1, 0, 0.5, 1][att];
    const p = e.insertionPoint || { x: 0, y: 0 };
    addText({ s, x: p.x, y: p.y, h: e.textHeight || 1, r, wf: 1, ax, ay: 0, mtext: true, att, ww: e.rectWidth || 0, ls: e.lineSpacing || 1 }, M, st);
  }

  // ---- 填充線
  function hatchRings(e) {
    const out = [];
    for (const bp of e.boundaryPaths || []) {
      const r = [];
      if (bp.vertices) {
        const pl = vertsPath(bp.vertices.map(v => ({ x: v.x, y: v.y, bulge: bp.hasBulge ? v.bulge : 0 })), true);
        r.push(...pl);
      } else if (bp.edges) {
        for (const ed of bp.edges) {
          const seg = [];
          if (ed.type === 1) seg.push(ed.start.x, ed.start.y, ed.end.x, ed.end.y);
          else if (ed.type === 2) {
            let a0 = ed.startAngle, a1 = ed.endAngle;
            if (Math.abs(a0) > 12.6 || Math.abs(a1) > 12.6) { a0 /= DEG; a1 /= DEG; }
            if (ed.isCCW === false || ed.isCCW === 0) arcPts(ed.center.x, ed.center.y, ed.radius, -a0, -a1, false, seg);
            else arcPts(ed.center.x, ed.center.y, ed.radius, a0, a1, true, seg);
          } else if (ed.type === 3) {
            let a0 = ed.startAngle, a1 = ed.endAngle;
            if (Math.abs(a0) > 12.6 || Math.abs(a1) > 12.6) { a0 /= DEG; a1 /= DEG; }
            const mx = ed.end.x, my = ed.end.y;
            const ratio = ed.lengthOfMinorAxis || 1;
            if (ed.isCCW === false || ed.isCCW === 0) {
              const p = ellipsePts(ed.center.x, ed.center.y, mx, my, ratio, -a1, -a0);
              const q = []; for (let i = p.length - 2; i >= 0; i -= 2) q.push(p[i], p[i + 1]);
              seg.push(...q);
            } else seg.push(...ellipsePts(ed.center.x, ed.center.y, mx, my, ratio, a0, a1));
          } else if (ed.type === 4) {
            const cps = ed.controlPoints || [];
            const w = cps.map(c => c.weight ?? 1);
            const pp = nurbs(ed.degree, ed.knots, cps, w, Math.max(16, cps.length * 8));
            if (pp) seg.push(...pp);
            else for (const c of (ed.fitDatum || ed.fitPoints || cps)) seg.push(c.x, c.y);
          }
          if (!seg.length) continue;
          // 銜接
          if (r.length >= 2) {
            const lx = r[r.length - 2], ly = r[r.length - 1];
            if (Math.hypot(seg[0] - lx, seg[1] - ly) < 1e-9 * (1 + Math.abs(lx))) seg.splice(0, 2);
          }
          r.push(...seg);
        }
      }
      if (r.length >= 6) out.push(r);
    }
    return out;
  }
  function hatchPattern(e, rs, M, st) {
    const defs = e.definitionLines || [];
    if (!defs.length) return false;
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rs) for (let i = 0; i < r.length; i += 2) bboxUpdate(b, r[i], r[i + 1]);
    const edges = [];
    for (const r of rs) { const n = r.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n; edges.push(r[2 * i], r[2 * i + 1], r[2 * j], r[2 * j + 1]); } }
    const segs = [];
    const BUDGET = 60000;
    let lineCount = 0;
    for (const d of defs) {
      const a = d.angle || 0;
      const ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux;
      const bx = d.base?.x || 0, by = d.base?.y || 0;
      const ox = d.offset?.x || 0, oy = d.offset?.y || 0;
      const dn = ox * nx + oy * ny, du = ox * ux + oy * uy;
      if (Math.abs(dn) < 1e-12) continue;
      let tmin = Infinity, tmax = -Infinity;
      for (const [cx, cy] of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) {
        const t = (cx - bx) * nx + (cy - by) * ny; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t);
      }
      let k0 = Math.floor(tmin / dn), k1 = Math.ceil(tmax / dn);
      if (k0 > k1) [k0, k1] = [k1, k0];
      lineCount += k1 - k0;
      if (lineCount > 4000) return false;
      const dash = (d.dashLengths || []).filter(v => isFinite(v));
      const L = dash.reduce((s, v) => s + Math.abs(v), 0);
      for (let k = k0; k <= k1; k++) {
        const oxk = bx + k * ox, oyk = by + k * oy;
        const ts = [];
        for (let i = 0; i < edges.length; i += 4) {
          const px = edges[i], py = edges[i + 1], qx = edges[i + 2], qy = edges[i + 3];
          const dp = (px - oxk) * nx + (py - oyk) * ny, dq = (qx - oxk) * nx + (qy - oyk) * ny;
          if ((dp > 0) === (dq > 0)) continue;
          const f = dp / (dp - dq);
          const ix = px + (qx - px) * f, iy = py + (qy - py) * f;
          ts.push((ix - oxk) * ux + (iy - oyk) * uy);
        }
        if (ts.length < 2) continue;
        ts.sort((p, q) => p - q);
        for (let i = 0; i + 1 < ts.length; i += 2) {
          const t0 = ts[i], t1 = ts[i + 1];
          if (t1 - t0 < 1e-12) continue;
          if (dash.length > 1 && L > 0 && (t1 - t0) / L < 400) {
            let t = Math.floor(t0 / L) * L;
            let guard = 0;
            while (t < t1 && guard++ < 2000) {
              for (const dl of dash) {
                const len = Math.abs(dl) || L * 0.002;
                const s0 = t, s1 = t + (dl === 0 ? L * 0.002 : Math.abs(dl));
                if (dl >= 0) {
                  const c0 = Math.max(s0, t0), c1 = Math.min(s1, t1);
                  if (c1 > c0) segs.push(oxk + ux * c0, oyk + uy * c0, oxk + ux * c1, oyk + uy * c1);
                }
                t += dl === 0 ? 0 : len;
                if (t >= t1) break;
              }
            }
          } else segs.push(oxk + ux * t0, oyk + uy * t0, oxk + ux * t1, oyk + uy * t1);
          if (segs.length > BUDGET * 4) return false;
        }
      }
    }
    if (!segs.length) return true;
    addPoly(segs, false, M, st, { kind: 2 });
    return true;
  }

  function arrowHead(tip, from, size, M, st) {
    const dx = tip.x - from.x, dy = tip.y - from.y, d = Math.hypot(dx, dy);
    if (d < 1e-12 || !(size > 0)) return;
    const ux = dx / d, uy = dy / d;
    const bx = tip.x - ux * size, by = tip.y - uy * size;
    const w = size / 6;
    addFill([[tip.x, tip.y, bx - uy * w, by + ux * w, bx + uy * w, by - ux * w]], M, st);
  }

  // ---- 物件分派
  function emit(e, M, ctx, depth) {
    if (!e || e.isVisible === false) return;
    const st = style(e, ctx);
    const t = e.type;
    switch (t) {
      case 'LINE': {
        const a = e.startPoint, b = e.endPoint;
        addPoly([a.x, a.y, b.x, b.y], false, M, st, { real: true });
        break;
      }
      case 'LWPOLYLINE': {
        const M2 = ocs(e, M);
        const closed = !!(e.flag & 512); // 解析元件：1 = 有鏡射方向（不是封閉）、512 = 封閉
        const v = e.vertices || [];
        if (v.length === 1) { addPoly([v[0].x, v[0].y], false, M2, st, { kind: 3 }); break; }
        const w = e.constantWidth || 0;
        if (w > 0 && v.length >= 2) {
          // 有寬度的聚合線：以填滿的四邊形呈現（直線段）
          const p = vertsPath(v, closed);
          const rings2 = [];
          for (let i = 2; i < p.length; i += 2) {
            const x1 = p[i - 2], y1 = p[i - 1], x2 = p[i], y2 = p[i + 1];
            const d = Math.hypot(x2 - x1, y2 - y1); if (d < 1e-12) continue;
            const nx = -(y2 - y1) / d * w / 2, ny = (x2 - x1) / d * w / 2;
            rings2.push([x1 + nx, y1 + ny, x2 + nx, y2 + ny, x2 - nx, y2 - ny, x1 - nx, y1 - ny]);
          }
          for (const r of rings2) addFill([r], M2, st);
        }
        { const vi = v.some(q => q.bulge) ? [] : null; addPoly(vertsPath(v, closed, vi), closed, M2, st, { real: !vi, vi }); }
        break;
      }
      case 'POLYLINE2D': case 'POLYLINE3D': case 'POLYLINE': {
        const M2 = t === 'POLYLINE3D' ? M : ocs(e, M);
        const closed = !!(e.flag & 1);
        let v = (e.vertices || []);
        if (e.flag & 4) { const f = v.filter(q => !(q.flag & 16)); if (f.length > 1) v = f; }
        else v = v.filter(q => !(q.flag & 16) || true);
        if (e.flag & (16 | 64)) { // 網格/多面網格：只畫頂點連線
          const loc = []; for (const q of v) { if (q.x !== undefined) loc.push(q.x, q.y); }
          if (loc.length >= 4) addPoly(loc, false, M2, st);
          break;
        }
        const vv = v.map(q => ({ x: q.x, y: q.y, bulge: t === 'POLYLINE3D' ? 0 : (q.bulge || 0) }));
        if (vv.length) { const vi = vv.some(q => q.bulge) ? [] : null; addPoly(vertsPath(vv, closed, vi), closed, M2, st, { real: !vi, vi }); }
        break;
      }
      case 'CIRCLE': {
        const M2 = ocs(e, M); const c = e.center;
        addPoly(arcPts(c.x, c.y, e.radius, 0, Math.PI * 2), true, M2, st, { center: [c.x, c.y] });
        break;
      }
      case 'ARC': {
        const M2 = ocs(e, M); const c = e.center;
        addPoly(arcPts(c.x, c.y, e.radius, e.startAngle, e.endAngle), false, M2, st, { center: [c.x, c.y] });
        break;
      }
      case 'ELLIPSE': {
        const c = e.center, m = e.majorAxisEndPoint;
        let t0 = e.startAngle ?? 0, t1 = e.endAngle ?? Math.PI * 2;
        let M2 = M;
        if (e.extrusionDirection && e.extrusionDirection.z < -0.5) { t0 = -t0; t1 = -t1; [t0, t1] = [t1, t0]; M2 = M; }
        const full = Math.abs(Math.abs(t1 - t0) - Math.PI * 2) < 1e-6;
        addPoly(ellipsePts(c.x, c.y, m.x, m.y, e.axisRatio || 1, t0, t1), full, M2, st, { center: [c.x, c.y] });
        break;
      }
      case 'SPLINE': {
        const cps = e.controlPoints || [];
        let p = null;
        if (cps.length >= 2 && e.knots && e.knots.length) {
          const w = e.weights && e.weights.length === cps.length ? e.weights : cps.map(c => c.weight ?? 1);
          p = nurbs(e.degree || 3, e.knots, cps, w, Math.max(48, cps.length * 20));
        }
        if (!p && e.fitPoints && e.fitPoints.length >= 3 && !(e.flag & 1 && Math.hypot(e.fitPoints[0].x - e.fitPoints[e.fitPoints.length - 1].x, e.fitPoints[0].y - e.fitPoints[e.fitPoints.length - 1].y) < 1e-9)) p = fitSpline(e.fitPoints, e.startTangent, e.endTangent);
        if (!p && e.fitPoints && e.fitPoints.length >= 2) p = catmull(e.fitPoints, !!(e.flag & 1));
        if (!p && cps.length >= 2) { p = []; for (const c of cps) p.push(c.x, c.y); }
        if (p) addPoly(p, !!(e.flag & 1), M, st);
        break;
      }
      case 'POINT': {
        addPoly([e.position.x, e.position.y], false, M, st, { kind: 3 });
        break;
      }
      case 'SOLID': case 'TRACE': {
        const M2 = ocs(e, M);
        const a = e.corner1, b = e.corner2, c = e.corner3, d = e.corner4 || e.corner3;
        if (!a || !b || !c) break;
        addFill([[a.x, a.y, b.x, b.y, d.x, d.y, c.x, c.y]], M2, st);
        break;
      }
      case '3DFACE': {
        const a = e.corner1, b = e.corner2, c = e.corner3, d = e.corner4 || e.corner3;
        if (!a || !b || !c) break;
        addPoly([a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y], true, M, st, { real: true });
        break;
      }
      case 'TEXT': textEntity(e, e, ocs(e, M), st); break;
      case 'ATTRIB': if (!(e.flags & 1)) { const tx = typeof e.text === 'object' && e.text ? e.text : e; textEntity(e, tx, ocs(tx, M), st); } break;
      case 'ATTDEF': if (!ctx.inBlock && !(e.flags & 1)) textEntity(e, { ...(e.text || {}), text: e.tag }, ocs(typeof e.text === 'object' && e.text ? e.text : e, M), st); break;
      case 'MTEXT': mtextEntity(e, M, st); break;
      case 'INSERT': {
        if (depth > 20) break;
        const name = e.name || '';
        if (depth === 0 && countBlocks && name && name[0] !== '*') blockCount.set(name, (blockCount.get(name) || 0) + 1);
        const blk = blocks.get(name.toUpperCase()), xr = xrefs.get(name.toUpperCase());
        const sub = { inBlock: true, layer: st.li, color: st.color, lt: st.lt, lw: st.lw, lts: st.lts };
        if (blk && (blk.entities || xr)) {
          const bp = blk.basePoint || { x: 0, y: 0 };
          const sx = e.xScale ?? 1, sy = e.yScale ?? 1, rot = e.rotation || 0;
          const cc = Math.cos(rot), ss = Math.sin(rot);
          const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
          const Mo = ocs(e, M);
          for (let ri = 0; ri < rows; ri++) for (let ci = 0; ci < cols; ci++) {
            const ix = e.insertionPoint.x + cc * (ci * (e.columnSpacing || 0)) - ss * (ri * (e.rowSpacing || 0));
            const iy = e.insertionPoint.y + ss * (ci * (e.columnSpacing || 0)) + cc * (ri * (e.rowSpacing || 0));
            const L = [cc * sx, ss * sx, -ss * sy, cc * sy, ix - (cc * sx * bp.x - ss * sy * bp.y), iy - (ss * sx * bp.x + cc * sy * bp.y)];
            const Mi = mul(Mo, L);
            if (xr && countBlocks) xr.at.push({ m: Mi, l: st.li });
            for (const be of blk.entities || []) emit(be, Mi, sub, depth + 1);
          }
        }
        for (const a of e.attribs || []) emit(a, M, { ...ctx, inBlock: ctx.inBlock }, depth + 1);
        break;
      }
      case 'DIMENSION': case 'ARC_DIMENSION': case 'LARGE_RADIAL_DIMENSION': {
        const blk = e.name ? blocks.get(e.name.toUpperCase()) : null;
        const sub = { inBlock: true, layer: st.li, color: st.color, lt: st.lt, lw: st.lw, lts: st.lts };
        if (blk && blk.entities && blk.entities.length && depth < 20) {
          for (const be of blk.entities) emit(be, M, sub, depth + 1);
        } else if (e.textPoint) {
          const txt = e.text && e.text !== '<>' ? mtextPlain(e.text) : fmtNum(e.measurement);
          addText({ s: txt, x: e.textPoint.x, y: e.textPoint.y, h: (H.DIMTXT || 2.5) * (H.DIMSCALE || 1), r: e.textRotation || 0, wf: 1, ax: 0.5, ay: 0.5 }, M, st);
        }
        break;
      }
      case 'ACAD_TABLE': {
        const blk = e.blockName ? blocks.get(e.blockName.toUpperCase()) : e.blockRecordHandle ? blocksByHandle.get(String(e.blockRecordHandle).toUpperCase()) : null;
        if (blk && blk.entities && depth < 20) {
          const o = e.startPoint || { x: 0, y: 0 }, bp = blk.basePoint || { x: 0, y: 0 }, dv = e.directionVector; // 表格圖形是以插入點為原點的圖塊
          const dl = dv ? Math.hypot(dv.x, dv.y) : 0, cc = dl ? dv.x / dl : 1, ss = dl ? dv.y / dl : 0;
          M = mul(M, [cc, ss, -ss, cc, o.x - (cc * bp.x - ss * bp.y), o.y - (ss * bp.x + cc * bp.y)]);
          const sub = { inBlock: true, layer: st.li, color: st.color, lt: st.lt, lw: st.lw, lts: st.lts };
          for (const be of blk.entities) emit(be, M, sub, depth + 1);
        }
        break;
      }
      case 'HATCH': case 'MPOLYGON': {
        const M2 = ocs(e, M);
        const rs = hatchRings(e);
        if (!rs.length) break;
        if (e.solidFill === 1 || e.patternName === 'SOLID' || e.gradientFlag === 1) addFill(rs, M2, st);
        else if (!hatchPattern(e, rs, M2, st)) addFill(rs, M2, st, true);
        break;
      }
      case 'LEADER': {
        const v = e.vertices || [];
        if (v.length >= 2) {
          const loc = []; for (const q of v) loc.push(q.x, q.y);
          addPoly(loc, false, M, st, { real: true });
          if (e.isArrowheadEnabled !== false) arrowHead(v[0], v[1], dimAsz(e), M, st);
        }
        break;
      }
      case 'MULTILEADER': {
        const sz = (e.arrowheadSize || 2.5) * (e.contentScale || 1);
        for (const sec of e.leaderSections || []) {
          for (const ll of sec.leaderLines || []) {
            const v = (ll.vertices || []).slice();
            if (sec.lastLeaderLinePoint) v.push(sec.lastLeaderLinePoint);
            if (v.length >= 2) {
              const loc = []; for (const q of v) loc.push(q.x, q.y);
              addPoly(loc, false, M, st, { real: true });
              arrowHead(v[0], v[1], sz, M, st);
            }
          }
          if (sec.lastLeaderLinePoint && sec.doglegVector && e.doglegEnabled !== false) {
            const p = sec.lastLeaderLinePoint, dl = sec.doglegLength || e.doglegLength || 0;
            addPoly([p.x, p.y, p.x + sec.doglegVector.x * dl, p.y + sec.doglegVector.y * dl], false, M, st);
          }
        }
        if (e.textContent && e.textAnchor) {
          const att = e.textAttachmentPoint || 1;
          const r = e.textDirection ? Math.atan2(e.textDirection.y, e.textDirection.x) : (e.textRotation || 0);
          addText({ s: mtextPlain(e.textContent), x: e.textAnchor.x, y: e.textAnchor.y, h: e.textHeight || 2.5, r, wf: 1, ax: [0, 0, 0.5, 1, 0, 0.5, 1, 0, 0.5, 1][att], ay: 0, mtext: true, att, ww: e.textWidth || 0, ls: e.textLineSpacingFactor || 1 }, M, st);
        }
        break;
      }
      case 'MLINE': {
        const v = e.vertices || [];
        if (v.length < 2) break;
        const nl = v[0].lines?.length || e.numberOfLines || 0;
        const closed = !!(e.flags & 2);
        for (let j = 0; j < nl; j++) {
          const loc = [];
          for (const q of v) {
            const off = q.lines?.[j]?.segmentParams?.[0] ?? 0;
            loc.push(q.vertex.x + q.miterDirection.x * off, q.vertex.y + q.miterDirection.y * off);
          }
          addPoly(loc, closed, M, st, { real: true });
        }
        break;
      }
      case 'XLINE': case 'RAY': {
        const p = e.firstPoint || e.position, d = e.unitDirection || e.direction;
        if (!p || !d) break;
        addPoly([p.x, p.y, p.x + d.x, p.y + d.y], false, M, st, t === 'RAY' ? { ray: true } : { xline: true });
        break;
      }
      case 'IMAGE': {
        const u = e.uPixel, v = e.vPixel, o = e.position;
        if (!u || !v || !o) break;
        const W = e.imageSize?.x || 1, Hh = e.imageSize?.y || 1;
        const loc = [];
        for (const [a, b] of [[0, 0], [W, 0], [W, Hh], [0, Hh]]) loc.push(o.x + u.x * a + v.x * b, o.y + u.y * a + v.y * b);
        addPoly(loc, true, M, st);
        break;
      }
      default: break;
    }
  }

  function fmtNum(v) { if (typeof v !== 'number') return ''; return (Math.round(v * 100) / 100).toString(); }

  // ---- 頂層物件屬性
  function entInfo(e, st) {
    const p = {};
    const pt = (q) => q ? [q.x, q.y] : null;
    switch (e.type) {
      case 'LINE': {
        const a = e.startPoint, b = e.endPoint;
        p.start = pt(a); p.end = pt(b);
        p.len = Math.hypot(b.x - a.x, b.y - a.y);
        p.ang = ((Math.atan2(b.y - a.y, b.x - a.x) * DEG) + 360) % 360;
        p.dx = b.x - a.x; p.dy = b.y - a.y;
        break;
      }
      case 'CIRCLE': p.center = pt(e.center); p.r = e.radius; p.len = 2 * Math.PI * e.radius; p.area = Math.PI * e.radius * e.radius; break;
      case 'ARC': {
        p.center = pt(e.center); p.r = e.radius; p.a0 = e.startAngle * DEG; p.a1 = e.endAngle * DEG;
        let sw = e.endAngle - e.startAngle; while (sw <= 0) sw += Math.PI * 2;
        p.sweep = sw * DEG; p.len = sw * e.radius;
        break;
      }
      case 'LWPOLYLINE': case 'POLYLINE2D': case 'POLYLINE3D': {
        let v = e.vertices || [];
        // 雲形線擬合的舊式聚合線：控制點不算（和畫出來的線一致）
        if (e.type !== 'LWPOLYLINE' && (e.flag & 4)) { const f = v.filter(q => !(q.flag & 16)); if (f.length > 1) v = f; }
        const closed = e.type === 'LWPOLYLINE' ? !!(e.flag & 512) : !!(e.flag & 1);
        const r = vertsLenArea(v.map(q => ({ x: q.x, y: q.y, bulge: e.type === 'POLYLINE3D' ? 0 : q.bulge })), closed);
        p.nv = v.length; p.closed = closed; p.len = r.len; p.area = r.area;
        if (e.constantWidth) p.width = e.constantWidth;
        break;
      }
      case 'ELLIPSE': p.center = pt(e.center); p.major = Math.hypot(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y); p.minor = p.major * e.axisRatio;
        { const sw = Math.abs((e.endAngle ?? Math.PI * 2) - (e.startAngle ?? 0)); if (sw < 1e-9 || Math.abs(sw - Math.PI * 2) < 1e-6) p.area = Math.PI * p.major * p.minor; } break;
      case 'SPLINE': p.ncp = (e.controlPoints || []).length; p.nfp = (e.fitPoints || []).length; p.deg = e.degree; break;
      case 'TEXT': p.text = plainText(e.text); p.h = e.textHeight; p.rot = (e.rotation || 0) * DEG; p.style = e.styleName; p.pos = pt(e.startPoint); break;
      case 'MTEXT': p.text = mtextPlain(e.text, e.styleName); p.h = e.textHeight; p.rot = (e.rotation || 0) * DEG; p.style = e.styleName; p.pos = pt(e.insertionPoint); break;
      case 'ATTDEF': p.tag = e.tag; p.prompt = e.prompt; break;
      case 'INSERT':
        p.name = e.name; p.pos = pt(e.insertionPoint); p.sx = e.xScale; p.sy = e.yScale; p.rot = (e.rotation || 0) * DEG;
        if (e.attribs?.length) p.attrs = e.attribs.map(a => [a.tag, plainText(a.text?.text ?? '')]);
        break;
      case 'DIMENSION': p.meas = e.measurement; p.style = e.styleName; if (e.text && e.text !== '<>') p.text = mtextPlain(e.text); break;
      case 'HATCH': {
        p.pattern = e.patternName; p.scale = e.patternScale; p.angle = (e.patternAngle || 0) * DEG;
        let a = 0; for (const r of hatchRings(e)) a += polyArea(r) * 1; p.area = a;
        break;
      }
      case 'POINT': p.pos = pt(e.position); break;
      default: break;
    }
    const ci = e.colorIndex ?? 256;
    let cdesc;
    if (typeof e.color === 'number' && e.color >= 0 && ci === 256) cdesc = 'RGB ' + [(e.color >> 16) & 255, (e.color >> 8) & 255, e.color & 255].join(',');
    else if (ci === 256) cdesc = 'ByLayer'; else if (ci === 0) cdesc = 'ByBlock'; else cdesc = String(Math.abs(ci));
    return {
      t: e.type, h: e.handle, l: st.li, c: cdesc, rgb: st.color,
      lt: e.lineType || 'ByLayer', lw: lwValue(e.lineweight), p,
    };
  }

  // ---- 執行（一個圖面集合：模型空間或某一個配置）
  const top = { inBlock: false, layer: layerIdx.get('0'), color: -7, lt: 0, lw: -3, lts: 1 };
  const layerByHandle = new Map();
  (db.tables.LAYER?.entries || []).forEach(l => { if (l.handle) layerByHandle.set(String(l.handle).toUpperCase(), layerIdx.get((l.name || '').toUpperCase())); });
  function runSet(all, label, paper) {
    resetBuffers();
    const viewports = [];
    const skipped = new Map(); // 無法顯示的物件類型 → 數量
    const total = all.length;
    for (let i = 0; i < total; i++) {
      const e = all[i];
      if (!paper && e.isInPaperSpace) continue;
      if (e.type === 'ATTRIB' || e.type === 'SEQEND' || e.type === 'VERTEX') continue;
      const st = style(e, top);
      const entIdx = ents.length;
      cur = { ent: entIdx };
      const before = pk.length, beforeT = texts.length;
      if (e.type === 'VIEWPORT') {
        if (!paper || e.viewportId === 1 || !(e.width > 0) || !(e.height > 0)) continue;
        if (e.statusBitFlags & 131072) continue; // 視埠關閉
        const c = e.viewportCenter, w = e.width, h = e.height;
        addPoly([c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2, c.x - w / 2, c.y + h / 2], true, ID, st, { real: true });
        let tw = e.viewTwistAngle || 0; if (Math.abs(tw) > 7) tw = tw * Math.PI / 180;
        viewports.push({
          c: [c.x, c.y], w, h, mc: [e.displayCenter?.x ?? 0, e.displayCenter?.y ?? 0], vh: e.viewHeight || h, twist: tw,
          frozen: (e.frozenLayerIds || []).map(hd => layerByHandle.get(String(hd).toUpperCase())).filter(v => v != null),
          layer: st.li,
        });
        ents.push({ t: 'VIEWPORT', h: e.handle, l: st.li, c: 'ByLayer', rgb: st.color, lt: 'ByLayer', lw: -1, p: { center: [c.x, c.y], width: w, height: h, scale: e.viewHeight ? h / e.viewHeight : null } });
        continue;
      }
      try { emit(e, ID, top, 0); } catch (err) { /* 單一物件失敗不影響整張圖 */ }
      if (pk.length === before && texts.length === beforeT && e.type === 'INSERT' && xrefs.has((e.name || '').toUpperCase())) continue; // 外部參考另外列出
      if (pk.length === before && texts.length === beforeT) { skipped.set(e.type || '?', (skipped.get(e.type || '?') || 0) + 1); continue; }
      if (e.type === 'INSERT' && e.insertionPoint) { const q = apply(ocs(e, ID), e.insertionPoint.x, e.insertionPoint.y); ins.push(q[0], q[1], st.li, entIdx); }
      const info = entInfo(e, st);
      if ((e.type === 'SPLINE' || e.type === 'ELLIPSE') && info.p.len == null) {
        // 折線長一定比曲線短；用全部取樣點與隔點取樣兩個長度外推（Richardson），誤差可小好幾個數量級
        let l = 0;
        const seg = (a, b) => Math.hypot(pts[2 * b] - pts[2 * a], pts[2 * b + 1] - pts[2 * a + 1]);
        for (let k = before; k < pk.length; k++) {
          const s0 = ps[k], n0 = pn[k]; let fine = 0, half = 0;
          for (let j = 1; j < n0; j++) fine += seg(s0 + j - 1, s0 + j);
          for (let j = 2; j < n0; j += 2) half += seg(s0 + j - 2, s0 + j);
          l += n0 > 8 && n0 % 2 === 1 ? fine + (fine - half) / 3 : fine;
        }
        info.p.len = l;
      }
      ents.push(info);
      if (i % 5000 === 0) progress(`${label}… ${Math.round(i / total * 100)}%`);
    }

    // ---- 範圍與原點平移
    const n = pk.length;
    const ext = [Infinity, Infinity, -Infinity, -Infinity];
    const P = new Float64Array(pts);
    const pb = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      const s0 = ps[i], cnt = pn[i];
      for (let j = 0; j < cnt; j++) bboxUpdate(b, P[2 * (s0 + j)], P[2 * (s0 + j) + 1]);
      pb.set(b, i * 4);
      if (!(pf[i] & (4 | 16))) { bboxUpdate(ext, b[0], b[1]); bboxUpdate(ext, b[2], b[3]); }
    }
    for (const t of texts) { bboxUpdate(ext, t.bb[0], t.bb[1]); bboxUpdate(ext, t.bb[2], t.bb[3]); }
    if (!isFinite(ext[0])) { ext[0] = ext[1] = 0; ext[2] = ext[3] = 100; }
    const ox = (ext[0] + ext[2]) / 2, oy = (ext[1] + ext[3]) / 2;
    const diag = Math.hypot(ext[2] - ext[0], ext[3] - ext[1]) || 100;
    // 建構線 / 射線延伸
    for (let i = 0; i < n; i++) {
      if (!(pf[i] & (4 | 16))) continue;
      const s0 = ps[i];
      const x = P[2 * s0], y = P[2 * s0 + 1], dx = P[2 * s0 + 2] - x, dy = P[2 * s0 + 3] - y;
      const d = Math.hypot(dx, dy) || 1, big = diag * 20;
      const ux = dx / d * big, uy = dy / d * big;
      if (pf[i] & 4) { P[2 * s0] = x - ux; P[2 * s0 + 1] = y - uy; }
      P[2 * s0 + 2] = x + ux; P[2 * s0 + 3] = y + uy;
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      bboxUpdate(b, P[2 * s0], P[2 * s0 + 1]); bboxUpdate(b, P[2 * s0 + 2], P[2 * s0 + 3]);
      pb.set(b, i * 4);
    }
    for (let i = 0; i < P.length; i += 2) { P[i] -= ox; P[i + 1] -= oy; }
    for (let i = 0; i < n; i++) { pb[4 * i] -= ox; pb[4 * i + 1] -= oy; pb[4 * i + 2] -= ox; pb[4 * i + 3] -= oy; }
    const CX = new Float64Array(pcx), CY = new Float64Array(pcy);
    for (let i = 0; i < n; i++) { CX[i] -= ox; CY[i] -= oy; }
    for (const t of texts) { t.x -= ox; t.y -= oy; t.bb[0] -= ox; t.bb[1] -= oy; t.bb[2] -= ox; t.bb[3] -= oy; }
    const INS = new Float64Array(ins); for (let i = 0; i < INS.length; i += 4) { INS[i] -= ox; INS[i + 1] -= oy; }
    for (const v of viewports) { v.c[0] -= ox; v.c[1] -= oy; }
    const set = {
      pts: P, pk: new Uint8Array(pk), pl: new Int32Array(pl), pc: new Int32Array(pc), plt: new Int32Array(plt),
      pls: new Float64Array(pls), plw: new Int16Array(plw), ps: new Int32Array(ps), pn: new Int32Array(pn),
      pf: new Uint8Array(pf), pe: new Int32Array(pe), pb, pcx: CX, pcy: CY, prs: new Int32Array(prs), prn: new Int32Array(prn),
      rings: new Int32Array(rings), texts, ents, skipped: [...skipped.entries()].sort((a, b) => b[1] - a[1]),
      origin: [ox, oy], ext: [ext[0] - ox, ext[1] - oy, ext[2] - ox, ext[3] - oy], viewports,
      pvs: new Int32Array(pvs), pvi: new Int32Array(pvi), ins: INS,
    };
    const transfer = [P.buffer, pb.buffer, CX.buffer, CY.buffer, set.pk.buffer, set.pl.buffer, set.pc.buffer, set.plt.buffer, set.pls.buffer, set.plw.buffer, set.ps.buffer, set.pn.buffer, set.pf.buffer, set.pe.buffer, set.prs.buffer, set.prn.buffer, set.rings.buffer];
    return { set, transfer, total };
  }

  // 模型空間
  // 模型空間：只取屬於 *Model_Space 的物件（有些 DXF 會把配置裡的物件也列在 entities）
  const modelBR = (db.tables.BLOCK_RECORD?.entries || []).find(b => (b.name || '').toUpperCase() === '*MODEL_SPACE');
  const modelH = modelBR?.handle ? String(modelBR.handle).toUpperCase() : null;
  const paperH = new Set((db.tables.BLOCK_RECORD?.entries || []).filter(b => /^\*PAPER_SPACE/i.test(b.name || '')).map(b => String(b.handle).toUpperCase()));
  const modelList = (db.entities || []).filter(e => {
    const o = e.ownerBlockRecordSoftId != null ? String(e.ownerBlockRecordSoftId).toUpperCase() : null;
    if (o && paperH.has(o)) return false;
    if (o && modelH && o !== modelH && o !== '0') return false;
    return true;
  });
  const model = runSet(modelList, '建立圖形', false);
  countBlocks = false;
  // 配置（圖紙空間）：每個配置的內容在對應的 *Paper_Space 圖塊
  const layoutObjs = (db.objects?.LAYOUT || []).filter(l => (l.layoutName || '').toUpperCase() !== 'MODEL').sort((a, b) => (a.tabOrder || 0) - (b.tabOrder || 0));
  const brByLayout = new Map();
  for (const b of db.tables.BLOCK_RECORD?.entries || []) if (b.layout) brByLayout.set(String(b.layout).toUpperCase(), b);
  const layoutSets = [];
  const transfer = [...model.transfer];
  for (const L of layoutObjs) {
    const br = brByLayout.get(String(L.handle).toUpperCase());
    const list = br?.entities || [];
    if (!list.length) { layoutSets.push({ name: L.layoutName, empty: true }); continue; }
    try {
      const r = runSet(list, `建立配置「${L.layoutName}」`, true);
      const lim = [L.minLimit, L.maxLimit];
      const ok = lim[0] && lim[1] && Math.abs(lim[0].x) < 1e15 && lim[1].x > lim[0].x && lim[1].y > lim[0].y;
      r.set.paper = ok ? [lim[0].x - r.set.origin[0], lim[0].y - r.set.origin[1], lim[1].x - r.set.origin[0], lim[1].y - r.set.origin[1]] : null;
      r.set.name = L.layoutName;
      layoutSets.push(r.set);
      transfer.push(...r.transfer);
    } catch (err) { layoutSets.push({ name: L.layoutName, empty: true, error: String(err.message || err) }); }
  }
  const data = Object.assign(model.set, {
    layers, ltypes, xrefs: [...xrefs.values()], blockCount: [...blockCount.entries()].sort((a, b) => b[1] - a[1]),
    layouts: layoutSets.map(l => l.name), layoutSets, entTotal: model.total,
  });
  return { data, transfer };
}
