// 墨線 — AutoCAD 經典介面的 DWG / DXF 檢視器
import { ACI } from './aci.js';
import { initCommands } from './commands.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- 設定
const store = {
  get(k, d) { try { const v = localStorage.getItem('cadv:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) {
    try { localStorage.setItem('cadv:' + k, JSON.stringify(v)); return true; }
    catch {
      // 瀏覽器儲存空間已滿：提醒使用者，避免以為標註、點位已經存好
      const now = Date.now();
      if (!store._warn || now - store._warn > 60000) { store._warn = now; try { msg('⚠ 瀏覽器儲存空間已滿，這次的標註 / 點位 / 設定可能沒有保存。可在「選項」清除舊圖檔的資料，或先匯出 DXF / CSV 備份。', 'err'); } catch { } }
      return false;
    }
  },
};
export const settings = Object.assign({ v: 2,
  theme: 'gray', crosshair: 5, dyn: true, osnapModes: { end: true, mid: true, cen: true, qua: false, int: true, nod: true, ins: true, nea: false },
  grid: false, ortho: false, osnap: true, lwt: false, encoding: 'auto', wheelInvert: false, textScale: 1, autoContrast: true,
}, (() => { const o = store.get('settings', {}); if (o.v !== 2) { delete o.theme; o.v = 2; } return o; })());
export function saveSettings() { store.set('settings', settings); }

export const THEMES = {
  dark: { bg: '#000000', fg: '#ffffff', grid: '#262626', grid2: '#3a3a3a', cross: '#ffffff', snap: '#ffd400', mk: '#ff3b30', sel: '#5aa0ff' },
  gray: { bg: '#212830', fg: '#ffffff', grid: '#283039', grid2: '#333d49', cross: '#ffffff', snap: '#ffd400', mk: '#ff4d40', sel: '#3d9bff' },
  light: { bg: '#ffffff', fg: '#000000', grid: '#ececec', grid2: '#d6d6d6', cross: '#000000', snap: '#d48a00', mk: '#e00000', sel: '#0060ff' },
  blue: { bg: '#0d3b7a', fg: '#eaf3ff', grid: '#164a90', grid2: '#2058a2', cross: '#ffffff', snap: '#ffe066', mk: '#ff5a4f', sel: '#ffe066', mono: '#dcebff' },
  print: { bg: '#ffffff', fg: '#000000', grid: '#fff', grid2: '#fff', cross: '#000', snap: '#000', mk: '#e00000', sel: '#000', mono: '#000000' },
};

// ---------------------------------------------------------------- 狀態
export const S = {
  D: null,                 // 目前圖檔
  file: null,              // {name, size, buf}
  view: { cx: 0, cy: 0, s: 1, r: 0 },
  layout: null,
  W: 0, H: 0, dpr: 1,
  sel: new Set(),          // 選取的頂層物件
  markups: [], redo: [],
  xrefs: [],               // 套疊的底圖（外部參考）
  units: 'mm',
  mouse: null,             // {sx, sy} 螢幕座標
  snap: null,              // 目前鎖點
  rubber: null,            // 指令預覽繪製函式
  winSel: null,            // 視窗選取 {x0,y0,x1,y1}
  viewStack: [],
  panMode: false,
  touch: matchMedia('(pointer: coarse)').matches,
  ios: /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  hover: -1, pendingInfo: null,
};

const cv = $('#cv'), ov = $('#ov'), viewEl = $('#view');
const ctx = cv.getContext('2d', { alpha: false });
const octx = ov.getContext('2d');
const hist = $('#cmdhist'), promptEl = $('#prompt'), cmdin = $('#cmdin');

// ---------------------------------------------------------------- 指令列輸出
export function msg(text, cls) {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  d.textContent = text;
  hist.appendChild(d);
  while (hist.childElementCount > 400) hist.firstElementChild.remove();
  hist.scrollTop = hist.scrollHeight;
}
export function setPrompt(p) { promptEl.textContent = p; }

// ---------------------------------------------------------------- 單位
export const UNIT_M = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 };
export const fmt = (v, d = 4) => (v == null || !isFinite(v)) ? '-' : (Math.abs(v) < 1e-12 ? 0 : v).toFixed(d);
export const fmtN = (v, d = 2) => (v == null || !isFinite(v)) ? '-' : Number(v.toFixed(d)).toLocaleString('zh-TW', { maximumFractionDigits: d, minimumFractionDigits: d });
// 長度換算係數（公尺 / 圖面單位），含比例校正；座標換算不受校正影響
export const LENK = () => UNIT_M[S.units] * (S.calib || 1);
export function lenText(v) {
  const m = v * LENK();
  return `${fmt(v)}（= ${fmtN(m, 3)} m = ${fmtN(m / 0.30303, 2)} 台尺）`;
}
export function areaText(v) {
  const k = LENK();
  const m2 = v * k * k;
  return `${fmt(v)}（= ${fmtN(m2, 3)} m² = ${fmtN(m2 / 3.305785, 3)} 坪）`;
}
export function lenShort(v) { const m = v * LENK(); return m >= 1 ? `${fmtN(m, 3)} m` : `${fmtN(m * 100, 1)} cm`; }
export function areaShort(v) { const k = LENK(); const m2 = v * k * k; return `${fmtN(m2, 2)} m² ／ ${fmtN(m2 / 3.305785, 2)} 坪`; }
// 尺寸標註的數字：依圖面單位決定小數位數（含校正）
export function dimText(v) {
  const x = v * (S.calib || 1);
  const d = S.units === 'mm' ? 0 : S.units === 'cm' ? 1 : S.units === 'm' ? 3 : 2;
  return Number(x.toFixed(d)).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
// 圖面座標 → 公尺（E / N）
export const toM = (v) => v * UNIT_M[S.units];
export const fmtE = (v) => fmtN(v, 3);
// TWD97 TM2（中央經線 121°）→ WGS84 經緯度
export function tm2ToLatLon(E, N, lon0 = S.lon0 || 121) { // 中央經線：本島 121°；澎湖、金門、馬祖 119°（每張圖記住）
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9999, dx = 250000;
  const e2 = 2 * f - f * f, e2p = e2 / (1 - e2);
  const x = E - dx, M = N / k0;
  const mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const fp = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const sf = Math.sin(fp), cf = Math.cos(fp), tf = Math.tan(fp);
  const C1 = e2p * cf * cf, T1 = tf * tf;
  const R1 = a * (1 - e2) / Math.pow(1 - e2 * sf * sf, 1.5), N1 = a / Math.sqrt(1 - e2 * sf * sf);
  const D = x / (N1 * k0);
  const lat = fp - (N1 * tf / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * e2p) * D ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * e2p - 3 * C1 * C1) * D ** 6 / 720);
  const lon = lon0 * Math.PI / 180 + (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * e2p + 24 * T1 * T1) * D ** 5 / 120) / cf;
  return [lat * 180 / Math.PI, lon * 180 / Math.PI];
}
// WGS84 經緯度 → TWD97 TM2（GPS 用）
export function latLonToTM2(lat, lon, lon0 = S.lon0 || 121) {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9999, dx = 250000;
  const e2 = 2 * f - f * f, ep2 = e2 / (1 - e2), e4 = e2 * e2, e6 = e4 * e2;
  const p = lat * Math.PI / 180, l = (lon - lon0) * Math.PI / 180;
  const sp = Math.sin(p), cp = Math.cos(p), tp = Math.tan(p);
  const N = a / Math.sqrt(1 - e2 * sp * sp), T = tp * tp, C = ep2 * cp * cp, A = cp * l;
  const M = a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * p)
    + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * p) - (35 * e6 / 3072) * Math.sin(6 * p));
  const E = dx + k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120);
  const Nn = k0 * (M + N * tp * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  return [E, Nn];
}
export const isTWD97 = (Em, Nm) => Em > 140000 && Em < 360000 && Nm > 2400000 && Nm < 2820000;
// ---- 座標系統（每張圖記住）：TWD97 / TWD67 / LOCAL（局部座標，不能套 GPS）
// TWD67 ↔ TWD97（TM2 121°）：平移＋縮放旋轉四參數，全台誤差約 2 m 以內（固定平移量在南北兩端會多差 2～3 m）
const K67A = 0.00001549, K67B = 0.000006521;
export const to97 = (E, N) => [E + 807.8 + K67A * E + K67B * N, N - 248.6 + K67A * N + K67B * E];
export const to67 = (E, N) => { // 反算：疊代到與 to97 完全互逆
  let e = E - 807.8 - K67A * E - K67B * N, n = N + 248.6 - K67A * N - K67B * E;
  for (let i = 0; i < 3; i++) { const [E2, N2] = to97(e, n); e += E - E2; n += N - N2; }
  return [e, n];
};
export const CRS_NAME = { TWD97: 'TWD97', TWD67: 'TWD67', LOCAL: '局部座標' };
// 將某座標系統的 E、N（公尺）換成圖面座標系統的 E、N（公尺）
export function crsToDraw(E, N, from) {
  const to = S.crs || 'TWD97';
  if (!from || from === 'SAME' || from === to || to === 'LOCAL' || from === 'LOCAL') return [E, N];
  if (from === 'TWD97' && to === 'TWD67') return to67(E, N);
  if (from === 'TWD67' && to === 'TWD97') return to97(E, N);
  return [E, N];
}
// 圖面 E、N（公尺）→ TWD97（給經緯度、Google 地圖用）；局部座標回傳 null
export function drawToTWD97(E, N) {
  if (S.crs === 'LOCAL') return null;
  return S.crs === 'TWD67' ? to97(E, N) : [E, N];
}
// 依圖面範圍推測：落在台灣 TM2 範圍 → 先當 TWD97（TWD67 數值範圍相同，無法單靠數值分辨）
// 圖面主體中心（圖元中心的中位數）：不受遠處零星物件（原點圖塊、誤畫的點）影響
export function bodyCenter(D) {
  if (D.body) return D.body;
  const n = D.pk.length, xs = [], ys = [], step = Math.max(1, Math.floor(n / 5000));
  for (let i = 0; i < n; i += step) { if (D.pf[i] & 20) continue; xs.push((D.pb[4 * i] + D.pb[4 * i + 2]) / 2); ys.push((D.pb[4 * i + 1] + D.pb[4 * i + 3]) / 2); }
  if (!xs.length) for (const t of D.texts) { xs.push(t.x); ys.push(t.y); }
  const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  const e = D.ext;
  return (D.body = xs.length ? [med(xs), med(ys)] : [(e[0] + e[2]) / 2, (e[1] + e[3]) / 2]);
}
export function guessCrs(D, units) {
  const k = UNIT_M[units], c = bodyCenter(D);
  const cE = (c[0] + D.origin[0]) * k, cN = (c[1] + D.origin[1]) * k;
  return isTWD97(cE, cN) ? 'TWD97' : 'LOCAL';
}
// 一批 TWD97 點：照目前圖面系統、或換成另一個系統，各有幾點落在圖面範圍內（用來提示圖面可能是 TWD67）
export function crsFit(pts97) {
  const k = UNIT_M[S.units], e = S.D.ext, pad = Math.max(e[2] - e[0], e[3] - e[1]) * 0.15 + 30 / k;
  const inside = (E, N) => { const x = E / k - S.D.origin[0], y = N / k - S.D.origin[1]; return x >= e[0] - pad && x <= e[2] + pad && y >= e[1] - pad && y <= e[3] + pad; };
  let as97 = 0, as67 = 0;
  for (const [E, N] of pts97) { if (inside(E, N)) as97++; if (inside(...to67(E, N))) as67++; }
  return { as97, as67, n: pts97.length };
}
export const wx = (x) => x + (S.D ? S.D.origin[0] : 0);
export const wy = (y) => y + (S.D ? S.D.origin[1] : 0);

// ---------------------------------------------------------------- Worker
// 離線單檔版會先在 window.__CADV_OFFLINE 放好背景程序（含內嵌 DWG 解析元件）
export const OFFLINE = window.__CADV_OFFLINE || null;
// 雙擊開啟（file://）時 Chrome 不允許 module worker，離線版用傳統 worker
// 背景程序：解析大檔後 WASM 記憶體不會自動縮回，所以大檔處理完就關掉背景程序，下次需要時再建立
let worker = null;
let reqId = 0;
const waiting = new Map();
function makeWorker() {
  const w = OFFLINE ? new Worker(OFFLINE.workerUrl) : new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'progress') { $('#loadMsg').textContent = m.msg; return; }
    const r = waiting.get(m.id);
    if (!r) return;
    waiting.delete(m.id);
    if (m.type === 'error') r.rej(new Error(m.msg)); else r.res(m);
  };
  // 背景程序當掉（例如記憶體不足）：回報錯誤並丟棄，下次自動重建
  w.onerror = (e) => { failAll('背景程序錯誤：' + (e.message || '可能是記憶體不足')); if (worker === w) worker = null; try { w.terminate(); } catch { } };
  return w;
}
function failAll(text) { for (const r of waiting.values()) r.rej(new Error(text)); waiting.clear(); }
const RECYCLE_BYTES = 8 * 1048576;
export function callWorker(msgObj, transfer) {
  const id = ++reqId;
  if (!worker) worker = makeWorker();
  const w = worker, big = (msgObj.buf?.byteLength || 0) >= RECYCLE_BYTES;
  return new Promise((res, rej) => {
    waiting.set(id, { res, rej });
    w.postMessage({ ...msgObj, id }, transfer || []);
  }).finally(() => {
    // 大檔處理完就釋放背景程序的記憶體（WASM 記憶體只增不減）
    if (big && worker === w && !waiting.size) { try { w.terminate(); } catch { } worker = null; }
  });
}
export function loading(on, text) { $('#loading').hidden = !on; if (text) $('#loadMsg').textContent = text; }

export async function openFile(file) {
  try {
    // 量測資料包（同事分享的 .cadmk）→ 交給匯入
    if (/\.cadmk(\.json)?$/i.test(file.name) && S.onPack) return await S.onPack(file);
    const buf = await file.arrayBuffer();
    return await loadBuffer(true, { name: file.name, size: file.size, buf });
  } catch (err) {
    msg('無法讀取：' + err.message, 'err');
    return false;
  }
}
let loadSequence = 0;
export async function loadBuffer(saveRecent = true, f = S.file) {
  if (!f) return false;
  const sequence = ++loadSequence;
  const previous = S.file;
  loading(true, '讀取檔案…');
  const t0 = performance.now();
  // 大檔提醒：解析時需要的記憶體約為檔案大小的 30 倍（DWG 壓縮過，倍數更高）
  const mb = f.size / 1048576, isDwg = /\.dwg$/i.test(f.name);
  const warnMB = S.ios ? (isDwg ? 6 : 30) : (isDwg ? 60 : 250);
  if (mb >= warnMB) msg(`⚠ 這個檔案 ${mb.toFixed(1)} MB 比較大，${S.ios ? 'iPhone / iPad 記憶體有限，' : ''}讀取可能需要較久${S.ios ? '，也可能因記憶體不足讓網頁重新載入。若失敗，建議改用電腦開啟，或在 AutoCAD 先清除（PURGE）、只留需要的圖層後另存' : ''}。`, 'err');
  // 記錄「正在開啟」：若手機因記憶體不足把網頁整個重新載入，下次開啟時可以提醒原因
  store.set('opening', { name: f.name, size: f.size, t: Date.now() });
  try {
    const copy = f.buf.slice(0);
    const m = await callWorker({ type: 'open', buf: copy, name: f.name, encoding: settings.encoding }, [copy]);
    if (sequence !== loadSequence || S.file !== previous) return false;
    if (!m.res || !m.res.ents || (!f.blank && m.res.ents.length === 0 && (m.res.entTotal || 0) === 0)) throw new Error('檔案無法解析或沒有任何圖形，可能已損壞或不是 DWG / DXF' + (previous ? '；目前的圖面保持不變。' : '。'));
    if (S.beforeDocChange) await S.beforeDocChange(); // 編輯中：未存的修改先存成草稿
    // 解析成功後才切換檔案，避免圖面仍為舊圖、檔名卻指向新圖。
    S.file = f;
    try { setDoc(m.res); } catch (err) { if (S.D !== m.res) S.file = previous; throw err; }
    if (saveRecent) recentSave(f);
    if (S.onDoc) setTimeout(S.onDoc, 0);
    const D = S.D;
    const sec = ((performance.now() - t0) / 1000).toFixed(1);
    msg(`已開啟 ${f.name}（${(f.size / 1048576).toFixed(2)} MB，${D.ents.length.toLocaleString()} 個物件，${D.layers.length} 個圖層，${sec} 秒）`, 'res');
    const encName = { 'utf-8': 'UTF-8', big5: 'Big5', gbk: 'GBK', unicode: 'Unicode', none: '不轉換' }[D.info.encoding] || D.info.encoding;
    const sk = skippedText(D.skipped);
    if (sk) msg(`⚠ 有 ${sk.n.toLocaleString()} 個物件無法顯示：${sk.text}。`, 'err');
    if (S.unitNote) msg(`⚠ 檔頭單位寫 ${S.unitNote}，但座標數值是台灣 TM2 的 ${S.units}，已依座標改用 ${S.units}。若不對請在狀態列改回。`, 'err');
    if (D.info.ucs) msg(`⚠ 這張圖設有使用者座標系統（UCS，原點 ${fmt(D.info.ucs.x, 3)}, ${fmt(D.info.ucs.y, 3)}，旋轉 ${(D.info.ucs.a * 180 / Math.PI).toFixed(3)}°）。AutoCAD 裡看到的是 UCS 座標，本工具的點位是世界座標（WCS），數字會不同；點位訊息會兩種都列出。`, 'err');
    { let bad = 0; for (const t of D.texts) if (/[\uFFFD\uE000-\uF8FF]/.test(t.s)) bad++;
      if (bad) msg(`⚠ 有 ${bad} 處文字含無法辨識的字（造字、罕用字或檔案內損壞的字元），會顯示成 □ 或 �。若大片亂碼，請到「設定」把編碼改成 Big5、UTF-8 或 GBK 試試。`, 'err'); }
    msg(`中文編碼：${encName}${settings.encoding === 'auto' ? '（自動判斷）' : ''}　圖面單位：${unitLabel(S.units)}${D.info.insunits ? '' : '（圖檔未設定，已推測）'}`);
    { const dr = draftList().find(d => d.key === f.name + ':' + f.size); if (dr && S.onDraft) setTimeout(() => S.onDraft(dr), 0); }
    return true;
  } catch (err) {
    if (sequence === loadSequence) {
      const m = String(err?.message || err || '');
      // 解析器內部的英文錯誤訊息改成看得懂的說明
      msg('無法開啟：' + (/[\u4e00-\u9fff]/.test(m) ? m : `檔案格式異常或已損壞，無法解析${previous ? '；目前的圖面保持不變' : ''}。（${m.slice(0, 80)}）`), 'err');
    }
    return false;
  } finally {
    store.set('opening', null);
    if (sequence === loadSequence) loading(false);
  }
}
// 無法顯示的物件：轉成看得懂的名稱
const SKIP_NAMES = { INSERT: '圖塊（內容為空，或是外部參考 XREF）', '3DSOLID': '3D 實體', REGION: '面域', BODY: '3D 本體', SURFACE: '曲面', MESH: '網格', WIPEOUT: '遮蔽（Wipeout）', TOLERANCE: '幾何公差', ACAD_TABLE: '表格', OLE2FRAME: 'OLE 物件', PDFUNDERLAY: 'PDF 參考底圖', DWFUNDERLAY: 'DWF 參考底圖', DGNUNDERLAY: 'DGN 參考底圖', ACAD_PROXY_ENTITY: '代理物件（Civil 3D 等專用物件）', LINE: '長度為 0 的線', TEXT: '空白文字', MTEXT: '空白文字', POINT: '點' };
export function skippedText(list) {
  if (!list || !list.length) return null;
  let n = 0; const parts = [];
  for (const [t, c] of list) {
    n += c;
    const name = SKIP_NAMES[t] || (/^AEC|^AECC|^ACAD_|PROXY|^MAP/i.test(t) ? `專用物件 ${t}（Civil 3D / Map 等）` : t);
    parts.push(`${name} ${c.toLocaleString()} 個`);
  }
  return { n, text: parts.slice(0, 6).join('、') + (parts.length > 6 ? '…' : '') };
}
const unitLabel = (u) => ({ mm: '公釐 mm', cm: '公分 cm', m: '公尺 m', in: '英吋', ft: '英尺' }[u]);

// ---------------------------------------------------------------- 最近開啟的檔案（存在本機 IndexedDB）
const RECENT_MAX = 8, RECENT_MAX_BYTES = 400 * 1048576, RECENT_FILE_MAX = 150 * 1048576;
let idbP = null;
function idb() {
  if (!idbP) idbP = new Promise((res, rej) => {
    if (!('indexedDB' in window)) { rej(new Error('no idb')); return; }
    const r = indexedDB.open('cadv', 1);
    r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('meta', { keyPath: 'key' }); db.createObjectStore('data', { keyPath: 'key' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return idbP;
}
function idbReq(store, mode, fn) {
  return idb().then(db => new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
}
export async function recentList() {
  try { const all = await idbReq('meta', 'readonly', st => st.getAll()); return (all || []).sort((a, b) => b.t - a.t); } catch { return []; }
}
export async function recentSave(f) {
  if (f.size > RECENT_FILE_MAX) return;
  try {
    const key = f.name + '|' + f.size;
    await idbReq('data', 'readwrite', st => st.put({ key, buf: f.buf.slice(0) }));
    await idbReq('meta', 'readwrite', st => st.put({ key, name: f.name, size: f.size, t: Date.now() }));
    // 超過數量或容量就刪最舊的
    const list = await recentList();
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      total += list[i].size;
      if (i >= RECENT_MAX || total > RECENT_MAX_BYTES) await recentDelete(list[i].key);
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { });
  } catch { }
  renderRecent();
}
export async function recentDelete(key) {
  try { await idbReq('data', 'readwrite', st => st.delete(key)); await idbReq('meta', 'readwrite', st => st.delete(key)); } catch { }
}
export async function recentOpen(key) {
  const rec = await idbReq('data', 'readonly', st => st.get(key)).catch(() => null);
  const meta = (await recentList()).find(m => m.key === key);
  if (!rec || !meta) { msg('找不到這個檔案，可能已被系統清除，請重新開啟。', 'err'); await recentDelete(key); renderRecent(); return; }
  await loadBuffer(true, { name: meta.name, size: meta.size, buf: rec.buf });
}
// ---- 編輯草稿（未另存的修改，存在本機）
export const draftList = () => store.get('drafts', []);
export async function draftPut(key, buf, info) {
  await idbReq('data', 'readwrite', st => st.put({ key: 'draft:' + key, buf }));
  const l = [{ key, t: Date.now(), ...info }, ...draftList().filter(d => d.key !== key)];
  for (const d of l.splice(5)) await idbReq('data', 'readwrite', st => st.delete('draft:' + d.key)).catch(() => { });
  store.set('drafts', l);
}
export const draftGet = (key) => idbReq('data', 'readonly', st => st.get('draft:' + key)).catch(() => null);
export const blobPut = (key, buf) => idbReq('data', 'readwrite', st => st.put({ key, buf }));
export const blobGet = (key) => idbReq('data', 'readonly', st => st.get(key)).catch(() => null);
export const blobDel = (key) => idbReq('data', 'readwrite', st => st.delete(key));
export async function draftDel(key) { store.set('drafts', draftList().filter(d => d.key !== key)); await idbReq('data', 'readwrite', st => st.delete('draft:' + key)).catch(() => { }); }
export async function renderRecent() {
  const el = $('#recentList'); if (!el) return;
  const list = await recentList();
  if (!list.length) { el.innerHTML = '<div class="rc-empty">開啟過的圖檔會列在這裡，下次一鍵開啟（不需網路）。</div>'; return; }
  const day = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const fmtSize = (b) => b < 1024 * 100 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(2)} MB`;
  el.innerHTML = list.map(m => `<div class="rc-item" data-key="${esc(m.key)}"><svg><use href="#i-new"/></svg><div class="rc-t"><b>${esc(m.name)}</b><span>${fmtSize(m.size)} · ${day(m.t)}</span></div><button class="rc-x" data-del="${esc(m.key)}" title="從清單移除">×</button></div>`).join('');
}

// ---------------------------------------------------------------- 圖檔索引
// 建立索引（物件範圍、外框、分格、繪製群組）：模型與每個配置共用
export function indexSet(D) {
  const n = D.pk.length;
  // 物件 → 圖元範圍
  const ne = D.ents.length;
  if (D.pvs) { D.pvOf = new Map(); for (let i = 0; i < D.pvs.length; i += 3) D.pvOf.set(D.pvs[i], [D.pvs[i + 1], D.pvs[i + 2]]); }
  D.entP0 = new Int32Array(ne).fill(-1); D.entP1 = new Int32Array(ne).fill(-1);
  D.entT0 = new Int32Array(ne).fill(-1); D.entT1 = new Int32Array(ne).fill(-1);
  for (let i = 0; i < n; i++) { const e = D.pe[i]; if (D.entP0[e] < 0) D.entP0[e] = i; D.entP1[e] = i + 1; }
  D.texts.forEach((t, i) => { if (D.entT0[t.e] < 0) D.entT0[t.e] = i; D.entT1[t.e] = i + 1; });
  // 物件外框
  D.entBB = new Float64Array(ne * 4);
  for (let e = 0; e < ne; e++) {
    let b0 = Infinity, b1 = Infinity, b2 = -Infinity, b3 = -Infinity;
    if (D.entP0[e] >= 0) for (let i = D.entP0[e]; i < D.entP1[e]; i++) {
      if (D.pf[i] & 20) continue;
      b0 = Math.min(b0, D.pb[4 * i]); b1 = Math.min(b1, D.pb[4 * i + 1]); b2 = Math.max(b2, D.pb[4 * i + 2]); b3 = Math.max(b3, D.pb[4 * i + 3]);
    }
    if (D.entT0[e] >= 0) for (let i = D.entT0[e]; i < D.entT1[e]; i++) {
      const bb = D.texts[i].bb; b0 = Math.min(b0, bb[0]); b1 = Math.min(b1, bb[1]); b2 = Math.max(b2, bb[2]); b3 = Math.max(b3, bb[3]);
    }
    D.entBB[4 * e] = b0; D.entBB[4 * e + 1] = b1; D.entBB[4 * e + 2] = b2; D.entBB[4 * e + 3] = b3;
  }
  // 分格（加速繪製與點選）
  const ext = D.ext;
  const w = Math.max(ext[2] - ext[0], 1e-9), h = Math.max(ext[3] - ext[1], 1e-9);
  const N = Math.max(1, Math.min(48, Math.round(Math.sqrt((n + D.texts.length) / 1200))));
  D.N = N; D.tw = w / N; D.th = h / N;
  const mkTile = () => ({ bb: [Infinity, Infinity, -Infinity, -Infinity], groups: new Map(), fills: [], lines: [], points: [], prims: [], texts: [] });
  D.tiles = Array.from({ length: N * N + 1 }, mkTile);
  const big = Math.max(w, h) * 0.6;
  const tileOf = (b) => {
    if (b[2] - b[0] > big || b[3] - b[1] > big) return N * N;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const ix = Math.min(N - 1, Math.max(0, Math.floor((cx - ext[0]) / D.tw)));
    const iy = Math.min(N - 1, Math.max(0, Math.floor((cy - ext[1]) / D.th)));
    return iy * N + ix;
  };
  const tb = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    tb[0] = D.pb[4 * i]; tb[1] = D.pb[4 * i + 1]; tb[2] = D.pb[4 * i + 2]; tb[3] = D.pb[4 * i + 3];
    const ti = (D.pf[i] & 20) ? N * N : tileOf(tb);
    const T = D.tiles[ti];
    T.prims.push(i);
    if (tb[0] < T.bb[0]) T.bb[0] = tb[0]; if (tb[1] < T.bb[1]) T.bb[1] = tb[1]; if (tb[2] > T.bb[2]) T.bb[2] = tb[2]; if (tb[3] > T.bb[3]) T.bb[3] = tb[3];
    const k = D.pk[i];
    if (k === 3) { T.points.push(i); continue; }
    const pat = D.ltypes[D.plt[i]]?.pat;
    const key = k + '|' + D.pl[i] + '|' + D.pc[i] + '|' + (pat ? D.plt[i] + '|' + D.pls[i] : '0') + '|' + D.plw[i] + '|' + (D.pf[i] & 8);
    let g = T.groups.get(key);
    if (!g) {
      g = { k, layer: D.pl[i], color: D.pc[i], lt: pat ? D.plt[i] : 0, lts: D.pls[i], lw: D.plw[i], alpha: !!(D.pf[i] & 8), prims: [], path: null };
      T.groups.set(key, g);
      (k === 1 ? T.fills : T.lines).push(g);
    }
    g.prims.push(i);
  }
  D.texts.forEach((t, i) => {
    const ti = tileOf(t.bb); const T = D.tiles[ti]; T.texts.push(i);
    const b = t.bb; if (b[0] < T.bb[0]) T.bb[0] = b[0]; if (b[1] < T.bb[1]) T.bb[1] = b[1]; if (b[2] > T.bb[2]) T.bb[2] = b[2]; if (b[3] > T.bb[3]) T.bb[3] = b[3];
  });
  for (const T of D.tiles) { T.ox = isFinite(T.bb[0]) ? (T.bb[0] + T.bb[2]) / 2 : 0; T.oy = isFinite(T.bb[1]) ? (T.bb[1] + T.bb[3]) / 2 : 0; }
  D.tiles = D.tiles.filter(T => T.prims.length || T.texts.length);
}

// 圖面單位。座標數值像台灣 TM2 → 以座標為準：很多圖用 AutoCAD 公制樣板開（檔頭寫 mm）卻以 m 畫，只看檔頭會差 1000 倍
export function guessUnits(D) {
  const w = Math.max(D.ext[2] - D.ext[0], 1e-9), h = Math.max(D.ext[3] - D.ext[1], 1e-9);
  const bc = bodyCenter(D), cx0 = bc[0] + D.origin[0], cy0 = bc[1] + D.origin[1];
  const hdrU = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' }[D.info.insunits] || null;
  const twU = ['m', 'mm', 'cm'].find(u => isTWD97(cx0 * UNIT_M[u], cy0 * UNIT_M[u])) || null;
  return { u: twU || hdrU || (Math.hypot(w, h) > 20000 ? 'mm' : 'm'), note: twU && hdrU && twU !== hdrU ? hdrU : null };
}

function setDoc(D) {
  indexSet(D);
  S.xrefs = [];
  S.layout = null; S.modelView = null;
  for (const L of D.layoutSets || []) if (!L.empty) { L.layers = D.layers; L.ltypes = D.ltypes; }
  D.layerSaved = null;
  // 單位
  const fkey = S.file ? S.file.name + ':' + S.file.size : null;
  const gu = guessUnits(D); S.units = gu.u; S.unitNote = gu.note;
  const savedU = fkey ? store.get('unit:' + fkey, null) : null;
  if (savedU && UNIT_M[savedU]) { S.units = savedU; S.unitNote = null; }
  $('#unitSel').value = S.units;
  S.D = D;
  const savedC = fkey ? store.get('crs:' + fkey, null) : null;
  S.crs = savedC || guessCrs(D, S.units); S.crsSet = !!savedC;
  S.lon0 = fkey && store.get('lon0:' + fkey, 121) === 119 ? 119 : 121;
  { const ch = document.getElementById('crsChip'); if (ch) { ch.hidden = false; ch.textContent = CRS_NAME[S.crs] + (S.crs !== 'LOCAL' && S.lon0 === 119 ? '·119°' : '') + (S.crsSet ? '' : '?'); ch.title = `圖面座標系統：${CRS_NAME[S.crs]}${S.crsSet ? '' : '（自動推測，點一下確認）'}`; } }
  S.sel.clear(); S.hover = -1;
  migrateOrigin(D, fkey);
  S.markups = loadMarkups();
  loadSurvey();
  S.calib = S.file ? store.get('cal:' + S.file.name + ':' + S.file.size, null) : null;
  { const ch = document.getElementById('calibChip'); if (ch) { ch.hidden = !S.calib; if (S.calib) ch.textContent = `比例校正 ×${S.calib.toFixed(4)}`; } }
  S.redo = [];
  refreshMeasurementLabels();
  S.viewStack = [];
  $('#ttl').innerHTML = `墨線&nbsp;&nbsp;<b>${esc(D.info.name)}</b>`;
  $('#docTabName').textContent = D.info.name;
  $('#docTab').hidden = false;
  showStart(false);
  document.title = `${D.info.name} - 墨線`;
  // 配置頁籤
  $('#layoutTabs').innerHTML = (D.layoutSets || []).map((L, i) => `<button class="tab${L.empty ? ' dis' : ''}" data-li="${i}" title="${L.empty ? '空白配置' : esc(L.name) + '（' + L.viewports.length + ' 個視埠）'}">${esc(L.name)}</button>`).join('');
  for (const b of $$('#tabs .tab')) b.classList.toggle('on', b.dataset.tab === 'model');
  zoomExtents(false);
  refreshLayerUI();
  updateSelectionUI();
}

// 切換到配置 i（null = 模型）
export function setLayout(i) {
  const D = S.D; if (!D) return;
  if (i != null && (!D.layoutSets[i])) return;
  if (i === S.layout) return;
  if (i != null && S.layout == null) S.modelView = { ...S.view };
  S.layout = i;
  S.sel.clear(); S.hover = -1; S.snap = null; S.svHover = S.svSel = -1;
  S.viewStack = [];
  for (const b of $$('#tabs .tab')) b.classList.toggle('on', i == null ? b.dataset.tab === 'model' : +b.dataset.li === i);
  if (i == null) { if (S.modelView) Object.assign(S.view, S.modelView); S.modelView = null; requestRender(); }
  else {
    S.view.r = 0;
    const L = D.layoutSets[i];
    if (L.empty) msg(`配置「${L.name}」沒有內容。`);
    else { if (!L.tiles) indexSet(L); msg(`配置「${L.name}」：${L.viewports.length} 個視埠。配置中可檢視、縮放與列印；量測請切回「模型」。`); }
    zoomExtents(false);
  }
  updateSelectionUI();
}

export function showStart(on) {
  $('#welcome').hidden = !on;
  $('[data-ft="start"]').classList.toggle('on', on);
  $('#docTab').classList.toggle('on', !on && !!S.D);
  if (!on) requestRender();
}

// ---------------------------------------------------------------- 檢視轉換
// 檢視：中心 (cx, cy)、比例 s（每單位像素）、旋轉 r（弧度；r 角方向的線會顯示成水平）
export const toScreen = (x, y, v = S.view, W = S.W, H = S.H) => {
  const dx = x - v.cx, dy = y - v.cy;
  if (!v.r) return [dx * v.s + W / 2, H / 2 - dy * v.s];
  const c = Math.cos(v.r), s = Math.sin(v.r);
  return [(c * dx + s * dy) * v.s + W / 2, H / 2 - (c * dy - s * dx) * v.s];
};
export const toWorld = (sx, sy, v = S.view, W = S.W, H = S.H) => {
  const rx = (sx - W / 2) / v.s, ry = (H / 2 - sy) / v.s;
  if (!v.r) return [rx + v.cx, ry + v.cy];
  const c = Math.cos(v.r), s = Math.sin(v.r);
  return [c * rx - s * ry + v.cx, s * rx + c * ry + v.cy];
};
// 讓世界座標 (wx, wy) 顯示在螢幕 (sx, sy)：縮放、平移、兩指縮放共用
export function keepPoint(wx, wy, sx, sy, v = S.view, W = S.W, H = S.H) {
  const rx = (sx - W / 2) / v.s, ry = (H / 2 - sy) / v.s;
  const c = Math.cos(v.r || 0), s = Math.sin(v.r || 0);
  v.cx = wx - (c * rx - s * ry); v.cy = wy - (s * rx + c * ry);
}
// 目前畫面在世界座標的外框（含旋轉）
export function viewBox(v = S.view, W = S.W, H = S.H) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of [[0, 0], [W, 0], [W, H], [0, H]]) { const p = toWorld(x, y, v, W, H); b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); }
  return b;
}
// 圖元座標（相對 ox, oy）→ 畫布的轉換矩陣
function worldXform(v, W, H, dpr, ox, oy) {
  const s = v.s, c = Math.cos(v.r || 0), n = Math.sin(v.r || 0);
  const dx = ox - v.cx, dy = oy - v.cy;
  return [dpr * s * c, dpr * s * n, dpr * s * n, -dpr * s * c, dpr * (s * (c * dx + n * dy) + W / 2), dpr * (H / 2 - s * (c * dy - n * dx))];
}

export function zoomTo(b, push = true, pad = 1.06, safe = false) {
  if (!b || !isFinite(b[0])) return;
  if (push) pushView();
  const W = S.W || 800, H = S.H || 600;
  const r = S.view.r || 0, rc = Math.cos(r), rs = Math.sin(r);
  // 旋轉後的外框
  let q0 = Infinity, q1 = Infinity, q2 = -Infinity, q3 = -Infinity;
  for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) { const u = rc * x + rs * y, w2 = rc * y - rs * x; q0 = Math.min(q0, u); q1 = Math.min(q1, w2); q2 = Math.max(q2, u); q3 = Math.max(q3, w2); }
  const w = Math.max(q2 - q0, 1e-9), h = Math.max(q3 - q1, 1e-9);
  const ucx = (q0 + q2) / 2, ucy = (q1 + q3) / 2;
  const bCx = rc * ucx - rs * ucy, bCy = rs * ucx + rc * ucy;
  let pl = 0, pr = 0, pt = 0, pb = 0;
  if (safe) {
    if (W <= 700) { pl = 16; pr = 52; pt = 72; pb = 76; }
    else { pl = 32; pr = 114; pt = 88; pb = 84; }
    if (pl + pr > W * 0.45) { const f = (W * 0.45) / (pl + pr); pl *= f; pr *= f; }
    if (pt + pb > H * 0.45) { const f = (H * 0.45) / (pt + pb); pt *= f; pb *= f; }
  }
  const availW = Math.max(1, W - pl - pr), availH = Math.max(1, H - pt - pb);
  let s = Math.min(availW / (w * pad), availH / (h * pad));
  if (!isFinite(s) || s <= 0) s = 1;
  if (b[2] - b[0] < 1e-9 && b[3] - b[1] < 1e-9) s = 1;
  S.view.s = s;
  const scx = (pl + W - pr) / 2, scy = (pt + H - pb) / 2;
  keepPoint(bCx, bCy, scx, scy);
  requestRender();
}
export function zoomExtents(push = true) { if (!S.D) return; if (S.layout != null) { const L = S.D.layoutSets[S.layout]; zoomTo(L.paper || L.ext || [0, 0, 420, 297], push, 1.08, true); return; } let b = S.D.ext; for (const x of S.xrefs) if (!x.hidden) { const e = x.D.ext; b = [Math.min(b[0], e[0]), Math.min(b[1], e[1]), Math.max(b[2], e[2]), Math.max(b[3], e[3])]; } zoomTo(b, push, 1.06, true); }
export function pushView() { S.viewStack.push({ ...S.view }); if (S.viewStack.length > 50) S.viewStack.shift(); }
export function zoomPrev() { const v = S.viewStack.pop(); if (v) { Object.assign(S.view, v); requestRender(); return true; } return false; }

// ---------------------------------------------------------------- 繪製
const FONT = '"Microsoft JhengHei","PingFang TC","Noto Sans TC","Heiti TC","Hiragino Sans",sans-serif';
const TEXTK = 1.2;
let renderQueued = false, lastRenderMs = 0, quickTimer = 0, interacting = false;
const snap = document.createElement('canvas');
let snapView = null;

export function theme() { return THEMES[settings.theme] || THEMES.dark; }
export function layerHidden(li) { const L = S.D.layers[li]; return !L || L.off || L.frozen; }

const colorCache = new Map();
function relLum(r, g, b) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return [
    Math.round(Math.max(0, Math.min(255, hue2rgb(p, q, h + 1 / 3) * 255))),
    Math.round(Math.max(0, Math.min(255, hue2rgb(p, q, h) * 255))),
    Math.round(Math.max(0, Math.min(255, hue2rgb(p, q, h - 1 / 3) * 255))),
  ];
}
function adjustContrast(c, isLight) {
  if (!isLight && c === 0) return '#c8d2df';
  let r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  let lum = relLum(r, g, b);
  if (isLight && lum > 0.36) {
    let [h, s, l] = rgbToHsl(r, g, b);
    for (let i = 0; i < 14 && lum > 0.24; i++) { l *= 0.85; [r, g, b] = hslToRgb(h, s, l); lum = relLum(r, g, b); }
  } else if (!isLight && lum < 0.14) {
    let [h, s, l] = rgbToHsl(r, g, b);
    for (let i = 0; i < 14 && lum < 0.21; i++) { l += (0.86 - l) * 0.2; [r, g, b] = hslToRgb(h, s, l); lum = relLum(r, g, b); }
  }
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}
export function cssColor(c, T) { return T.map ? T.map(baseColor(c, T.src), c) : baseColor(c, T); }
function baseColor(c, T) {
  if (T.mono) return c === -1 ? T.bg : T.mono;
  if (c === -7) return T.fg;
  if (c === -1) return T.bg;
  if (T.bg === '#ffffff' && c === 0xffffff) return '#000000';
  const isLight = T.bg === '#ffffff';
  const auto = !!settings.autoContrast && (isLight || T.bg === '#000000' || T.bg === '#212830');
  const key = (auto ? (isLight ? 'L:' : 'D:') : 'R:') + c;
  let s = colorCache.get(key);
  if (!s) {
    s = auto ? adjustContrast(c >>> 0 & 0xffffff, isLight) : '#' + (c >>> 0 & 0xffffff).toString(16).padStart(6, '0');
    colorCache.set(key, s);
  }
  return s;
}
const lwPx = (lw, on) => { if (!on) return 1; const v = lw < 0 ? 25 : lw; return v <= 25 ? 1 : Math.max(1, v / 100 * 3.78); };

function groupPath(D, T, g) {
  if (g.path) return g.path;
  const p = new Path2D();
  const P = D.pts, ox = T.ox, oy = T.oy;
  for (const i of g.prims) {
    const s = D.ps[i], n = D.pn[i], k = D.pk[i];
    if (k === 2) {
      for (let j = 0; j + 1 < n; j += 2) { const a = 2 * (s + j); p.moveTo(P[a] - ox, P[a + 1] - oy); p.lineTo(P[a + 2] - ox, P[a + 3] - oy); }
    } else if (k === 1) {
      let off = s;
      for (let r = 0; r < D.prn[i]; r++) {
        const rn = D.rings[D.prs[i] + r];
        p.moveTo(P[2 * off] - ox, P[2 * off + 1] - oy);
        for (let j = 1; j < rn; j++) p.lineTo(P[2 * (off + j)] - ox, P[2 * (off + j) + 1] - oy);
        p.closePath(); off += rn;
      }
    } else {
      p.moveTo(P[2 * s] - ox, P[2 * s + 1] - oy);
      if (n === 1) p.lineTo(P[2 * s] - ox + 1e-9, P[2 * s + 1] - oy);
      for (let j = 1; j < n; j++) p.lineTo(P[2 * (s + j)] - ox, P[2 * (s + j) + 1] - oy);
      if (D.pf[i] & 1) p.closePath();
    }
  }
  g.path = p;
  return p;
}
function dashFor(D, g, s) {
  if (!g.lt) return null;
  const pat = D.ltypes[g.lt]?.pat;
  if (!pat) return null;
  const k = g.lts || 1;
  const out = [];
  let total = 0;
  for (const v of pat) {
    const isGap = v < 0;
    const len = v === 0 ? 1.2 / s : Math.abs(v) * k;
    total += len;
    if (out.length && (out.length % 2 === 1) === isGap) out[out.length - 1] += len; // 合併
    else if (!out.length && isGap) { out.push(1e-9, len); }
    else out.push(len);
  }
  if (out.length % 2) out.push(1e-9);
  const px = total * s;
  if (px < 3 || px > 20000) return null;
  return out;
}

export function updateViewDecor() {
  const r = S.view.r || 0;
  const vc = $('#viewcube'); if (vc) vc.style.transform = r ? `rotate(${r}rad)` : '';
  const vt = $('#vtitle');
  if (vt) vt.textContent = S.layout != null ? `[配置] ${S.D?.layoutSets?.[S.layout]?.name || ''}` : `[-][俯視][2D 線架構]${r ? `　旋轉 ${(((r * 180 / Math.PI) % 360) + 360) % 360 > 180 ? ((r * 180 / Math.PI) % 360 - 360).toFixed(1) : ((r * 180 / Math.PI) % 360).toFixed(1)}°` : ''}`;
}
export function requestRender(quick) {
  if (quick && lastRenderMs > 35 && snapView) {
    interacting = true;
    clearTimeout(quickTimer);
    quickTimer = setTimeout(() => { interacting = false; requestRender(); }, 160);
  }
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (interacting) drawQuick(); else fullRender();
    drawOverlay();
    updateViewDecor();
  });
}
function drawQuick() {
  const { W, H, dpr } = S, v = S.view, sv = snapView;
  if ((sv.r || 0) !== (v.r || 0) || sv.layout !== S.layout) { fullRender(); return; }
  const k = v.s / sv.s;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = S.layout != null ? '#4a5260' : theme().bg; ctx.fillRect(0, 0, W, H);
  const sc = toScreen(sv.cx, sv.cy, v, W, H);
  const dx = sc[0] - W / 2 * k, dy = sc[1] - H / 2 * k;
  ctx.imageSmoothingEnabled = k < 1;
  ctx.drawImage(snap, 0, 0, snap.width, snap.height, dx, dy, W * k, H * k);
}
function fullRender() {
  const t0 = performance.now();
  renderTo(ctx, S.view, S.W, S.H, S.dpr, { theme: theme(), sel: true, grid: settings.grid, lwt: settings.lwt });
  lastRenderMs = performance.now() - t0;
  if (S.D) {
    if (snap.width !== cv.width || snap.height !== cv.height) { snap.width = cv.width; snap.height = cv.height; }
    snap.getContext('2d').drawImage(cv, 0, 0);
    snapView = { ...S.view, layout: S.layout };
  }
}

// 通用繪製（螢幕、匯出、列印共用）
export function renderTo(c, v, W, H, dpr, opt) {
  if (S.D && (opt.layout ?? S.layout) != null) { renderLayout(c, v, W, H, dpr, opt, opt.layout ?? S.layout); return; }
  renderSet(c, v, W, H, dpr, opt, S.D);
}
// 配置（圖紙空間）：白色圖紙＋各視埠顯示模型
function renderLayout(c, v, W, H, dpr, opt, li) {
  const D = S.D, L = D.layoutSets[li];
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.globalAlpha = 1;
  const PT = opt.theme.mono ? THEMES.print : THEMES.light;
  c.fillStyle = opt.paperOnly ? '#ffffff' : '#4a5260'; c.fillRect(0, 0, W, H);
  if (!L || L.empty) return;
  if (!L.tiles) indexSet(L);
  const pr = L.paper || L.ext;
  const pc = [[pr[0], pr[1]], [pr[2], pr[1]], [pr[2], pr[3]], [pr[0], pr[3]]].map(p => toScreen(p[0], p[1], v, W, H));
  if (!opt.paperOnly) { c.fillStyle = 'rgba(0,0,0,.35)'; c.beginPath(); pc.forEach((p, i) => i ? c.lineTo(p[0] + 4, p[1] + 4) : c.moveTo(p[0] + 4, p[1] + 4)); c.fill(); }
  c.fillStyle = '#ffffff'; c.beginPath(); pc.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.fill();
  // 視埠：裁切後以對應比例畫模型
  for (const vp of L.viewports) {
    if (layerHidden(vp.layer) && false) continue;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => toScreen(vp.c[0] + a * vp.w / 2, vp.c[1] + b * vp.h / 2, v, W, H));
    const k = vp.h / (vp.vh || vp.h);
    const vm = { s: v.s * k, r: (v.r || 0) - (vp.twist || 0), cx: 0, cy: 0 };
    const sc = toScreen(vp.c[0], vp.c[1], v, W, H);
    keepPoint(vp.mc[0] - D.origin[0], vp.mc[1] - D.origin[1], sc[0], sc[1], vm, W, H);
    c.save();
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.beginPath(); corners.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath(); c.clip();
    renderSet(c, vm, W, H, dpr, { ...opt, theme: PT, noBg: true, sel: false, grid: false, survey: false, hidden: new Set(vp.frozen) }, D);
    c.restore();
  }
  renderSet(c, v, W, H, dpr, { ...opt, theme: PT, noBg: true, sel: false, grid: false, survey: false }, L);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function renderSet(c, v, W, H, dpr, opt, D) {
  const T = opt.theme;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.globalAlpha = 1;
  if (!opt.noBg) { c.fillStyle = T.bg; c.fillRect(0, 0, W, H); }
  if (!D) return;
  const s = v.s;
  const vb = viewBox(v, W, H);
  const vx0 = vb[0], vx1 = vb[2], vy0 = vb[1], vy1 = vb[3];
  const hid = opt.hidden;
  const layerHidden = (li) => { const L = (D.layers || S.D.layers)[li]; return !L || L.off || L.frozen || (hid && hid.has(li)); };
  if (opt.grid) drawGrid(c, v, W, H, dpr, T);
  if (D === S.D) for (const x of S.xrefs) if (!x.hidden) renderSet(c, v, W, H, dpr, { ...opt, theme: x.theme(T), noBg: true, sel: false, grid: false, survey: false, hidden: null }, x.D);
  const vis = D.tiles.filter(t => t.bb[2] >= vx0 && t.bb[0] <= vx1 && t.bb[3] >= vy0 && t.bb[1] <= vy1);
  const setT = (t) => c.setTransform(...worldXform(v, W, H, dpr, t.ox, t.oy));
  c.lineJoin = 'round'; c.lineCap = 'butt';
  // 1. 填滿
  for (const t of vis) {
    if (!t.fills.length) continue;
    setT(t);
    for (const g of t.fills) {
      if (layerHidden(g.layer)) continue;
      c.fillStyle = cssColor(g.color, T);
      c.globalAlpha = g.alpha ? 0.35 : 1;
      c.fill(groupPath(D, t, g), 'evenodd');
    }
  }
  c.globalAlpha = 1;
  // 2. 線
  for (const t of vis) {
    if (!t.lines.length) continue;
    setT(t);
    for (const g of t.lines) {
      if (layerHidden(g.layer)) continue;
      c.strokeStyle = cssColor(g.color, T);
      c.lineWidth = lwPx(g.lw, opt.lwt) / s * (opt.lineScale || 1);
      const d = dashFor(D.ltypes ? D : S.D, g, s);
      c.setLineDash(d || []);
      c.stroke(groupPath(D, t, g));
    }
  }
  c.setLineDash([]);
  // 3. 點
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const t of vis) {
    for (const i of t.points) {
      if (layerHidden(D.pl[i])) continue;
      const [x, y] = toScreen(D.pts[2 * D.ps[i]], D.pts[2 * D.ps[i] + 1], v, W, H);
      c.fillStyle = cssColor(D.pc[i], T);
      c.fillRect(x - 1, y - 1, 2, 2);
    }
  }
  // 4. 文字
  c.textBaseline = 'alphabetic';
  for (const t of vis) {
    for (const i of t.texts) {
      const tx = D.texts[i];
      if (layerHidden(tx.l)) continue;
      const b = tx.bb;
      if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
      drawText(c, tx, v, W, H, dpr, cssColor(tx.c, T));
    }
  }
  // 4b. 匯入的測量點
  if (D !== S.D) { c.setTransform(dpr, 0, 0, dpr, 0, 0); return; }
  if (opt.survey !== false && S.survey && S.survey.pts.length) drawSurvey(c, v, W, H, dpr, T, opt.lineScale || 1);
  // 5. 選取
  if (opt.sel && S.sel.size) drawSelection(c, v, W, H, dpr, T);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawGrid(c, v, W, H, dpr, T) {
  const s = v.s;
  let step = Math.pow(10, Math.ceil(Math.log10(25 / s)));
  if (step * s / 5 >= 25) step /= 5; else if (step * s / 2 >= 25) step /= 2;
  const [x0, y0, x1, y1] = viewBox(v, W, H);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.lineWidth = 1;
  const major = step * 5;
  const seg = (ax, ay, bx, by) => { const p = toScreen(ax, ay, v, W, H), q = toScreen(bx, by, v, W, H); c.moveTo(p[0], p[1]); c.lineTo(q[0], q[1]); };
  for (const [st, col] of [[step, T.grid], [major, T.grid2]]) {
    c.strokeStyle = col; c.beginPath();
    for (let x = Math.ceil(x0 / st) * st; x <= x1; x += st) seg(x, y0, x, y1);
    for (let y = Math.ceil(y0 / st) * st; y <= y1; y += st) seg(x0, y, x1, y);
    c.stroke();
  }
}

const charCache = new Map();
let measureCtx = null;
function charW100(ch) {
  let w = charCache.get(ch);
  if (w === undefined) {
    if (!measureCtx) { measureCtx = document.createElement('canvas').getContext('2d'); measureCtx.font = `100px ${FONT}`; }
    w = measureCtx.measureText(ch).width;
    charCache.set(ch, w);
  }
  return w;
}
function strW100(s) { let w = 0; for (const ch of s) w += charW100(ch); return w; }
function layoutText(tx) {
  if (tx.lay) return tx.lay;
  const raw = tx.s.split('\n');
  const lines = [];
  const K = TEXTK * settings.textScale;
  const maxW = tx.ww > 0 ? tx.ww / (tx.h * K) * 100 / (tx.wf || 1) * 1.02 : 0;
  for (const r of raw) {
    if (!maxW) { lines.push({ s: r, w: strW100(r) }); continue; }
    let curS = '', curW = 0, lastSp = -1;
    for (const ch of r) {
      const cw = charW100(ch);
      if (curW + cw > maxW && curS) {
        if (lastSp > 0 && ch.charCodeAt(0) < 0x2e80) {
          const head = curS.slice(0, lastSp), tail = curS.slice(lastSp + 1);
          lines.push({ s: head, w: strW100(head) }); curS = tail; curW = strW100(tail);
        } else { lines.push({ s: curS, w: curW }); curS = ''; curW = 0; }
        lastSp = -1;
        if (ch === ' ') continue;
      }
      if (ch === ' ') lastSp = curS.length;
      curS += ch; curW += cw;
    }
    lines.push({ s: curS, w: curW });
  }
  tx.lay = lines;
  return lines;
}
function drawText(c, tx, v, W, H, dpr, col) {
  const K = TEXTK * settings.textScale;
  const px = tx.h * v.s;
  if (px < 1.3) return;
  const [sx, sy] = toScreen(tx.x, tx.y, v, W, H);
  c.setTransform(dpr, 0, 0, dpr, dpr * sx, dpr * sy);
  const tr = tx.r - (v.r || 0);
  if (tr) c.rotate(-tr);
  const lines = layoutText(tx);
  const fs = px * K;
  let xs = tx.wf || 1;
  if (tx.fit && lines[0]) { const w = lines[0].w / 100 * fs; if (w > 0) xs = tx.fit * v.s / w; }
  if (xs !== 1) c.scale(xs, 1);
  const lh = px * 1.6667 * (tx.ls || 1);
  const tot = px + (lines.length - 1) * lh;
  let base;
  if (tx.mt) base = (tx.att <= 3 ? 0 : tx.att <= 6 ? -tot / 2 : -tot) + px;
  else base = tx.ay * px;
  c.fillStyle = col;
  if (px < 4.5) {
    c.globalAlpha = 0.55;
    for (let i = 0; i < lines.length; i++) { const w = lines[i].w / 100 * fs; if (w > 0) c.fillRect(-tx.ax * w, base + i * lh - px * 0.85, w, px * 0.8); }
    c.globalAlpha = 1;
    return;
  }
  c.font = `${fs}px ${FONT}`;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (!L.s) continue;
    const w = L.w / 100 * fs;
    c.fillText(L.s, -tx.ax * w, base + i * lh);
  }
}

function entPath(c, e, ox, oy) {
  const D = S.D, P = D.pts;
  c.beginPath();
  if (D.entP0[e] >= 0) for (let i = D.entP0[e]; i < D.entP1[e]; i++) {
    if (layerHidden(D.pl[i])) continue;
    const st = D.ps[i], n = D.pn[i], k = D.pk[i];
    if (k === 2) { for (let j = 0; j + 1 < n; j += 2) { const a = 2 * (st + j); c.moveTo(P[a] - ox, P[a + 1] - oy); c.lineTo(P[a + 2] - ox, P[a + 3] - oy); } continue; }
    if (k === 1) {
      let off = st;
      for (let r = 0; r < D.prn[i]; r++) { const rn = D.rings[D.prs[i] + r]; c.moveTo(P[2 * off] - ox, P[2 * off + 1] - oy); for (let j = 1; j < rn; j++) c.lineTo(P[2 * (off + j)] - ox, P[2 * (off + j) + 1] - oy); c.closePath(); off += rn; }
      continue;
    }
    c.moveTo(P[2 * st] - ox, P[2 * st + 1] - oy);
    if (n === 1) c.lineTo(P[2 * st] - ox + 1e-9, P[2 * st + 1] - oy);
    for (let j = 1; j < n; j++) c.lineTo(P[2 * (st + j)] - ox, P[2 * (st + j) + 1] - oy);
    if (D.pf[i] & 1) c.closePath();
  }
}
function entTextRects(c, e, v, W, H, dpr, pad = 2) {
  const D = S.D;
  if (D.entT0[e] < 0) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (let i = D.entT0[e]; i < D.entT1[e]; i++) {
    if (layerHidden(D.texts[i].l)) continue;
    const b = D.texts[i].bb;
    const [x0, y0] = toScreen(b[0], b[3], v, W, H), [x1, y1] = toScreen(b[2], b[1], v, W, H);
    c.strokeRect(x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad);
  }
}
// 物件外框描繪（選取 / 滑過）
export function strokeEnt(c, e, v, W, H, dpr, color, widthPx, alpha = 1) {
  const s = v.s;
  c.save();
  c.globalAlpha = alpha;
  c.strokeStyle = color; c.lineJoin = 'round'; c.lineCap = 'round';
  c.setTransform(...worldXform(v, W, H, dpr, v.cx, v.cy));
  entPath(c, e, v.cx, v.cy);
  c.lineWidth = widthPx / s;
  c.stroke();
  c.lineWidth = Math.max(1, widthPx / 2.5);
  entTextRects(c, e, v, W, H, dpr);
  c.restore();
}
function drawSelection(c, v, W, H, dpr, T) {
  const D = S.D;
  const many = S.sel.size > 3000;
  for (const e of S.sel) strokeEnt(c, e, v, W, H, dpr, T.sel, many ? 2 : 5, 0.35);
  for (const e of S.sel) strokeEnt(c, e, v, W, H, dpr, T.sel, 1.6, 1);
  if (S.sel.size > 30) { c.setTransform(dpr, 0, 0, dpr, 0, 0); return; }
  const grips = [];
  if (S.edit) { for (const g of S.edit.gripPts()) grips.push(g.x, g.y); }
  else {
  const P = D.pts;
  for (const e of S.sel) {
    if (D.entP0[e] >= 0) for (let i = D.entP0[e]; i < D.entP1[e]; i++) {
      const st = D.ps[i], n = D.pn[i];
      if ((D.pf[i] & 2) && n <= 200) for (let j = 0; j < n; j++) grips.push(P[2 * (st + j)], P[2 * (st + j) + 1]);
      else if (n > 1 && D.pk[i] === 0) grips.push(P[2 * st], P[2 * st + 1], P[2 * (st + n - 1)], P[2 * (st + n - 1) + 1]);
      if (!isNaN(D.pcx[i])) grips.push(D.pcx[i], D.pcy[i]);
    }
    if (D.entT0[e] >= 0) for (let i = D.entT0[e]; i < D.entT1[e]; i++) grips.push(D.texts[i].x, D.texts[i].y);
  }
  }
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = '#2f80ed'; c.strokeStyle = '#0b1e3a'; c.lineWidth = 1;
  for (let i = 0; i < grips.length && i < 4000; i += 2) {
    const [x, y] = toScreen(grips[i], grips[i + 1], v, W, H);
    c.fillRect(x - 4, y - 4, 8, 8); c.strokeRect(x - 4, y - 4, 8, 8);
  }
}

// ---------------------------------------------------------------- 測量點（RTK 匯入）
const SV_DARK = ['#4dabf7', '#ffd43b', '#ff6b6b', '#69db7c', '#da77f2', '#ffa94d', '#38d9a9', '#f783ac', '#a9e34b', '#e599f7'];
const SV_LIGHT = ['#1864ab', '#b8860b', '#c92a2a', '#2b8a3e', '#862e9c', '#d9480f', '#087f5b', '#a61e4d', '#5c940d', '#9c36b5'];
export function svColor(code, T) {
  const sv = S.survey; if (!sv) return '#4dabf7';
  let i = sv.codes.indexOf(code || '');
  if (i < 0) i = 0;
  const light = T.bg === '#ffffff' || T.mono;
  if (T.mono) return T.mono;
  return (light ? SV_LIGHT : SV_DARK)[i % 10];
}
export const svVisible = (p) => !S.survey.hidden.includes(p.code || '');
export function svLabelOf(p, mode) {
  const z = p.z != null && isFinite(p.z) ? `H=${p.z.toFixed(3)}` : '';
  if (mode === 'id') return [p.id];
  if (mode === 'z') return z ? [z] : [];
  if (mode === 'none') return [];
  if (mode === 'all') return [p.id + (p.code ? '  ' + p.code : ''), z].filter(Boolean);
  return [p.id, z].filter(Boolean);
}
function drawSurvey(c, v, W, H, dpr, T, scale) {
  const sv = S.survey;
  const [x0, y0, x1, y1] = viewBox(v, W, H);
  const vis = [];
  for (let i = 0; i < sv.pts.length; i++) { const p = sv.pts[i]; if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && svVisible(p)) vis.push(i); }
  if (!vis.length) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = 4 * scale;
  c.lineWidth = 1.4 * scale;
  for (const i of vis) {
    const p = sv.pts[i];
    const [x, y] = toScreen(p.x, p.y, v, W, H);
    c.strokeStyle = svColor(p.code, T);
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.moveTo(x - r * 1.8, y); c.lineTo(x + r * 1.8, y); c.moveTo(x, y - r * 1.8); c.lineTo(x, y + r * 1.8); c.stroke();
  }
  const mode = settings.svLabel || 'both';
  if (mode === 'none' || vis.length > 2500) return;
  // 標籤避開重疊：用格子記錄已佔用的位置
  const fs = 11 * scale, lh = fs * 1.2;
  c.font = `${fs}px ${FONT}`; c.textBaseline = 'top'; c.lineJoin = 'round';
  const cell = 8 * scale, used = new Set();
  const occupied = (bx, by, bw, bh) => {
    for (let gx = Math.floor(bx / cell); gx <= Math.floor((bx + bw) / cell); gx++) for (let gy = Math.floor(by / cell); gy <= Math.floor((by + bh) / cell); gy++) if (used.has(gx + ',' + gy)) return true;
    return false;
  };
  const occupy = (bx, by, bw, bh) => { for (let gx = Math.floor(bx / cell); gx <= Math.floor((bx + bw) / cell); gx++) for (let gy = Math.floor(by / cell); gy <= Math.floor((by + bh) / cell); gy++) used.add(gx + ',' + gy); };
  for (const i of vis) {
    const p = sv.pts[i];
    const lines = svLabelOf(p, mode); if (!lines.length) continue;
    const [x, y] = toScreen(p.x, p.y, v, W, H);
    const bw = Math.max(...lines.map(l => c.measureText(l).width)), bh = lines.length * lh;
    const cands = [[x + r + 3, y - bh - 1], [x + r + 3, y + 2], [x - r - 3 - bw, y - bh - 1], [x - r - 3 - bw, y + 2]];
    const pos = cands.find(([bx, by]) => !occupied(bx, by, bw, bh));
    if (!pos) continue;
    occupy(pos[0], pos[1], bw, bh);
    const col = svColor(p.code, T);
    lines.forEach((l, k) => {
      c.strokeStyle = T.bg; c.lineWidth = 3 * scale; c.strokeText(l, pos[0], pos[1] + k * lh);
      c.fillStyle = col; c.fillText(l, pos[0], pos[1] + k * lh);
    });
  }
  c.textBaseline = 'alphabetic';
}
export function svHit(sx, sy, ap = S.touch ? 14 : 7) {
  const sv = S.survey; if (!sv || !S.D || S.layout != null) return -1;
  let best = -1, bd = ap;
  for (let i = 0; i < sv.pts.length; i++) {
    const p = sv.pts[i]; if (!svVisible(p)) continue;
    const [x, y] = toScreen(p.x, p.y);
    const d = Math.hypot(x - sx, y - sy);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
function svKey() { return S.file ? 'sv:' + S.file.name + ':' + S.file.size : null; }
export function saveSurvey() {
  const k = svKey(); if (!k) return;
  if (!S.survey || !S.survey.pts.length) { try { localStorage.removeItem('cadv:' + k); } catch { } return; }
  const sv = S.survey;
  store.set(k, { pts: sv.pts.map(p => [p.id, p.E, p.N, p.z ?? null, p.code || '']), hidden: sv.hidden, src: sv.src, crs: sv.crs || 'SAME' });
}
export function setSurvey(rows, src, crs) {
  // rows: [{id,E,N,z,code}]，座標為公尺；crs = 測量點的座標系統（'SAME' 表示與圖面相同）
  if (!rows || !rows.length) { S.survey = null; return; }
  const k = UNIT_M[S.units];
  crs = crs || S.survey?.crs || 'SAME';
  const codes = [];
  for (const r of rows) if (!codes.includes(r.code || '')) codes.push(r.code || '');
  const prevHidden = S.survey?.hidden || [];
  S.survey = {
    pts: rows.map(r => { const [E, N] = crsToDraw(r.E, r.N, crs); return { ...r, x: E / k - S.D.origin[0], y: N / k - S.D.origin[1] }; }),
    codes, hidden: prevHidden.filter(c => codes.includes(c)), src: src || S.survey?.src || [], crs,
  };
}
export function loadSurvey() {
  S.survey = null; S.svHover = -1; S.svSel = -1;
  const k = svKey(); if (!k) return;
  const d = store.get(k, null);
  if (!d || !d.pts || !d.pts.length) return;
  setSurvey(d.pts.map(a => ({ id: a[0], E: a[1], N: a[2], z: a[3], code: a[4] })), d.src, d.crs || 'SAME');
  S.survey.hidden = d.hidden || [];
}
// 圖面單位改變時重算測量點位置
export function refreshSurveyUnits() { refreshMeasurementLabels(); drawOverlay(); if (S.survey) { const h = S.survey.hidden; setSurvey(S.survey.pts.map(({ id, E, N, z, code }) => ({ id, E, N, z, code }))); S.survey.hidden = h; requestRender(); } }

// ---------------------------------------------------------------- 覆蓋層（游標、鎖點、標註）
export function drawOverlay() {
  const { W, H, dpr } = S;
  const c = octx;
  const T = theme();
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const inLayout = S.layout != null;
  if (!inLayout) drawMarkups(c, S.view, W, H, T);
  if (!inLayout && S.D && S.hover >= 0 && !S.sel.has(S.hover) && !S.touch) strokeEnt(c, S.hover, S.view, W, H, dpr, T.sel, 3, 0.75);
  if (S.rubber && (S.mouse || S.lastTap)) {
    // 觸控沒有游標：以最後點的位置畫出已量的線
    const w = (S.touch || !S.mouse) ? (S.lastTap || curWorld()) : curWorld();
    if (w) { c.save(); try { S.rubber(c, w); } catch { } c.restore(); }
  }
  if (S.ovHook) { c.save(); try { S.ovHook(c); } catch { } c.restore(); }
  if (S.winSel) {
    const { x0, y0, x1, y1 } = S.winSel;
    const crossing = x1 < x0;
    c.fillStyle = crossing ? 'rgba(80,200,80,.18)' : 'rgba(80,120,255,.18)';
    c.strokeStyle = crossing ? '#6c6' : '#6af';
    c.setLineDash(crossing ? [5, 4] : []);
    c.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    c.strokeRect(Math.min(x0, x1) + .5, Math.min(y0, y1) + .5, Math.abs(x1 - x0), Math.abs(y1 - y0));
    c.setLineDash([]);
  }
  if (S.gps && S.D && !inLayout) drawGps(c);
  if (S.survey && S.D && !inLayout) for (const [i, strong] of [[S.svSel, true], [S.svHover, false]]) {
    const p = S.survey.pts[i]; if (!p || (!strong && i === S.svSel)) continue;
    const [x, y] = toScreen(p.x, p.y);
    c.strokeStyle = T.sel; c.lineWidth = strong ? 3 : 2;
    c.beginPath(); c.arc(x, y, strong ? 10 : 8, 0, Math.PI * 2); c.stroke();
    const lines = [`測點 ${p.id}${p.code ? '　' + p.code : ''}`, `E ${fmtE(p.E)}　N ${fmtE(p.N)}`];
    if (p.z != null && isFinite(p.z)) lines.push(`H = ${p.z.toFixed(3)}`);
    c.font = `12px ${FONT}`;
    const bw = Math.max(...lines.map(l => c.measureText(l).width)) + 14, bh = lines.length * 17 + 8;
    const bx = Math.min(W - bw - 4, x + 14), by = Math.max(4, y - bh - 10);
    c.fillStyle = 'rgba(48,56,68,.96)'; c.fillRect(bx, by, bw, bh); c.strokeStyle = '#6c7a92'; c.lineWidth = 1; c.strokeRect(bx + .5, by + .5, bw - 1, bh - 1);
    c.fillStyle = '#fff'; c.textBaseline = 'top'; lines.forEach((l, k) => c.fillText(l, bx + 7, by + 5 + k * 17)); c.textBaseline = 'alphabetic';
  }
  drawUCS(c, H, T);
  const tip = $('#snaptip');
  if (S.mouse && !S.touch) {
    const { sx, sy } = S.mouse;
    if (!S.panMode) {
      c.strokeStyle = T.cross; c.lineWidth = 1;
      const full = settings.crosshair >= 100;
      const L = full ? Math.max(W, H) * 2 : Math.max(W, H) * settings.crosshair / 100;
      const x = Math.round(sx) + 0.5, y = Math.round(sy) + 0.5;
      const pb = 5;
      c.beginPath();
      c.moveTo(x - L, y); c.lineTo(x - pb, y); c.moveTo(x + pb, y); c.lineTo(x + L, y);
      c.moveTo(x, y - L); c.lineTo(x, y - pb); c.moveTo(x, y + pb); c.lineTo(x, y + L);
      c.stroke();
      if (!pendingWantsPoint()) c.strokeRect(x - pb, y - pb, pb * 2, pb * 2);
    }
  }
  if (S.snap && (S.mouse || S.touch)) {
    const [x, y] = toScreen(S.snap.x, S.snap.y);
    drawSnapMarker(c, S.snap.t, x, y, T.snap);
    if (!S.touch && S.mouse) {
      tip.hidden = false; tip.textContent = SNAP_NAMES[S.snap.t];
      tip.style.left = (x + 14) + 'px'; tip.style.top = (y + 14) + 'px';
    } else tip.hidden = true;
  } else tip.hidden = true;
  drawDynTip();
}
function drawDynTip() {
  const el = $('#dyntip');
  const pi = S.pendingInfo;
  const typed = cmdin.value;
  if (!settings.dyn || S.touch || !S.mouse || (!pi && !typed) || (pi && pi.kind === 'string' && !typed)) { el.hidden = true; return; }
  let html = '';
  if (pi) {
    const p = pi.prompt.replace(/\s*\[.*?\]\s*/g, ' ').replace(/\s*<[^>]*>\s*/g, ' ').replace(/[:：]\s*$/, '').trim().replace(/或$/, '').trim();
    html = esc(p);
    if (typed) html += `<span class="dv typing">${esc(typed)}</span>`;
    else if (pi.kind === 'point' && S.D) {
      const w = curWorld();
      if (pi.base && w) {
        const dx = w[0] - pi.base[0], dy = w[1] - pi.base[1];
        html += `<span class="dv">${fmt(Math.hypot(dx, dy))}</span><span class="dv">${fmt(((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360, 1)}°</span>`;
      } else if (w) html += `<span class="dv">${fmt(wx(w[0]))}</span><span class="dv">${fmt(wy(w[1]))}</span>`;
    }
  } else html = `<span class="dv typing">${esc(typed)}</span>`;
  el.innerHTML = html;
  el.hidden = false;
  const { sx, sy } = S.mouse;
  const r = el.getBoundingClientRect();
  el.style.left = Math.min(S.W - r.width - 4, sx + 20) + 'px';
  el.style.top = Math.min(S.H - r.height - 50, sy + 20) + 'px';
}
function drawGps(c) {
  const g = S.gps;
  const [x, y] = toScreen(g.x, g.y);
  const r = Math.max(8, g.acc / UNIT_M[S.units] * S.view.s);
  c.save();
  c.fillStyle = 'rgba(47,128,237,.16)'; c.strokeStyle = 'rgba(47,128,237,.6)'; c.lineWidth = 1;
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); c.stroke();
  if (g.heading != null && !isNaN(g.heading)) {
    const h = (g.heading - 90) * Math.PI / 180;
    c.fillStyle = 'rgba(47,128,237,.5)';
    c.beginPath(); c.moveTo(x, y); c.arc(x, y, 34, h - 0.45, h + 0.45); c.closePath(); c.fill();
  }
  c.fillStyle = '#2f80ed'; c.strokeStyle = '#fff'; c.lineWidth = 3;
  c.beginPath(); c.arc(x, y, 8, 0, Math.PI * 2); c.fill(); c.stroke();
  c.restore();
}
function drawUCS(c, H, T) {
  const x = 14, L = S.W <= 700 ? 28 : 34;
  let y = H - 14;
  const cw = $('#cmdwin');
  if (cw && !cw.hidden) {
    const vr = viewEl.getBoundingClientRect();
    const cr = cw.getBoundingClientRect();
    if (cr.width > 0 && (cr.left - vr.left) < 76) y = Math.max(76, Math.round(cr.top - vr.top) - 12);
  }
  c.strokeStyle = T.cross; c.fillStyle = T.cross; c.lineWidth = 1.2;
  if (S.view.r) {
    // 畫面旋轉時，UCS 圖示改指向世界座標的 X / Y 方向
    c.save(); c.translate(x + L / 2, y - L / 2); c.rotate(S.view.r); c.translate(-(x + L / 2), -(y - L / 2));
  }
  c.beginPath(); c.moveTo(x, y); c.lineTo(x + L, y); c.moveTo(x, y); c.lineTo(x, y - L); c.stroke();
  c.beginPath(); c.moveTo(x + L + 6, y); c.lineTo(x + L - 2, y - 3.5); c.lineTo(x + L - 2, y + 3.5); c.closePath(); c.fill();
  c.beginPath(); c.moveTo(x, y - L - 6); c.lineTo(x - 3.5, y - L + 2); c.lineTo(x + 3.5, y - L + 2); c.closePath(); c.fill();
  if (S.view.r) c.restore();
  c.strokeRect(x - 0.5, y - 9.5, 9, 9);
  c.font = '11px Arial'; c.fillText('X', x + L + 4, y - 6); c.fillText('Y', x + 6, y - L - 2);
  c.font = 'bold 8px Arial'; c.fillText('W', x + 0.8, y - 2);
}
export const SNAP_NAMES = { end: '端點', mid: '中點', cen: '中心點', qua: '四分點', int: '交點', nod: '節點', ins: '插入點', nea: '最近點' };
function drawSnapMarker(c, t, x, y, col) {
  c.strokeStyle = col; c.lineWidth = 2.2; c.beginPath();
  const r = 7;
  if (t === 'end') c.rect(x - r, y - r, 2 * r, 2 * r);
  else if (t === 'mid') { c.moveTo(x, y - r - 1); c.lineTo(x + r + 1, y + r); c.lineTo(x - r - 1, y + r); c.closePath(); }
  else if (t === 'cen') c.arc(x, y, r + 1, 0, Math.PI * 2);
  else if (t === 'qua') { c.moveTo(x, y - r - 1); c.lineTo(x + r + 1, y); c.lineTo(x, y + r + 1); c.lineTo(x - r - 1, y); c.closePath(); }
  else if (t === 'int') { c.moveTo(x - r, y - r); c.lineTo(x + r, y + r); c.moveTo(x + r, y - r); c.lineTo(x - r, y + r); }
  else if (t === 'nod') { c.arc(x, y, r, 0, Math.PI * 2); c.moveTo(x - r * .7, y - r * .7); c.lineTo(x + r * .7, y + r * .7); c.moveTo(x + r * .7, y - r * .7); c.lineTo(x - r * .7, y + r * .7); }
  else if (t === 'ins') { c.rect(x - r, y - r, r * 1.2, r * 1.2); c.rect(x - r * .2, y - r * .2, r * 1.2, r * 1.2); }
  else if (t === 'nea') { c.moveTo(x - r, y - r); c.lineTo(x + r, y - r); c.lineTo(x - r, y + r); c.lineTo(x + r, y + r); c.closePath(); }
  c.stroke();
}

// 標註（紅線、雲形線、文字、量測）
export function bulgeArc(c, x1, y1, x2, y2, b) {
  // 螢幕座標（y 向下）。b 以世界座標方向為準
  if (!b) { c.lineTo(x2, y2); return; }
  const th = 4 * Math.atan(b);
  const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy);
  if (d < 1e-9) return;
  const h = d / (2 * Math.tan(th / 2));
  // 世界座標中心在弦左側 h；螢幕 y 反向 → 左側變右側
  const cx = (x1 + x2) / 2 + dy / d * h, cy = (y1 + y2) / 2 - dx / d * h;
  const r = Math.hypot(x1 - cx, y1 - cy);
  const a0 = Math.atan2(y1 - cy, x1 - cx), a1 = Math.atan2(y2 - cy, x2 - cx);
  c.arc(cx, cy, r, a0, a1, th < 0);
}
export function drawMarkups(c, v, W, H, T, scale = 1) {
  if (!S.markups.length) return;
  const col = T.mk;
  const ls = (W < 600 && scale === 1) ? 0.84 : scale;
  c.save();
  c.lineJoin = 'round'; c.lineCap = 'round';
  for (const m of S.markups) {
    const sp = m.pts.map(p => toScreen(p[0], p[1], v, W, H));
    c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 2 * scale; c.setLineDash([]);
    if (m.type === 'line' || m.type === 'cloud') {
      c.beginPath(); c.moveTo(sp[0][0], sp[0][1]);
      for (let i = 1; i < sp.length; i++) bulgeArc(c, sp[i - 1][0], sp[i - 1][1], sp[i][0], sp[i][1], m.type === 'cloud' ? m.b : 0);
      if (m.type === 'line' && m.closed) c.closePath();
      if (m.type === 'cloud') bulgeArc(c, sp[sp.length - 1][0], sp[sp.length - 1][1], sp[0][0], sp[0][1], m.b);
      c.stroke();
    } else if (m.type === 'text') {
      const fs = m.h * v.s;
      if (fs > 2) {
        c.font = `bold ${fs}px ${FONT}`; c.textBaseline = 'alphabetic';
        const lines = m.text.split('\n');
        lines.forEach((l, i) => c.fillText(l, sp[0][0], sp[0][1] + i * fs * 1.3));
      }
    } else if (m.type === 'dist') {
      const [a, b] = sp;
      c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
      for (const p of [a, b]) { c.beginPath(); c.arc(p[0], p[1], 3 * scale, 0, Math.PI * 2); c.fill(); }
      const f = m.lf ?? 0.5;
      label(c, a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, m.label, col, ls);
    } else if (m.type === 'area') {
      c.beginPath(); sp.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath();
      c.globalAlpha = 0.18; c.fill(); c.globalAlpha = 1; c.stroke();
      let cx = 0, cy = 0; for (const p of sp) { cx += p[0]; cy += p[1]; } cx /= sp.length; cy /= sp.length;
      label(c, cx, cy, m.label, col, ls);
    } else if (m.type === 'chain' || m.type === 'path') {
      c.lineWidth = 3 * scale;
      c.beginPath(); sp.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.stroke();
      const nodes = m.type === 'chain' ? sp : (m.nodes || [0, sp.length - 1]).map(i => sp[i]);
      for (const p of nodes) { c.beginPath(); c.arc(p[0], p[1], 3.5 * scale, 0, Math.PI * 2); c.fill(); }
      if (m.segs && m.segs.length > 1) for (const sg of m.segs) {
        const p = toScreen(sg[0], sg[1], v, W, H);
        label(c, p[0], p[1], sg[2], col, ls * 0.85);
      }
      const end = nodes[nodes.length - 1];
      label(c, end[0] + 12 * ls, end[1] - 16 * ls, m.label, col, ls, 'left');
    } else if (m.type === 'circle') {
      const r = Math.hypot(sp[1][0] - sp[0][0], sp[1][1] - sp[0][1]);
      c.beginPath(); c.arc(sp[0][0], sp[0][1], r, 0, Math.PI * 2); c.stroke();
    } else if (m.type === 'leader') {
      c.beginPath(); sp.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.stroke();
      if (sp.length > 1) arrowScreen(c, sp[0], sp[1], 12 * scale);
      const end = sp[sp.length - 1], fs = Math.max(11 * scale, (m.h || 0) * v.s);
      c.font = `bold ${fs}px ${FONT}`; c.textBaseline = 'middle';
      const left = sp.length > 1 && sp[sp.length - 2][0] > end[0];
      const lines = String(m.text || '').split('\n');
      lines.forEach((l, k) => { const w = c.measureText(l).width; c.fillText(l, left ? end[0] - w - 6 : end[0] + 6, end[1] + (k - (lines.length - 1) / 2) * fs * 1.25); });
      c.textBaseline = 'alphabetic';
    } else if (m.type === 'dim') {
      drawDim(c, m, v, W, H, T, scale);
    } else if (m.type === 'sta') {
      const [a, q] = sp;
      c.setLineDash([5 * scale, 4 * scale]); c.lineWidth = 1.5 * scale;
      c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(q[0], q[1]); c.stroke(); c.setLineDash([]);
      c.beginPath(); c.arc(q[0], q[1], 4 * scale, 0, Math.PI * 2); c.fill();
      c.lineWidth = 2 * scale;
      c.beginPath(); c.moveTo(a[0] - 7 * scale, a[1]); c.lineTo(a[0] + 7 * scale, a[1]); c.moveTo(a[0], a[1] - 7 * scale); c.lineTo(a[0], a[1] + 7 * scale); c.stroke();
      label(c, a[0] + 12 * ls, a[1] - 22 * ls, m.label, col, ls, 'left');
    } else if (m.type === 'olen') {
      const [a] = sp;
      c.beginPath(); c.arc(a[0], a[1], 3.5 * scale, 0, Math.PI * 2); c.fill();
      label(c, a[0] + 8 * ls, a[1] - 14 * ls, m.label, col, ls, 'left');
    } else if (m.type === 'pt') {
      const [a] = sp;
      c.lineWidth = 2 * scale;
      c.beginPath(); c.arc(a[0], a[1], 6 * scale, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(a[0] - 10 * scale, a[1]); c.lineTo(a[0] + 10 * scale, a[1]); c.moveTo(a[0], a[1] - 10 * scale); c.lineTo(a[0], a[1] + 10 * scale); c.stroke();
      label(c, a[0] + 12 * ls, a[1] - 26 * ls, m.label, col, ls, 'left');
    } else if (m.type === 'id') {
      const [a] = sp;
      c.beginPath(); c.moveTo(a[0] - 6, a[1]); c.lineTo(a[0] + 6, a[1]); c.moveTo(a[0], a[1] - 6); c.lineTo(a[0], a[1] + 6); c.stroke();
      label(c, a[0] + 8, a[1] - 12, m.label, col, ls, 'left');
    }
  }
  c.restore();
}
function arrowScreen(c, tip, from, size) {
  const dx = from[0] - tip[0], dy = from[1] - tip[1], d = Math.hypot(dx, dy) || 1;
  const ux = dx / d, uy = dy / d, w = size * 0.32;
  c.beginPath(); c.moveTo(tip[0], tip[1]); c.lineTo(tip[0] + ux * size - uy * w, tip[1] + uy * size + ux * w); c.lineTo(tip[0] + ux * size + uy * w, tip[1] + uy * size - ux * w); c.closePath(); c.fill();
}
// 尺寸標註幾何（世界座標）：回傳要畫的線、箭頭與文字位置
export function dimGeom(m) {
  const P = m.pts;
  if (m.kind === 'lin' || m.kind === 'ali') {
    const [p1, p2, pos] = P;
    const a = m.kind === 'ali' ? Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) : m.ang;
    const u = [Math.cos(a), Math.sin(a)], n = [-u[1], u[0]];
    const off = (pos[0] - p1[0]) * n[0] + (pos[1] - p1[1]) * n[1];
    const t1 = 0, t2 = (p2[0] - p1[0]) * u[0] + (p2[1] - p1[1]) * u[1];
    const base = [p1[0] + n[0] * off, p1[1] + n[1] * off];
    const d1 = [base[0] + u[0] * t1, base[1] + u[1] * t1], d2 = [base[0] + u[0] * t2, base[1] + u[1] * t2];
    const o2 = (p2[0] - p1[0]) * n[0] + (p2[1] - p1[1]) * n[1];
    const h = m.h, sgn = (v0) => (off - v0 >= 0 ? 1 : -1);
    const e1 = [[p1[0] + n[0] * sgn(0) * h * 0.4, p1[1] + n[1] * sgn(0) * h * 0.4], [d1[0] + n[0] * sgn(0) * h * 0.6, d1[1] + n[1] * sgn(0) * h * 0.6]];
    const e2 = [[p2[0] + n[0] * sgn(o2) * h * 0.4, p2[1] + n[1] * sgn(o2) * h * 0.4], [d2[0] + n[0] * sgn(o2) * h * 0.6, d2[1] + n[1] * sgn(o2) * h * 0.6]];
    const mid = [(d1[0] + d2[0]) / 2 + n[0] * h * 0.7 * (off >= 0 ? 1 : -1), (d1[1] + d2[1]) / 2 + n[1] * h * 0.7 * (off >= 0 ? 1 : -1)];
    return { lines: [e1, e2, [d1, d2]], arrows: [[d1, d2], [d2, d1]], text: dimText(Math.abs(t2)), tpos: mid, tang: a, val: Math.abs(t2) };
  }
  if (m.kind === 'rad' || m.kind === 'dia') {
    const [c0, pos] = P, r = m.r;
    const a = Math.atan2(pos[1] - c0[1], pos[0] - c0[0]);
    const on = [c0[0] + r * Math.cos(a), c0[1] + r * Math.sin(a)];
    const st = m.kind === 'dia' ? [c0[0] - r * Math.cos(a), c0[1] - r * Math.sin(a)] : c0;
    const arrows = [[on, st]]; if (m.kind === 'dia') arrows.push([st, on]);
    const val = m.kind === 'dia' ? 2 * r : r;
    return { lines: [[st, on], [on, pos]], arrows, text: (m.kind === 'dia' ? 'Ø' : 'R') + dimText(val), tpos: pos, tang: 0, val, free: true };
  }
  if (m.kind === 'ang') {
    const [vx, p1, p2, pos] = P;
    const R = Math.hypot(pos[0] - vx[0], pos[1] - vx[1]);
    let a1 = Math.atan2(p1[1] - vx[1], p1[0] - vx[0]), a2 = Math.atan2(p2[1] - vx[1], p2[0] - vx[0]);
    const ap = Math.atan2(pos[1] - vx[1], pos[0] - vx[0]);
    const norm = (x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    let sw = norm(a2 - a1);
    if (norm(ap - a1) > sw) { [a1, a2] = [a2, a1]; sw = 2 * Math.PI - sw; }
    const arc = []; const n = Math.max(8, Math.ceil(sw / (Math.PI / 64)));
    for (let i = 0; i <= n; i++) { const t = a1 + sw * i / n; arc.push([vx[0] + R * Math.cos(t), vx[1] + R * Math.sin(t)]); }
    const am = a1 + sw / 2, h = m.h;
    const ends = [[vx[0] + R * Math.cos(a1), vx[1] + R * Math.sin(a1)], [vx[0] + R * Math.cos(a2), vx[1] + R * Math.sin(a2)]];
    const deg = sw * 180 / Math.PI;
    return { lines: [arc, [vx, [vx[0] + (R + h * 0.6) * Math.cos(a1), vx[1] + (R + h * 0.6) * Math.sin(a1)]], [vx, [vx[0] + (R + h * 0.6) * Math.cos(a2), vx[1] + (R + h * 0.6) * Math.sin(a2)]]],
      arrows: [[ends[0], arc[1]], [ends[1], arc[arc.length - 2]]], text: deg.toFixed(2) + '°', tpos: [vx[0] + (R + h * 0.9) * Math.cos(am), vx[1] + (R + h * 0.9) * Math.sin(am)], tang: am - Math.PI / 2, val: deg, poly: true };
  }
  return null;
}
function drawDim(c, m, v, W, H, T, scale) {
  const g = dimGeom(m); if (!g) return;
  const S2 = (p) => toScreen(p[0], p[1], v, W, H);
  c.lineWidth = 1.3 * scale;
  for (const ln of g.lines) { c.beginPath(); ln.forEach((p, i) => { const q = S2(p); i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); }); c.stroke(); }
  const ah = Math.max(6, Math.min(16, m.h * v.s * 0.9));
  for (const [tip, from] of g.arrows) arrowScreen(c, S2(tip), S2(from), ah);
  const fs = m.h * v.s;
  if (fs < 4) return;
  const tp = S2(g.tpos);
  let ang = -(g.tang - (v.r || 0));
  ang = Math.atan2(Math.sin(ang), Math.cos(ang));
  if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
  c.save(); c.translate(tp[0], tp[1]); if (!g.free) c.rotate(ang);
  c.font = `${fs}px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.lineWidth = 3; c.strokeStyle = T.bg; c.strokeText(g.text, 0, 0); c.fillText(g.text, 0, 0);
  c.restore(); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}
function label(c, x, y, text, col, scale = 1, align = 'center') {
  c.font = `bold ${13 * scale}px ${FONT}`;
  const lines = String(text).split('\n');
  const w = Math.max(...lines.map(l => c.measureText(l).width)) + 10 * scale;
  const h = lines.length * 16 * scale + 4 * scale;
  const x0 = align === 'center' ? x - w / 2 : x;
  const y0 = y - h / 2;
  c.fillStyle = 'rgba(255,255,255,.92)'; c.fillRect(x0, y0, w, h);
  c.strokeStyle = col; c.lineWidth = 1 * scale; c.strokeRect(x0 + .5, y0 + .5, w, h);
  c.fillStyle = '#b00000'; c.textBaseline = 'middle'; c.textAlign = 'left';
  lines.forEach((l, i) => c.fillText(l, x0 + 5 * scale, y0 + 2 * scale + 8 * scale + i * 16 * scale));
  c.textBaseline = 'alphabetic';
}
export { label as drawLabel };
// 標註、視圖、出圖框存的是相對於圖面原點的座標；原點取自圖面範圍，文字內容一變（例如改編碼）就會移動。
// 這裡記下存檔時的原點，下次開圖若不同就平移回正確位置。
function migrateOrigin(D, fkey) {
  if (!fkey) return;
  const [ox, oy] = D.origin, prev = store.get('org:' + fkey, null);
  let d = null;
  if (prev) d = [prev[0] - ox, prev[1] - oy];
  else {
    // 舊資料沒有記原點：點位標籤裡有絕對座標，用它反推
    const pt = store.get('mk:' + fkey, []).find(m => m.type === 'pt' && /E [\d,.-]+\nN [\d,.-]+/.test(m.label || ''));
    if (pt) {
      const m = pt.label.match(/E ([\d,.-]+)\nN ([\d,.-]+)/), E = +m[1].replace(/,/g, ''), N = +m[2].replace(/,/g, '');
      const span = Math.hypot(D.ext[2] - D.ext[0], D.ext[3] - D.ext[1]);
      for (const u of ['m', 'mm', 'cm', 'ft', 'in']) {
        const dx = E / UNIT_M[u] - ox - pt.pts[0][0], dy = N / UNIT_M[u] - oy - pt.pts[0][1];
        if (Math.hypot(dx, dy) < span * 0.5) { const tol = 0.002 / UNIT_M[u]; if (Math.abs(dx) > tol || Math.abs(dy) > tol) d = [dx, dy]; break; }
      }
    }
  }
  if (d && (Math.abs(d[0]) > 1e-9 || Math.abs(d[1]) > 1e-9)) {
    const mv = (p) => [p[0] + d[0], p[1] + d[1], ...p.slice(2)];
    const mk = store.get('mk:' + fkey, []);
    if (mk.length) store.set('mk:' + fkey, mk.map(m => ({ ...m, pts: (m.pts || []).map(mv), ...(m.segs ? { segs: m.segs.map(mv) } : {}) })));
    for (const k of ['views:', 'pub:']) {
      const a = store.get(k + fkey, []);
      if (a.length) store.set(k + fkey, a.map(v => v.layout != null || v.kind === 'layout' ? v : { ...v, cx: v.cx + d[0], cy: v.cy + d[1] }));
    }
  }
  store.set('org:' + fkey, [ox, oy]);
}
function markupKey() { return S.file ? 'mk:' + S.file.name + ':' + S.file.size : null; }
function loadMarkups() { const k = markupKey(); return k ? store.get(k, []) : []; }
export function saveCalib() {
  if (S.file) store.set('cal:' + S.file.name + ':' + S.file.size, S.calib || null);
  refreshMeasurementLabels(); drawOverlay();
}
// 原始幾何數值是唯一依據；更新顯示及 DXF 匯出所共用的文字。
function refreshMeasurementLabels() {
  const pathLength = (pts, from = 0, to = pts.length - 1) => {
    let d = 0;
    for (let i = from + 1; i <= to; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return d;
  };
  for (const m of S.markups) {
    if (m.type === 'dist' && Number.isFinite(m.val)) {
      m.label = (m.note?.startsWith('多點距離') ? '合計 ' : '') + lenShort(m.val);
    } else if ((m.type === 'area' || m.type === 'id') && Number.isFinite(m.area)) {
      m.label = areaShort(m.area);
    } else if ((m.type === 'chain' || m.type === 'path') && m.pts?.length > 1) {
      const nodes = m.type === 'chain' ? m.pts.map((_, i) => i) : m.nodes;
      const total = Number.isFinite(m.val) ? m.val : pathLength(m.pts);
      m.label = (m.type === 'path' ? '沿線 ' : (m.segs?.length > 1 ? '合計 ' : '')) + lenShort(total);
      if (m.segs && nodes?.length === m.segs.length + 1 && nodes.every((n, i) => Number.isInteger(n) && n >= 0 && n < m.pts.length && (!i || n >= nodes[i - 1]))) {
        m.segs.forEach((sg, i) => { sg[2] = lenShort(pathLength(m.pts, nodes[i], nodes[i + 1])); });
      }
    } else if (m.type === 'olen' && Number.isFinite(m.val)) {
      m.label = lenShort(m.val);
      if (Number.isFinite(m.total) && m.totalCount > 1) m.label += '\n合計 ' + lenShort(m.total) + '（' + m.totalCount + ' 個）';
    } else if (m.type === 'pt' && m.pts?.length) {
      m.label = 'P' + m.n + '\nE ' + fmtE(toM(wx(m.pts[0][0]))) + '\nN ' + fmtE(toM(wy(m.pts[0][1])));
    }
  }
}
export function saveMarkups() { const k = markupKey(); if (k) { refreshMeasurementLabels(); store.set(k, S.markups); } }
export function addMarkup(m) { S.markups.push(m); S.redo = []; saveMarkups(); drawOverlay(); }

// ---------------------------------------------------------------- 點選與鎖點
export function curWorld() {
  if (!S.mouse) return null;
  if (S.snap) return [S.snap.x, S.snap.y];
  return toWorld(S.mouse.sx, S.mouse.sy);
}
function tilesNear(x, y, tol, D = S.D) {
  return D.tiles.filter(t => x >= t.bb[0] - tol && x <= t.bb[2] + tol && y >= t.bb[1] - tol && y <= t.bb[3] + tol);
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx, qy = ay + t * dy;
  return [Math.hypot(px - qx, py - qy), qx, qy];
}
function inRings(D, i, x, y) {
  let inside = false, off = D.ps[i];
  const P = D.pts;
  for (let r = 0; r < D.prn[i]; r++) {
    const n = D.rings[D.prs[i] + r];
    for (let a = 0, b = n - 1; a < n; b = a++) {
      const ax = P[2 * (off + a)], ay = P[2 * (off + a) + 1], bx = P[2 * (off + b)], by = P[2 * (off + b) + 1];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
    }
    off += n;
  }
  return inside;
}
function primDist(D, i, x, y) {
  const P = D.pts, s = D.ps[i], n = D.pn[i], k = D.pk[i];
  if (k === 3) return Math.hypot(P[2 * s] - x, P[2 * s + 1] - y);
  if (k === 1) return inRings(D, i, x, y) ? 0 : Infinity;
  let best = Infinity;
  if (k === 2) { for (let j = 0; j + 1 < n; j += 2) { const a = 2 * (s + j); best = Math.min(best, segDist(x, y, P[a], P[a + 1], P[a + 2], P[a + 3])[0]); } return best; }
  for (let j = 1; j < n; j++) { const a = 2 * (s + j - 1); best = Math.min(best, segDist(x, y, P[a], P[a + 1], P[a + 2], P[a + 3])[0]); }
  if (D.pf[i] & 1 && n > 2) { const a = 2 * (s + n - 1), b = 2 * s; best = Math.min(best, segDist(x, y, P[a], P[a + 1], P[b], P[b + 1])[0]); }
  return best;
}
export function pickEnt(sx, sy, ap = S.touch ? 12 : 5) {
  const D = S.D; if (!D || S.layout != null) return -1;
  const [x, y] = toWorld(sx, sy);
  const tol = ap / S.view.s;
  let best = -1, bd = Infinity;
  for (const t of tilesNear(x, y, tol)) {
    for (const i of t.prims) {
      const b = 4 * i;
      if (x < D.pb[b] - tol || x > D.pb[b + 2] + tol || y < D.pb[b + 1] - tol || y > D.pb[b + 3] + tol) continue;
      if (layerHidden(D.pl[i])) continue;
      let d = primDist(D, i, x, y);
      if (D.pk[i] === 1) d = d === 0 ? tol * 0.8 : d; // 填滿優先度較低
      if (D.pk[i] === 2) d = d + tol * 0.3;
      if (d <= tol && d < bd) { bd = d; best = D.pe[i]; }
    }
    for (const ti of t.texts) {
      const tx = D.texts[ti]; const b = tx.bb;
      if (layerHidden(tx.l)) continue;
      if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) { const d = tol * 0.5; if (d < bd) { bd = d; best = tx.e; } }
    }
  }
  return best;
}
export function pickPrimOfEnt(e, x, y) {
  const D = S.D; let best = -1, bd = Infinity;
  if (D.entP0[e] < 0) return -1;
  for (let i = D.entP0[e]; i < D.entP1[e]; i++) {
    if (D.pk[i] !== 0 || D.pn[i] < 2 || layerHidden(D.pl[i])) continue;
    const d = primDist(D, i, x, y); if (d < bd) { bd = d; best = i; }
  }
  return best;
}
export function entsInRect(x0, y0, x1, y1, crossing) {
  const D = S.D; const out = [];
  const minx = Math.min(x0, x1), maxx = Math.max(x0, x1), miny = Math.min(y0, y1), maxy = Math.max(y0, y1);
  for (let e = 0; e < D.ents.length; e++) {
    const b = 4 * e;
    if (!isFinite(D.entBB[b])) continue;
    if (layerHidden(D.ents[e].l) && !entVisible(e)) continue;
    if (!entVisible(e)) continue;
    const inside = D.entBB[b] >= minx && D.entBB[b + 2] <= maxx && D.entBB[b + 1] >= miny && D.entBB[b + 3] <= maxy;
    if (inside) { out.push(e); continue; }
    if (!crossing) continue;
    if (D.entBB[b + 2] < minx || D.entBB[b] > maxx || D.entBB[b + 3] < miny || D.entBB[b + 1] > maxy) continue;
    if (entCrossesRect(e, minx, miny, maxx, maxy)) out.push(e);
  }
  return out;
}
export function entVisible(e) {
  const D = S.D;
  if (D.entP0[e] >= 0) for (let i = D.entP0[e]; i < D.entP1[e]; i++) if (!layerHidden(D.pl[i])) return true;
  if (D.entT0[e] >= 0) for (let i = D.entT0[e]; i < D.entT1[e]; i++) if (!layerHidden(D.texts[i].l)) return true;
  return false;
}
function segRect(ax, ay, bx, by, x0, y0, x1, y1) {
  if (ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1) return true;
  if (bx >= x0 && bx <= x1 && by >= y0 && by <= y1) return true;
  const edges = [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
  for (const [cx, cy, dx, dy] of edges) if (segInt(ax, ay, bx, by, cx, cy, dx, dy)) return true;
  return false;
}
function segInt(ax, ay, bx, by, cx, cy, dx, dy) {
  const r = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (Math.abs(r) < 1e-20) return null;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / r;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / r;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [ax + t * (bx - ax), ay + t * (by - ay)];
}
function entCrossesRect(e, x0, y0, x1, y1) {
  const D = S.D, P = D.pts;
  if (D.entT0[e] >= 0) return true;
  for (let i = D.entP0[e]; i < D.entP1[e]; i++) {
    const s = D.ps[i], n = D.pn[i];
    if (D.pk[i] === 3) { const x = P[2 * s], y = P[2 * s + 1]; if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return true; continue; }
    const step = D.pk[i] === 2 ? 2 : 1;
    for (let j = 0; j + 1 < n; j += step) { const a = 2 * (s + j); if (segRect(P[a], P[a + 1], P[a + 2], P[a + 3], x0, y0, x1, y1)) return true; }
    if (D.pk[i] === 1 && (inRings(D, i, x0, y0) || inRings(D, i, x1, y1))) return true;
  }
  return false;
}

export function findSnap(sx, sy) {
  if (!S.D || !settings.osnap || S.layout != null) return null;
  const ap = S.touch ? 22 : 10;
  const [x, y] = toWorld(sx, sy);
  const tol = ap / S.view.s;
  const M = settings.osnapModes;
  let best = null, bd = Infinity;
  const consider = (t, px, py, bias = 0) => {
    const d = Math.hypot(px - x, py - y);
    if (d <= tol && d + bias * tol < bd) { bd = d + bias * tol; best = { t, x: px, y: py }; }
  };
  const segs = [];
  const sets = S.snapSets || [S.D, ...S.xrefs.filter(q => !q.hidden).map(q => q.D)];
  for (const [qi, D] of sets.entries()) { // 主圖與底圖都能鎖點
  const P = D.pts, layerHidden = (li) => { const L = D.layers[li]; return !L || L.off || L.frozen; };
  for (const tile of tilesNear(x, y, tol, D)) {
    for (const i of tile.prims) {
      const b = 4 * i;
      if (x < D.pb[b] - tol || x > D.pb[b + 2] + tol || y < D.pb[b + 1] - tol || y > D.pb[b + 3] + tol) continue;
      if (layerHidden(D.pl[i])) continue;
      const s = D.ps[i], n = D.pn[i], k = D.pk[i], f = D.pf[i];
      if (k === 3) { if (M.nod) consider('nod', P[2 * s], P[2 * s + 1]); continue; }
      if (k === 1) continue;
      const real = !!(f & 2);
      const hasC = !isNaN(D.pcx[i]);
      const pv = D.pvOf && D.pvOf.get(i);
      if (pv) { // 含弧的聚合線：鎖真正的頂點、各段中點
        for (let q = 0; q < pv[1]; q++) {
          const a = 2 * (s + D.pvi[pv[0] + q]);
          if (M.end) consider('end', P[a], P[a + 1]);
          if (M.mid && q + 1 < pv[1]) {
            const b2 = 2 * (s + D.pvi[pv[0] + q + 1]), g = (b2 - a) / 2;
            if (g === 1) consider('mid', (P[a] + P[b2]) / 2, (P[a + 1] + P[b2 + 1]) / 2, 0.05);
            else if (g > 1) { const m = a + 2 * (g >> 1); consider('mid', P[m], P[m + 1], 0.05); }
          }
        }
      }
      if (k === 2) {
        for (let j = 0; j + 1 < n; j += 2) { const a = 2 * (s + j); collectSeg(segs, P[a], P[a + 1], P[a + 2], P[a + 3], x, y, tol, i + qi * 1e9); }
        continue;
      }
      for (let j = 1; j < n; j++) { const a = 2 * (s + j - 1); collectSeg(segs, P[a], P[a + 1], P[a + 2], P[a + 3], x, y, tol, i + qi * 1e9); }
      if ((f & 1) && n > 2) { const a = 2 * (s + n - 1), b2 = 2 * s; collectSeg(segs, P[a], P[a + 1], P[b2], P[b2 + 1], x, y, tol, i + qi * 1e9); }
      if (M.end) {
        if (real) for (let j = 0; j < n; j++) consider('end', P[2 * (s + j)], P[2 * (s + j) + 1]);
        else if (!(f & 1)) { consider('end', P[2 * s], P[2 * s + 1]); consider('end', P[2 * (s + n - 1)], P[2 * (s + n - 1) + 1]); }
      }
      if (M.mid) {
        if (real) {
          for (let j = 1; j < n; j++) { const a = 2 * (s + j - 1); consider('mid', (P[a] + P[a + 2]) / 2, (P[a + 1] + P[a + 3]) / 2, 0.05); }
          if ((f & 1) && n > 2) { const a = 2 * (s + n - 1), b2 = 2 * s; consider('mid', (P[a] + P[b2]) / 2, (P[a + 1] + P[b2 + 1]) / 2, 0.05); }
        } else if (hasC && !(f & 1)) { const m = s + Math.floor(n / 2); consider('mid', P[2 * m], P[2 * m + 1], 0.05); }
      }
      if (hasC && (M.cen || M.qua)) {
        const cx = D.pcx[i], cy = D.pcy[i];
        // 小圓（人孔、點位符號）優先鎖圓心
        const small = (f & 1) && Math.hypot(P[2 * s] - cx, P[2 * s + 1] - cy) < tol * 1.2;
        if (M.cen) consider('cen', cx, cy, small ? -1 : 0.1);
        if (M.qua && (f & 1)) {
          const r = Math.hypot(P[2 * s] - cx, P[2 * s + 1] - cy);
          consider('qua', cx + r, cy); consider('qua', cx - r, cy); consider('qua', cx, cy + r); consider('qua', cx, cy - r);
        }
      }
    }
    if (M.ins) for (const ti of tile.texts) { const t = D.texts[ti]; if (!layerHidden(t.l)) consider('ins', t.x, t.y, 0.1); }
  }
  if (M.ins && D.ins) for (let i = 0; i < D.ins.length; i += 4) {
    if (Math.abs(D.ins[i] - x) <= tol && Math.abs(D.ins[i + 1] - y) <= tol && !layerHidden(D.ins[i + 2])) consider('ins', D.ins[i], D.ins[i + 1], 0.02);
  }
  }
  if (M.nod && S.survey) for (const p of S.survey.pts) {
    if (Math.abs(p.x - x) > tol || Math.abs(p.y - y) > tol || !svVisible(p)) continue;
    consider('nod', p.x, p.y, -0.1);
  }
  if (M.int && segs.length > 5 && segs.length < 1500) {
    for (let a = 0; a < segs.length; a += 5) for (let b = a + 5; b < segs.length; b += 5) {
      if (segs[a + 4] === segs[b + 4]) continue; // 同一條線（圓、弧）相鄰的分段不是交點
      const p = segInt(segs[a], segs[a + 1], segs[a + 2], segs[a + 3], segs[b], segs[b + 1], segs[b + 2], segs[b + 3]);
      if (p) consider('int', p[0], p[1], -0.05);
    }
  }
  if (!best && M.nea && segs.length) {
    let nd = Infinity, np = null;
    for (let a = 0; a < segs.length; a += 5) { const [d, qx, qy] = segDist(x, y, segs[a], segs[a + 1], segs[a + 2], segs[a + 3]); if (d < nd) { nd = d; np = [qx, qy]; } }
    if (np && nd <= tol) best = { t: 'nea', x: np[0], y: np[1] };
  }
  return best;
}
function collectSeg(segs, ax, ay, bx, by, x, y, tol, id) {
  if (segs.length > 3000) return;
  if (Math.max(ax, bx) < x - tol || Math.min(ax, bx) > x + tol || Math.max(ay, by) < y - tol || Math.min(ay, by) > y + tol) return;
  if (segDist(x, y, ax, ay, bx, by)[0] > tol) return;
  segs.push(ax, ay, bx, by, id);
}

// ---------------------------------------------------------------- 選取狀態 → 介面
export function updateSelectionUI() {
  requestRender();
  const D = S.D;
  const pc = $('#pcColor'), plt = $('#pcLt'), plw = $('#pcLw');
  let e = S.sel.size === 1 ? [...S.sel][0] : -1;
  if (D && e >= 0) {
    const E = D.ents[e];
    const L = D.layers[E.l];
    const sw = cssColor(E.rgb, THEMES.dark);
    pc.innerHTML = `<i class="sw" style="background:${sw}"></i>${esc(E.c === 'ByLayer' ? 'ByLayer' : E.c)}`;
    plt.innerHTML = `<i class="ltline"></i>${esc(E.lt)}`;
    plw.innerHTML = `<i class="ltline"></i>${E.lw === -1 ? 'ByLayer' : E.lw === -2 ? 'ByBlock' : E.lw === -3 ? '預設' : (E.lw / 100).toFixed(2) + ' mm'}`;
    $('#layerComboVal').innerHTML = layerRowHTML(E.l, L, true);
  } else {
    pc.innerHTML = `<i class="sw" style="background:#fff"></i>ByLayer`;
    plt.innerHTML = `<i class="ltline"></i>ByLayer`;
    plw.innerHTML = `<i class="ltline"></i>ByLayer`;
    if (D) {
      const on = D.layers.filter(l => !l.off && !l.frozen).length;
      $('#layerComboVal').innerHTML = S.sel.size > 1 ? `<span>已選取 ${S.sel.size} 個物件</span>` : `<span>圖層 ${D.layers.length} 個（開啟 ${on}）</span>`;
    }
  }
  if (!$('#palette').hidden) renderPalette();
  if (S.edit) document.dispatchEvent(new CustomEvent('selchanged'));
}
export function layerRowHTML(i, L, compact) {
  const col = cssColor(L.rgb, THEMES.dark);
  const hidden = L.off || L.frozen;
  return `<button class="ibtn" data-lt="off" data-li="${i}" title="開/關"><svg><use href="#i-bulb-${L.off ? 'off' : 'on'}"/></svg></button>` +
    `<button class="ibtn" data-lt="frz" data-li="${i}" title="凍結/解凍"><svg><use href="#i-${L.frozen ? 'snow' : 'sun'}"/></svg></button>` +
    `<span class="ibtn"><svg><use href="#i-${L.locked ? 'lock' : 'lock-open'}"/></svg></span>` +
    `<i class="sw" style="background:${col}"></i><span class="lname"${compact ? '' : ''}>${esc(L.name)}</span>` + (hidden && compact ? '' : '');
}
export function refreshLayerUI() {
  const D = S.D;
  if (!D) return;
  const drop = $('#layerDrop');
  const order = D.layers.map((L, i) => i).sort((a, b) => D.layers[a].name.localeCompare(D.layers[b].name, 'zh-Hant'));
  drop.innerHTML = order.map(i => { const L = D.layers[i]; return `<div class="lrow${L.off || L.frozen ? ' dim' : ''}" data-li="${i}">${layerRowHTML(i, L)}</div>`; }).join('');
  updateSelectionUI();
  document.dispatchEvent(new CustomEvent('layerschanged'));
}
export function setLayer(i, prop, val) {
  const L = S.D.layers[i];
  L[prop] = val === undefined ? !L[prop] : val;
  refreshLayerUI();
  requestRender();
}

// ---------------------------------------------------------------- 特性選項板
const TYPE_NAMES = { LINE: '線', LWPOLYLINE: '聚合線', POLYLINE2D: '2D 聚合線', POLYLINE3D: '3D 聚合線', CIRCLE: '圓', ARC: '弧', ELLIPSE: '橢圓', SPLINE: '雲形線', TEXT: '文字', MTEXT: '多行文字', INSERT: '圖塊參考', DIMENSION: '標註', HATCH: '填充線', POINT: '點', SOLID: '2D 實體', '3DFACE': '3D 面', LEADER: '導線', MULTILEADER: '多重引線', MLINE: '複線', XLINE: '建構線', RAY: '射線', ATTDEF: '屬性定義', ACAD_TABLE: '表格', IMAGE: '影像', TRACE: '寬線', ATTRIB: '屬性' };
export const typeName = (t) => TYPE_NAMES[t] || t;
export function entRows(E) {
  const D = S.D;
  const L = D.layers[E.l];
  const g = [['顏色', E.c], ['圖層', L ? L.name : ''], ['線型', E.lt], ['線寬', E.lw === -1 ? 'ByLayer' : E.lw === -2 ? 'ByBlock' : E.lw === -3 ? '預設' : (E.lw / 100).toFixed(2) + ' mm'], ['處理碼', E.h]];
  const p = E.p || {};
  const geo = [];
  const pt = (a) => a ? `${fmt(a[0])}, ${fmt(a[1])}` : '-';
  const num = (v) => fmt(v);
  if (p.start) geo.push(['起點', pt(p.start)]);
  if (p.end) geo.push(['終點', pt(p.end)]);
  if (p.dx != null) geo.push(['X 差值', num(p.dx)], ['Y 差值', num(p.dy)]);
  if (p.ang != null) geo.push(['角度', fmt(p.ang, 2) + '°']);
  if (p.center) geo.push(['中心點', pt(p.center)]);
  if (p.r != null) geo.push(['半徑', num(p.r)], ['直徑', num(p.r * 2)]);
  if (p.a0 != null) geo.push(['起點角度', fmt(p.a0, 2) + '°'], ['終點角度', fmt(p.a1, 2) + '°'], ['總角度', fmt(p.sweep, 2) + '°']);
  if (p.major != null) geo.push(['長軸半徑', num(p.major)], ['短軸半徑', num(p.minor)]);
  if (p.nv != null) geo.push(['頂點數', p.nv], ['封閉', p.closed ? '是' : '否']);
  if (p.width) geo.push(['全域寬度', num(p.width)]);
  if (p.ncp != null) geo.push(['控制點數', p.ncp], ['擬合點數', p.nfp], ['階數', p.deg]);
  if (p.pos) geo.push(['位置', pt(p.pos)]);
  if (p.len != null) geo.push([E.t === 'CIRCLE' ? '周長' : E.t === 'ARC' ? '弧長' : '長度', lenText(p.len)]);
  if (p.area != null && (p.closed || E.t === 'CIRCLE' || E.t === 'HATCH' || p.closed === undefined)) geo.push(['面積', areaText(p.area)]);
  const other = [];
  if (p.text != null) other.push(['內容', p.text]);
  if (p.h != null) other.push(['字高', num(p.h)]);
  if (p.rot != null) other.push(['旋轉', fmt(p.rot, 2) + '°']);
  if (p.style) other.push(['樣式', p.style]);
  if (p.name) other.push(['圖塊名稱', p.name]);
  if (p.sx != null) other.push(['比例 X', fmt(p.sx)], ['比例 Y', fmt(p.sy)]);
  if (p.meas != null) other.push(['測量值', lenText(p.meas)]);
  if (p.pattern) other.push(['樣式名稱', p.pattern], ['比例', fmt(p.scale)], ['角度', fmt(p.angle, 2) + '°']);
  if (p.tag) other.push(['標籤', p.tag], ['提示', p.prompt || '']);
  if (p.attrs) for (const [k, v] of p.attrs) other.push(['屬性 ' + k, v]);
  return { g, geo, other };
}
export function renderPalette() {
  const D = S.D;
  const body = $('#palBody'), selEl = $('#palSel');
  if (!D) { selEl.textContent = '未開啟圖檔'; body.innerHTML = ''; return; }
  const sel = [...S.sel];
  const tab = (title, rows) => rows.length ? `<div class="pgrp">${esc(title)}</div><table class="ptab">${rows.map(r => `<tr><td>${esc(r[0])}</td><td class="num">${esc(r[1])}</td></tr>`).join('')}</table>` : '';
  if (!sel.length) {
    selEl.textContent = '未選取物件';
    const ext = D.ext;
    body.innerHTML = tab('圖檔', [['檔名', D.info.name], ['物件數', D.ents.length.toLocaleString()], ['圖層數', D.layers.length], ['圖面單位', unitLabel(S.units)], ['中文編碼', D.info.encoding]]) +
      tab('實際範圍', [['左下', `${fmt(wx(ext[0]))}, ${fmt(wy(ext[1]))}`], ['右上', `${fmt(wx(ext[2]))}, ${fmt(wy(ext[3]))}`], ['寬', lenText(ext[2] - ext[0])], ['高', lenText(ext[3] - ext[1])]]);
    return;
  }
  if (sel.length === 1) {
    const E = D.ents[sel[0]];
    selEl.textContent = `${typeName(E.t)} (1)`;
    const r = entRows(E);
    body.innerHTML = tab('一般', r.g) + tab('幾何圖形', r.geo) + tab('其他', r.other);
    return;
  }
  const by = new Map();
  let len = 0, area = 0;
  for (const e of sel) { const E = D.ents[e]; by.set(E.t, (by.get(E.t) || 0) + 1); if (E.p?.len) len += E.p.len; if (E.p?.area && (E.p.closed || E.t === 'CIRCLE' || E.t === 'HATCH')) area += E.p.area; }
  const layersSet = new Set(sel.map(e => D.ents[e].l));
  selEl.textContent = `全部 (${sel.length})`;
  body.innerHTML = tab('選取內容', [...by.entries()].map(([t, n]) => [typeName(t), n])) +
    tab('一般', [['圖層', layersSet.size === 1 ? D.layers[[...layersSet][0]].name : `*多種*（${layersSet.size} 個）`]]) +
    tab('合計', [['長度合計', lenText(len)], ['封閉面積合計', areaText(area)]]);
}

// ---------------------------------------------------------------- 尺寸
function resize() {
  const r = viewEl.getBoundingClientRect();
  S.W = Math.max(1, Math.round(r.width)); S.H = Math.max(1, Math.round(r.height));
  // iOS 每個 canvas 上限約 1670 萬像素，且總記憶體有限：限制在 800 萬像素內
  let dpr = Math.min(window.devicePixelRatio || 1, 3);
  if (S.W * S.H * dpr * dpr > 8e6) dpr = Math.sqrt(8e6 / (S.W * S.H));
  S.dpr = dpr;
  for (const c of [cv, ov]) { c.width = Math.round(S.W * dpr); c.height = Math.round(S.H * dpr); }
  snapView = null;
  requestRender();
}
new ResizeObserver(resize).observe(viewEl);

// ---------------------------------------------------------------- 互動
let pendingWantsPoint = () => false;
export function setPendingProbe(fn) { pendingWantsPoint = fn; }

export const app = { $, $$, ctx, cv, ov, viewEl, cmdin, store, octx };
window.__cadv = S;
initCommands(app);

// Service worker（離線使用）
// iOS / iPadOS
if (S.ios) {
  document.documentElement.classList.add('ios');
  // iOS 的「檔案」選取器不認得 .dwg，限制副檔名會讓檔案變灰無法選取
  $('#fileIn').removeAttribute('accept');
  // 防止 Safari 兩指縮放整個網頁
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!standalone) $('#iosHint').hidden = false;
}
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // 新版下載完成後先等待，畫面提示「有新版本」，按下才切換（整版一起換，不會混用新舊檔案）
  let reloading = false, updating = false;
  const showUpdate = (w) => {
    if (!w || !navigator.serviceWorker.controller) return;
    let bar = document.getElementById('updBar');
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'updBar';
      bar.innerHTML = '<span>有新版本可以使用</span><button type="button" data-u="go">立即更新</button><button type="button" data-u="later" title="稍後（下次開啟時再提示）">稍後</button>';
      document.body.appendChild(bar);
    }
    bar.hidden = false;
    bar.onclick = (e) => {
      const u = e.target.dataset.u; if (!u) return;
      if (u === 'later') { bar.hidden = true; return; }
      bar.querySelector('[data-u="go"]').disabled = true;
      updating = true;
      w.postMessage({ type: 'SKIP_WAITING' });
    };
  };
  // 只有使用者按「立即更新」才重新載入；第一次安裝接手時不重新整理，避免中斷開檔
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!updating || reloading) return; reloading = true; location.reload(); });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    if (reg.waiting) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing; if (!w) return;
      w.addEventListener('statechange', () => { if (w.state === 'installed') showUpdate(reg.waiting || w); });
    });
    // 主畫面 App 常駐背景時也會檢查更新
    const check = () => reg.update().catch(() => { });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(check, 60 * 60 * 1000);
  }).catch(() => { });
}
renderRecent();
msg('墨線已就緒。開啟 DWG / DXF 後直接輸入指令，F1 看說明。');
setPrompt('指令:');
{ // 上次開檔途中網頁被重新載入（多半是手機記憶體不足）
  const o = store.get('opening', null);
  if (o && Date.now() - o.t < 30 * 60 * 1000) msg(`⚠ 上次開啟「${o.name}」（${(o.size / 1048576).toFixed(1)} MB）時網頁被重新載入，可能是裝置記憶體不足。建議改用電腦開啟，或在 AutoCAD 先 PURGE、刪除不需要的圖層／外部參考後另存較小的檔案。`, 'err');
  store.set('opening', null);
}

