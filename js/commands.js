// 指令、輸入、對話方塊、匯出
import {
  S, settings, saveSettings, THEMES, msg, setPrompt, fmt, fmtN, lenText, areaText, lenShort, areaShort, wx, wy, UNIT_M,
  openFile, loadBuffer, callWorker, loading, OFFLINE, toScreen, toWorld, zoomTo, zoomExtents, pushView, zoomPrev,
  requestRender, renderTo, theme, layerHidden, drawOverlay, drawMarkups, addMarkup, saveMarkups, curWorld,
  pickEnt, entsInRect, entVisible, findSnap, updateSelectionUI, refreshLayerUI, setLayer, renderPalette, typeName, entRows,
  esc, setPendingProbe, layerRowHTML, bulgeArc, showStart,
  toM, fmtE, tm2ToLatLon, isTWD97, pickPrimOfEnt, latLonToTM2, crsToDraw, drawToTWD97, crsFit, guessCrs, CRS_NAME, to97, to67, bodyCenter, recentOpen, recentDelete, renderRecent,
  svHit, saveSurvey, setSurvey, refreshSurveyUnits, svColor, svVisible,
  keepPoint, viewBox, setLayout, updateViewDecor, LENK, dimText, dimGeom, saveCalib, skippedText, SNAP_NAMES,
} from './app.js';

const CANCEL = Symbol('cancel');
let A; // app 參照
let pending = null;   // 等待輸入 {kind, res, rej, opts}
let busy = null;      // 執行中的指令名稱
let runSeq = 0, runCur = 0; // 指令序號：舊指令收尾時不能清掉新指令的狀態
let lastCmd = '';
const cmdHistory = [];
let histPos = -1;

export function initCommands(app) {
  S.onPack = importPack;
  S.onDoc = async () => { if (S.D && (S.D.xrefs?.some(x => x.at.length) || (S.file && A.store.get('xr:' + S.file.name + ':' + S.file.size, null)))) (await import('./xref.js')).restore(editKit()); };
  S.beforeDocChange = async () => { if (editMod) await editMod.flush(); };
  S.onDraft = async (d) => { const m = await loadEdit(); await m.offerDraft(editKit(), d); };
  A = app;
  setPendingProbe(() => !!(pending && (pending.kind === 'point')));
  bindUI();
  bindPointer();
  bindKeys();
  applySettingsUI();
  if (!S.touch) setTimeout(() => A.cmdin.focus({ preventScroll: true }), 0);
}

// ================================================================ 輸入原語
function ask(kind, prompt, opts = {}) {
  setPrompt(prompt);
  S.pendingInfo = { kind, prompt, base: opts.base };
  hideSug();
  setTimeout(updateActBar, 0);
  return new Promise((res, rej) => { pending = { kind, res, rej, opts }; drawOverlay(); });
}
const getPoint = (prompt, opts) => ask('point', prompt, opts);
const getString = (prompt, opts = {}) => ask('string', prompt, opts);
async function getSelection(prompt = '選取物件:', single = false) {
  if (S.sel.size && !single) { const s = [...S.sel]; return s; }
  msg(prompt);
  const r = await ask('select', prompt, { single });
  return r;
}
function resolvePending(v) { const p = pending; pending = null; S.pendingInfo = null; if (p) p.res(v); setTimeout(updateActBar, 0); }
function cancelPending() { const p = pending; pending = null; S.pendingInfo = null; if (p) p.rej(CANCEL); }

function parsePointInput(txt, last) {
  const t = txt.replace(/\s+/g, '');
  let m = t.match(/^@?(-?[\d.]+)<(-?[\d.]+)$/);
  if (m && last) { const d = +m[1], a = +m[2] * Math.PI / 180; return [last[0] + d * Math.cos(a), last[1] + d * Math.sin(a)]; }
  m = t.match(/^(@?)(-?[\d.]+(?:e-?\d+)?),(-?[\d.]+(?:e-?\d+)?)(?:,-?[\d.]+)?$/i);
  if (m) {
    const x = +m[2], y = +m[3];
    if (m[1]) { if (!last) return null; return [last[0] + x, last[1] + y]; }
    return [x - S.D.origin[0], y - S.D.origin[1]];
  }
  // 直接輸入距離（沿游標方向）
  m = t.match(/^(-?[\d.]+)$/);
  if (m && last && S.mouse) {
    const c = curWorld(); const dx = c[0] - last[0], dy = c[1] - last[1], d = Math.hypot(dx, dy) || 1;
    return [last[0] + dx / d * +m[1], last[1] + dy / d * +m[1]];
  }
  return null;
}

function submitInput() {
  hideSug();
  const raw = A.cmdin.value;
  const txt = raw.trim();
  A.cmdin.value = '';
  if (pending) {
    const p = pending;
    if (p.kind === 'string') { msg(promptOf() + ' ' + raw); resolvePending(raw); return; }
    if (txt === '') { msg(promptOf()); resolvePending(p.kind === 'select' && !p.opts.enterNull ? [...S.sel] : null); return; }
    msg(promptOf() + ' ' + txt);
    const kw = (p.opts.keywords || []).find(k => k.toUpperCase() === txt.toUpperCase() || (k.length > 1 && k.toUpperCase().startsWith(txt.toUpperCase())));
    if (kw) { resolvePending({ kw: kw.toUpperCase() }); return; }
    if (p.opts.parse) { const v = p.opts.parse(txt.replace(/\s+/g, '')); if (v !== null && v !== undefined && !Number.isNaN(v)) { resolvePending({ val: v }); return; } }
    if (p.kind === 'point' && S.D) {
      const pt = parsePointInput(txt, p.opts.base);
      if (pt) { resolvePending(p.opts.free ? pt : applyOrtho(pt, p.opts.base)); return; }
      msg('點無效或選項關鍵字錯誤。', 'err');
      setPrompt(p.opts.prompt || promptOf());
      return;
    }
    if (p.kind === 'select') { msg('請點選物件，或按 Enter 結束。', 'err'); return; }
    return;
  }
  if (txt === '') { if (lastCmd) runCommand(lastCmd, true); return; }
  cmdHistory.push(txt); histPos = -1;
  runCommand(txt);
}
const promptOf = () => A.$('#prompt').textContent;

function applyOrtho(p, base) {
  if (!settings.ortho || !base) return p;
  // 正交跟著畫面方向（畫面旋轉時沿旋轉後的水平 / 垂直）
  const r = S.view.r || 0, c = Math.cos(r), n = Math.sin(r);
  const dx = p[0] - base[0], dy = p[1] - base[1];
  const u = c * dx + n * dy, w = c * dy - n * dx;
  return Math.abs(u) >= Math.abs(w) ? [base[0] + c * u, base[1] + n * u] : [base[0] - n * w, base[1] + c * w];
}

// ================================================================ 指令執行
const CMDS = {};
const LAYOUT_OK = new Set(['ZOOM', 'PAN', 'REGEN', 'THEME', 'PLOT', 'PNGOUT', 'HELP', 'DOCS', 'OPTIONS', 'ABOUT', 'ABOUTFILE', 'OPEN', 'LAYER', 'LAYON', 'DXFOUT', 'SAMPLE', 'DESELECT', 'PROPERTIES', 'UNITS', 'VIEW', 'LAYWALK', 'PUBLISH', 'EDIT', 'NEW', 'SAVE', 'ESAVE']);
const ALIAS = {};
function def(name, aliases, fn, needDoc = true) {
  CMDS[name] = { name, fn, needDoc };
  for (const a of aliases) ALIAS[a] = name;
}
const EDIT_ONLY = new Set('MOVE COPY ROTATE RO SCALE SC MIRROR MI ERASE ARC A TEXT DT T MTEXT MT POINT PO TEXTEDIT ED MATCHPROP MA OFFSET TRIM TR EXTEND EX FILLET F CHAMFER CHA ARRAY AR EXPLODE X JOIN J HATCH INSERT I BLOCK B STRETCH S BREAK BR'.split(' '));
export async function runCommand(text, repeat, fromBtn) {
  const parts = text.trim().split(/\s+/);
  let name = parts[0].toUpperCase().replace(/^[_.'-]+/, '');
  // 編輯模式：鍵盤輸入的 M、CO、L、C… 改成編輯真正的圖面物件；畫面按鈕維持原本功能（復原／重做、轉存 DXF 除外）
  const ea = S.edit && (!fromBtn || name === 'U' || name === 'REDO' || name === 'DXFOUT') ? S.edit.alias[name] : null;
  name = ea || ALIAS[name] || name;
  const c = CMDS[name];
  if (!c && EDIT_ONLY.has(name)) { msg(`「${name}」是編輯功能，請先開啟「編輯模式」（輸入 EDIT，或按「編輯」頁籤）。`, 'err'); return; }
  if (!c) { msg(`未知的指令「${parts[0]}」。按 F1 查看可用指令。`, 'err'); return; }
  const my = ++runSeq;
  if (busy) {
    // 舊指令可能正在等圖面更新（不在提示上）：等它做完再開始，否則它收尾時會把新指令的提示清掉
    const tick = () => new Promise(r => setTimeout(r, 0));
    cancelPending(); await tick();
    for (let i = 0; i < 3 && busy && my === runSeq; i++) { const q = S.edit?.idle?.(); if (!q) break; await q; await tick(); cancelPending(); await tick(); }
    if (my !== runSeq) return; // 等待期間又下了別的指令
  }
  if (c.needDoc && !S.D) { msg('請先開啟 DWG / DXF 圖檔。', 'err'); return; }
  if (S.layout != null && !LAYOUT_OK.has(name)) { msg('（切回「模型」執行）'); setLayout(null); }
  if (name !== 'EGRIP' && name !== 'EPROP') {
    lastCmd = parts.join(' ') === name ? name : text;
    msg('指令: ' + (parts.length > 1 ? name + ' ' + parts.slice(1).join(' ') : c.edit ? name.slice(1) : name));
  }
  busy = name; runCur = my;
  markToolbar(name, true);
  try {
    await c.fn(parts.slice(1));
  } catch (e) {
    if (e === CANCEL) msg('*取消*');
    else { msg('錯誤：' + (e && e.message || e), 'err'); console.error(e); }
  } finally {
    if (runCur !== my) { markToolbar(name, false); return; } // 已被新指令接手
    pending = null;
    S.pendingInfo = null;
    busy = null;
    S.rubber = null;
    S.lastTap = null;
    S.panMode = false;
    A.viewEl.classList.remove('pan');
    markToolbar(name, false);
    setPrompt('指令:');
    updateActBar();
    drawOverlay();
  }
}
function markToolbar(name, on) {
  if (name === 'EDIT') return;
  for (const b of A.$$(`.rb[data-cmd], #navbar [data-cmd], #quickbar [data-cmd]`)) if ((ALIAS[b.dataset.cmd.split(' ')[0]] || b.dataset.cmd.split(' ')[0]) === name && !b.dataset.theme) b.classList.toggle('on', on);
}

// ---------------------------------------------------------------- 檔案
def('OPEN', ['OP0', 'O'], async () => { A.$('#fileIn').click(); }, false);
def('SAMPLE', ['範例', 'DEMO'], async () => {
  loading(true, '載入範例圖檔…');
  try {
    let buf;
    if (OFFLINE && OFFLINE.sampleB64) buf = Uint8Array.from(atob(OFFLINE.sampleB64), c => c.charCodeAt(0)).buffer;
    else {
      const res = await fetch('samples/road-pipeline-twd97.dxf');
      if (!res.ok) throw new Error('找不到範例圖檔（HTTP ' + res.status + '）');
      buf = await res.arrayBuffer();
    }
    if (!await loadBuffer(false, { name: '道路管線範例_TWD97.dxf', size: buf.byteLength, buf })) return;
    msg('範例圖檔為台灣 TWD97 座標，可試試「量長度」「樁號」「點位」「圖塊統計」或切換「白底」背景。');
  } catch (err) {
    msg('無法載入範例圖檔：' + (err?.message || err), 'err');
  } finally {
    loading(false);
  }
}, false);
def('ABOUTFILE', ['FILEINFO'], async () => {
  const D = S.D, i = D.info;
  infoDialog('圖檔資訊', [
    ['檔名', i.name], ['格式', i.isDwg ? 'DWG' : 'DXF'], ['大小', (S.file.size / 1048576).toFixed(2) + ' MB'],
    ['物件數（模型空間）', D.ents.length.toLocaleString() + ' / ' + D.entTotal.toLocaleString()], ['繪製圖元', D.pk.length.toLocaleString()], ['文字', D.texts.length.toLocaleString()],
    ['圖層', D.layers.length], ['圖面單位 INSUNITS', i.insunits], ['字碼頁', i.codepage || '-'], ['中文編碼', i.encoding], ['解析時間', i.tParse + ' ms'],
    ['無法顯示的物件', skippedText(D.skipped)?.text || '無'],
  ]);
});

// ---------------------------------------------------------------- 縮放平移
def('ZOOM', ['Z'], async (args) => {
  let opt = (args[0] || '').toUpperCase();
  if (!opt) {
    const r = await getPoint('指定視窗角點，或 [全部(A)/實際範圍(E)/前一個(P)/視窗(W)/物件(O)] <即時>:', { keywords: ['A', 'E', 'P', 'W', 'O'] });
    if (r === null) { msg('按 Esc 或 Enter 結束，或在圖面上用滑鼠滾輪縮放。'); return; }
    if (r.kw) opt = r.kw;
    else return zoomWindow(r);
  }
  if (opt === 'E' || opt === 'A') zoomExtents();
  else if (opt === 'P') { if (!zoomPrev()) msg('沒有前一個視圖。'); }
  else if (opt === 'W') zoomWindow();
  else if (opt === 'O') {
    const sel = await getSelection('選取物件:');
    zoomToEnts(sel);
  } else if (opt === 'RT') msg('使用滑鼠滾輪或兩指縮放。按住中鍵（或單指）拖曳平移。');
  else msg('選項錯誤。', 'err');
});
async function zoomWindow(first) {
  const p1 = first || await getPoint('指定第一個角點:');
  if (!p1) return;
  S.rubber = (c, p) => { const a = toScreen(p1[0], p1[1]), b = toScreen(p[0], p[1]); c.strokeStyle = theme().cross; c.setLineDash([4, 3]); c.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); };
  const p2 = await getPoint('指定對角點:');
  if (!p2) return;
  zoomTo([Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])], true, 1);
}
function entsBB(list) {
  const D = S.D; const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of list) { const k = 4 * e; b[0] = Math.min(b[0], D.entBB[k]); b[1] = Math.min(b[1], D.entBB[k + 1]); b[2] = Math.max(b[2], D.entBB[k + 2]); b[3] = Math.max(b[3], D.entBB[k + 3]); }
  return b;
}
function zoomToEnts(list, pad = 1.6) {
  if (!list || !list.length) return;
  const b = entsBB(list);
  const w = b[2] - b[0], h = b[3] - b[1];
  const m = Math.max(w, h) * 0.05 + 1e-9;
  if (w < 1e-9 && h < 1e-9) { pushView(); S.view.cx = b[0]; S.view.cy = b[1]; requestRender(); return; }
  zoomTo([b[0] - m, b[1] - m, b[2] + m, b[3] + m], true, pad > 1.5 ? 1.1 : pad);
}
def('PAN', ['P'], async () => {
  S.panMode = true; A.viewEl.classList.add('pan');
  await getString('按 Esc 或 Enter 結束，或按滑鼠右鍵。拖曳以平移。');
});
def('REGEN', ['RE', 'REGENALL', 'REA'], async () => {
  for (const t of S.D.tiles) for (const g of [...t.fills, ...t.lines]) g.path = null;
  for (const t of S.D.texts) t.lay = null;
  requestRender(); msg('重生模型 - 完成。');
});
def('THEME', ['BG'], async (args) => {
  let t = (args[0] || '').toLowerCase();
  if (!THEMES[t] || t === 'print') { const r = await getString('背景 [dark 黑底 / gray 深灰 / light 白底 / blue 藍晒]:'); t = r.trim().toLowerCase(); }
  if (!THEMES[t] || t === 'print') { msg('選項錯誤。', 'err'); return; }
  settings.theme = t; saveSettings(); applySettingsUI(); requestRender();
}, false);

// ---------------------------------------------------------------- 查詢
def('DIST', ['DI'], async (args) => {
  const p1 = await getPoint('指定第一點:');
  if (!p1) return;
  if ((args[0] || '').toUpperCase() === 'M') return multiDist(p1);
  S.rubber = (c, p) => { p = applyOrtho(p, p1); rubberLine(c, p1, p, lenShort(Math.hypot(p[0] - p1[0], p[1] - p1[1]))); };
  const p2 = await getPoint('指定第二點或 [多點(M)]:', { base: p1, keywords: ['M'] });
  if (!p2) return;
  if (p2.kw === 'M') return multiDist(p1);
  const dx = p2[0] - p1[0], dy = p2[1] - p1[1], d = Math.hypot(dx, dy);
  const ang = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
  msg(`距離 = ${lenText(d)}，XY 平面中的角度 = ${fmt(ang, 2)}°，與 XY 平面的角度 = 0°`, 'res');
  msg(`X 差值 = ${fmt(dx)}，Y 差值 = ${fmt(dy)}，Z 差值 = 0.0000`, 'res');
  addMarkup({ type: 'dist', pts: [p1, p2], label: lenShort(d), val: d });
});
async function multiDist(p1) {
  const pts = [p1];
  let total = 0;
  for (; ;) {
    const last = pts[pts.length - 1];
    S.rubber = (c, p) => { p = applyOrtho(p, last); rubberPoly(c, [...pts, p], false); rubberLine(c, last, p, '合計 ' + lenShort(total + Math.hypot(p[0] - last[0], p[1] - last[1]))); };
    const p = await getPoint(`指定下一點或 [復原(U)/總計(T)] <總計>:`, { base: last, keywords: ['U', 'T'] });
    if (p === null || p.kw === 'T') break;
    if (p.kw === 'U') { if (pts.length > 1) { const q = pts.pop(); total -= Math.hypot(q[0] - pts[pts.length - 1][0], q[1] - pts[pts.length - 1][1]); } continue; }
    total += Math.hypot(p[0] - last[0], p[1] - last[1]);
    pts.push(p);
    msg(`距離 = ${lenText(total)}`, 'res');
  }
  if (pts.length > 1) {
    msg(`總距離 = ${lenText(total)}`, 'res');
    addMarkup({ type: 'line', pts: pts.slice() });
    addMarkup({ type: 'dist', pts: [pts[pts.length - 2], pts[pts.length - 1]], label: '合計 ' + lenShort(total), val: total, note: `多點距離 ${pts.length - 1} 段` });
  }
}
def('AREA', ['AA', 'MEASUREAREA'], async () => {
  const r = await getPoint('指定第一個角點或 [物件(O)] <物件(O)>:', { keywords: ['O'] });
  if (r === null || r.kw === 'O') {
    const sel = await getSelection('選取物件:', true);
    if (!sel || !sel.length) return;
    let area = 0, per = 0, n = 0;
    for (const e of sel) {
      const E = S.D.ents[e];
      if (E.p?.area != null && (E.p.closed || E.t === 'CIRCLE' || E.t === 'HATCH' || E.t === 'ELLIPSE')) { area += E.p.area; per += E.p.len || 0; n++; }
      else msg(`選取的${typeName(E.t)}不是封閉物件。`, 'err');
    }
    if (n) {
      msg(`面積 = ${areaText(area)}`, 'res'); if (per) msg(`周長 = ${lenText(per)}`, 'res');
      const D = S.D; const b = entsBB(sel);
      S.sel.clear(); for (const e of sel) S.sel.add(e); updateSelectionUI();
      addMarkup({ type: 'id', pts: [[(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]], label: areaShort(area), area, per, note: `點選 ${n} 個封閉物件` });
      void D;
    }
    return;
  }
  const pts = [r];
  for (; ;) {
    const last = pts[pts.length - 1];
    S.rubber = (c, p) => { p = applyOrtho(p, last); rubberPoly(c, [...pts, p], true, polyArea([...pts, p])); };
    const p = await getPoint(pts.length < 3 ? '指定下一點:' : '指定下一點或 [復原(U)] <總計>:', { base: last, keywords: ['U'] });
    if (p === null) break;
    if (p.kw === 'U') { if (pts.length > 1) pts.pop(); continue; }
    pts.push(p);
  }
  if (pts.length < 3) { msg('至少需要 3 點。', 'err'); return; }
  const a = polyArea(pts);
  let per = 0; for (let i = 0; i < pts.length; i++) { const q = pts[(i + 1) % pts.length]; per += Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]); }
  msg(`面積 = ${areaText(a)}`, 'res');
  msg(`周長 = ${lenText(per)}`, 'res');
  addMarkup({ type: 'area', pts: pts.slice(), label: areaShort(a), area: a, per });
});
function polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; s += p[i][0] * q[1] - q[0] * p[i][1]; } return Math.abs(s / 2); }
def('ID', [], async () => {
  const p = await getPoint('指定點:');
  if (!p) return;
  msg(`X = ${fmt(wx(p[0]))}     Y = ${fmt(wy(p[1]))}     Z = 0.0000`, 'res');
  addMarkup({ type: 'id', pts: [p], label: `X ${fmt(wx(p[0]), 3)}\nY ${fmt(wy(p[1]), 3)}` });
});
def('LIST', ['LI', 'LS'], async () => {
  const sel = await getSelection('選取物件:');
  if (!sel || !sel.length) return;
  const D = S.D;
  for (const e of sel.slice(0, 50)) {
    const E = D.ents[e];
    const r = entRows(E);
    msg(`                  ${typeName(E.t)}    圖層: "${D.layers[E.l]?.name}"    處理碼 = ${E.h}`);
    for (const [k, v] of [...r.geo, ...r.other]) msg(`        ${k} = ${v}`, 'res');
  }
  if (sel.length > 50) msg(`…（共 ${sel.length} 個物件，只列出前 50 個）`);
  A.$('#cmdhist').classList.add('tall');
});
def('TLEN', ['LENSUM', 'TOTALLENGTH'], async () => {
  let sel = await getSelection('選取要統計的物件（可用框選），直接按 Enter 統計全部可見物件:');
  if (!sel || !sel.length) {
    const D = S.D;
    sel = [];
    for (let e = 0; e < D.ents.length; e++) if (isFinite(D.entBB[4 * e]) && entVisible(e)) sel.push(e);
    if (!sel.length) { msg('目前沒有可見的物件可統計。'); return; }
    msg('未選取物件，已統計全部可見物件。');
  }
  statsDialog(sel);
});
def('BCOUNT', ['COUNT', 'BC'], async () => blockCountDialog());
def('FIND', ['FD'], async (args) => findDialog(args.join(' ')));
def('PROPERTIES', ['PR', 'PROPS', 'CH', 'MO'], async () => { togglePalette(); }, false);
def('UNITS', ['UN'], async () => {
  const r = await getPoint(`圖面單位 [公釐(MM)/公分(CM)/公尺(M)/英吋(IN)/英尺(FT)] <${S.units.toUpperCase()}>:`, { keywords: ['MM', 'CM', 'M', 'IN', 'FT'] });
  if (r && r.kw) { setUnits(r.kw.toLowerCase()); }
});
function setUnits(u) { if (!UNIT_M[u]) return; S.units = u; A.$('#unitSel').value = u; if (S.file) A.store.set('unit:' + S.file.name + ':' + S.file.size, u); refreshSurveyUnits(); msg(`圖面單位設為 ${u}（只影響量測換算）。`); renderPalette(); }

// ---------------------------------------------------------------- 圖層
def('LAYER', ['LA', 'LAYERS', 'CLAYER'], async () => layerDialog());
def('LAYOFF', ['LOFF'], async () => {
  for (; ;) {
    const r = await ask('select', '選取要關閉其圖層的物件 或 [復原(U)]:', { single: true, keywords: ['U'], immediate: true });
    if (!r || !r.length) { if (r && r.kw === 'U') { restoreLayers(); continue; } break; }
    if (r.kw === 'U') { restoreLayers(); continue; }
    const D = S.D; saveLayers();
    const li = D.ents[r[0]].l;
    if (li === undefined) continue;
    setLayer(li, 'off', true);
    msg(`圖層「${D.layers[li].name}」已關閉。`, 'res');
    S.sel.clear(); updateSelectionUI();
  }
});
def('LAYISO', ['LISO'], async () => {
  const sel = await getSelection('選取要隔離其圖層的物件，按 Enter 完成:');
  if (!sel || !sel.length) return;
  const D = S.D; saveLayers();
  const keep = new Set(sel.map(e => D.ents[e].l));
  // 圖塊內不同圖層的子物件也保留
  for (const e of sel) for (let i = D.entP0[e]; i >= 0 && i < D.entP1[e]; i++) keep.add(D.pl[i]);
  D.layers.forEach((L, i) => { L.off = !keep.has(i); });
  S.sel.clear(); refreshLayerUI(); requestRender();
  msg(`已隔離 ${keep.size} 個圖層。輸入 LAYUNISO 還原。`, 'res');
});
def('LAYUNISO', ['LUNISO'], async () => { if (!restoreLayers()) msg('沒有可還原的圖層狀態。'); else msg('已還原圖層狀態。'); });
def('LAYON', ['LON'], async () => { saveLayers(); S.D.layers.forEach(L => { L.off = false; L.frozen = false; }); refreshLayerUI(); requestRender(); msg('已開啟並解凍全部圖層。'); });
function saveLayers() { S.D.layerSaved = S.D.layers.map(L => [L.off, L.frozen]); }
function restoreLayers() {
  const D = S.D; if (!D.layerSaved) return false;
  D.layers.forEach((L, i) => { const s = D.layerSaved[i]; if (s) { L.off = s[0]; L.frozen = s[1]; } });
  D.layerSaved = null; refreshLayerUI(); requestRender(); return true;
}

// ---------------------------------------------------------------- 選取
def('SELECTALL', ['AI_SELALL'], async () => {
  const D = S.D; S.sel.clear();
  for (let e = 0; e < D.ents.length; e++) if (isFinite(D.entBB[4 * e])) S.sel.add(e);
  updateSelectionUI(); msg(`已選取 ${S.sel.size} 個物件。`);
});
def('DESELECT', [], async () => { S.sel.clear(); updateSelectionUI(); }, false);

// ---------------------------------------------------------------- 標註
def('RL', ['REDLINE', 'MKL', 'L', 'LINE', 'PL', 'PLINE'], async () => {
  const pts = [];
  const p0 = await getPoint('指定紅線起點:');
  if (!p0) return;
  pts.push(p0);
  for (; ;) {
    const last = pts[pts.length - 1];
    S.rubber = (c, p) => { p = applyOrtho(p, last); rubberPoly(c, [...pts, p], false, null, theme().mk); };
    const p = await getPoint('指定下一點或 [復原(U)] <完成>:', { base: last, keywords: ['U'] });
    if (p === null) break;
    if (p.kw === 'U') { if (pts.length > 1) pts.pop(); continue; }
    pts.push(p);
  }
  if (pts.length > 1) addMarkup({ type: 'line', pts });
});
def('REVCLOUD', ['RC', 'MKC', 'CLOUD'], async () => {
  const p1 = await getPoint('指定修訂雲形第一個角點:');
  if (!p1) return;
  S.rubber = (c, p) => { const m = makeCloud(p1, p); if (m) { c.strokeStyle = theme().mk; c.lineWidth = 2; drawCloudPath(c, m); } };
  const p2 = await getPoint('指定對角點:');
  if (!p2) return;
  const m = makeCloud(p1, p2);
  if (m) addMarkup(m);
});
function makeCloud(a, b) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  const arc = Math.max(Math.min(x1 - x0, y1 - y0) / 4, 0) || 1;
  const L = Math.min(arc, 28 / S.view.s);
  const pts = [];
  const side = (ax, ay, bx, by) => { const d = Math.hypot(bx - ax, by - ay); const n = Math.max(1, Math.round(d / L)); for (let i = 0; i < n; i++) pts.push([ax + (bx - ax) * i / n, ay + (by - ay) * i / n]); };
  side(x0, y0, x1, y0); side(x1, y0, x1, y1); side(x1, y1, x0, y1); side(x0, y1, x0, y0);
  return { type: 'cloud', pts, b: -0.5 };
}
function drawCloudPath(c, m) {
  const sp = m.pts.map(p => toScreen(p[0], p[1]));
  c.beginPath(); c.moveTo(sp[0][0], sp[0][1]);
  for (let i = 1; i <= sp.length; i++) { const a = sp[i - 1], b = sp[i % sp.length]; bulgeArc(c, a[0], a[1], b[0], b[1], m.b); }
  c.stroke();
}
def('MKT', ['MKTEXT', 'NOTE'], async () => {
  const p = await getPoint('指定文字位置:');
  if (!p) return;
  const t = await textInputDialog('文字註記', '輸入註記內容（可多行）：');
  if (!t || !t.trim()) return;
  addMarkup({ type: 'text', pts: [p], text: t.trim(), h: 16 / S.view.s });
});
// ---------------------------------------------------------------- 編輯模式（用到才載入，不影響開圖速度）
let editMod = null;
const loadEdit = async () => editMod || (editMod = await import('./edit.js'));
const editKit = () => ({
  getPoint, getSelection, ask, pathOfPrim, ortho: applyOrtho, rubberLine, rubberPoly, dialog, textDialog: textInputDialog, download, setLayout, crsChip: updateCrsChip,
  run: (t) => runCommand(t), cmd: (n) => CMDS[n].fn([]),
  def: (name, al, fn, nd, desc) => { def(name, al, fn, nd); CMDS[name].edit = true; if (desc) CMD_DESC[name] = desc; },
});
def('EDIT', ['編輯', '編輯模式', 'EDITMODE'], async () => (await loadEdit()).toggle(editKit()), false);
// ---------------------------------------------------------------- 道路管線工具（用到才載入）
let pipeMod = null;
const pipeKit = () => ({ ...editKit(), loadEdit, fmtSta, parseSta, pickCenterline, staAt, pointAtS, pathOfPrim, projectPath, makeZip, updateCrsChip, ask });
const pipeCmd = (fn) => async (args) => { pipeMod ||= await import('./pipe.js'); await pipeMod[fn](pipeKit(), args); };
def('STAMARK', ['標樁號', '自動樁號', 'STAKE'], pipeCmd('stamark'));
def('PROFILE', ['縱斷面', '縱斷面圖', 'LONGSECTION'], pipeCmd('profile'));
def('PNODE', ['節點', '節點編號', 'NODE'], pipeCmd('pnode'));
def('PIPETABLE', ['管線匯整', '管線匯整表', '數量表', 'QTY'], pipeCmd('pipetable'));
def('RTKLINE', ['測量點連線', '竣工連線', 'ASBUILT'], pipeCmd('rtkline'));
def('PRESULT', ['測量成果表', '成果表'], pipeCmd('presult'));
// 套疊底圖（外部參考）
const xrefCmd = (fn) => async () => { if (!S.D) return; await (await import('./xref.js'))[fn](editKit()); };
def('XREF', ['XR', 'XATTACH', 'XA', '外部參考', '底圖', '套疊'], xrefCmd('manage'));
def('XWRITE', ['寫入外部參考'], async () => { if (!S.xrefs.length) { msg('還沒有套疊底圖。請先輸入 XREF 加入。', 'err'); return; } const m = await loadEdit(); await m.withEdit(editKit(), async (core) => (await import('./xref.js')).write(core)); });
// 標註與出圖（真正的圖面物件；會自動進入編輯模式）
const annotCmd = (fn) => async () => { const m = await loadEdit(); await m.withEdit(editKit(), async (core) => (await import('./annot.js'))[fn](core)); };
def('RDLI', ['尺寸標註'], annotCmd('dli')); def('RDAL', [], annotCmd('dal')); def('RDRA', [], annotCmd('dra')); def('RDDI', [], annotCmd('ddi')); def('RDAN', [], annotCmd('dan'));
def('RQDIM', ['整條標註'], annotCmd('qdim')); def('RLE', [], annotCmd('leader')); def('DIMSET', ['標註設定', 'DIMSTYLE', 'D'], annotCmd('dimset'));
def('LAYEDIT', ['圖層管理', '改圖層'], annotCmd('layers')); def('LEGEND', ['圖例', '圖例表'], annotCmd('legend')); def('TITLEBLOCK', ['圖框', '圖籤', 'FRAME'], annotCmd('titleblock'));
// 依圖框出圖：找出模型空間裡的圖框，每個一張
function findFrames() {
  const D = S.D, L = [], ok = (w, h) => Math.abs(Math.max(w, h) / Math.min(w, h) - Math.SQRT2) < 0.02, big = Math.max(D.ext[2] - D.ext[0], D.ext[3] - D.ext[1]);
  const box = (b) => L.push({ cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, w: b[2] - b[0], h: b[3] - b[1], r: 0, name: '' });
  D.ents.forEach((e, i) => {
    if (layerHidden(e.l) || D.entP0[i] < 0) return;
    if (e.t === 'INSERT' && /^圖框_/.test(e.p?.name || '')) { // 自己的圖框：最先畫的兩條是外框的下邊、右邊
      const P = D.pts, s1 = 2 * D.ps[D.entP0[i]], s2 = 2 * D.ps[D.entP0[i] + 1], a = [P[s1], P[s1 + 1]], c = [P[s1 + 2], P[s1 + 3]], d = [P[s2 + 2], P[s2 + 3]], at = new Map(e.p.attrs || []);
      L.push({ cx: (a[0] + d[0]) / 2, cy: (a[1] + d[1]) / 2, w: Math.hypot(c[0] - a[0], c[1] - a[1]), h: Math.hypot(d[0] - c[0], d[1] - c[1]), r: Math.atan2(c[1] - a[1], c[0] - a[0]), paper: e.p.name.split('_')[1], own: 1, name: [at.get('圖號'), at.get('圖名')].filter(Boolean).join(' ') }); return;
    }
    const b = D.entBB.slice(4 * i, 4 * i + 4), w = b[2] - b[0], h = b[3] - b[1], p = D.entP0[i];
    if (w > 0 && h > 0 && (e.t === 'INSERT' || (/POLYLINE/.test(e.t) && (D.pf[p] & 1) && D.pn[p] <= 5)) && ok(w, h) && Math.max(w, h) > big * 0.02) box(b);
  });
  if (!L.length && ok(D.ext[2] - D.ext[0], D.ext[3] - D.ext[1])) box(D.ext); // 整張圖就是一個圖框
  const own = L.filter(o => o.own), use = own.length ? own : L; // 外框裡面的內框不算
  return use.filter((a, i) => !use.some((b, j) => j !== i && Math.abs(a.cx - b.cx) < b.w / 2 && Math.abs(a.cy - b.cy) < b.h / 2 && (b.w > a.w * 1.001 || (Math.abs(b.w - a.w) <= a.w * .001 && j < i)))).sort((a, b) => Math.abs(b.cy - a.cy) > Math.min(a.h, b.h) / 2 ? b.cy - a.cy : a.cx - b.cx);
}
def('PUBFRAME', ['依圖框出圖', '圖框出圖'], async () => { publishDialog(); document.querySelector('.dlg [data-add="frame"]')?.click(); });
def('FONTCHK', ['字型檢查', '字型', 'STYLE', 'ST', 'FONT', 'FONTALT'], async () => { const m = await loadEdit(); await m.toggle(editKit(), true); if (S.edit) await CMDS.EFONT.fn([]); });
def('NEW', ['QNEW', '新增', '新圖'], async () => (await loadEdit()).newDrawing(editKit()), false);
def('SAVE', ['QSAVE', 'SAVEAS', '存檔', '另存'], async () => {
  const m = await loadEdit(); m.init(editKit());
  if (m.isOpen()) return CMDS.ESAVE.fn([]);
  return CMDS.DXFOUT.fn([]);
});
def('U', ['UNDO', 'MKUNDO'], async () => {
  const m = S.markups.pop();
  if (!m) { msg('沒有可復原的標註。'); return; }
  S.redo.push(m); saveMarkups(); drawOverlay(); msg('復原標註。');
});
def('REDO', ['MREDO'], async () => { const m = S.redo.pop(); if (!m) return; S.markups.push(m); saveMarkups(); drawOverlay(); });
def('MKCLEAR', ['MKC0'], async () => {
  if (!S.markups.length) { msg('目前沒有標註。'); return; }
  const r = await getPoint(`刪除全部 ${S.markups.length} 個標註？[是(Y)/否(N)] <N>:`, { keywords: ['Y', 'N'] });
  if (r && r.kw === 'Y') { S.redo = S.markups.slice().reverse(); S.markups = []; saveMarkups(); drawOverlay(); msg('已清除全部標註（可用 REDO 還原）。'); }
});

// ---------------------------------------------------------------- 匯出 / 列印
def('PNGOUT', ['EXPORT', 'JPGOUT', 'IMAGEOUT'], async () => exportDialog('png'));
def('PLOT', ['PRINT'], async () => exportDialog('print'));
def('DXFOUT', ['SAVEDXF'], async () => {
  const f = S.file;
  if (!S.D.info.isDwg) { download(new Blob([f.buf]), f.name); msg('原檔即為 DXF，已直接下載。'); return; }
  loading(true, '轉換 DXF 中…');
  try {
    const copy = f.buf.slice(0);
    const m = await callWorker({ type: 'dxfout', buf: copy }, [copy]);
    download(new Blob([m.bytes], { type: 'application/dxf' }), f.name.replace(/\.dwg$/i, '') + '.dxf');
    msg('已轉存 DXF。若 AutoCAD 開啟有問題，建議用原 DWG。', 'res');
  } finally { loading(false); }
});
def('MKDXF', ['MARKUPDXF'], async () => {
  if (!S.markups.length) { msg('目前沒有標註可匯出。', 'err'); return; }
  const txt = markupDXF();
  download(new Blob([txt], { type: 'application/dxf' }), S.file.name.replace(/\.(dwg|dxf)$/i, '') + '_標註.dxf');
  msg(`已匯出 ${S.markups.length} 個標註（圖層 MARKUP，座標與原圖相同，可直接插入或貼到原圖）。`, 'res');
});
def('OPTIONS', ['OP', 'PREFERENCES', 'OSNAP', 'OS', 'DS'], async () => optionsDialog(), false);
def('HELP', ['?', 'H'], async () => helpDialog(), false);
def('DOCS', ['說明網頁', 'MANUAL'], async () => {
  const url = OFFLINE ? 'https://bowenlolz.github.io/cad-viewer/docs/' : new URL('docs/', location.href).href;
  const w = window.open(url, '_blank', 'noopener');
  if (!w) location.href = url;
}, false);
def('ABOUT', [], async () => infoDialog('關於墨線 Moline', [
  ['版本', '1.14.0'], ['DWG 解析', 'libredwg-web（GPL-3.0）'], ['處理方式', '圖檔只在本機瀏覽器處理，不會上傳'], ['支援', 'DWG R14–2018 以上、DXF（ASCII / 二進位）'],
]), false);


// ================================================================ 量長度 / 點位（主要功能）
const segLabel = (d) => lenShort(d);
function chainRubber(pts, cur, total, col) {
  return (c) => {
    const T = theme();
    const sp = [...pts, cur].map(p => toScreen(p[0], p[1]));
    c.strokeStyle = col || T.mk; c.lineWidth = 3; c.lineJoin = 'round';
    c.beginPath(); sp.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.stroke();
    c.fillStyle = col || T.mk;
    for (const p of sp.slice(0, -1)) { c.beginPath(); c.arc(p[0], p[1], 3.5, 0, Math.PI * 2); c.fill(); }
    const last = pts[pts.length - 1];
    const seg = Math.hypot(cur[0] - last[0], cur[1] - last[1]);
    if (seg < 1e-9) { if (pts.length > 1) rubberLine(c, last, cur, `合計 ${segLabel(total)}`); return; }
    rubberLine(c, last, cur, pts.length > 1 ? `${segLabel(seg)}　合計 ${segLabel(total + seg)}` : segLabel(seg));
  };
}
def('MEA', ['ML', 'LEN', 'MEASURE', '量長度', '量測'], async () => {
  const pts = [];
  const segs = [];
  const p0 = await getPoint('量長度 — 指定起點:');
  if (!p0) return;
  pts.push(p0);
  let total = 0;
  for (; ;) {
    const last = pts[pts.length - 1];
    S.rubber = (c, p) => chainRubber(pts, applyOrtho(p, last), total)(c);
    const p = await getPoint(pts.length < 2 ? '指定下一點:' : `指定下一點或 [復原(U)] <完成，合計 ${segLabel(total)}>:`, { base: last, keywords: ['U'] });
    if (p === null) break;
    if (p.kw === 'U') {
      if (pts.length > 1) { const q = pts.pop(); total -= Math.hypot(q[0] - pts[pts.length - 1][0], q[1] - pts[pts.length - 1][1]); segs.pop(); msg(`已復原，合計 = ${lenText(total)}`); }
      continue;
    }
    const d = Math.hypot(p[0] - last[0], p[1] - last[1]);
    total += d; pts.push(p);
    segs.push([(p[0] + last[0]) / 2, (p[1] + last[1]) / 2, segLabel(d)]);
    msg(`第 ${segs.length} 段 = ${lenText(d)}　合計 = ${lenText(total)}`, 'res');
  }
  if (pts.length < 2) return;
  msg(`總長度 = ${lenText(total)}（${segs.length} 段）`, 'res');
  addMarkup({ type: 'chain', pts, segs, total, val: total, note: `${segs.length} 段`, label: `${segs.length > 1 ? '合計 ' : ''}${segLabel(total)}` });
});

function entLength(e) {
  const D = S.D, E = D.ents[e];
  if (E.p && E.p.len != null) return E.p.len;
  if (['INSERT', 'TEXT', 'MTEXT', 'HATCH', 'DIMENSION', 'ATTDEF', 'POINT', 'ACAD_TABLE'].includes(E.t)) return null;
  let l = 0, any = false; const P = D.pts;
  if (D.entP0[e] >= 0) for (let i = D.entP0[e]; i < D.entP1[e]; i++) {
    if (D.pk[i] !== 0) continue;
    const s0 = D.ps[i], n = D.pn[i]; any = true;
    for (let j = 1; j < n; j++) l += Math.hypot(P[2 * (s0 + j)] - P[2 * (s0 + j - 1)], P[2 * (s0 + j) + 1] - P[2 * (s0 + j - 1) + 1]);
    if (D.pf[i] & 1 && n > 2) l += Math.hypot(P[2 * s0] - P[2 * (s0 + n - 1)], P[2 * s0 + 1] - P[2 * (s0 + n - 1) + 1]);
  }
  return any ? l : null;
}
def('OLEN', ['OL', '物件長度', 'LENGTHOBJ'], async () => {
  const D = S.D;
  const picked = [];
  let total = 0;
  S.sel.clear(); updateSelectionUI();
  for (; ;) {
    const r = await ask('select', picked.length ? `點選下一個物件或 [復原(U)] <完成，合計 ${segLabel(total)}>:` : '物件長度 — 點選線、聚合線、弧或圓:', { single: true, immediate: true, enterNull: true, keywords: ['U'] });
    if (r === null || (Array.isArray(r) && !r.length)) break;
    if (r.kw === 'U') {
      const last = picked.pop();
      if (last) { total -= last.len; S.sel.delete(last.e); S.markups.pop(); saveMarkups(); updateSelectionUI(); msg(`已復原，合計 = ${lenText(total)}`); }
      continue;
    }
    const e = r[0];
    if (picked.some(x => x.e === e)) { msg('這個物件已經加入了。'); continue; }
    const len = entLength(e);
    if (len == null) { S.sel.delete(e); updateSelectionUI(); msg(`${typeName(D.ents[e].t)}沒有長度，請點選線類物件。`, 'err'); continue; }
    total += len;
    picked.push({ e, len });
    const at = S.lastClick || [(D.entBB[4 * e] + D.entBB[4 * e + 2]) / 2, (D.entBB[4 * e + 1] + D.entBB[4 * e + 3]) / 2];
    addMarkup({ type: 'olen', pts: [at], label: segLabel(len), val: len, note: `${typeName(D.ents[e].t)}・${D.layers[D.ents[e].l]?.name || ''}` });
    msg(`${typeName(D.ents[e].t)}（${D.layers[D.ents[e].l]?.name}）長度 = ${lenText(len)}${picked.length > 1 ? `　合計 = ${lenText(total)}（${picked.length} 個）` : ''}`, 'res');
  }
  if (picked.length > 1) {
    msg(`總長度 = ${lenText(total)}（${picked.length} 個物件）`, 'res');
    const last = S.markups[S.markups.length - 1];
    if (last && last.type === 'olen') { last.total = total; last.totalCount = picked.length; last.label = `${last.label}\n合計 ${segLabel(total)}（${picked.length} 個）`; saveMarkups(); drawOverlay(); }
  }
});

// 沿線長度：沿著一條線（含曲線）量兩點間的長度
function pathOfPrim(i) {
  const D = S.D, P = D.pts, s0 = D.ps[i], n = D.pn[i];
  const pts = [];
  for (let j = 0; j < n; j++) pts.push([P[2 * (s0 + j)], P[2 * (s0 + j) + 1]]);
  if (D.pf[i] & 1) pts.push(pts[0]);
  // 哪幾段是弧：記下圓心與半徑，里程、偏距、長度都用真正的圓弧計算（不是折線近似）
  const arcs = [], at = new Array(pts.length).fill(null);
  const addArc = (a, b) => {
    const m = a + ((b - a) >> 1), cc = circleFrom3(pts[a], pts[m], pts[b]);
    if (!cc || !isFinite(cc[2])) return;
    const cr = (pts[m][0] - pts[a][0]) * (pts[b][1] - pts[a][1]) - (pts[m][1] - pts[a][1]) * (pts[b][0] - pts[a][0]);
    const A = { a, b, c: [cc[0], cc[1]], r: cc[2], sg: cr >= 0 ? 1 : -1, a0: Math.atan2(pts[a][1] - cc[1], pts[a][0] - cc[0]) };
    A.sw = sweepOf(A, pts[b]) || Math.PI * 2;
    arcs.push(A); for (let j = a + 1; j <= b; j++) at[j] = A;
  };
  const pv = D.pvOf && D.pvOf.get(i);
  if (pv) for (let q = 0; q + 1 < pv[1]; q++) { const a = D.pvi[pv[0] + q], b = D.pvi[pv[0] + q + 1]; if (b - a > 1) addArc(a, b); }
  else if (D.ents[D.pe[i]]?.t === 'ARC' && n > 4) addArc(0, n - 1);
  const cum = [0];
  for (let j = 1; j < pts.length; j++) {
    const A = at[j];
    cum.push(A ? cum[A.a] + A.r * A.sw * (j - A.a) / (A.b - A.a) : cum[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
  }
  return { pts, cum, arcs, at };
}
// 從弧起點沿行進方向到點 p 的圓心角（0～2π）
function sweepOf(A, p) {
  const d = A.sg * (Math.atan2(p[1] - A.c[1], p[0] - A.c[0]) - A.a0), T = Math.PI * 2;
  return ((d % T) + T) % T;
}
function projectPath(path, p) {
  let best = { d: Infinity, s: 0, q: path.pts[0] };
  for (let j = 1; j < path.pts.length; j++) {
    const a = path.pts[j - 1], b = path.pts[j];
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
    const q = [a[0] + t * dx, a[1] + t * dy];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.d) best = { d, s: path.cum[j - 1] + t * (path.cum[j] - path.cum[j - 1]), q, j, dir: [dx, dy] };
  }
  const A = path.at && path.at[best.j];
  if (A) {
    const w = sweepOf(A, p), h = Math.hypot(p[0] - A.c[0], p[1] - A.c[1]);
    if (w <= A.sw && h > 1e-12) {
      const u = [(p[0] - A.c[0]) / h, (p[1] - A.c[1]) / h];
      best = { d: Math.abs(h - A.r), s: path.cum[A.a] + A.r * w, q: [A.c[0] + u[0] * A.r, A.c[1] + u[1] * A.r], j: best.j, dir: [-u[1] * A.sg, u[0] * A.sg] };
    }
  }
  return best;
}
function subPath(path, s1, s2) {
  const rev = s2 < s1; if (rev) [s1, s2] = [s2, s1];
  const out = [];
  const at = (s) => {
    for (let j = 1; j < path.pts.length; j++) if (s <= path.cum[j] + 1e-12) {
      const seg = path.cum[j] - path.cum[j - 1]; const t = seg ? (s - path.cum[j - 1]) / seg : 0;
      const A = path.at && path.at[j];
      if (A) { const g = A.a0 + A.sg * (s - path.cum[A.a]) / A.r; return [A.c[0] + A.r * Math.cos(g), A.c[1] + A.r * Math.sin(g)]; }
      const a = path.pts[j - 1], b = path.pts[j]; return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    }
    return path.pts[path.pts.length - 1];
  };
  out.push(at(s1));
  for (let j = 0; j < path.pts.length; j++) if (path.cum[j] > s1 && path.cum[j] < s2) out.push(path.pts[j]);
  out.push(at(s2));
  return rev ? out.reverse() : out;
}
def('PLEN', ['沿線', '沿線長度', 'ALONG', 'PATHLEN'], async () => {
  const D = S.D;
  const r = await ask('select', '沿線長度 — 點選要沿著量的線（管線、聚合線、弧…）:', { single: true, immediate: true, enterNull: true });
  if (!r || !r.length) return;
  const e = r[0];
  const at = S.lastClick || [0, 0];
  const pi = pickPrimOfEnt(e, at[0], at[1]);
  if (pi < 0) { msg('這個物件不是線，無法沿線量測。', 'err'); S.sel.clear(); updateSelectionUI(); return; }
  const path = pathOfPrim(pi);
  msg(`已選取${typeName(D.ents[e].t)}，全長 ${lenText(path.cum[path.cum.length - 1])}`);
  const T = theme();
  const drawSub = (c, pts, txt) => {
    const sp = pts.map(p => toScreen(p[0], p[1]));
    c.strokeStyle = T.mk; c.lineWidth = 4; c.lineJoin = 'round'; c.lineCap = 'round';
    c.beginPath(); sp.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.stroke();
    if (txt) { const p = sp[sp.length - 1]; rubberLineLabel(c, p[0], p[1], txt); }
  };
  const p1raw = await getPoint('指定起點（點在線上，會自動投影到線上）:');
  if (!p1raw) { S.sel.clear(); updateSelectionUI(); return; }
  const marks = [projectPath(path, p1raw)];
  let total = 0;
  const all = [marks[0].q];
  const nodes = [0];
  const segs = [];
  for (; ;) {
    const last = marks[marks.length - 1];
    S.rubber = (c, p) => {
      const pr = projectPath(path, p);
      if (all.length > 1) drawSub(c, all);
      const sub = subPath(path, last.s, pr.s);
      const d = Math.abs(pr.s - last.s);
      drawSub(c, sub, marks.length > 1 ? `${segLabel(d)}　合計 ${segLabel(total + d)}` : segLabel(d));
      const q = toScreen(pr.q[0], pr.q[1]); c.fillStyle = T.mk; c.beginPath(); c.arc(q[0], q[1], 5, 0, Math.PI * 2); c.fill();
    };
    const p = await getPoint(marks.length < 2 ? '指定終點（在線上）:' : `指定下一點或 [復原(U)] <完成，合計 ${segLabel(total)}>:`, { keywords: ['U'] });
    if (p === null) break;
    if (p.kw === 'U') {
      if (marks.length > 1) { const m = marks.pop(); total -= Math.abs(m.s - marks[marks.length - 1].s); all.length = nodes.pop() + 1; segs.pop(); msg(`已復原，合計 = ${lenText(total)}`); }
      continue;
    }
    const pr = projectPath(path, p);
    const d = Math.abs(pr.s - last.s);
    const sub = subPath(path, last.s, pr.s);
    nodes.push(all.length - 1);
    for (const q of sub.slice(1)) all.push(q);
    const mid = subPath(path, last.s, (last.s + pr.s) / 2); const mq = mid[mid.length - 1];
    segs.push([mq[0], mq[1], segLabel(d)]);
    total += d; marks.push(pr);
    msg(`沿線第 ${segs.length} 段 = ${lenText(d)}　合計 = ${lenText(total)}`, 'res');
  }
  S.sel.clear(); updateSelectionUI();
  if (marks.length < 2) return;
  const nodeIdx = [0]; { let k = 0; for (let i = 1; i < marks.length; i++) { k += subPath(path, marks[i - 1].s, marks[i].s).length - 1; nodeIdx.push(k); } }
  msg(`沿線總長度 = ${lenText(total)}`, 'res');
  addMarkup({ type: 'path', pts: all, nodes: nodeIdx, segs, val: total, note: `沿${typeName(D.ents[e].t)} ${segs.length} 段`, label: `沿線 ${segLabel(total)}` });
});
function rubberLineLabel(c, x, y, text) {
  c.font = '12px "Microsoft JhengHei",sans-serif';
  const w = c.measureText(text).width + 10;
  c.fillStyle = 'rgba(48,56,68,.95)'; c.fillRect(x + 10, y - 26, w, 20); c.strokeStyle = '#6c7a92'; c.lineWidth = 1; c.strokeRect(x + 10.5, y - 25.5, w, 20);
  c.fillStyle = '#fff'; c.textBaseline = 'middle'; c.fillText(text, x + 15, y - 16); c.textBaseline = 'alphabetic';
}

// ---- 點位
const ptMarks = () => S.markups.filter(m => m.type === 'pt');
const nextPtNo = () => ptMarks().reduce((a, m) => Math.max(a, m.n || 0), 0) + 1;
function ptCoords(p) {
  const X = wx(p[0]), Y = wy(p[1]);
  const E = toM(X), N = toM(Y);
  const t97 = isTWD97(E, N) ? drawToTWD97(E, N) : null;
  const ll = t97 ? tm2ToLatLon(t97[0], t97[1]) : null;
  return { X, Y, E, N, ll };
}
export function ptLabel(n, p) { const c = ptCoords(p); return `P${n}\nE ${fmtE(c.E)}\nN ${fmtE(c.N)}`; }
function ptMsg(n, p) {
  const c = ptCoords(p);
  let t = `P${n}　E(X) = ${fmtE(c.E)} m　N(Y) = ${fmtE(c.N)} m`;
  if (S.units !== 'm') t += `　（圖面座標 ${fmt(c.X)}, ${fmt(c.Y)}）`;
  if (c.ll) t += `　經緯度 ${c.ll[0].toFixed(6)}, ${c.ll[1].toFixed(6)}`;
  const u = S.D.info.ucs;
  if (u) { const dx = c.X - u.x, dy = c.Y - u.y, cs = Math.cos(u.a), sn = Math.sin(u.a); t += `　UCS ${fmt(dx * cs + dy * sn, 3)}, ${fmt(-dx * sn + dy * cs, 3)}`; }
  return t;
}
def('PT', ['點位', 'POINTID', 'PID', 'PTS'], async () => {
  let added = 0;
  for (; ;) {
    const n = nextPtNo();
    const p = await getPoint(`點位 — 指定 P${n} 位置或 [復原(U)] <完成>:`, { keywords: ['U'] });
    if (p === null) break;
    if (p.kw === 'U') {
      const i = S.markups.map(m => m.type).lastIndexOf('pt');
      if (i >= 0) { const m = S.markups.splice(i, 1)[0]; saveMarkups(); drawOverlay(); msg(`已刪除 P${m.n}。`); added = Math.max(0, added - 1); }
      continue;
    }
    const err = p.free ? toM((S.touch ? (p.fine ? 3 : 10) : 2) / S.view.s) : 0;
    addMarkup({ type: 'pt', pts: [[p[0], p[1]]], n, label: ptLabel(n, p), ...(p.free ? { free: +err.toFixed(3) } : {}) });
    msg(ptMsg(n, p), 'res');
    if (p.free) msg(`⚠ P${n} 沒有鎖到端點、圓心等，是手點的概略位置（約 ±${err < 1 ? err.toFixed(2) : err.toFixed(1)} m）。要準確座標請放大後再點${S.touch ? '，或按住不放用放大鏡對到鎖點' : '，看到鎖點符號再按'}。`, 'err');
    added++;
  }
  if (added) msg(`共 ${ptMarks().length} 個點位。輸入 PTLIST 或按「點位表」可複製到 Excel、匯出 CSV。`);
});
def('PTLIST', ['點位表', 'PL1', 'POINTS'], async () => pointTableDialog());
def('GOTO', ['定位', 'LOCATE'], async (args) => {
  const t = args.join('') || (await textInputDialog('定位座標', '輸入 E,N（公尺），例如 203450.5,2654123.2：')) || '';
  const m = t.replace(/\s/g, '').match(/^(-?[\d.]+)[,，](-?[\d.]+)$/);
  if (!m) { if (t) msg('座標格式錯誤，請輸入 E,N。', 'err'); return; }
  locate(+m[1], +m[2], true);
});
function locate(Em, Nm, addPt) {
  const k = UNIT_M[S.units];
  const x = Em / k - S.D.origin[0], y = Nm / k - S.D.origin[1];
  const r = 15 / k; // 約 30 m 範圍
  zoomTo([x - r, y - r, x + r, y + r]);
  if (addPt) { const n = nextPtNo(); addMarkup({ type: 'pt', pts: [[x, y]], n, label: ptLabel(n, [x, y]) }); msg(ptMsg(n, [x, y]), 'res'); }
}
function pointTableDialog() {
  const render = () => {
    const pts = ptMarks();
    if (!pts.length) return '<p style="margin:4px 0 10px">還沒有點位。按「點位」後在圖上點選，或在下方輸入座標定位。</p>';
    let prev = null; let anyLL = false;
    const rows = pts.map(m => {
      const c = ptCoords(m.pts[0]);
      const d = prev ? Math.hypot(c.E - prev.E, c.N - prev.N) : null; prev = c;
      if (c.ll) anyLL = true;
      return { m, c, d };
    });
    return `<div class="tablebox" style="max-height:48vh"><table class="ltab" id="ptTab"><tr><th>點號</th><th>E / X (m)</th><th>N / Y (m)</th><th>與前點距離 (m)</th>${anyLL ? '<th>經緯度 (WGS84)</th><th></th>' : ''}<th></th></tr>
      ${rows.map(r => `<tr class="click" data-n="${r.m.n}"><td><b>P${r.m.n}</b></td><td class="num">${fmtE(r.c.E)}</td><td class="num">${fmtE(r.c.N)}</td><td class="num">${r.d == null ? '' : fmtN(r.d, 3)}</td>
        ${anyLL ? `<td class="num">${r.c.ll ? r.c.ll[0].toFixed(6) + ', ' + r.c.ll[1].toFixed(6) : ''}</td><td>${r.c.ll ? `<a class="maplink" href="https://www.google.com/maps?q=${r.c.ll[0].toFixed(7)},${r.c.ll[1].toFixed(7)}" target="_blank" rel="noopener">地圖</a>` : ''}</td>` : ''}
        <td class="c"><button class="ibtn" data-del="${r.m.n}" title="刪除">×</button></td></tr>`).join('')}</table></div>
      ${anyLL ? '<div class="small muted" style="margin-top:4px">經緯度依 TWD97 TM2（中央經線 121°）換算，適用台灣本島；澎湖、金門、馬祖的圖面不適用。</div>' : ''}`;
  };
  const d = dialog('點位表', `<div id="ptBody">${render()}</div>
    <fieldset style="margin-top:10px"><legend>輸入座標定位</legend>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><input type="text" id="ptGoto" placeholder="E,N（公尺）例如 203450.5,2654123.2" style="flex:1;min-width:200px" inputmode="decimal">
      <label class="row" style="margin:0"><input type="checkbox" id="ptGotoAdd" checked> 加入點位</label><button class="btn" id="ptGo">定位</button></div></fieldset>`,
    `<span class="left"><button class="btn" data-a="copy">複製表格</button><button class="btn" data-a="csv">匯出 CSV</button><button class="btn" data-a="clear">清除全部點位</button></span><button class="btn" data-ok>關閉</button>`, { width: 720 });
  const body = d.el.querySelector('#ptBody');
  const refresh = () => { body.innerHTML = render(); };
  const table = () => {
    const pts = ptMarks(); let prev = null;
    return pts.map(m => { const c = ptCoords(m.pts[0]); const dd = prev ? Math.hypot(c.E - prev.E, c.N - prev.N) : ''; prev = c; return [`P${m.n}`, c.E.toFixed(3), c.N.toFixed(3), dd === '' ? '' : dd.toFixed(3), c.ll ? c.ll[0].toFixed(7) : '', c.ll ? c.ll[1].toFixed(7) : '']; });
  };
  const head = ['點號', 'E(m)', 'N(m)', '與前點距離(m)', '緯度', '經度'];
  body.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { const n = +del.dataset.del; const i = S.markups.findIndex(m => m.type === 'pt' && m.n === n); if (i >= 0) { S.markups.splice(i, 1); saveMarkups(); drawOverlay(); refresh(); } return; }
    if (e.target.closest('a')) return;
    const r = e.target.closest('[data-n]'); if (!r) return;
    const m = ptMarks().find(x => x.n === +r.dataset.n); if (!m) return;
    const c = ptCoords(m.pts[0]); locate(c.E, c.N, false);
    for (const x of body.querySelectorAll('tr.sel')) x.classList.remove('sel'); r.classList.add('sel');
  });
  const go = () => {
    const m = d.el.querySelector('#ptGoto').value.replace(/\s/g, '').match(/^(-?[\d.]+)[,，](-?[\d.]+)$/);
    if (!m) { msg('座標格式錯誤，請輸入 E,N（公尺）。', 'err'); return; }
    locate(+m[1], +m[2], d.el.querySelector('#ptGotoAdd').checked); refresh();
  };
  d.el.querySelector('#ptGo').onclick = go;
  d.el.querySelector('#ptGoto').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  d.el.querySelector('.dlg-foot').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    const rows = table();
    if (a === 'copy') { if (!rows.length) return; copyText([head.join('\t'), ...rows.map(r => r.join('\t'))].join('\n')); }
    else if (a === 'csv') { if (!rows.length) return; download(new Blob(['﻿' + [head.join(','), ...rows.map(r => r.join(','))].join('\r\n')], { type: 'text/csv' }), S.file.name.replace(/\.(dwg|dxf)$/i, '') + '_點位.csv'); }
    else if (a === 'clear') { if (!rows.length) return; S.markups = S.markups.filter(m => m.type !== 'pt'); saveMarkups(); drawOverlay(); refresh(); msg('已清除全部點位。'); }
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
}


// ---- 樁號查詢
export const fmtSta = (m) => {
  const neg = m < 0; m = Math.abs(m);
  let k = Math.floor(m / 1000), r = Math.round((m - k * 1000) * 100) / 100;
  if (r >= 1000) { k++; r -= 1000; }
  return `${neg ? '-' : ''}${k}K+${r.toFixed(2).padStart(6, '0')}`;
};
function parseSta(t) {
  t = String(t || '').replace(/\s/g, '').toUpperCase();
  let m = t.match(/^(-?)(\d+)K\+?([\d.]*)$/);
  if (m) return (m[1] ? -1 : 1) * (+m[2] * 1000 + (+m[3] || 0));
  m = t.match(/^(-?\d+)\+([\d.]+)$/);
  if (m) return +m[1] * 1000 + (+m[1] < 0 ? -1 : 1) * +m[2];
  if (/^-?[\d.]+$/.test(t)) return +t;
  return null;
}
async function pickCenterline() {
  const r = await ask('select', '樁號 — 點選道路中心線或管線（作為樁號基準）:', { single: true, immediate: true, enterNull: true });
  if (!r || !r.length) return null;
  const e = r[0], at = S.lastClick || [0, 0];
  const pi = pickPrimOfEnt(e, at[0], at[1]);
  if (pi < 0) { msg('這個物件不是線，不能當樁號基準。', 'err'); S.sel.clear(); updateSelectionUI(); return null; }
  const path = pathOfPrim(pi);
  const total = path.cum[path.cum.length - 1];
  const t = await getString(`起點樁號 <0K+000>（直接 Enter 用 0K+000；全長 ${lenShort(total)}）:`);
  const s0 = t.trim() ? parseSta(t) : 0;
  if (s0 == null) { msg('樁號格式錯誤，例如 0K+000、1K+250 或 1250。', 'err'); return null; }
  const L = { e, path, total, s0, rev: false };
  msg(`中心線已設定：起點 ${fmtSta(s0)}，終點 ${fmtSta(s0 + total * LENK())}。起點在線的${'起始端'}，輸入 R 可反向。`, 'res');
  return L;
}
function staAt(L, p) {
  const pr = projectPath(L.path, p);
  const s = L.rev ? L.total - pr.s : pr.s;
  const sta = L.s0 + s * LENK();
  const cross = pr.dir[0] * (p[1] - pr.q[1]) - pr.dir[1] * (p[0] - pr.q[0]);
  const left = L.rev ? cross < 0 : cross > 0;
  return { sta, q: pr.q, off: pr.d * LENK(), side: pr.d < 1e-9 ? '' : left ? '左' : '右' };
}
function pointAtS(L, sDraw) {
  const sub = subPath(L.path, 0, Math.max(0, Math.min(L.total, sDraw)));
  return sub[sub.length - 1];
}
def('STA', ['樁號', 'STATION', 'CHAINAGE', 'KP'], async (args) => {
  const D = S.D;
  let L = D.sta;
  if (!L || (args[0] || '').toUpperCase() === 'N') { L = await pickCenterline(); if (!L) return; D.sta = L; }
  else msg(`使用目前中心線（起點 ${fmtSta(L.s0)}${L.rev ? '，反向' : ''}）。輸入 N 可重選。`);
  S.sel.clear(); if (L.e >= 0) S.sel.add(L.e); updateSelectionUI();
  for (; ;) {
    S.rubber = (c, p) => {
      const r = staAt(L, p); const a = toScreen(p[0], p[1]), q = toScreen(r.q[0], r.q[1]);
      c.strokeStyle = theme().mk; c.setLineDash([5, 4]); c.lineWidth = 1.5; c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(q[0], q[1]); c.stroke(); c.setLineDash([]);
      c.fillStyle = theme().mk; c.beginPath(); c.arc(q[0], q[1], 4, 0, Math.PI * 2); c.fill();
      rubberLineLabel(c, a[0], a[1], `${fmtSta(r.sta)}　${r.side ? r.side + ' ' + fmtN(r.off, 2) + ' m' : '線上'}`);
    };
    const p = await getPoint('點選位置查樁號，或 [跳到樁號(G)/反向(R)/重選中心線(N)/復原(U)] <完成>:', { keywords: ['G', 'R', 'N', 'U'] });
    if (p === null) break;
    if (p.kw === 'R') { L.rev = !L.rev; msg(`樁號方向已反轉：起點 ${fmtSta(L.s0)} 在線的${L.rev ? '結束端' : '起始端'}。`); continue; }
    if (p.kw === 'N') { const n = await pickCenterline(); if (n) { L = n; D.sta = n; S.sel.clear(); S.sel.add(L.e); updateSelectionUI(); } continue; }
    if (p.kw === 'U') { const i = S.markups.map(m => m.type).lastIndexOf('sta'); if (i >= 0) { S.markups.splice(i, 1); saveMarkups(); drawOverlay(); msg('已復原。'); } continue; }
    if (p.kw === 'G') {
      S.rubber = null;
      const t = await getString('輸入要前往的樁號（例如 0K+350 或 350）:');
      const v = parseSta(t);
      if (v == null) { msg('樁號格式錯誤。', 'err'); continue; }
      let sd = (v - L.s0) / LENK();
      if (sd < -1e-9 || sd > L.total + 1e-9) { msg(`樁號超出中心線範圍（${fmtSta(L.s0)} ～ ${fmtSta(L.s0 + L.total * LENK())}）。`, 'err'); continue; }
      if (L.rev) sd = L.total - sd;
      const q = pointAtS(L, sd);
      const r = 20 / UNIT_M[S.units];
      zoomTo([q[0] - r, q[1] - r, q[0] + r, q[1] + r]);
      addMarkup({ type: 'sta', pts: [q, q], label: `${fmtSta(v)}\nE ${fmtE(toM(wx(q[0])))}\nN ${fmtE(toM(wy(q[1])))}`, sta: v, off: 0 });
      msg(`${fmtSta(v)}　E = ${fmtE(toM(wx(q[0])))}　N = ${fmtE(toM(wy(q[1])))}`, 'res');
      continue;
    }
    const r = staAt(L, p);
    const offTxt = r.side ? `${r.side} ${fmtN(r.off, 2)} m` : '線上';
    addMarkup({ type: 'sta', pts: [p, r.q], label: `${fmtSta(r.sta)}\n${offTxt}`, sta: r.sta, off: r.side === '右' ? -r.off : r.off });
    msg(`樁號 ${fmtSta(r.sta)}　偏距 ${offTxt}`, 'res');
  }
  S.sel.clear(); updateSelectionUI();
});

// ---- GPS 我的位置
let gpsWatch = null, gpsFirst = true;
function gpsStop(silent) {
  if (gpsWatch != null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null; S.gps = null; S.gpsFollow = false;
  A.$('#gpschip').hidden = true;
  for (const b of A.$$('[data-cmd="GPS"]')) b.classList.remove('on');
  drawOverlay();
  if (!silent) msg('已關閉定位。');
}
function gpsUpdateChip() {
  const g = S.gps, chip = A.$('#gpschip');
  chip.hidden = false;
  chip.querySelector('.gtxt').textContent = g ? `定位中 ±${Math.round(g.acc)} m　E ${fmtE(g.E)}　N ${fmtE(g.N)}` : '定位中…等待 GPS 訊號';
  chip.querySelector('[data-g="follow"]').classList.toggle('on', !!S.gpsFollow);
}
def('GPS', ['我的位置', 'LOCATE ME', 'GEO'], async () => {
  if (gpsWatch != null) { gpsStop(); return; }
  if (!('geolocation' in navigator)) { msg('此裝置或瀏覽器不支援定位。', 'err'); return; }
  if (!window.isSecureContext) { msg('定位需要 https 網址（GitHub Pages 可以）。', 'err'); return; }
  const bc = bodyCenter(S.D), cE = toM(wx(bc[0])), cN = toM(wy(bc[1]));
  if (S.crs === 'LOCAL' || !isTWD97(cE, cN)) { msg('這張圖不是 TWD97 / TWD67 座標（可能是局部座標，或圖面單位不對），無法顯示 GPS 位置。可用「座標系統」(CRS) 檢查。', 'err'); return; }
  gpsFirst = true; S.gpsFollow = true;
  for (const b of A.$$('[data-cmd="GPS"]')) b.classList.add('on');
  gpsUpdateChip();
  msg('開始定位…第一次使用時請允許瀏覽器存取位置。');
  gpsWatch = navigator.geolocation.watchPosition((pos) => {
    const c = pos.coords;
    const [E97, N97] = latLonToTM2(c.latitude, c.longitude);
    const [E, N] = crsToDraw(E97, N97, 'TWD97');
    const k = UNIT_M[S.units];
    S.gps = { E, N, x: E / k - S.D.origin[0], y: N / k - S.D.origin[1], acc: c.accuracy || 0, heading: c.heading, lat: c.latitude, lon: c.longitude };
    gpsUpdateChip();
    const ext = S.D.ext, pad = Math.max(ext[2] - ext[0], ext[3] - ext[1]) * 0.5;
    if (gpsFirst) {
      gpsFirst = false;
      if (S.gps.x < ext[0] - pad || S.gps.x > ext[2] + pad || S.gps.y < ext[1] - pad || S.gps.y > ext[3] + pad) {
        msg(`目前位置（E ${fmtE(E)}, N ${fmtE(N)}，${CRS_NAME[S.crs]}）不在這張圖的範圍內。`, 'err');
        crsHint([[E97, N97]], 'GPS 位置');
      }
      const r = Math.max(30, c.accuracy * 2) / k;
      zoomTo([S.gps.x - r, S.gps.y - r, S.gps.x + r, S.gps.y + r]);
      msg(`已定位：E ${fmtE(E)}　N ${fmtE(N)}　精度 ±${Math.round(c.accuracy)} m`, 'res');
    } else if (S.gpsFollow) { S.view.cx = S.gps.x; S.view.cy = S.gps.y; requestRender(true); }
    drawOverlay();
  }, (err) => {
    const t = err.code === 1 ? '沒有定位權限。iPhone 請到「設定 → 隱私權 → 定位服務 → Safari 網站」開啟。' : err.code === 3 ? '定位逾時，請到空曠處再試。' : '無法取得位置：' + err.message;
    msg(t, 'err');
    if (err.code === 1) gpsStop(true);
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
});


// ================================================================ 座標系統
// 一批 TWD97 點（GPS、RTK）落不到圖上、但換成 TWD67 就落在圖上 → 提示圖面可能是 TWD67（反之亦然）
function crsHint(pts97, what) {
  if (S.crs === 'LOCAL' || !pts97.length) return;
  const f = crsFit(pts97);
  const cur = S.crs === 'TWD67' ? f.as67 : f.as97, alt = S.crs === 'TWD67' ? f.as97 : f.as67;
  if (alt > cur && alt >= f.n * 0.5) {
    const other = S.crs === 'TWD67' ? 'TWD97' : 'TWD67';
    const d = dialog('圖面座標系統可能設錯', `<p style="margin:0">${what}照目前的 <b>${S.crs}</b> 不在圖上；如果這張圖其實是 <b>${other}</b>，就會落在圖面範圍內。</p><p class="small muted" style="margin:8px 0 0">舊圖常用 TWD67，和 TWD97 相差約東 829 m、北 207 m。之後可在「測量 → 座標系統」再改。</p>`,
      `<button class="btn" data-cancel>維持 ${S.crs}</button><button class="btn" data-go>改為 ${other}</button>`, { width: 420 });
    d.el.querySelector('[data-cancel]').onclick = d.close;
    d.el.querySelector('[data-go]').onclick = () => { d.close(); setCrs(other); };
  }
}
function setCrs(c, lon0 = S.lon0 || 121) {
  S.crs = c; S.crsSet = true; S.lon0 = lon0 === 119 ? 119 : 121;
  if (S.file) { A.store.set('crs:' + S.file.name + ':' + S.file.size, c); A.store.set('lon0:' + S.file.name + ':' + S.file.size, S.lon0); }
  refreshSurveyUnits();
  if (S.gps && S.gps.lat != null) { const [E97, N97] = latLonToTM2(S.gps.lat, S.gps.lon); const [E, N] = crsToDraw(E97, N97, 'TWD97'); const k = UNIT_M[S.units]; Object.assign(S.gps, { E, N, x: E / k - S.D.origin[0], y: N / k - S.D.origin[1] }); }
  for (const m of S.markups) if (m.type === 'pt') m.label = ptLabel(m.n, m.pts[0]);
  saveMarkups(); drawOverlay(); updateCrsChip();
  msg(`圖面座標系統設為 ${CRS_NAME[c]}${c !== 'LOCAL' ? `（中央經線 ${S.lon0}°）` : ''}。${c === 'TWD67' && S.lon0 === 119 ? 'TWD67↔TWD97 的換算參數是本島用的，119° 分帶（澎湖、金門、馬祖）誤差會比較大，請以實測點核對。' : c === 'TWD67' ? 'GPS 與 TWD97 測量點會換算後顯示（誤差約數公尺）。' : c === 'LOCAL' ? '局部座標無法套 GPS。' : ''}`, 'res');
}
export function updateCrsChip() {
  const el = A.$('#crsChip'); if (!el || !S.D) return;
  el.hidden = false;
  el.textContent = CRS_NAME[S.crs] + (S.crs !== 'LOCAL' && S.lon0 === 119 ? '·119°' : '') + (S.crsSet ? '' : '?');
  el.title = `圖面座標系統：${CRS_NAME[S.crs]}${S.crs !== 'LOCAL' ? `，中央經線 ${S.lon0 || 121}°` : ''}${S.crsSet ? '' : '（自動推測，點一下確認）'}`;
}
def('CRS', ['座標系統', 'COORDSYS', 'DATUM'], async () => crsDialog());
function crsDialog() {
  const D = S.D, e = D.ext;
  const cx = wx(bodyCenter(D)[0]), cy = wy(bodyCenter(D)[1]); void e;
  const cand = Object.keys(UNIT_M).filter(u => isTWD97(cx * UNIT_M[u], cy * UNIT_M[u]));
  const unitNote = cand.length && !cand.includes(S.units) ? `<p style="color:#ffb454;margin:6px 0 0">⚠ 圖面座標換成 <b>${cand.join(' 或 ')}</b> 才像台灣 TM2 座標，目前單位是 ${S.units}，可能設錯了。<button class="btn" type="button" data-u="${cand[0]}">改成 ${cand[0]}</button></p>` : '';
  const d = dialog('座標系統', `
    <p style="margin:0 0 6px">圖面中心：E ${fmtE(toM(cx))}　N ${fmtE(toM(cy))}（單位 ${S.units}）</p>${unitNote}
    <fieldset style="margin-top:8px"><legend>這張圖的座標系統</legend>
      <label class="row"><input type="radio" name="crs" value="TWD97" ${S.crs === 'TWD97' ? 'checked' : ''}> TWD97（TM2 121°）— 近年的圖、RTK、GPS 都是這個</label>
      <label class="row"><input type="radio" name="crs" value="TWD67" ${S.crs === 'TWD67' ? 'checked' : ''}> TWD67（TM2 121°）— 舊圖、舊地籍圖</label>
      <label class="row"><input type="radio" name="crs" value="LOCAL" ${S.crs === 'LOCAL' ? 'checked' : ''}> 局部座標（原點自訂，無法套 GPS）</label>
    </fieldset>
    <label class="row" style="margin-top:8px">中央經線 <select id="crsLon0"><option value="121" ${S.lon0 === 119 ? '' : 'selected'}>121°（台灣本島、綠島、蘭嶼、琉球）</option><option value="119" ${S.lon0 === 119 ? 'selected' : ''}>119°（澎湖、金門、馬祖）</option></select></label>
    <p class="small muted" style="margin:4px 0 0">離島圖的 E / N 數值和本島範圍重疊，程式無法自動分辨；選錯時經緯度、Google 地圖與「我的位置」會差約 200 公里。</p>
    <p class="small muted" style="margin:6px 0 0">TWD97 與 TWD67 的數值範圍幾乎一樣，無法只看數字判斷。${S.crsSet ? '' : '目前是<b>自動推測</b>，請確認。'}簡單判斷：開「我的位置」或匯入 RTK 點，若剛好偏東約 829 m、偏北約 207 m（或相反），就是另一個系統；工具偵測到時也會提醒。</p>`,
    `<button class="btn" data-cancel>取消</button><button class="btn" data-go>確定</button>`, { width: 480 });
  d.el.querySelector('[data-cancel]').onclick = d.close;
  d.el.querySelector('[data-u]')?.addEventListener('click', (ev) => { setUnits(ev.target.dataset.u); d.close(); crsDialog(); });
  d.el.querySelector('[data-go]').onclick = () => { const c = d.el.querySelector('[name=crs]:checked').value, l0 = +d.el.querySelector('#crsLon0').value; d.close(); setCrs(c, l0); };
}


// ================================================================ 量測資料包（與同事共用、圖改版後帶回）
// 座標一律存「絕對座標」（加回原點），換圖或圖改版後仍對得上
const PACK_TYPE = 'cadv-measure';
function packOf(includeDrawing) {
  const D = S.D, [ox, oy] = D.origin;
  const absPt = (p) => [p[0] + ox, p[1] + oy, ...p.slice(2)];
  const mk = S.markups.map(m => { const c = JSON.parse(JSON.stringify(m)); if (c.pts) c.pts = c.pts.map(absPt); if (c.segs) c.segs = c.segs.map(absPt); return c; });
  const fk = S.file.name + ':' + S.file.size;
  const views = A.store.get('views:' + fk, []).filter(v => v.layout == null).map(v => ({ ...v, cx: v.cx + ox, cy: v.cy + oy }));
  const pub = (A.store.get('pub:' + fk, []) || []).filter(p => p.kind === 'model').map(p => ({ ...p, cx: p.cx + ox, cy: p.cy + oy }));
  const sta = D.sta ? { pts: D.sta.path.pts.map(absPt), arcs: (D.sta.path.arcs || []).map(A => ({ ...A, c: absPt(A.c) })), s0: D.sta.s0, rev: !!D.sta.rev } : null;
  const sv = S.survey ? { pts: S.survey.pts.map(p => [p.id, p.E, p.N, p.z ?? null, p.code || '']), hidden: S.survey.hidden, src: S.survey.src, crs: S.survey.crs || 'SAME' } : null;
  return {
    type: PACK_TYPE, v: 1, created: new Date().toISOString(), by: '墨線',
    file: { name: S.file.name, size: S.file.size }, units: S.units, crs: S.crs, crsSet: !!S.crsSet, lon0: S.lon0 || 121, calib: S.calib || null,
    markups: mk, survey: sv, sta, views, pub,
    drawing: includeDrawing && S.file.buf ? { name: S.file.name, b64: b64of(new Uint8Array(S.file.buf)) } : null,
  };
}
function b64of(u8) { let s = ''; const C = 0x8000; for (let i = 0; i < u8.length; i += C) s += String.fromCharCode.apply(null, u8.subarray(i, i + C)); return btoa(s); }
function unb64(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }
def('MKSHARE', ['分享量測資料', '匯出量測資料', 'MKEXPORT', 'SHAREDATA'], async () => {
  const nPt = S.markups.filter(m => m.type === 'pt').length, nMk = S.markups.length - nPt, nSv = S.survey?.pts.length || 0;
  if (!S.markups.length && !nSv && !S.D.sta) { msg('這張圖還沒有量測、點位或測量點可以分享。', 'err'); return; }
  const mb = S.file.size / 1048576, canEmbed = !!S.file.buf && mb <= 25;
  const base = S.file.name.replace(/\.(dwg|dxf)$/i, '');
  const d = dialog('分享量測資料', `
    <p style="margin:0 0 6px">把這張圖的量測、點位、樁號中心線、RTK 測量點、座標系統與校正打包成一個檔案，可用 LINE、Email 傳給同事，或圖改版後再匯回來。</p>
    <ul class="small" style="margin:0 0 8px 1.2em;padding:0"><li>量測與標註 ${nMk} 筆、點位 ${nPt} 個</li><li>RTK 測量點 ${nSv} 點${S.D.sta ? '、樁號中心線 1 條' : ''}</li><li>座標系統 ${CRS_NAME[S.crs]}${S.calib ? `、比例校正 ×${S.calib.toFixed(4)}` : ''}</li></ul>
    <label class="row"><input type="checkbox" id="pkDwg" ${canEmbed && mb <= 10 ? 'checked' : ''} ${canEmbed ? '' : 'disabled'}> 連同圖檔一起打包（${mb.toFixed(1)} MB${canEmbed ? '' : '，太大無法打包'}）— 對方沒有這張圖時勾選</label>`,
    `<button class="btn" data-cancel>取消</button><button class="btn" data-go>${navigator.canShare && navigator.maxTouchPoints > 0 ? '分享…' : '下載檔案'}</button>`, { width: 460 });
  d.el.querySelector('[data-cancel]').onclick = d.close;
  d.el.querySelector('[data-go]').onclick = async () => {
    const inc = d.el.querySelector('#pkDwg').checked;
    d.close();
    const blob = new Blob([JSON.stringify(packOf(inc))], { type: 'application/json' });
    const name = `${base}_量測資料.cadmk.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.maxTouchPoints > 0 && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); msg(`已分享 ${name}。對方用「開啟圖檔」或「匯入量測資料」選這個檔案即可。`, 'res'); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    anchorDownload(blob, name);
    msg(`已匯出 ${name}（${(blob.size / 1024).toFixed(0)} KB）。對方用「開啟圖檔」或「匯入量測資料」選這個檔案即可。`, 'res');
  };
});
def('MKLOAD', ['匯入量測資料', 'MKIMPORT', 'LOADDATA'], async () => {
  const fi = document.createElement('input'); fi.type = 'file'; if (!S.ios) fi.accept = '.cadmk,.json';
  fi.onchange = () => { const f = fi.files[0]; if (f) importPack(f); };
  fi.click();
}, false);
async function importPack(file) {
  let P;
  try { P = JSON.parse(await file.text()); } catch { msg('這不是量測資料檔（無法讀取）。', 'err'); return false; }
  if (!P || P.type !== PACK_TYPE) { msg('這不是墨線的量測資料檔。', 'err'); return false; }
  const who = `${P.file?.name || '?'}（${new Date(P.created).toLocaleString('zh-TW', { hour12: false })}）`;
  // 沒開圖、或附帶的圖跟目前不同 → 先開附帶的圖
  const same = S.file && P.file && S.file.name === P.file.name && S.file.size === P.file.size;
  if (P.drawing && !same) {
    const ok = !S.D || confirm(`這個資料包附有圖檔「${P.drawing.name}」，要開啟它並載入量測資料嗎？\n（按「取消」則把資料套在目前開著的圖上）`);
    if (ok) {
      const buf = unb64(P.drawing.b64);
      const opened = await loadBuffer(true, { name: P.drawing.name, size: buf.byteLength, buf });
      if (!opened) return false;
    }
  }
  if (!S.D) { msg(`請先開啟圖檔「${P.file?.name || ''}」，再匯入量測資料。`, 'err'); return false; }
  applyPack(P, who);
  return true;
}
function applyPack(P, who) {
  const D = S.D, [ox, oy] = D.origin;
  const sameFile = S.file && P.file && S.file.name === P.file.name && S.file.size === P.file.size;
  // 同一個圖檔：座標本來就一樣，單位只是各人的顯示設定，不能換算；不同圖檔而單位不同才換算
  const k = !sameFile && UNIT_M[P.units] && UNIT_M[S.units] && P.units !== S.units ? UNIT_M[P.units] / UNIT_M[S.units] : 1;
  const relPt = (p) => [p[0] * k - ox, p[1] * k - oy, ...p.slice(2)];
  const finish = (mode) => {
    const mk = (P.markups || []).map(m => { const c = { ...m }; if (c.pts) c.pts = c.pts.map(relPt); if (c.segs) c.segs = c.segs.map(relPt); if (k !== 1) { if (c.h) c.h *= k; if (c.r) c.r *= k; if (c.val != null && c.type !== 'dim') c.val *= k; if (c.area != null) { c.area *= k * k; if (c.type === 'area' || c.type === 'id') c.label = areaShort(c.area); } if (c.per != null) c.per *= k; } return c; });
    if (mode === 'replace') S.markups = mk;
    else {
      // 合併：點位重新編號避免重複
      let n = S.markups.filter(m => m.type === 'pt').reduce((a, m) => Math.max(a, m.n || 0), 0);
      for (const m of mk) { if (m.type === 'pt') { m.n = ++n; m.label = ptLabel(m.n, m.pts[0]); } S.markups.push(m); }
    }
    if (P.crs && (mode === 'replace' || !S.crsSet)) { S.crs = P.crs; S.crsSet = P.crsSet ?? true; S.lon0 = P.lon0 === 119 ? 119 : 121; if (S.file) { A.store.set('crs:' + S.file.name + ':' + S.file.size, S.crs); A.store.set('lon0:' + S.file.name + ':' + S.file.size, S.lon0); } }
    if (P.calib && (mode === 'replace' || !S.calib)) { S.calib = P.calib; saveCalib(); updateCalibChip(); }
    if (P.survey && P.survey.pts?.length) {
      const rows = P.survey.pts.map(a => ({ id: a[0], E: a[1], N: a[2], z: a[3], code: a[4] }));
      const prev = mode === 'merge' && S.survey ? S.survey.pts.map(({ id, E, N, z, code }) => ({ id, E, N, z, code })) : [];
      if (mode === 'replace' || !S.survey || (S.survey.crs || 'SAME') === (P.survey.crs || 'SAME')) { S.survey = null; setSurvey(prev.concat(rows), P.survey.src, P.survey.crs || 'SAME'); S.survey.hidden = P.survey.hidden || []; }
      else msg('測量點座標系統和現有的不同，已略過資料包裡的測量點（可改用「取代」匯入）。', 'err');
      saveSurvey();
    }
    if (P.sta && P.sta.pts?.length > 1) {
      const pts = P.sta.pts.map(relPt).map(p => [p[0], p[1]]);
      const arcs = (P.sta.arcs || []).map(A => ({ ...A, c: relPt(A.c), r: A.r * k })), at = new Array(pts.length).fill(null);
      for (const A of arcs) for (let j = A.a + 1; j <= A.b; j++) at[j] = A;
      const cum = [0]; for (let i = 1; i < pts.length; i++) { const A = at[i]; cum.push(A ? cum[A.a] + A.r * A.sw * (i - A.a) / (A.b - A.a) : cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])); }
      D.sta = { e: -1, path: { pts, cum, arcs, at }, total: cum[cum.length - 1], s0: P.sta.s0 || 0, rev: !!P.sta.rev };
    }
    if (S.file) {
      const fk = S.file.name + ':' + S.file.size;
      if (P.views?.length) { const cur = mode === 'merge' ? A.store.get('views:' + fk, []) : []; A.store.set('views:' + fk, cur.concat(P.views.map(v => ({ ...v, cx: v.cx * k - ox, cy: v.cy * k - oy, s: v.s / k })))); }
      if (P.pub?.length) { const cur = mode === 'merge' ? A.store.get('pub:' + fk, []) : []; A.store.set('pub:' + fk, cur.concat(P.pub.map(p => ({ ...p, cx: p.cx * k - ox, cy: p.cy * k - oy })))); pubPages = []; }
    }
    refreshSurveyUnits();
    for (const m of S.markups) if (m.type === 'pt') m.label = ptLabel(m.n, m.pts[0]);
    saveMarkups(); updateCrsChip(); requestRender(); drawOverlay();
    // 檢查：資料是否落在這張圖上
    const e = D.ext, pad = Math.max(e[2] - e[0], e[3] - e[1]) * 0.2;
    const all = mk.flatMap(m => m.pts || []);
    const inside = all.filter(p => p[0] >= e[0] - pad && p[0] <= e[2] + pad && p[1] >= e[1] - pad && p[1] <= e[3] + pad).length;
    msg(`已匯入量測資料：標註 ${mk.length} 筆${P.survey?.pts?.length ? `、測量點 ${P.survey.pts.length} 點` : ''}${P.sta ? '、樁號中心線' : ''}（來源：${who}）。`, 'res');
    if (all.length && inside < all.length * 0.5) msg(`⚠ 只有 ${inside} / ${all.length} 個標註點落在這張圖的範圍內，資料可能是另一張圖的。`, 'err');
  };
  if (!S.markups.length && !S.survey) { finish('replace'); return; }
  const d = dialog('匯入量測資料', `<p style="margin:0 0 6px">來源：${esc(who)}${sameFile ? '' : '<br><span style="color:#ffb454">⚠ 資料包是另一個檔案（可能是改版前的圖），座標會照原位置套上。</span>'}</p><p style="margin:0">這張圖已經有 ${S.markups.length} 筆標註${S.survey ? `、${S.survey.pts.length} 個測量點` : ''}。</p>`,
    `<button class="btn" data-cancel>取消</button><button class="btn" data-a="replace">取代</button><button class="btn" data-a="merge">合併</button>`, { width: 420 });
  d.el.querySelector('[data-cancel]').onclick = d.close;
  for (const b of d.el.querySelectorAll('[data-a]')) b.onclick = () => { d.close(); finish(b.dataset.a); };
}

// ---- 量測紀錄表
function polyLenOf(pts) { let l = 0; for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return l; }
function logRows() {
  const k = LENK();
  const rows = [];
  S.markups.forEach((m, idx) => {
    let kind = null, len = null, area = null, note = m.note || '';
    if (m.type === 'chain') { kind = '量長度'; len = m.val ?? polyLenOf(m.pts); }
    else if (m.type === 'olen') { kind = '物件長度'; len = m.val; if (len == null) return; }
    else if (m.type === 'path') { kind = '沿線長度'; len = m.val ?? polyLenOf(m.pts); }
    else if (m.type === 'dist') { kind = '距離'; len = m.val ?? polyLenOf(m.pts); }
    else if (m.type === 'area') { kind = '面積'; area = m.area; len = m.per; note = note || '周長'; }
    else if (m.type === 'id' && m.area != null) { kind = '面積'; area = m.area; len = m.per || null; }
    else if (m.type === 'dim') {
      if (m.kind === 'ang') { kind = '角度'; note = (m.val ?? dimGeom(m).val).toFixed(4) + '°'; }
      else if (m.kind === 'rad' || m.kind === 'dia') { kind = m.kind === 'rad' ? '半徑' : '直徑'; len = m.val ?? dimGeom(m).val; }
      else { kind = m.kind === 'lin' ? '線性標註' : '對齊標註'; len = m.val ?? dimGeom(m).val; }
    }
    else if (m.type === 'circle') { kind = '圓'; const r = Math.hypot(m.pts[1][0] - m.pts[0][0], m.pts[1][1] - m.pts[0][1]); len = 2 * Math.PI * r; area = Math.PI * r * r; note = 'R ' + lenShort(r); }
    else if (m.type === 'sta') { kind = '樁號'; note = `${fmtSta(m.sta)}　${m.off ? (m.off > 0 ? '左 ' : '右 ') + fmtN(Math.abs(m.off), 2) + ' m' : '線上'}`; }
    else return;
    rows.push({ idx, kind, lenM: len != null ? len * k : null, areaM: area != null ? area * k * k : null, note });
  });
  return rows;
}
def('MLOG', ['量測表', '紀錄表', 'MEASURELOG', 'MTABLE'], async () => measureLogDialog());
function measureLogDialog() {
  const render = () => {
    const rows = logRows();
    if (!rows.length) return '<p style="margin:4px 0">還沒有量測紀錄。用「量長度」、「物件長度」、「沿線長度」、「面積」或「樁號」量測後會自動列在這裡。</p>';
    const tl = rows.filter(r => r.kind !== '面積' && r.lenM != null).reduce((a, r) => a + r.lenM, 0);
    const ta = rows.reduce((a, r) => a + (r.areaM || 0), 0);
    return `<div class="tablebox" style="max-height:52vh"><table class="ltab" id="logTab"><tr><th>#</th><th>類型</th><th>長度 (m)</th><th>面積 (m²)</th><th>坪</th><th>說明</th><th></th></tr>
      ${rows.map((r, i) => `<tr class="click" data-i="${r.idx}"><td>${i + 1}</td><td>${esc(r.kind)}</td><td class="num">${r.lenM != null ? fmtN(r.lenM, 3) : ''}</td><td class="num">${r.areaM != null ? fmtN(r.areaM, 3) : ''}</td><td class="num">${r.areaM != null ? fmtN(r.areaM / 3.305785, 3) : ''}</td><td>${esc(r.note)}</td><td class="c"><button class="ibtn" data-del="${r.idx}" title="刪除">×</button></td></tr>`).join('')}
      <tr><td></td><td><b>合計</b></td><td class="num"><b>${fmtN(tl, 3)}</b></td><td class="num"><b>${ta ? fmtN(ta, 3) : ''}</b></td><td class="num"><b>${ta ? fmtN(ta / 3.305785, 3) : ''}</b></td><td class="small muted">長度合計不含面積的周長</td><td></td></tr></table></div>`;
  };
  const d = dialog('量測紀錄表', `<div id="logBody">${render()}</div><div class="small muted" style="margin-top:6px">點一列可縮放到該量測。單位依圖面單位（${S.units}）換算成公尺。</div>`,
    `<span class="left"><button class="btn" data-a="copy">複製表格</button><button class="btn" data-a="csv">匯出 CSV</button></span><button class="btn" data-ok>關閉</button>`, { width: 720 });
  const body = d.el.querySelector('#logBody');
  body.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { S.markups.splice(+del.dataset.del, 1); saveMarkups(); drawOverlay(); body.innerHTML = render(); return; }
    const r = e.target.closest('[data-i]'); if (!r) return;
    const m = S.markups[+r.dataset.i]; if (!m) return;
    const xs = m.pts.map(p => p[0]), ys = m.pts.map(p => p[1]);
    const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const pad = Math.max(b[2] - b[0], b[3] - b[1], 10 / UNIT_M[S.units]) * 0.3;
    zoomTo([b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]);
    for (const x of body.querySelectorAll('tr.sel')) x.classList.remove('sel'); r.classList.add('sel');
  });
  const table = () => logRows().map((r, i) => [i + 1, r.kind, r.lenM != null ? r.lenM.toFixed(3) : '', r.areaM != null ? r.areaM.toFixed(3) : '', r.areaM != null ? (r.areaM / 3.305785).toFixed(3) : '', r.note]);
  const head = ['#', '類型', '長度(m)', '面積(m2)', '坪', '說明'];
  d.el.querySelector('.dlg-foot').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    const rows = table(); if (!rows.length) return;
    if (a === 'copy') copyText([head.join('\t'), ...rows.map(r => r.join('\t'))].join('\n'));
    else download(new Blob(['﻿' + [head.join(','), ...rows.map(r => r.map(v => /[,"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(','))].join('\r\n')], { type: 'text/csv' }), S.file.name.replace(/\.(dwg|dxf)$/i, '') + '_量測紀錄.csv');
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
}


// ================================================================ 匯入 RTK 測量點
function decodeText(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); }
  catch { try { return new TextDecoder('big5').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); } }
}
function splitRows(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^(#|\/\/)/.test(l));
  const sample = lines.slice(0, 20).join('\n');
  const cnt = (re) => (sample.match(re) || []).length;
  const delim = cnt(/\t/g) >= lines.slice(0, 20).length ? '\t' : cnt(/,/g) >= lines.slice(0, 20).length ? ',' : cnt(/;/g) >= lines.slice(0, 20).length ? ';' : 'ws';
  const rows = lines.map(l => (delim === 'ws' ? l.split(/\s+/) : l.split(delim)).map(v => v.trim().replace(/^"(.*)"$/, '$1')));
  return { rows, delim };
}
const isNum = (v) => v !== '' && v != null && isFinite(+v);
function guessMap(rows) {
  // 預設：點號, E, N, 高程, 代碼
  const map = { id: 0, E: 1, N: 2, z: 3, code: 4 };
  let header = false;
  const h = rows[0] || [];
  if (h.length >= 3 && !isNum(h[1]) && !isNum(h[2])) {
    header = true;
    const find = (re) => h.findIndex(c => re.test(String(c).trim()));
    const m = { id: find(/^(點號|點名|點位|pt|point|id|name|no\.?|編號)$/i), E: find(/^(e|x|東|東距|easting|y座標)$/i), N: find(/^(n|y|北|北距|northing|x座標)$/i), z: find(/^(z|h|高程|標高|elev|elevation|height)$/i), code: find(/^(code|代碼|編碼|描述|desc|說明|備註)$/i) };
    for (const k of Object.keys(m)) if (m[k] >= 0) map[k] = m[k];
  }
  const ncol = Math.max(...rows.slice(header ? 1 : 0, 30).map(r => r.length), 0);
  if (map.z >= ncol) map.z = -1;
  if (map.code >= ncol) map.code = -1;
  // 第 4 欄若不是數字，可能是代碼而非高程
  const body = rows.slice(header ? 1 : 0, 30);
  if (map.z >= 0 && body.length && body.filter(r => isNum(r[map.z])).length < body.length / 2) { if (map.code < 0) map.code = map.z; map.z = -1; }
  return { map, header };
}
function buildRows(rows, map, header, swap) {
  const out = [], bad = [];
  rows.slice(header ? 1 : 0).forEach((r, i) => {
    let E = +r[map.E], N = +r[map.N];
    if (swap) [E, N] = [N, E];
    if (!isNum(r[map.E]) || !isNum(r[map.N])) { bad.push(i + 1 + (header ? 1 : 0)); return; }
    out.push({ id: map.id >= 0 ? String(r[map.id] ?? '') : String(out.length + 1), E, N, z: map.z >= 0 && isNum(r[map.z]) ? +r[map.z] : null, code: map.code >= 0 ? String(r[map.code] ?? '').trim() : '' });
  });
  return { out, bad };
}
def('RTK', ['測量點', '匯入測量點', 'SURVEY', 'IMPORTPTS'], async () => rtkImportDialog());
def('RTKLIST', ['測量點表', 'SVLIST'], async () => surveyTableDialog());
function rtkImportDialog() {
  let parsed = null, map = null, header = false, swap = false, fileName = '';
  const cols = ['id', 'E', 'N', 'z', 'code'], names = { id: '點號', E: 'E（東距）', N: 'N（北距）', z: '高程', code: '代碼' };
  const d = dialog('匯入 RTK 測量點', `
    <p style="margin:0 0 8px">支援 CSV / TXT（逗號、Tab、空白分隔）。預設欄位順序：<b>點號, E, N, 高程, 代碼</b>，座標單位為公尺（TWD97）。</p>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn" id="rtkPick">選擇檔案…</button><span id="rtkName" class="muted">尚未選擇</span></div>
    <input type="file" id="rtkFile" accept=".csv,.txt,.dat,.pts,.xyz" hidden>
    <div id="rtkMap" style="margin-top:10px"></div>
    <div id="rtkPrev" style="margin-top:8px"></div>
    <label class="row" style="margin-top:8px">測量點座標系統 <select id="rtkCrs"><option value="TWD97">TWD97（RTK 一般輸出）</option><option value="TWD67">TWD67</option><option value="SAME">與圖面相同（不換算）</option></select> <span class="muted small">圖面：${CRS_NAME[S.crs]}</span></label>
    <div id="rtkInfo" class="small" style="margin-top:6px"></div>`,
    `<span class="left"><label class="row" style="margin:0"><input type="radio" name="rtkMode" value="replace" checked> 取代現有測量點</label><label class="row" style="margin:0"><input type="radio" name="rtkMode" value="append"> 加入</label></span><button class="btn" data-cancel>取消</button><button class="btn" data-go disabled>匯入</button>`, { width: 720 });
  const fi = d.el.querySelector('#rtkFile');
  const crsSel = d.el.querySelector('#rtkCrs');
  crsSel.value = S.crs === 'LOCAL' ? 'SAME' : 'TWD97';
  crsSel.addEventListener('change', () => render());
  if (S.ios) fi.removeAttribute('accept');
  d.el.querySelector('#rtkPick').onclick = () => fi.click();
  d.el.querySelector('[data-cancel]').onclick = d.close;
  const render = () => {
    if (!parsed) return;
    const ncol = Math.max(...parsed.rows.slice(0, 50).map(r => r.length));
    const opt = (k) => `<select data-k="${k}">${k === 'z' || k === 'code' || k === 'id' ? `<option value="-1"${map[k] < 0 ? ' selected' : ''}>（無）</option>` : ''}${Array.from({ length: ncol }, (_, i) => `<option value="${i}"${map[k] === i ? ' selected' : ''}>第 ${i + 1} 欄</option>`).join('')}</select>`;
    d.el.querySelector('#rtkMap').innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center">${cols.map(k => `<label class="row" style="margin:0">${names[k]} ${opt(k)}</label>`).join('')}
      <label class="row" style="margin:0"><input type="checkbox" id="rtkHead" ${header ? 'checked' : ''}> 第一列是標題</label>
      <label class="row" style="margin:0"><input type="checkbox" id="rtkSwap" ${swap ? 'checked' : ''}> E / N 對調</label></div>`;
    const { out, bad } = buildRows(parsed.rows, map, header, swap);
    const prev = out.slice(0, 8);
    d.el.querySelector('#rtkPrev').innerHTML = `<div class="tablebox" style="max-height:30vh"><table class="ltab"><tr><th>點號</th><th>E</th><th>N</th><th>高程</th><th>代碼</th></tr>${prev.map(p => `<tr><td>${esc(p.id)}</td><td class="num">${fmtE(p.E)}</td><td class="num">${fmtE(p.N)}</td><td class="num">${p.z != null ? p.z.toFixed(3) : ''}</td><td>${esc(p.code)}</td></tr>`).join('')}</table></div>`;
    // 檢查：TWD97 範圍、是否落在圖面內
    const tw = out.filter(p => isTWD97(p.E, p.N)).length, twSwap = out.filter(p => isTWD97(p.N, p.E)).length;
    const k = UNIT_M[S.units], e = S.D.ext, pad = Math.max(e[2] - e[0], e[3] - e[1]) * 0.25;
    const inside = out.filter(p => { const [E2, N2] = crsToDraw(p.E, p.N, crsSel.value); const x = E2 / k - S.D.origin[0], y = N2 / k - S.D.origin[1]; return x >= e[0] - pad && x <= e[2] + pad && y >= e[1] - pad && y <= e[3] + pad; }).length;
    const notes = [`共 <b>${out.length}</b> 點${bad.length ? `，略過 ${bad.length} 列無法讀取的資料（第 ${bad.slice(0, 5).join('、')}${bad.length > 5 ? '…' : ''} 列）` : ''}。`];
    if (out.length && twSwap > tw && twSwap > out.length / 2) notes.push('<span style="color:#ffb454">⚠ 看起來 E、N 欄位顛倒了，請勾選「E / N 對調」。</span>');
    if (out.length && crsSel.value !== 'SAME' && S.crs !== 'LOCAL') {
      const pts97 = out.map(p => crsSel.value === 'TWD67' ? to97(p.E, p.N) : [p.E, p.N]);
      const f = crsFit(pts97), cur = S.crs === 'TWD67' ? f.as67 : f.as97, alt = S.crs === 'TWD67' ? f.as97 : f.as67;
      if (alt > cur && alt >= out.length * 0.5) notes.push(`<span style="color:#ffb454">⚠ 照目前設定只有 ${cur} 點在圖上；如果把<b>圖面</b>當成 ${S.crs === 'TWD67' ? 'TWD97' : 'TWD67'}，會有 ${alt} 點在圖上。圖面座標系統可能設錯了，匯入後可用「座標系統」切換。</span>`);
    }
    if (out.length) notes.push(inside >= out.length * 0.5 ? `<span style="color:#69db7c">✓ ${inside} 點落在這張圖的範圍內。</span>` : `<span style="color:#ffb454">⚠ 只有 ${inside} 點落在圖面範圍內，請確認 E / N 欄位與圖面單位（目前 ${S.units}）。</span>`);
    d.el.querySelector('#rtkInfo').innerHTML = notes.join('<br>');
    d.el.querySelector('[data-go]').disabled = !out.length;
  };
  d.el.querySelector('#rtkMap').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.k) map[t.dataset.k] = +t.value;
    else if (t.id === 'rtkHead') header = t.checked;
    else if (t.id === 'rtkSwap') swap = t.checked;
    render();
  });
  fi.addEventListener('change', async () => {
    const f = fi.files[0]; fi.value = ''; if (!f) return;
    fileName = f.name;
    d.el.querySelector('#rtkName').textContent = `${f.name}（${(f.size / 1024).toFixed(1)} KB）`;
    parsed = splitRows(decodeText(await f.arrayBuffer()));
    ({ map, header } = guessMap(parsed.rows));
    swap = false;
    render();
    d.place();
  });
  d.el.querySelector('[data-go]').onclick = () => {
    const { out } = buildRows(parsed.rows, map, header, swap);
    const append = d.el.querySelector('[name=rtkMode]:checked').value === 'append';
    const prev = append && S.survey ? S.survey.pts.map(({ id, E, N, z, code }) => ({ id, E, N, z, code })) : [];
    const prevSrc = S.survey?.src;
    // 「加入」時，舊點與新點座標系統不同 → 舊點先換成新點的系統
    let base = prev;
    const from = (S.survey?.crs || 'SAME') === 'SAME' ? S.crs : S.survey?.crs, to = crsSel.value === 'SAME' ? S.crs : crsSel.value;
    if (append && prev.length && from !== to && from !== 'LOCAL' && to !== 'LOCAL') {
      const cv = from === 'TWD67' ? to97 : to67;
      base = prev.map(p => { const [E, N] = cv(p.E, p.N); return { ...p, E, N }; });
    }
    S.survey = null;
    setSurvey(base.concat(out), append && prev.length ? [...(prevSrc || []), fileName] : [fileName], crsSel.value);
    saveSurvey(); requestRender(); d.close();
    if (crsSel.value !== 'SAME' && crsSel.value !== S.crs && S.crs !== 'LOCAL') msg(`測量點為 ${crsSel.value}，已換算到圖面的 ${S.crs} 顯示（點表仍列原始座標；換算誤差約數公尺）。`);
    msg(`已匯入 ${out.length} 個測量點（${fileName}）${append ? `，目前共 ${S.survey.pts.length} 點` : ''}。點一下測量點可看點號、座標、高程；按「測量點表」可搜尋與匯出。`, 'res');
    const pts = S.survey.pts; const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const m = Math.max(b[2] - b[0], b[3] - b[1], 20 / UNIT_M[S.units]) * 0.08;
    zoomTo([b[0] - m, b[1] - m, b[2] + m, b[3] + m]);
  };
  fi.click();
}
function surveyTableDialog() {
  const sv = S.survey;
  if (!sv || !sv.pts.length) { msg('目前沒有測量點，請先「匯入測量點」。', 'err'); rtkImportDialog(); return; }
  let q = '';
  const labelOpts = [['both', '點號＋高程'], ['id', '只顯示點號'], ['z', '只顯示高程'], ['all', '點號＋代碼＋高程'], ['none', '不顯示文字']];
  const d = dialog(`測量點表 — ${sv.pts.length} 點`, `
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <input type="search" id="svQ" placeholder="搜尋點號或代碼" style="flex:1;min-width:140px">
      <label class="row" style="margin:0">圖上文字 <select id="svLab">${labelOpts.map(([v, t]) => `<option value="${v}"${(settings.svLabel || 'both') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
    </div>
    <div id="svCodes" style="display:flex;flex-wrap:wrap;gap:4px 12px;margin-bottom:8px"></div>
    <div class="tablebox" style="max-height:46vh"><table class="ltab" id="svTab"></table></div>
    <div class="small muted" style="margin-top:6px">來源：${esc(sv.src.join('、'))}　點一列可縮放到該點。</div>`,
    `<span class="left"><button class="btn" data-a="copy">複製表格</button><button class="btn" data-a="csv">匯出 CSV</button><button class="btn" data-a="dxf">匯出 DXF</button><button class="btn" data-a="clear">清除測量點</button></span><button class="btn" data-ok>關閉</button>`, { width: 760 });
  const T = theme();
  const codesEl = d.el.querySelector('#svCodes'), tab = d.el.querySelector('#svTab');
  const drawCodes = () => {
    if (sv.codes.length <= 1 && !sv.codes[0]) { codesEl.innerHTML = ''; return; }
    codesEl.innerHTML = '<span class="muted">代碼：</span>' + sv.codes.map(c => { const n = sv.pts.filter(p => (p.code || '') === c).length; return `<label class="row" style="margin:0"><input type="checkbox" data-code="${esc(c)}" ${sv.hidden.includes(c) ? '' : 'checked'}><i class="sw" style="background:${svColor(c, THEMES.dark)}"></i>${esc(c || '（無代碼）')} <span class="muted">${n}</span></label>`; }).join('');
  };
  const list = () => sv.pts.map((p, i) => i).filter(i => { const p = sv.pts[i]; return !q || String(p.id).toLowerCase().includes(q) || (p.code || '').toLowerCase().includes(q); });
  const draw = () => {
    const idx = list();
    tab.innerHTML = `<tr><th>點號</th><th>E (m)</th><th>N (m)</th><th>高程</th><th>代碼</th></tr>` + idx.slice(0, 1000).map(i => { const p = sv.pts[i]; return `<tr class="click${svVisible(p) ? '' : ' dim'}" data-i="${i}"><td><b>${esc(p.id)}</b></td><td class="num">${fmtE(p.E)}</td><td class="num">${fmtE(p.N)}</td><td class="num">${p.z != null && isFinite(p.z) ? p.z.toFixed(3) : ''}</td><td>${esc(p.code)}</td></tr>`; }).join('') + (idx.length > 1000 ? `<tr><td colspan="5" class="muted">…共 ${idx.length} 筆，只列出前 1000 筆，請用搜尋縮小範圍。</td></tr>` : '');
  };
  drawCodes(); draw(); void T;
  d.el.querySelector('#svQ').addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
  d.el.querySelector('#svLab').addEventListener('change', (e) => { settings.svLabel = e.target.value; saveSettings(); requestRender(); });
  codesEl.addEventListener('change', (e) => {
    const c = e.target.dataset.code; if (c === undefined) return;
    sv.hidden = e.target.checked ? sv.hidden.filter(x => x !== c) : [...sv.hidden, c];
    saveSurvey(); requestRender(); draw();
  });
  tab.addEventListener('click', (e) => {
    const r = e.target.closest('[data-i]'); if (!r) return;
    const p = sv.pts[+r.dataset.i]; const rr = 15 / UNIT_M[S.units];
    zoomTo([p.x - rr, p.y - rr, p.x + rr, p.y + rr]);
    S.svSel = +r.dataset.i; drawOverlay();
    for (const x of tab.querySelectorAll('tr.sel')) x.classList.remove('sel'); r.classList.add('sel');
  });
  const rows = () => list().map(i => { const p = sv.pts[i]; return [p.id, p.E.toFixed(3), p.N.toFixed(3), p.z != null && isFinite(p.z) ? p.z.toFixed(3) : '', p.code || '']; });
  const head = ['點號', 'E', 'N', '高程', '代碼'];
  const base = () => S.file.name.replace(/\.(dwg|dxf)$/i, '');
  d.el.querySelector('.dlg-foot').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'copy') copyText([head.join('\t'), ...rows().map(r => r.join('\t'))].join('\n'));
    else if (a === 'csv') download(new Blob(['\uFEFF' + [head.join(','), ...rows().map(r => r.map(v => /[,"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(','))].join('\r\n')], { type: 'text/csv' }), base() + '_測量點.csv');
    else if (a === 'dxf') { download(new Blob([surveyDXF()], { type: 'application/dxf' }), base() + '_測量點.dxf'); msg('已匯出測量點 DXF（點物件＋點號、高程文字，座標同原圖）。', 'res'); }
    else if (a === 'clear') { S.survey = null; S.svSel = S.svHover = -1; saveSurvey(); requestRender(); d.close(); msg('已清除測量點。'); }
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
}
function surveyDXF() {
  const out = []; const g = (c, v) => out.push(String(c), String(v));
  const uni = (s) => [...String(s)].map(ch => { const c = ch.codePointAt(0); return c < 128 ? ch : c <= 0xffff ? '\\U+' + c.toString(16).toUpperCase().padStart(4, '0') : '?'; }).join('');
  const k = UNIT_M[S.units];
  const N = (v) => (Math.round(v * 1e6) / 1e6).toString();
  const h = 0.25 / k; // 字高約 0.25 m
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1009'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES'); g(0, 'TABLE'); g(2, 'LAYER'); g(70, 3);
  for (const [n, c] of [['SURVEY_PT', 4], ['SURVEY_NO', 7], ['SURVEY_H', 3]]) { g(0, 'LAYER'); g(2, n); g(70, 0); g(62, c); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  for (const p of S.survey.pts) {
    const x = p.x + S.D.origin[0], y = p.y + S.D.origin[1], z = p.z != null && isFinite(p.z) ? p.z / k : 0;
    g(0, 'POINT'); g(8, 'SURVEY_PT'); g(10, N(x)); g(20, N(y)); g(30, N(z));
    g(0, 'TEXT'); g(8, 'SURVEY_NO'); g(10, N(x + h * 0.6)); g(20, N(y + h * 0.3)); g(30, 0); g(40, N(h)); g(1, uni(p.id + (p.code ? ' ' + p.code : '')));
    if (p.z != null && isFinite(p.z)) { g(0, 'TEXT'); g(8, 'SURVEY_H'); g(10, N(x + h * 0.6)); g(20, N(y - h * 1.2)); g(30, 0); g(40, N(h)); g(1, p.z.toFixed(3)); }
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}


// ================================================================ 旋轉畫面（UCS 物件 + PLAN）
function setViewRotation(rad) {
  pushView();
  // 讓文字不會上下顛倒：角度落在 (-90°, 90°]
  let r = Math.atan2(Math.sin(rad), Math.cos(rad));
  if (r > Math.PI / 2) r -= Math.PI; else if (r <= -Math.PI / 2) r += Math.PI;
  S.view.r = Math.abs(r) < 1e-9 ? 0 : r;
  requestRender(); updateViewDecor();
}
def('ROTV', ['旋轉畫面', 'UCS', 'DVIEW', 'ROTATEVIEW', 'UCSOB'], async (args) => {
  const a0 = (args[0] || '').toUpperCase();
  if (a0 === 'W' || a0 === 'WORLD') { setViewRotation(0); msg('畫面已回到正北向上。'); return; }
  const r = await ask('select', '點選要轉成水平的線（道路中心線、管線…），或 [角度(A)/世界(W)] <世界>:', { single: true, immediate: true, enterNull: true, keywords: ['A', 'W'] });
  S.sel.clear(); updateSelectionUI();
  if (r === null || (Array.isArray(r) && !r.length) || r.kw === 'W') { setViewRotation(0); msg('畫面已回到正北向上。'); return; }
  if (r.kw === 'A') {
    const t = await getString('輸入旋轉角度（度，逆時針為正；輸入的方向會轉成水平）:');
    const deg = parseFloat(t);
    if (!isFinite(deg)) { msg('角度格式錯誤。', 'err'); return; }
    setViewRotation(deg * Math.PI / 180); msg(`畫面已旋轉 ${deg}°。輸入 PLAN 可還原。`, 'res'); return;
  }
  const e = r[0], at = S.lastClick || [0, 0];
  const pi = pickPrimOfEnt(e, at[0], at[1]);
  let ang = null;
  if (pi >= 0) { const pr = projectPath(pathOfPrim(pi), at); ang = Math.atan2(pr.dir[1], pr.dir[0]); }
  else { const E = S.D.ents[e]; if (E.p?.rot != null) ang = E.p.rot * Math.PI / 180; }
  if (ang == null) { msg('無法判斷這個物件的方向，請點選線類物件。', 'err'); return; }
  setViewRotation(ang);
  msg(`畫面已依${typeName(S.D.ents[e].t)}方向旋轉（${(S.view.r * 180 / Math.PI).toFixed(2)}°）。輸入 PLAN 或按「重設旋轉」還原。`, 'res');
});
def('PLAN', ['重設旋轉', 'UCSW'], async () => { setViewRotation(0); msg('畫面已回到正北向上。'); });


// ================================================================ 快速量測（MEASUREGEOM 快速）
function qmSegments(o, dirs) {
  // 從游標往四個方向找最近的線段交點
  const D = S.D, P = D.pts;
  const vb = viewBox();
  const hits = dirs.map(() => ({ t: Infinity, p: null }));
  let near = null, nd = 8 / S.view.s;
  for (const tile of D.tiles) {
    if (tile.bb[2] < vb[0] || tile.bb[0] > vb[2] || tile.bb[3] < vb[1] || tile.bb[1] > vb[3]) continue;
    for (const i of tile.prims) {
      const k = D.pk[i]; if (k === 1 || k === 3 || layerHidden(D.pl[i])) continue;
      const b = 4 * i;
      // 外框不跨過十字線就跳過
      let cross = false;
      for (const d of dirs) {
        const nx = -d[1], ny = d[0];
        let mn = Infinity, mx = -Infinity;
        for (const [x, y] of [[D.pb[b], D.pb[b + 1]], [D.pb[b + 2], D.pb[b + 1]], [D.pb[b + 2], D.pb[b + 3]], [D.pb[b], D.pb[b + 3]]]) { const v = (x - o[0]) * nx + (y - o[1]) * ny; mn = Math.min(mn, v); mx = Math.max(mx, v); }
        if (mn <= 0 && mx >= 0) { cross = true; break; }
      }
      const s0 = D.ps[i], n = D.pn[i];
      const step = k === 2 ? 2 : 1;
      const segN = k === 2 ? n : (D.pf[i] & 1 ? n : n - 1);
      for (let j = 0; j < segN; j += step) {
        const a = 2 * (s0 + j), bb = 2 * (s0 + ((j + 1) % n));
        const ax = P[a], ay = P[a + 1], bx = P[bb], by = P[bb + 1];
        // 游標附近的線段（顯示該段長度）
        const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey;
        if (l2 > 0) { let t = ((o[0] - ax) * ex + (o[1] - ay) * ey) / l2; t = Math.max(0, Math.min(1, t)); const d = Math.hypot(o[0] - ax - t * ex, o[1] - ay - t * ey); if (d < nd) { nd = d; near = [[ax, ay], [bx, by], i]; } }
        if (!cross) continue;
        dirs.forEach((d, di) => {
          const den = d[0] * ey - d[1] * ex; if (Math.abs(den) < 1e-15) return;
          const t = ((ax - o[0]) * ey - (ay - o[1]) * ex) / den;
          const w = ((ax - o[0]) * d[1] - (ay - o[1]) * d[0]) / den;
          if (t > 1e-9 && w >= 0 && w <= 1 && t < hits[di].t) hits[di] = { t, p: [o[0] + d[0] * t, o[1] + d[1] * t] };
        });
      }
    }
  }
  return { hits, near };
}
function drawQuickMeasure(c, o) {
  const r = S.view.r || 0, u = [Math.cos(r), Math.sin(r)], w = [-Math.sin(r), Math.cos(r)];
  const dirs = [u, [-u[0], -u[1]], w, [-w[0], -w[1]]];
  const { hits, near } = qmSegments(o, dirs);
  const col = '#ff6b9d';
  c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 1.5; c.setLineDash([]);
  const spans = [];
  for (const [a, b] of [[0, 1], [2, 3]]) {
    const pa = hits[a].p, pb = hits[b].p;
    const P1 = pa || null, P2 = pb || null;
    if (!P1 && !P2) continue;
    const s1 = P1 ? toScreen(P1[0], P1[1]) : null, s2 = P2 ? toScreen(P2[0], P2[1]) : null, so = toScreen(o[0], o[1]);
    c.beginPath(); c.moveTo((s1 || so)[0], (s1 || so)[1]); c.lineTo((s2 || so)[0], (s2 || so)[1]); c.stroke();
    for (const q of [s1, s2]) if (q) { c.beginPath(); c.arc(q[0], q[1], 3, 0, Math.PI * 2); c.fill(); }
    if (P1 && P2) { const d = Math.hypot(P2[0] - P1[0], P2[1] - P1[1]); spans.push([P1, P2, d]); const m = [(s1[0] + s2[0]) / 2, (s1[1] + s2[1]) / 2]; qmLabel(c, m[0] + (a === 2 ? 8 : 0), m[1] - (a === 0 ? 12 : 0), lenShort(d)); }
    else { const P = P1 || P2, q = s1 || s2; const d = Math.hypot(P[0] - o[0], P[1] - o[1]); qmLabel(c, (q[0] + so[0]) / 2, (q[1] + so[1]) / 2 - 10, lenShort(d)); }
  }
  if (near) {
    const [a, b] = near, sa = toScreen(a[0], a[1]), sb = toScreen(b[0], b[1]);
    c.strokeStyle = '#4dabf7'; c.lineWidth = 3; c.beginPath(); c.moveTo(sa[0], sa[1]); c.lineTo(sb[0], sb[1]); c.stroke();
    qmLabel(c, (sa[0] + sb[0]) / 2, (sa[1] + sb[1]) / 2 + 16, '此段 ' + lenShort(Math.hypot(b[0] - a[0], b[1] - a[1])), '#1c5d99');
  }
  S.qmSpans = spans;
}
function qmLabel(c, x, y, t, bg = '#9c2a55') {
  c.font = '12px "Microsoft JhengHei",sans-serif';
  const w = c.measureText(t).width + 10;
  c.fillStyle = bg; c.fillRect(x - w / 2, y - 9, w, 18);
  c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(t, x, y); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}
def('QM', ['快速量測', 'MEASUREGEOM', 'QUICKMEASURE', 'MQ'], async () => {
  msg('快速量測：移動游標即顯示上下左右到線的距離與該段長度；點一下把目前距離留成標註。Esc 結束。');
  S.rubber = (c, o) => { if (o) drawQuickMeasure(c, o); };
  for (; ;) {
    const p = await getPoint('快速量測 <Esc 結束>:', { noSnap: true });
    if (p === null) break;
    const spans = S.qmSpans || [];
    spans.forEach(([a, b, d], k) => addMarkup({ type: 'dist', pts: [a, b], label: lenShort(d), val: d, note: '快速量測', lf: spans.length > 1 && k === 0 ? 0.28 : 0.5 }));
    if (spans.length) msg(spans.map(sp => `距離 = ${lenText(sp[2])}`).join('　'), 'res');
  }
});

// ================================================================ 尺寸標註 / 角度 / 半徑
const dimH = () => 14 / S.view.s;
function dimRubber(m) { return (c) => { c.strokeStyle = theme().mk; c.fillStyle = theme().mk; drawDimOverlay(c, m); }; }
function drawDimOverlay(c, m) {
  const g = dimGeom(m); if (!g) return;
  c.lineWidth = 1.3;
  for (const ln of g.lines) { c.beginPath(); ln.forEach((p, i) => { const q = toScreen(p[0], p[1]); i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); }); c.stroke(); }
  const tp = toScreen(g.tpos[0], g.tpos[1]); qmLabel(c, tp[0], tp[1], g.text, '#7a1f1f');
}
function viewAxisAngle(p1, p2, pos) {
  // DIMLINEAR：依游標位置決定水平或垂直（以目前畫面方向）
  const r = S.view.r || 0, c = Math.cos(r), n = Math.sin(r);
  const mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
  const du = Math.abs(c * (pos[0] - mx) + n * (pos[1] - my)), dw = Math.abs(c * (pos[1] - my) - n * (pos[0] - mx));
  const hu = Math.abs(c * (p2[0] - p1[0]) + n * (p2[1] - p1[1])) / 2, hw = Math.abs(c * (p2[1] - p1[1]) - n * (p2[0] - p1[0])) / 2;
  return (dw - hw) >= (du - hu) ? r : r + Math.PI / 2;
}
async function dimTwoPoints(kind) {
  const p1 = await getPoint(`${kind === 'lin' ? '線性' : '對齊'}標註 — 指定第一條延伸線原點:`); if (!p1) return;
  S.rubber = (c, p) => rubberLine(c, p1, p);
  const p2 = await getPoint('指定第二條延伸線原點:', { base: p1 }); if (!p2) return;
  const m = { type: 'dim', kind, pts: [p1, p2, p2], h: dimH(), ang: 0 };
  S.rubber = (c, p) => { m.pts[2] = p; if (kind === 'lin') m.ang = viewAxisAngle(p1, p2, p); dimRubber(m)(c); };
  const pos = await getPoint('指定標註線位置:', { noSnap: true }); if (!pos) return;
  m.pts[2] = pos; if (kind === 'lin') m.ang = viewAxisAngle(p1, p2, pos);
  const g = dimGeom(m); m.val = g.val;
  addMarkup(m);
  msg(`標註文字 = ${g.text}（${lenText(g.val)}）`, 'res');
}
def('DIMLINEAR', ['DLI', '線性標註', 'DIMLIN'], async () => dimTwoPoints('lin'));
def('DIMALIGNED', ['DAL', '對齊標註', 'DIMALI'], async () => dimTwoPoints('ali'));
function circleFrom3(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-18) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return [x, y, Math.hypot(a[0] - x, a[1] - y)];
}
async function pickArc() {
  const r = await ask('select', '選取弧或圓（也可以點聚合線的彎曲段）:', { single: true, immediate: true, enterNull: true });
  if (!r || !r.length) return null;
  const D = S.D, e = r[0], at = S.lastClick || [0, 0];
  const pi = pickPrimOfEnt(e, at[0], at[1]);
  S.sel.clear(); updateSelectionUI();
  if (pi < 0) { msg('這個物件不是弧或圓。', 'err'); return null; }
  if (!isNaN(D.pcx[pi])) { const s0 = D.ps[pi]; return [D.pcx[pi], D.pcy[pi], Math.hypot(D.pts[2 * s0] - D.pcx[pi], D.pts[2 * s0 + 1] - D.pcy[pi])]; }
  // 聚合線彎曲段：取點選處附近三點求圓
  const path = pathOfPrim(pi), pr = projectPath(path, at);
  const j = Math.max(1, Math.min(path.pts.length - 2, pr.j));
  const A = path.pts[Math.max(0, j - 3)], B = path.pts[j], C = path.pts[Math.min(path.pts.length - 1, j + 3)];
  const cc = circleFrom3(A, B, C);
  if (!cc || cc[2] > 1e6 * Math.max(1, path.cum[path.cum.length - 1])) { msg('點選的是直線段，沒有半徑。', 'err'); return null; }
  return cc;
}
async function dimRadius(kind) {
  const cc = await pickArc(); if (!cc) return;
  const m = { type: 'dim', kind, pts: [[cc[0], cc[1]], [cc[0] + cc[2] * 1.3, cc[1]]], r: cc[2], h: dimH() };
  S.rubber = (c, p) => { m.pts[1] = p; dimRubber(m)(c); };
  msg(`半徑 = ${lenText(cc[2])}　直徑 = ${lenText(cc[2] * 2)}　中心 ${fmt(wx(cc[0]))}, ${fmt(wy(cc[1]))}`, 'res');
  const pos = await getPoint('指定標註文字位置:', { noSnap: true }); if (!pos) return;
  m.pts[1] = pos; m.val = kind === 'dia' ? cc[2] * 2 : cc[2];
  addMarkup(m);
}
def('DIMRADIUS', ['DRA', '半徑', '半徑標註', 'RAD'], async () => dimRadius('rad'));
def('DIMDIAMETER', ['DDI', '直徑', '直徑標註'], async () => dimRadius('dia'));
function lineDirAt(e, at) {
  const pi = pickPrimOfEnt(e, at[0], at[1]); if (pi < 0) return null;
  const pr = projectPath(pathOfPrim(pi), at);
  return { q: pr.q, d: pr.dir };
}
def('DIMANGULAR', ['DAN', '角度', '角度標註', 'ANG', 'ANGLE'], async () => {
  let vx, p1, p2;
  const r1 = await ask('select', '角度 — 選取第一條線，或按 Enter 指定頂點:', { single: true, immediate: true, enterNull: true });
  if (r1 && r1.length) {
    const L1 = lineDirAt(r1[0], S.lastClick);
    const r2 = await ask('select', '選取第二條線:', { single: true, immediate: true, enterNull: true });
    S.sel.clear(); updateSelectionUI();
    if (!r2 || !r2.length || !L1) return;
    const L2 = lineDirAt(r2[0], S.lastClick); if (!L2) return;
    const den = L1.d[0] * L2.d[1] - L1.d[1] * L2.d[0];
    if (Math.abs(den) < 1e-12 * Math.hypot(...L1.d) * Math.hypot(...L2.d)) { msg('兩條線平行，沒有夾角。', 'err'); return; }
    const t = ((L2.q[0] - L1.q[0]) * L2.d[1] - (L2.q[1] - L1.q[1]) * L2.d[0]) / den;
    vx = [L1.q[0] + L1.d[0] * t, L1.q[1] + L1.d[1] * t]; p1 = L1.q; p2 = L2.q;
    if (Math.hypot(p1[0] - vx[0], p1[1] - vx[1]) < 1e-9) p1 = [vx[0] + L1.d[0], vx[1] + L1.d[1]];
    if (Math.hypot(p2[0] - vx[0], p2[1] - vx[1]) < 1e-9) p2 = [vx[0] + L2.d[0], vx[1] + L2.d[1]];
  } else {
    S.sel.clear(); updateSelectionUI();
    vx = await getPoint('指定角度頂點:'); if (!vx) return;
    S.rubber = (c, p) => rubberLine(c, vx, p);
    p1 = await getPoint('指定第一個角度端點:', { base: vx }); if (!p1) return;
    S.rubber = (c, p) => { rubberLine(c, vx, p1); rubberLine(c, vx, p); };
    p2 = await getPoint('指定第二個角度端點:', { base: vx }); if (!p2) return;
  }
  const R0 = Math.min(Math.hypot(p1[0] - vx[0], p1[1] - vx[1]), Math.hypot(p2[0] - vx[0], p2[1] - vx[1])) * 0.6 || 30 / S.view.s;
  const m = { type: 'dim', kind: 'ang', pts: [vx, p1, p2, [vx[0] + R0, vx[1]]], h: dimH() };
  S.rubber = (c, p) => { m.pts[3] = p; dimRubber(m)(c); };
  const pos = await getPoint('指定標註弧線位置（決定量內角或外角）:', { noSnap: true }); if (!pos) return;
  m.pts[3] = pos;
  const g = dimGeom(m); m.val = g.val;
  addMarkup(m);
  msg(`角度 = ${g.val.toFixed(4)}°`, 'res');
});

// ================================================================ 快速選取 / 選取類似 / 屬性擷取
def('QSELECT', ['快速選取', 'QS', 'FILTER'], async () => qselectDialog());
function qselectDialog() {
  const D = S.D;
  const types = new Map(), blocks = new Map();
  D.ents.forEach(E => { types.set(E.t, (types.get(E.t) || 0) + 1); if (E.t === 'INSERT' && E.p?.name) blocks.set(E.p.name, (blocks.get(E.p.name) || 0) + 1); });
  const layerOpts = D.layers.map((L, i) => [i, L.name]).sort((a, b) => a[1].localeCompare(b[1], 'zh-Hant'));
  const colors = [...new Set(D.ents.map(E => E.c))].sort();
  const d = dialog('快速選取', `
    <div class="grid2" style="grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px 14px">
      <label class="row">物件類型 <select id="qsT"><option value="">（全部）</option>${[...types.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `<option value="${esc(t)}">${esc(typeName(t))}（${n}）</option>`).join('')}</select></label>
      <label class="row">圖層 <select id="qsL"><option value="">（全部）</option>${layerOpts.map(([i, n]) => `<option value="${i}">${esc(n)}</option>`).join('')}</select></label>
      <label class="row">顏色 <select id="qsC"><option value="">（全部）</option>${colors.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></label>
      <label class="row">圖塊名稱 <select id="qsB"><option value="">（全部）</option>${[...blocks.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `<option value="${esc(n)}">${esc(n)}（${c}）</option>`).join('')}</select></label>
      <label class="row">文字包含 <input type="text" id="qsX" placeholder="文字、屬性內容" style="flex:1"></label>
      <label class="row">長度 <select id="qsLo"><option value="">不限</option><option value="gt">大於</option><option value="lt">小於</option></select><input type="number" id="qsLv" step="any" style="width:90px"> m</label>
    </div>
    <fieldset style="margin-top:10px"><legend>套用到</legend>
      <label class="row"><input type="radio" name="qsR" value="all" checked> 整張圖</label>
      <label class="row"><input type="radio" name="qsR" value="sel" ${S.sel.size ? '' : 'disabled'}> 目前選取的 ${S.sel.size} 個物件</label>
      <label class="row"><input type="checkbox" id="qsAdd"> 加入目前選取（不清除原本的選取）</label></fieldset>
    <div id="qsInfo" class="small" style="margin-top:6px"></div>`,
    `<span class="left"><button class="btn" data-a="tlen">長度統計</button><button class="btn" data-a="zoom">縮放到選取</button></span><button class="btn" data-cancel>關閉</button><button class="btn" data-go>選取</button>`, { width: 600 });
  const q = (id) => d.el.querySelector(id);
  const run = () => {
    const t = q('#qsT').value, l = q('#qsL').value, c = q('#qsC').value, b = q('#qsB').value, x = q('#qsX').value.trim().toLowerCase();
    const lo = q('#qsLo').value, lv = parseFloat(q('#qsLv').value);
    const scope = d.el.querySelector('[name=qsR]:checked').value === 'sel' ? new Set(S.sel) : null;
    const out = [];
    for (let e = 0; e < D.ents.length; e++) {
      if (scope && !scope.has(e)) continue;
      const E = D.ents[e];
      if (t && E.t !== t) continue;
      if (l !== '' && E.l !== +l) continue;
      if (c && E.c !== c) continue;
      if (b && E.p?.name !== b) continue;
      if (x) { const txt = [E.p?.text, E.p?.name, ...(E.p?.attrs || []).flat()].filter(Boolean).join(' ').toLowerCase(); if (!txt.includes(x)) continue; }
      if (lo && isFinite(lv)) { const len = (E.p?.len ?? null); if (len == null) continue; const m = len * LENK(); if (lo === 'gt' ? !(m > lv) : !(m < lv)) continue; }
      if (!entVisible(e)) continue;
      out.push(e);
    }
    return out;
  };
  const preview = () => { q('#qsInfo').textContent = `符合條件：${run().length} 個物件`; };
  d.el.addEventListener('change', preview); d.el.addEventListener('input', preview); preview(); d.place();
  q('[data-cancel]').onclick = d.close;
  q('[data-go]').onclick = () => {
    const out = run();
    if (!q('#qsAdd').checked) S.sel.clear();
    for (const e of out) S.sel.add(e);
    updateSelectionUI();
    msg(`快速選取：選取了 ${out.length} 個物件（目前共 ${S.sel.size} 個）。`, 'res');
    preview();
  };
  d.el.querySelector('.dlg-foot').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a || !S.sel.size) return;
    if (a === 'tlen') statsDialog([...S.sel]);
    else zoomToEnts([...S.sel]);
  });
}
function similarKey(E) { return E.t + '|' + E.l + '|' + (E.t === 'INSERT' ? E.p?.name : E.t === 'TEXT' || E.t === 'MTEXT' ? (E.p?.style || '') : ''); }
def('SELECTSIMILAR', ['選取類似', 'SS', 'SIMILAR'], async () => {
  let base = [...S.sel];
  if (!base.length) {
    const r = await ask('select', '選取類似 — 點選一個物件作為樣本:', { single: true, immediate: true, enterNull: true });
    if (!r || !r.length) return;
    base = r;
  }
  const D = S.D, keys = new Set(base.map(e => similarKey(D.ents[e])));
  S.sel.clear();
  for (let e = 0; e < D.ents.length; e++) if (keys.has(similarKey(D.ents[e])) && entVisible(e)) S.sel.add(e);
  updateSelectionUI();
  const E = D.ents[base[0]];
  msg(`已選取 ${S.sel.size} 個類似物件（相同類型、圖層${E.t === 'INSERT' ? '、圖塊名稱' : ''}）。可接著用「長度統計」或「特性」。`, 'res');
});
def('DATAEXTRACTION', ['屬性擷取', 'DX', 'ATTEXT', 'EATTEXT', '資料擷取'], async () => dataExtractionDialog());
function dataExtractionDialog() {
  const D = S.D;
  const all = []; D.ents.forEach((E, i) => { if (E.t === 'INSERT' && E.p?.name) all.push(i); });
  if (!all.length) { msg('這張圖沒有插入任何圖塊。', 'err'); return; }
  const names = new Map(); for (const i of all) { const n = D.ents[i].p.name; const r = names.get(n) || { n: 0, attr: 0 }; r.n++; if (D.ents[i].p.attrs?.length) r.attr++; names.set(n, r); }
  const sorted = [...names.entries()].sort((a, b) => (b[1].attr - a[1].attr) || (b[1].n - a[1].n));
  const pre = new Set(sorted.filter(([, r]) => r.attr).map(([n]) => n));
  if (!pre.size) pre.add(sorted[0][0]);
  const d = dialog('圖塊屬性擷取', `
    <div style="display:flex;flex-wrap:wrap;gap:4px 14px;max-height:120px;overflow:auto;margin-bottom:8px" id="dxNames">${sorted.map(([n, r]) => `<label class="row" style="margin:0"><input type="checkbox" value="${esc(n)}" ${pre.has(n) ? 'checked' : ''}> ${esc(n)} <span class="muted">${r.n}${r.attr ? '・有屬性' : ''}</span></label>`).join('')}</div>
    <label class="row"><input type="checkbox" id="dxSel" ${S.sel.size ? '' : 'disabled'}> 只擷取目前選取的物件</label>
    <div class="tablebox" style="max-height:46vh"><table class="ltab" id="dxTab"></table></div>
    <div class="small muted" id="dxInfo" style="margin-top:6px"></div>`,
    `<span class="left"><button class="btn" data-a="copy">複製表格</button><button class="btn" data-a="csv">匯出 CSV</button><button class="btn" data-a="sel">選取這些圖塊</button></span><button class="btn" data-ok>關閉</button>`, { width: 860 });
  let rows = [], tags = [];
  const build = () => {
    const chosen = new Set([...d.el.querySelectorAll('#dxNames input:checked')].map(x => x.value));
    const onlySel = d.el.querySelector('#dxSel').checked;
    const list = all.filter(i => chosen.has(D.ents[i].p.name) && (!onlySel || S.sel.has(i)));
    tags = []; for (const i of list) for (const [t] of D.ents[i].p.attrs || []) if (!tags.includes(t)) tags.push(t);
    rows = list.map(i => { const p = D.ents[i].p; const a = Object.fromEntries(p.attrs || []); return { i, name: p.name, E: toM(p.pos[0]), N: toM(p.pos[1]), rot: p.rot || 0, sx: p.sx ?? 1, layer: D.layers[D.ents[i].l]?.name || '', attrs: tags.map(t => a[t] ?? '') }; });
    rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant') || String(a.attrs[0] || '').localeCompare(String(b.attrs[0] || ''), 'zh-Hant', { numeric: true }));
    const tab = d.el.querySelector('#dxTab');
    tab.innerHTML = `<tr><th>圖塊名稱</th>${tags.map(t => `<th>${esc(t)}</th>`).join('')}<th>E (m)</th><th>N (m)</th><th>旋轉</th><th>比例</th><th>圖層</th></tr>` +
      rows.slice(0, 2000).map(r => `<tr class="click" data-i="${r.i}"><td>${esc(r.name)}</td>${r.attrs.map(v => `<td>${esc(v)}</td>`).join('')}<td class="num">${fmtE(r.E)}</td><td class="num">${fmtE(r.N)}</td><td class="num">${fmt(r.rot, 1)}°</td><td class="num">${fmt(r.sx, 3)}</td><td>${esc(r.layer)}</td></tr>`).join('');
    d.el.querySelector('#dxInfo').textContent = `${rows.length} 筆${rows.length > 2000 ? '（只顯示前 2000 筆，匯出包含全部）' : ''}；屬性欄位 ${tags.length} 個。點一列可縮放到該圖塊。`;
  };
  build(); d.place();
  d.el.querySelector('#dxNames').addEventListener('change', build);
  d.el.querySelector('#dxSel').addEventListener('change', build);
  d.el.querySelector('#dxTab').addEventListener('click', (e) => {
    const r = e.target.closest('[data-i]'); if (!r) return;
    const i = +r.dataset.i; S.sel.clear(); S.sel.add(i); updateSelectionUI(); zoomToEnts([i]);
    for (const x of d.el.querySelectorAll('#dxTab tr.sel')) x.classList.remove('sel'); r.classList.add('sel');
  });
  const head = () => ['圖塊名稱', ...tags, 'E(m)', 'N(m)', '旋轉', '比例', '圖層'];
  const vals = (r) => [r.name, ...r.attrs, r.E.toFixed(3), r.N.toFixed(3), (r.rot || 0).toFixed(2), (+r.sx).toFixed(3), r.layer];
  d.el.querySelector('.dlg-foot').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a || !rows.length) return;
    if (a === 'copy') copyText([head().join('\t'), ...rows.map(r => vals(r).join('\t'))].join('\n'));
    else if (a === 'csv') download(new Blob(['\uFEFF' + [head(), ...rows.map(vals)].map(r => r.map(v => /[,"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\r\n')], { type: 'text/csv' }), S.file.name.replace(/\.(dwg|dxf)$/i, '') + '_圖塊屬性.csv');
    else { S.sel.clear(); for (const r of rows) S.sel.add(r.i); updateSelectionUI(); msg(`已選取 ${rows.length} 個圖塊。`); }
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
}

// ================================================================ 具名視圖 / 逐一檢視圖層
const viewsKey = () => 'views:' + S.file.name + ':' + S.file.size;
def('VIEW', ['V', '具名視圖', '視圖', 'VIEWS'], async () => namedViewsDialog());
function namedViewsDialog() {
  let views = A.store.get(viewsKey(), []);
  const d = dialog('具名視圖', `
    <div style="display:flex;gap:6px;margin-bottom:8px"><input type="text" id="vwName" placeholder="視圖名稱，例如 1 號人孔、路口 A" style="flex:1"><button class="btn" id="vwAdd">儲存目前畫面</button></div>
    <div class="tablebox" style="max-height:46vh"><table class="ltab" id="vwTab"></table></div>
    <div class="small muted" style="margin-top:6px">點一列即切換到該畫面（含旋轉、配置）。視圖跟著圖檔記在這台裝置。</div>`,
    `<button class="btn" data-ok>關閉</button>`, { width: 520 });
  const save = () => A.store.set(viewsKey(), views);
  const draw = () => {
    d.el.querySelector('#vwTab').innerHTML = views.length ? `<tr><th>名稱</th><th>畫面寬度</th><th>旋轉</th><th>空間</th><th></th></tr>` + views.map((v, i) => `<tr class="click" data-i="${i}"><td><b>${esc(v.name)}</b></td><td class="num">${v.layout != null ? '' : lenShort(S.W / v.s)}</td><td class="num">${v.r ? (v.r * 180 / Math.PI).toFixed(1) + '°' : ''}</td><td>${v.layout != null ? esc(S.D.layoutSets[v.layout]?.name || '配置') : '模型'}</td><td class="c"><button class="ibtn" data-del="${i}">×</button></td></tr>`).join('') : '<tr><td class="muted">還沒有視圖。輸入名稱後按「儲存目前畫面」。</td></tr>';
  };
  draw(); d.place();
  const add = () => {
    const name = d.el.querySelector('#vwName').value.trim() || `視圖 ${views.length + 1}`;
    views = views.filter(v => v.name !== name);
    views.push({ name, cx: S.view.cx, cy: S.view.cy, s: S.view.s, r: S.view.r || 0, layout: S.layout });
    save(); draw(); d.el.querySelector('#vwName').value = ''; msg(`已儲存視圖「${name}」。`);
  };
  d.el.querySelector('#vwAdd').onclick = add;
  d.el.querySelector('#vwName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  d.el.querySelector('#vwTab').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]'); if (del) { views.splice(+del.dataset.del, 1); save(); draw(); return; }
    const r = e.target.closest('[data-i]'); if (!r) return;
    const v = views[+r.dataset.i];
    if ((v.layout ?? null) !== S.layout) setLayout(v.layout ?? null);
    pushView(); Object.assign(S.view, { cx: v.cx, cy: v.cy, s: v.s, r: v.r || 0 }); requestRender();
    msg(`切換到視圖「${v.name}」。`);
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
}
def('LAYWALK', ['逐一檢視圖層', 'LW'], async () => layWalkDialog());
function layWalkDialog() {
  const D = S.D;
  const saved = D.layers.map(L => [L.off, L.frozen]);
  const order = D.layers.map((L, i) => i).filter(i => D.layers[i].count > 0).sort((a, b) => D.layers[a].name.localeCompare(D.layers[b].name, 'zh-Hant'));
  let sel = new Set(), cur = -1, keep = false;
  const d = dialog('逐一檢視圖層', `
    <input type="search" id="lwQ" placeholder="搜尋圖層" style="width:100%;margin-bottom:6px">
    <div class="tablebox" style="max-height:42vh"><table class="ltab" id="lwTab"></table></div>
    <label class="row" style="margin-top:8px"><input type="checkbox" id="lwKeep"> 關閉時保留目前的顯示狀態</label>
    <div class="small muted">點圖層只顯示該圖層；Ctrl / Shift 可多選；↑ ↓ 鍵逐一切換。</div>`,
    `<button class="btn" data-ok>關閉</button>`, { width: 420, onClose: () => { document.removeEventListener('keydown', onKey, true); if (!keep) { D.layers.forEach((L, i) => { L.off = saved[i][0]; L.frozen = saved[i][1]; }); refreshLayerUI(); requestRender(); } } });
  let q = '';
  const visible = () => order.filter(i => !q || D.layers[i].name.toLowerCase().includes(q));
  const draw = () => { d.el.querySelector('#lwTab').innerHTML = visible().map(i => `<tr class="click${sel.has(i) ? ' sel' : ''}" data-i="${i}"><td><i class="sw" style="background:${D.layers[i].rgb === -7 ? '#fff' : '#' + (D.layers[i].rgb >>> 0 & 0xffffff).toString(16).padStart(6, '0')};vertical-align:-1px"></i> ${esc(D.layers[i].name)}</td><td class="num muted">${D.layers[i].count}</td></tr>`).join(''); };
  const apply = () => { D.layers.forEach((L, i) => { L.off = sel.size ? !sel.has(i) : saved[i][0]; L.frozen = sel.size ? false : saved[i][1]; }); refreshLayerUI(); requestRender(); };
  draw(); d.place();
  d.el.querySelector('#lwQ').addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
  d.el.querySelector('#lwKeep').addEventListener('change', (e) => { keep = e.target.checked; });
  d.el.querySelector('#lwTab').addEventListener('click', (e) => {
    const r = e.target.closest('[data-i]'); if (!r) return; const i = +r.dataset.i;
    if (e.ctrlKey || e.metaKey) { sel.has(i) ? sel.delete(i) : sel.add(i); }
    else if (e.shiftKey && cur >= 0) { const v = visible(); const a = v.indexOf(cur), b = v.indexOf(i); for (let k = Math.min(a, b); k <= Math.max(a, b); k++) sel.add(v[k]); }
    else sel = new Set([i]);
    cur = i; draw(); apply();
  });
  const onKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (e.target.tagName === 'INPUT' && e.target.id !== 'lwQ') return;
    e.preventDefault(); e.stopPropagation();
    const v = visible(); if (!v.length) return;
    let k = v.indexOf(cur); k = k < 0 ? 0 : Math.max(0, Math.min(v.length - 1, k + (e.key === 'ArrowDown' ? 1 : -1)));
    cur = v[k]; sel = new Set([cur]); draw(); apply();
    d.el.querySelector(`#lwTab tr[data-i="${cur}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  document.addEventListener('keydown', onKey, true);
  d.el.querySelector('[data-ok]').onclick = d.close;
}

// ================================================================ 簡易繪圖（畫在標註層，不改原圖）
def('RECTANG', ['REC', '矩形', 'RECTANGLE'], async () => {
  const p1 = await getPoint('矩形 — 指定第一個角點:'); if (!p1) return;
  const r = S.view.r || 0, c = Math.cos(r), n = Math.sin(r);
  const rect = (p) => { const dx = p[0] - p1[0], dy = p[1] - p1[1]; const u = c * dx + n * dy, w = c * dy - n * dx; return [p1, [p1[0] + c * u, p1[1] + n * u], [p1[0] + c * u - n * w, p1[1] + n * u + c * w], [p1[0] - n * w, p1[1] + c * w]]; };
  S.rubber = (cx, p) => rubberPoly(cx, rect(p), true, null, theme().mk);
  const p2 = await getPoint('指定對角點:'); if (!p2) return;
  addMarkup({ type: 'line', pts: rect(p2), closed: true });
});
def('CIRCLE', ['C', '圓'], async () => {
  const c0 = await getPoint('圓 — 指定圓心:'); if (!c0) return;
  S.rubber = (c, p) => { const a = toScreen(c0[0], c0[1]), b = toScreen(p[0], p[1]); c.strokeStyle = theme().mk; c.lineWidth = 2; c.beginPath(); c.arc(a[0], a[1], Math.hypot(b[0] - a[0], b[1] - a[1]), 0, Math.PI * 2); c.stroke(); rubberLine(c, c0, p, 'R ' + lenShort(Math.hypot(p[0] - c0[0], p[1] - c0[1]))); };
  const p = await getPoint('指定半徑（點選或輸入數字）:', { base: c0 }); if (!p) return;
  addMarkup({ type: 'circle', pts: [c0, p] });
  msg(`圓：半徑 = ${lenText(Math.hypot(p[0] - c0[0], p[1] - c0[1]))}`, 'res');
});
def('LEADER', ['LE', '引線', 'QLEADER', 'MLEADER', 'ARROW'], async () => {
  const pts = [];
  const p0 = await getPoint('引線 — 指定箭頭位置:'); if (!p0) return;
  pts.push(p0);
  for (; ;) {
    const last = pts[pts.length - 1];
    S.rubber = (c, p) => { rubberPoly(c, [...pts, applyOrtho(p, last)], false, null, theme().mk); };
    const p = await getPoint(pts.length < 2 ? '指定下一點:' : '指定下一點 <輸入文字>:', { base: last });
    if (p === null) break;
    pts.push(p);
    if (pts.length >= 3) break;
  }
  if (pts.length < 2) return;
  const t = await textInputDialog('引線文字', '輸入說明文字（可多行）：');
  addMarkup({ type: 'leader', pts, text: (t || '').trim(), h: 14 / S.view.s });
});

// ---- 標註編輯：移動 / 複製 / 刪除
function markupHit(sx, sy) {
  const tol = S.touch ? 16 : 9;
  let best = -1, bd = tol;
  const segD = (p, a, b) => { const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey; let t = l2 ? ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2 : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ey); };
  S.markups.forEach((m, i) => {
    const sp = m.pts.map(p => toScreen(p[0], p[1]));
    let d = Infinity;
    if (m.type === 'circle') d = Math.abs(Math.hypot(sx - sp[0][0], sy - sp[0][1]) - Math.hypot(sp[1][0] - sp[0][0], sp[1][1] - sp[0][1]));
    else if (m.type === 'dim') { const g = dimGeom(m); for (const ln of g.lines) { const q = ln.map(p => toScreen(p[0], p[1])); for (let k = 1; k < q.length; k++) d = Math.min(d, segD([sx, sy], q[k - 1], q[k])); } const t = toScreen(g.tpos[0], g.tpos[1]); d = Math.min(d, Math.hypot(sx - t[0], sy - t[1]) - 10); }
    else if (sp.length > 1 && !['sta'].includes(m.type)) { for (let k = 1; k < sp.length; k++) d = Math.min(d, segD([sx, sy], sp[k - 1], sp[k])); if (m.closed || m.type === 'area' || m.type === 'cloud') d = Math.min(d, segD([sx, sy], sp[sp.length - 1], sp[0])); }
    else d = Math.hypot(sx - sp[0][0], sy - sp[0][1]);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}
async function pickMarkup(prompt) {
  S.mkPick = true;
  try {
    for (; ;) {
      const p = await getPoint(prompt, { noSnap: true });
      if (p === null) return -1;
      const sp = toScreen(p[0], p[1]);
      const i = markupHit(sp[0], sp[1]);
      if (i >= 0) return i;
      msg('沒有點到標註（紅線、量測、點位、尺寸…）。', 'err');
    }
  } finally { S.mkPick = false; }
}
function moveMarkup(m, dx, dy) {
  m.pts = m.pts.map(p => [p[0] + dx, p[1] + dy]);
  if (m.segs) m.segs = m.segs.map(s2 => [s2[0] + dx, s2[1] + dy, s2[2]]);
  if (m.type === 'pt') m.label = ptLabel(m.n, m.pts[0]);
}
def('MKERASE', ['E', 'ERASE', '刪除標註', 'DEL'], async () => {
  if (!S.markups.length) { msg('目前沒有標註可刪除。'); return; }
  let n = 0;
  for (; ;) {
    const i = await pickMarkup('刪除 — 點選要刪除的標註 <完成>:');
    if (i < 0) break;
    S.markups.splice(i, 1); saveMarkups(); drawOverlay(); n++;
  }
  if (n) msg(`已刪除 ${n} 個標註。`);
});
async function moveCopy(copy) {
  if (!S.markups.length) { msg('目前沒有標註。'); return; }
  const i = await pickMarkup(`${copy ? '複製' : '移動'} — 點選標註:`); if (i < 0) return;
  const m = S.markups[i];
  const base = await getPoint('指定基準點:'); if (!base) return;
  for (; ;) {
    const ghost = JSON.parse(JSON.stringify(m));
    S.rubber = (c, p) => { p = applyOrtho(p, base); const g = JSON.parse(JSON.stringify(m)); moveMarkup(g, p[0] - base[0], p[1] - base[1]); const save = S.markups; S.markups = [g]; drawMarkups(c, S.view, S.W, S.H, theme()); S.markups = save; rubberLine(c, base, p); };
    const p = await getPoint(copy ? '指定第二點 <完成>:' : '指定第二點:', { base });
    if (!p) break;
    const q = applyOrtho(p, base);
    if (copy) { moveMarkup(ghost, q[0] - base[0], q[1] - base[1]); if (ghost.type === 'pt') { ghost.n = nextPtNo(); ghost.label = ptLabel(ghost.n, ghost.pts[0]); } S.markups.push(ghost); }
    else moveMarkup(m, q[0] - base[0], q[1] - base[1]);
    saveMarkups(); drawOverlay();
    if (!copy) break;
  }
}
def('MKMOVE', ['M', 'MOVE', '移動標註'], async () => moveCopy(false));
def('MKCOPY', ['CO', 'CP', 'COPY', '複製標註'], async () => moveCopy(true));

// ================================================================ 比例校正
def('SCALECAL', ['比例校正', 'CAL', 'CALIBRATE'], async (args) => {
  if ((args[0] || '').toUpperCase() === 'R') { S.calib = null; saveCalib(); updateCalibChip(); msg('已取消比例校正。'); return; }
  msg(S.calib ? `目前校正係數 ×${S.calib.toFixed(6)}。重新校正，或再執行比例校正輸入 R 取消。` : '比例校正：在圖上量一段已知實際長度的距離（例如標註寫 10 m 的線段），工具會依此換算所有長度與面積。');
  const p1 = await getPoint(S.calib ? '指定已知長度的第一點，或 [取消校正(R)]:' : '指定已知長度的第一點:', { keywords: ['R'] }); if (!p1) return;
  if (p1.kw === 'R') { S.calib = null; saveCalib(); updateCalibChip(); renderPalette(); msg('已取消比例校正。', 'res'); return; }
  S.rubber = (c, p) => rubberLine(c, p1, p);
  const p2 = await getPoint('指定第二點:', { base: p1 }); if (!p2) return;
  const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  if (d < 1e-12) { msg('兩點重合。', 'err'); return; }
  const cur = d * UNIT_M[S.units];
  const t = await getString(`量到 ${fmtN(cur, 4)} m（未校正）。輸入實際長度（公尺）:`);
  const real = Number(t.trim());
  if (!Number.isFinite(real) || !(real > 0)) { msg('長度格式錯誤。', 'err'); return; }
  const factor = real / cur;
  if (!Number.isFinite(factor) || !(factor > 0)) { msg('比例校正係數無效。', 'err'); return; }
  S.calib = factor;
  if (Math.abs(S.calib - 1) < 1e-9) S.calib = null;
  saveCalib(); updateCalibChip(); renderPalette();
  msg(S.calib ? `比例已校正：係數 ×${S.calib.toFixed(6)}（所有長度、面積、樁號都會依此換算；座標不變）。再執行比例校正輸入 R 可取消。` : '實際長度與圖面相同，不需要校正。', 'res');
});
function updateCalibChip() {
  const el = A.$('#calibChip'); if (!el) return;
  el.hidden = !S.calib;
  if (S.calib) el.textContent = `比例校正 ×${S.calib.toFixed(4)}`;
}

// ---- 動作列（完成 / 復原 / 取消），觸控時沒有 Enter 鍵
function updateActBar() {
  const bar = A.$('#actbar'); if (!bar) return;
  if (!pending || pending.kind === 'string') { bar.hidden = true; return; }
  const kws = pending.opts.keywords || [];
  const undoBtn = bar.querySelector('[data-act="undo"]');
  undoBtn.hidden = !kws.includes('U');
  if (undoBtn.lastChild) undoBtn.lastChild.textContent = pending.kind === 'select' ? '復原上一步' : '復原上一點';
  bar.hidden = false;
}

// ================================================================ 預覽繪製
function rubberLine(c, a, b, text) {
  const T = theme();
  const A1 = toScreen(a[0], a[1]), B1 = toScreen(b[0], b[1]);
  c.strokeStyle = T.cross; c.lineWidth = 1; c.setLineDash([6, 4]);
  c.beginPath(); c.moveTo(A1[0], A1[1]); c.lineTo(B1[0], B1[1]); c.stroke(); c.setLineDash([]);
  if (text) {
    c.font = '12px "Microsoft JhengHei",sans-serif';
    const w = c.measureText(text).width + 10;
    const mx = (A1[0] + B1[0]) / 2, my = (A1[1] + B1[1]) / 2 - 18;
    c.fillStyle = '#ffffe1'; c.fillRect(mx - w / 2, my - 9, w, 18); c.strokeStyle = '#000'; c.strokeRect(mx - w / 2 + .5, my - 8.5, w, 18);
    c.fillStyle = '#000'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, mx, my); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  }
}
function rubberPoly(c, pts, closed, area, col) {
  const T = theme();
  const sp = pts.map(p => toScreen(p[0], p[1]));
  c.strokeStyle = col || T.cross; c.lineWidth = col ? 2 : 1;
  c.beginPath(); sp.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); if (closed) c.closePath();
  if (closed) { c.fillStyle = 'rgba(90,160,255,.22)'; c.fill(); }
  c.stroke();
  if (area != null && pts.length >= 3) {
    let cx = 0, cy = 0; for (const p of sp) { cx += p[0]; cy += p[1]; } cx /= sp.length; cy /= sp.length;
    const t = areaShort(area);
    c.font = '12px "Microsoft JhengHei",sans-serif'; const w = c.measureText(t).width + 10;
    c.fillStyle = '#ffffe1'; c.fillRect(cx - w / 2, cy - 9, w, 18); c.strokeStyle = '#000'; c.strokeRect(cx - w / 2 + .5, cy - 8.5, w, 18);
    c.fillStyle = '#000'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(t, cx, cy); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  }
}

// ================================================================ 滑鼠 / 觸控
function bindPointer() {
  const el = A.ov;
  const ptrs = new Map();
  let down = null;       // {sx, sy, btn, moved, t}
  let pinch = null;
  let lastMidClick = 0;
  const local = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const [sx, sy] = local(e);
    const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
    if (isTouch !== S.touch) { S.touch = isTouch; A.viewEl.classList.toggle('touch', isTouch); }
    ptrs.set(e.pointerId, { sx, sy });
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.sx - b.sx, a.sy - b.sy), mx: (a.sx + b.sx) / 2, my: (a.sy + b.sy) / 2, view: { ...S.view } };
      down = null; S.winSel = null;
      pushView();
      return;
    }
    if (e.button === 2) { down = null; onEnterLike(); return; }
    if (e.button === 1) {
      e.preventDefault();
      const now = performance.now();
      if (now - lastMidClick < 350) { zoomExtents(); lastMidClick = 0; down = null; return; }
      lastMidClick = now;
    }
    down = { sx, sy, btn: e.button, moved: false, touch: isTouch, view: { ...S.view }, w0: toWorld(sx, sy) };
    clearTimeout(longTimer);
    if (isTouch && pending && pending.kind === 'point' && S.D) {
      // 指點位置時按住不放 → 放大鏡，拖曳對準後放開才落點
      const d0 = down;
      longTimer = setTimeout(() => {
        if (down !== d0 || d0.moved || ptrs.size !== 1) return;
        d0.aim = true;
        aimAt(d0.sx, d0.sy);
        if (navigator.vibrate) navigator.vibrate(10);
      }, 260);
    }
    if (isTouch && !pending && S.D) {
      const d0 = down;
      longTimer = setTimeout(() => {
        if (down !== d0 || d0.moved || ptrs.size !== 1) return;
        const ent = pickEnt(sx, sy);
        if (ent < 0) return;
        d0.long = true;
        S.sel.clear(); S.sel.add(ent); updateSelectionUI(); showPalette(true);
        if (navigator.vibrate) navigator.vibrate(15);
      }, 550);
    }
    if (e.button === 1 || S.panMode) A.viewEl.classList.add('panning');
  });
  el.addEventListener('pointermove', (e) => {
    const [sx, sy] = local(e);
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { sx, sy });
    if (ptrs.size >= 2) clearTimeout(longTimer);
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.sx - b.sx, a.sy - b.sy), mx = (a.sx + b.sx) / 2, my = (a.sy + b.sy) / 2;
      const v0 = pinch.view;
      const k = d / (pinch.d || 1);
      const s = Math.max(1e-12, v0.s * k);
      const [wx0, wy0] = toWorld(pinch.mx, pinch.my, v0);
      S.view.s = s;
      keepPoint(wx0, wy0, mx, my);
      requestRender(true);
      return;
    }
    if (!S.touch || ptrs.size) S.mouse = { sx, sy };
    if (down && down.aim) { aimAt(sx, sy); return; }
    if (down) {
      const dx = sx - down.sx, dy = sy - down.sy;
      if (!down.moved && Math.hypot(dx, dy) > (down.touch ? 8 : 4)) down.moved = true;
      if (down.moved) {
        const panning = down.btn === 1 || S.panMode || (down.touch);
        if (panning) {
          S.view.cx = down.view.cx; S.view.cy = down.view.cy;
          keepPoint(down.w0[0], down.w0[1], sx, sy);
          S.snap = null;
          requestRender(true);
          return;
        }
        if (down.btn === 0 && !pending && S.D) {
          S.winSel = { x0: down.sx, y0: down.sy, x1: sx, y1: sy };
        } else if (down.btn === 0 && pending && pending.kind === 'select' && S.D) {
          S.winSel = { x0: down.sx, y0: down.sy, x1: sx, y1: sy };
        }
      }
    }
    if (pending && pending.kind === 'point' && !pending.opts.noSnap) S.snap = findSnap(sx, sy); else S.snap = null;
    const wantHover = S.D && !down && !S.touch && !S.panMode && (!pending || pending.kind === 'select');
    const svh = (S.survey && !down && !S.touch && !pending) ? svHit(sx, sy) : -1;
    S.svHover = svh;
    S.hover = wantHover && svh < 0 ? pickEnt(sx, sy) : -1;
    drawOverlay();
    updateCoords();
  });
  const end = (e) => {
    ptrs.delete(e.pointerId);
    A.viewEl.classList.remove('panning');
    if (pinch) { if (ptrs.size < 2) { pinch = null; down = null; } return; }
    const d = down; down = null;
    clearTimeout(longTimer);
    if (d && d.aim) {
      hideLoupe();
      if (pending && pending.kind === 'point') {
        const sn = S.snap;
        let p = sn ? [sn.x, sn.y] : applyOrtho(toWorld(d.ax, d.ay), pending.opts.free ? null : pending.opts.base);
        p.free = !sn; p.fine = true;
        S.lastTap = p; msg(promptOf()); resolvePending(p);
      }
      drawOverlay();
      return;
    }
    if (!d || d.long) return;
    const [sx, sy] = local(e);
    if (d.moved) {
      if (S.winSel) {
        const w = S.winSel; S.winSel = null;
        // 畫面旋轉時以框選範圍的外框近似
        const cs = [[w.x0, w.y0], [w.x1, w.y0], [w.x1, w.y1], [w.x0, w.y1]].map(p => toWorld(p[0], p[1]));
        const ax = Math.min(...cs.map(p => p[0])), bx = Math.max(...cs.map(p => p[0])), ay = Math.min(...cs.map(p => p[1])), by = Math.max(...cs.map(p => p[1]));
        const list = S.layout != null ? [] : entsInRect(ax, ay, bx, by, w.x1 < w.x0);
        if (!e.shiftKey) { if (!pending) S.sel.clear(); }
        for (const ent of list) e.shiftKey && !pending ? S.sel.delete(ent) : S.sel.add(ent);
        updateSelectionUI();
        if (pending && pending.kind === 'select') msg(`找到 ${list.length} 個，共 ${S.sel.size} 個`);
        drawOverlay();
      } else if (d.btn === 1 || d.touch || S.panMode) pushViewDebounced(d.view);
      return;
    }
    if (d.btn === 1) return;
    onClick(sx, sy, e, d.touch);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', (e) => { ptrs.delete(e.pointerId); pinch = null; down = null; S.winSel = null; hideLoupe(); drawOverlay(); });
  // 放大鏡：按住時跟著手指，鎖點對準後放開
  function aimAt(sx, sy) {
    if (!down) return;
    down.ax = sx; down.ay = sy;
    S.mouse = { sx, sy };
    S.snap = pending && pending.kind === 'point' && !pending.opts.noSnap ? findSnap(sx, sy) : null;
    drawOverlay(); updateCoords();
    drawLoupe(sx, sy, el);
  }
  el.addEventListener('pointerleave', () => { if (!down) { S.mouse = null; S.snap = null; drawOverlay(); } });
  el.addEventListener('dblclick', (e) => {
    if (pending || !S.D) return;
    const [sx, sy] = local(e);
    const ent = pickEnt(sx, sy);
    if (ent >= 0 && S.edit && S.edit.dblclick(ent)) return;
    if (ent >= 0) { S.sel.clear(); S.sel.add(ent); updateSelectionUI(); showPalette(true); }
  });
  let wheelAcc = 0, wheelTimer = 0;
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!S.D) return;
    const [sx, sy] = local(e);
    let dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    if (settings.wheelInvert) dy = -dy;
    const k = Math.pow(1.0018, -dy);
    if (!wheelAcc) pushView();
    wheelAcc++;
    clearTimeout(wheelTimer); wheelTimer = setTimeout(() => { wheelAcc = 0; }, 400);
    const [x, y] = toWorld(sx, sy);
    S.view.s *= k;
    keepPoint(x, y, sx, sy);
    S.mouse = { sx, sy };
    requestRender(true);
    updateCoords();
  }, { passive: false });
}
let pvTimer = 0, longTimer = 0;
// ---- 觸控放大鏡
let loupe = null;
const LOUPE_CSS = 136, LOUPE_ZOOM = 2.6;
function drawLoupe(sx, sy, el) {
  if (!loupe) {
    loupe = document.createElement('canvas'); loupe.id = 'loupe';
    document.body.appendChild(loupe);
  }
  const dpr = S.dpr || 1, size = LOUPE_CSS;
  if (loupe.width !== size * dpr) { loupe.width = loupe.height = size * dpr; loupe.style.width = loupe.style.height = size + 'px'; }
  const r = el.getBoundingClientRect();
  // 位置：手指上方；太靠上就放到左／右側，避免被手指或瀏海擋住
  let left = r.left + sx - size / 2, top = r.top + sy - size - 56;
  if (top < r.top + 4) { top = r.top + sy - size / 2; left = sx > r.width / 2 ? r.left + sx - size - 56 : r.left + sx + 56; }
  left = Math.max(4, Math.min(innerWidth - size - 4, left));
  loupe.style.left = left + 'px'; loupe.style.top = top + 'px'; loupe.hidden = false;
  const c = loupe.getContext('2d');
  const src = size / LOUPE_ZOOM; // 來源範圍（CSS px）
  const sxp = (sx - src / 2) * dpr, syp = (sy - src / 2) * dpr, sw = src * dpr;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, loupe.width, loupe.height);
  c.save(); c.beginPath(); c.arc(loupe.width / 2, loupe.height / 2, loupe.width / 2 - dpr, 0, Math.PI * 2); c.clip();
  c.fillStyle = theme().bg; c.fillRect(0, 0, loupe.width, loupe.height);
  c.imageSmoothingEnabled = false;
  for (const id of ['#cv', '#ov']) { const cv = A.$(id); if (cv) c.drawImage(cv, sxp, syp, sw, sw, 0, 0, loupe.width, loupe.height); }
  // 中心十字（落點）
  const m = loupe.width / 2, L = 14 * dpr;
  c.strokeStyle = S.snap ? '#38bdf8' : '#ff4d6d'; c.lineWidth = 1.5 * dpr;
  c.beginPath(); c.moveTo(m - L, m); c.lineTo(m - 4 * dpr, m); c.moveTo(m + 4 * dpr, m); c.lineTo(m + L, m); c.moveTo(m, m - L); c.lineTo(m, m - 4 * dpr); c.moveTo(m, m + 4 * dpr); c.lineTo(m, m + L); c.stroke();
  c.restore();
  // 鎖點名稱
  c.font = `bold ${11 * dpr}px sans-serif`; c.textAlign = 'center';
  const t = S.snap ? (SNAP_NAMES[S.snap.t] || '鎖點') : '未鎖點';
  const tw = c.measureText(t).width + 10 * dpr;
  c.fillStyle = S.snap ? 'rgba(6,150,215,.92)' : 'rgba(60,60,60,.85)';
  c.fillRect(m - tw / 2, loupe.height - 24 * dpr, tw, 17 * dpr);
  c.fillStyle = '#fff'; c.fillText(t, m, loupe.height - 11.5 * dpr);
}
function hideLoupe() { if (loupe) loupe.hidden = true; }
function pushViewDebounced(v) { clearTimeout(pvTimer); pvTimer = setTimeout(() => { S.viewStack.push(v); }, 0); }

function onClick(sx, sy, e, touch) {
  if (!S.D) return;
  if (pending && pending.kind === 'point') {
    let snapPt = pending.opts.noSnap ? null : (touch ? findSnap(sx, sy) : S.snap);
    S.snap = snapPt;
    let p = snapPt ? [snapPt.x, snapPt.y] : toWorld(sx, sy);
    if (!snapPt) p = applyOrtho(p, pending.opts.free ? null : pending.opts.base);
    p.free = !snapPt;
    S.lastTap = touch ? p : null;
    msg(promptOf());
    resolvePending(p);
    drawOverlay();
    return;
  }
  if (pending && pending.kind === 'select') {
    S.lastClick = toWorld(sx, sy);
    const ent = pickEnt(sx, sy);
    if (ent >= 0) {
      if (e.shiftKey) S.sel.delete(ent); else S.sel.add(ent);
      updateSelectionUI();
      if (pending.opts.single || pending.opts.immediate) { const r = [ent]; resolvePending(r); return; }
      msg(`找到 1 個，共 ${S.sel.size} 個`);
    } else if (pending.opts.immediate) msg('未找到物件。');
    return;
  }
  if (pending) return;
  if (S.panMode) return;
  if (S.edit && S.layout == null && !e.shiftKey && S.edit.gripClick(sx, sy, touch)) return;
  // 點到測量點：顯示點號、座標、高程
  const svi = svHit(sx, sy);
  if (svi >= 0) {
    const p = S.survey.pts[svi];
    S.svSel = svi; S.sel.clear(); updateSelectionUI(); drawOverlay();
    msg(`測點 ${p.id}${p.code ? '（' + p.code + '）' : ''}　E = ${fmtE(p.E)}　N = ${fmtE(p.N)}${p.z != null && isFinite(p.z) ? '　H = ' + p.z.toFixed(3) : ''}`, 'res');
    return;
  }
  if (S.svSel >= 0) { S.svSel = -1; drawOverlay(); }
  // 一般選取（先選後執行）
  const ent = pickEnt(sx, sy);
  if (ent >= 0) {
    if (e.shiftKey && S.sel.has(ent)) S.sel.delete(ent); else S.sel.add(ent);
  } else if (!e.shiftKey && !touch) S.sel.clear();
  else if (touch) S.sel.clear();
  updateSelectionUI();
}
function onEnterLike() {
  if (pending) { submitInputFromEmpty(); return; }
  if (S.sel.size && !lastCmd) return;
  if (lastCmd) runCommand(lastCmd, true);
}
function submitInputFromEmpty() { A.cmdin.value = ''; submitInput(); }

function updateCoords() {
  if (!S.mouse || !S.D) return;
  const p = S.snap ? [S.snap.x, S.snap.y] : toWorld(S.mouse.sx, S.mouse.sy);
  A.$('#coords').textContent = `${fmt(wx(p[0]))}, ${fmt(wy(p[1]))}, 0.0000`;
}

// ================================================================ 鍵盤
function bindKeys() {
  const cin = A.cmdin;
  cin.addEventListener('input', () => { updateSug(); drawOverlay(); });
  cin.addEventListener('blur', () => setTimeout(hideSug, 150));
  cin.addEventListener('keydown', (e) => {
    if (sugOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveSug(e.key === 'ArrowDown' ? 1 : -1); return; }
      if (e.key === 'Tab' || ((e.key === 'Enter' || e.key === ' ') && sugIdx >= 0)) { e.preventDefault(); pickSug(sugIdx >= 0 ? sugIdx : 0); return; }
      if (e.key === 'Escape') { hideSug(); }
    }
    if (e.key === 'Enter' || (e.key === ' ' && !(pending && pending.kind === 'string' && pending.opts.spaces))) {
      e.preventDefault(); submitInput(); return;
    }
    if (e.key === 'ArrowUp' && !pending) {
      e.preventDefault();
      if (!cmdHistory.length) return;
      histPos = histPos < 0 ? cmdHistory.length - 1 : Math.max(0, histPos - 1);
      cin.value = cmdHistory[histPos];
    } else if (e.key === 'ArrowDown' && !pending) {
      e.preventDefault();
      if (histPos < 0) return;
      histPos++; if (histPos >= cmdHistory.length) { histPos = -1; cin.value = ''; } else cin.value = cmdHistory[histPos];
    }
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const inField = (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') && t !== cin;
    if (e.key === 'Escape') {
      if (closeTopDialog()) { e.preventDefault(); return; }
      closeMenus();
      if (inField) return;
      e.preventDefault();
      cin.value = '';
      if (pending) cancelPending();
      else { S.sel.clear(); S.winSel = null; updateSelectionUI(); if (busy === null) A.$('#cmdhist').classList.remove('tall'); }
      return;
    }
    if (inField) return;
    const k = e.key;
    if (k === 'F1') { e.preventDefault(); runCommand('HELP'); return; }
    if (k === 'F2') { e.preventDefault(); A.$('#cmdhist').classList.toggle('tall'); return; }
    if (k === 'F3') { e.preventDefault(); toggle('osnap'); return; }
    if (k === 'F7') { e.preventDefault(); toggle('grid'); return; }
    if (k === 'F8') { e.preventDefault(); toggle('ortho'); return; }
    if (k === 'F12') { e.preventDefault(); toggle('dyn'); return; }
    if (e.ctrlKey || e.metaKey) {
      const kk = k.toLowerCase();
      if (kk === 's') { e.preventDefault(); if (S.D) runCommand('SAVE'); return; }
      if (kk === 'o') { e.preventDefault(); A.$('#fileIn').click(); return; }
      if (kk === 'p') { e.preventDefault(); runCommand('PLOT'); return; }
      if (kk === '1') { e.preventDefault(); togglePalette(); return; }
      if (kk === 'z') { e.preventDefault(); runCommand('U'); return; }
      if (kk === 'y') { e.preventDefault(); runCommand('REDO'); return; }
      if (kk === 'a') { e.preventDefault(); runCommand('SELECTALL'); return; }
      return;
    }
    if (t === cin && (k === 'Delete' || (k === 'Backspace' && !e.repeat)) && !cin.value && S.edit && S.sel.size && !pending) { e.preventDefault(); S.edit.del(); return; }
    if (t === cin) return;
    if (k === 'Enter' || k === ' ') { e.preventDefault(); onEnterLike(); return; }
    if (k === 'Delete' || k === 'Backspace') { if (S.edit && S.sel.size && !pending) { e.preventDefault(); S.edit.del(); } return; }
    if (k.length === 1 && !e.altKey) { cin.focus(); }
  });
}
function toggle(name) {
  settings[name] = !settings[name]; saveSettings(); applySettingsUI();
  const names = { osnap: '物件鎖點', grid: '格線', ortho: '正交', lwt: '線寬', dyn: '動態輸入', autoContrast: '自動對比補償' };
  msg(`<${names[name]} ${settings[name] ? '開' : '關'}>`);
  requestRender();
}
function applySettingsUI() {
  for (const b of A.$$('.stog[data-tog]')) b.classList.toggle('on', !!settings[b.dataset.tog]);
  for (const b of A.$$('.mp-tog[data-mtog]')) b.classList.toggle('on', !!settings[b.dataset.mtog]);
  A.$('#themeSel').value = settings.theme;
  A.$('#encSel').value = settings.encoding;
  const me = A.$('#mobEncSel'); if (me) me.value = settings.encoding;
  A.viewEl.style.background = THEMES[settings.theme].bg;
  A.viewEl.classList.toggle('canvas-light', settings.theme === 'light');
  for (const b of A.$$('[data-theme]')) {
    const on = b.dataset.theme === settings.theme;
    b.classList.toggle('on', on);
    if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', String(on));
  }
}

// ================================================================ 介面繫結
function bindUI() {
  // 指令按鈕
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b) {
      e.preventDefault();
      closeMenus();
      runCommand(b.dataset.cmd, false, true);
      if (!S.touch) A.cmdin.focus({ preventScroll: true });
      return;
    }
  });
  // 功能表
  const menus = A.$$('.menu');
  for (const m of menus) {
    m.querySelector('.mlabel').addEventListener('click', (e) => {
      e.stopPropagation();
      const open = m.classList.contains('open');
      closeMenus();
      if (!open) m.classList.add('open');
    });
    m.addEventListener('mouseenter', () => { if (menus.some(x => x.classList.contains('open')) && !m.classList.contains('open')) { closeMenus(); m.classList.add('open'); } });
  }
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.menu')) for (const m of A.$$('.menu.open')) m.classList.remove('open');
    if (!e.target.closest('#ribbon, #ribtabs')) document.body.classList.remove('rib-pop');
    if (!e.target.closest('#layerCombo')) A.$('#layerCombo').classList.remove('open');
    if (!e.target.closest('#mobPop, #mobSetBtn')) setMobPop(false);
  });
  // 功能區
  const ribPos = () => { const r = A.$('#ribtabs').getBoundingClientRect(); A.$('#ribbon').style.top = r.bottom + 'px'; };
  const updateRibScroll = () => {
    const p = A.$('.rpanels.on');
    const bl = A.$('#ribScrollL'), br = A.$('#ribScrollR');
    if (!p || !bl || !br) return;
    const over = p.scrollWidth > p.clientWidth + 2;
    bl.hidden = !over || p.scrollLeft <= 2;
    br.hidden = !over || p.scrollLeft + p.clientWidth >= p.scrollWidth - 2;
  };
  const updateQuickScroll = () => {
    const qb = A.$('#quickbar'); if (!qb) return;
    const over = qb.scrollWidth > qb.clientWidth + 2;
    qb.classList.toggle('can-scroll-l', over && qb.scrollLeft > 4);
    qb.classList.toggle('can-scroll-r', over && qb.scrollLeft + qb.clientWidth < qb.scrollWidth - 4);
  };
  for (const p of A.$$('.rpanels')) p.addEventListener('scroll', updateRibScroll, { passive: true });
  A.$('#ribScrollL')?.addEventListener('click', () => { A.$('.rpanels.on')?.scrollBy({ left: -240, behavior: 'smooth' }); });
  A.$('#ribScrollR')?.addEventListener('click', () => { A.$('.rpanels.on')?.scrollBy({ left: 240, behavior: 'smooth' }); });
  A.$('#ribbon')?.addEventListener('wheel', (e) => {
    const p = A.$('.rpanels.on');
    if (!p || p.scrollWidth <= p.clientWidth + 2) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); p.scrollLeft += e.deltaY; }
  }, { passive: false });
  A.$('#quickbar')?.addEventListener('scroll', updateQuickScroll, { passive: true });
  for (const t of A.$$('.rtab')) {
    t.addEventListener('click', () => {
      const wasOn = t.classList.contains('on');
      for (const x of A.$$('.rtab')) x.classList.toggle('on', x === t);
      for (const p of A.$$('.rpanels')) p.classList.toggle('on', p.dataset.rp === t.dataset.rt);
      if (document.body.classList.contains('rib-min')) {
        const pop = !(wasOn && document.body.classList.contains('rib-pop'));
        document.body.classList.toggle('rib-pop', pop); ribPos();
      }
      requestAnimationFrame(updateRibScroll);
    });
    t.addEventListener('dblclick', () => setRibbonMin(!document.body.classList.contains('rib-min')));
  }
  A.$('#ribMin').addEventListener('click', () => setRibbonMin(!document.body.classList.contains('rib-min')));
  setRibbonMin(matchMedia('(max-width: 700px)').matches || !!A.store.get('ribMin', false), true);
  requestAnimationFrame(() => { updateRibScroll(); updateQuickScroll(); });
  // 檔案頁籤
  A.$('[data-ft="start"]').addEventListener('click', () => showStart(true));
  A.$('#docTab').addEventListener('click', (e) => { if (e.target.closest('#docClose')) return; showStart(false); });
  A.$('#docClose').addEventListener('click', (e) => { e.stopPropagation(); closeDoc(); });
  // 上方搜尋
  A.$('#topSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!S.D) { msg('請先開啟圖檔。', 'err'); return; } findDialog(e.target.value); e.target.blur(); }
  });
  A.$('#actbar').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act; if (!a || !pending) return;
    if (a === 'done') { A.cmdin.value = ''; submitInput(); }
    else if (a === 'undo') { A.cmdin.value = 'U'; submitInput(); }
    else if (a === 'cancel') { cancelPending(); }
  });
  A.$('#gpschip').addEventListener('click', (e) => {
    const g = e.target.closest('[data-g]')?.dataset.g; if (!g) return;
    if (g === 'stop') gpsStop();
    else if (g === 'follow') { S.gpsFollow = !S.gpsFollow; if (S.gpsFollow && S.gps) { S.view.cx = S.gps.x; S.view.cy = S.gps.y; requestRender(); } gpsUpdateChip(); }
    else if (g === 'pt' && S.gps) {
      const p = [S.gps.x, S.gps.y]; const n = nextPtNo();
      addMarkup({ type: 'pt', pts: [p], n, label: ptLabel(n, p) + `
GPS ±${Math.round(S.gps.acc)} m`, gps: S.gps.acc });
      msg(ptMsg(n, p) + `　（GPS 精度 ±${Math.round(S.gps.acc)} m）`, 'res');
    }
  });
  A.$('#recentList').addEventListener('click', async (e) => {
    const x = e.target.closest('[data-del]');
    if (x) { e.stopPropagation(); await recentDelete(x.dataset.del); renderRecent(); return; }
    const it = e.target.closest('[data-key]'); if (it) recentOpen(it.dataset.key);
  });
  A.$('#cmdHistBtn').addEventListener('click', () => A.$('#cmdhist').classList.toggle('tall'));
  A.$('#cmdsug').addEventListener('pointerdown', (e) => { const r = e.target.closest('.sug'); if (r) { e.preventDefault(); pickSug(+r.dataset.i); } });
  // 圖層下拉
  const combo = A.$('#layerCombo');
  combo.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lt]');
    if (btn) {
      e.stopPropagation();
      const li = +btn.dataset.li;
      setLayer(li, btn.dataset.lt === 'off' ? 'off' : 'frozen');
      return;
    }
    if (!S.D) return;
    if (e.target.closest('.cdrop')) return;
    combo.classList.toggle('open');
  });
  // 狀態列 & 手機設定面板
  const setMobPop = (on) => {
    const pop = A.$('#mobPop'), btn = A.$('#mobSetBtn');
    if (!pop || !btn) return;
    pop.hidden = !on;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-expanded', String(on));
  };
  A.$('#mobSetBtn')?.addEventListener('click', (e) => { e.stopPropagation(); setMobPop(A.$('#mobPop').hidden); });
  A.$('#mobPopClose')?.addEventListener('click', () => setMobPop(false));
  for (const b of A.$$('.mp-tog[data-mtog]')) b.addEventListener('click', () => toggle(b.dataset.mtog));
  A.$('#mobEncSel')?.addEventListener('change', (e) => { settings.encoding = e.target.value; saveSettings(); applySettingsUI(); if (S.file) loadBuffer(false); });
  A.$('#mobPop')?.addEventListener('click', (e) => { if (e.target.closest('[data-cmd]')) setMobPop(false); });
  for (const b of A.$$('.stog[data-tog]')) b.addEventListener('click', () => toggle(b.dataset.tog));
  A.$('#unitSel').addEventListener('change', (e) => setUnits(e.target.value));
  A.$('#encSel').addEventListener('change', (e) => { settings.encoding = e.target.value; saveSettings(); applySettingsUI(); if (S.file) loadBuffer(false); });
  A.$('#themeSel').addEventListener('change', (e) => { settings.theme = e.target.value; saveSettings(); applySettingsUI(); requestRender(); });
  // 選項板
  A.$('[data-close-palette]').addEventListener('click', () => showPalette(false));
  A.$('#palBody').addEventListener('click', (e) => { const g = e.target.closest('.pgrp'); if (g) g.classList.toggle('closed'); });
  // 檔案
  const fi = A.$('#fileIn');
  fi.addEventListener('change', () => { const f = fi.files[0]; fi.value = ''; if (f) openFile(f); });
  const view = A.viewEl;
  view.addEventListener('dragover', (e) => { e.preventDefault(); });
  view.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) openFile(f); });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f && /\.(dwg|dxf)$/i.test(f.name)) openFile(f); });
  // 配置頁籤
  A.$('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('.tab'); if (!b || !S.D) return;
    if (pending) cancelPending();
    if (b.dataset.tab === 'model') setLayout(null);
    else if (b.dataset.li != null) setLayout(+b.dataset.li);
  });
  document.addEventListener('layerschanged', () => { if (layerDlg) layerDlg.refresh(); });
  if (S.touch) A.viewEl.classList.add('touch');
  let lastMobile = matchMedia('(max-width: 700px)').matches;
  A.$('#dlgBackdrop')?.addEventListener('click', () => closeTopDialog());
  window.addEventListener('resize', () => {
    const isMob = matchMedia('(max-width: 700px)').matches;
    if (isMob !== lastMobile) {
      lastMobile = isMob;
      setRibbonMin(isMob ? true : !!A.store.get('ribMin', false), true);
    }
    if (document.body.classList.contains('rib-pop')) closeMenus();
    updateRibScroll(); updateQuickScroll();
  });
}
function closeMenus() { for (const m of A.$$('.menu.open')) m.classList.remove('open'); document.body.classList.remove('rib-pop'); }
function setRibbonMin(on, init) {
  document.body.classList.toggle('rib-min', on);
  document.body.classList.remove('rib-pop');
  if (!init) A.store.set('ribMin', on);
  setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
}
async function closeDoc() {
  if (editMod) { const un = editMod.isDirty(); await editMod.flush(); if (un) msg('未另存的編輯已存成草稿，下次開啟同一個檔案時可還原。', 'res'); }
  S.calib = null; updateCalibChip(); { const ch = A.$('#crsChip'); if (ch) ch.hidden = true; }
  S.survey = null; S.svSel = S.svHover = -1;
  gpsStop(true);
  S.D = null; S.file = null; S.sel.clear(); S.markups = []; S.hover = -1;
  A.$('#docTab').hidden = true;
  A.$('#ttl').textContent = '墨線';
  document.title = '墨線 Moline｜工程圖檢視與量測';
  A.$('#layoutTabs').innerHTML = '';
  A.$('#layerComboVal').innerHTML = '<span class="muted">（尚未開啟圖檔）</span>';
  A.$('#layerDrop').innerHTML = '';
  showStart(true);
  requestRender();
  if (!A.$('#palette').hidden) renderPalette();
}

// ---- 指令自動完成
const CMD_DESC = {
  XREF: '套疊底圖（外部參考）：加入、對齊、顏色、淡化、圖層', XWRITE: '把底圖寫進圖檔，AutoCAD 開啟時一起顯示',
  RDLI: '線性標註（真正的尺寸標註，可連續）', RDAL: '對齊標註', RDRA: '半徑標註', RDDI: '直徑標註', RDAN: '角度標註', RQDIM: '整條聚合線逐段標註', RLE: '引線文字', DIMSET: '標註設定（出圖比例、字高、單位）', LAYEDIT: '圖層管理（改名、顏色、合併、刪除）', LEGEND: '圖例表', TITLEBLOCK: '加入圖框（施工圖、竣工圖、測量圖）', PUBFRAME: '依圖框出圖（每個圖框一張）', FONTCHK: '字型檢查與替換（避免別台電腦變亂碼）', STAMARK: '自動標樁號（沿中心線）', PROFILE: '縱斷面圖（貼上 Excel 或用測量點產生）', PNODE: '節點編號 ①②③（竣工圖）', PIPETABLE: '管線匯整表、數量統計（匯出 Excel）', RTKLINE: '測量點連線成竣工圖', PRESULT: '管線／孔蓋測量成果表（CSV、Excel）',
  EDIT: '編輯模式（移動、複製、旋轉、縮放、鏡射、刪除、改圖層／文字、畫線）', NEW: '新增空白圖', SAVE: '另存 DXF（含編輯內容）', OPEN: '開啟圖檔', SAMPLE: '載入範例圖檔（道路管線 TWD97）', ZOOM: '縮放（E 實際範圍 / W 視窗 / P 前一個）', PAN: '即時平移', REGEN: '重生', THEME: '背景顏色',
  MEA: '量長度（連續點選，顯示各段與合計）', OLEN: '物件長度（點選線、聚合線、弧，可累加）', PLEN: '沿線長度（沿著管線量兩點間長度）', PT: '點位（標示 P1、P2… 座標）', PTLIST: '點位表（複製到 Excel、CSV、定位）', GOTO: '輸入座標定位',
  RTK: '匯入 RTK 測量點（CSV / TXT：點號, E, N, 高程, 代碼）', RTKLIST: '測量點表（搜尋、代碼篩選、匯出 CSV / DXF）',
  STA: '樁號查詢（中心線樁號、左右偏距、跳到樁號）', GPS: '我的位置（GPS 定位，TWD97 圖面）', MLOG: '量測紀錄表（複製 Excel / CSV）',
  DIST: '量距離', AREA: '量面積', ID: '點位座標', LIST: '列示物件資料', TLEN: '長度 / 面積統計', BCOUNT: '圖塊數量統計', FIND: '尋找文字',
  PROPERTIES: '特性選項板', UNITS: '圖面單位', LAYER: '圖層性質管理員', LAYOFF: '關閉物件的圖層', LAYISO: '隔離圖層', LAYUNISO: '取消隔離',
  LAYON: '開啟全部圖層', SELECTALL: '全選', RL: '紅線標註', REVCLOUD: '修訂雲形', MKT: '文字註記', U: '復原標註', REDO: '重做標註',
  MKCLEAR: '清除全部標註', PNGOUT: '匯出 PNG 圖片', PLOT: '列印 / PDF', DXFOUT: 'DWG 轉存 DXF', MKDXF: '匯出標註 DXF', OPTIONS: '選項',
  HELP: '使用說明', DOCS: '完整使用說明網頁', ABOUT: '關於', ABOUTFILE: '圖檔資訊',
  QM: '快速量測（游標上下左右到線的距離）', DIMLINEAR: '線性標註（水平 / 垂直）', DIMALIGNED: '對齊標註', DIMRADIUS: '半徑（量弧、圓、彎道）', DIMDIAMETER: '直徑',
  DIMANGULAR: '角度（兩條線夾角或三點）', QSELECT: '快速選取（依類型、圖層、顏色、圖塊、文字、長度）', SELECTSIMILAR: '選取類似物件',
  DATAEXTRACTION: '圖塊屬性擷取（匯出 Excel / CSV）', ROTV: '旋轉畫面對齊道路（點一條線）', PLAN: '重設畫面旋轉', VIEW: '具名視圖（儲存 / 切換畫面）',
  LAYWALK: '逐一檢視圖層', RECTANG: '畫矩形（標註層）', CIRCLE: '畫圓（標註層）', LEADER: '引線箭頭＋文字', MKMOVE: '移動標註', MKCOPY: '複製標註',
  MKERASE: '刪除標註', SCALECAL: '比例校正（兩點＋實際長度）', CRS: '座標系統（TWD97 / TWD67 / 局部座標）', MKSHARE: '分享量測資料（量測、點位、測量點打包給同事）', MKLOAD: '匯入量測資料', PUBLISH: '批次出圖（一次多張：沿線分張、格狀、配置、視圖 → 多頁 PDF / PNG）',
};
let sugList = [], sugIdx = -1;
const sugOpen = () => !A.$('#cmdsug').hidden;
function hideSug() { A.$('#cmdsug').hidden = true; sugList = []; sugIdx = -1; }
function updateSug() {
  const q = A.cmdin.value.trim();
  if (pending || !q || /\s/.test(q)) { hideSug(); return; }
  const Q = q.toUpperCase();
  const out = [];
  for (const [name, c] of Object.entries(CMDS)) {
    if (!CMD_DESC[name]) continue;
    if (c.edit && !S.edit) continue;
    const als = c.edit ? Object.keys(S.edit.alias).filter(k => S.edit.alias[k] === name) : Object.keys(ALIAS).filter(k => ALIAS[k] === name && !/\d/.test(k) && !(S.edit && S.edit.alias[k]));
    let score = -1;
    if (name === Q || als.includes(Q)) score = 0;
    else if (name.startsWith(Q)) score = 1;
    else if (als.some(a => a.startsWith(Q))) score = 2;
    else if (CMD_DESC[name].includes(q)) score = 3;
    if (score >= 0) out.push({ name, als, score: c.edit ? score - .5 : score, desc: CMD_DESC[name], show: c.edit ? name.slice(1) : name });
  }
  out.sort((a, b) => a.score - b.score || a.name.length - b.name.length);
  sugList = out.slice(0, 8);
  sugIdx = sugList.length ? 0 : -1;
  renderSug();
}
function renderSug() {
  const el = A.$('#cmdsug');
  if (!sugList.length) { el.hidden = true; return; }
  el.innerHTML = sugList.map((s, i) => `<div class="sug${i === sugIdx ? ' on' : ''}" data-i="${i}"><b>${s.show || s.name}</b><span>${esc(s.desc)}</span><i>${esc(s.als.slice(0, 3).join(' · '))}</i></div>`).join('');
  el.hidden = false;
}
function moveSug(d) { if (!sugList.length) return; sugIdx = (sugIdx + d + sugList.length) % sugList.length; renderSug(); }
function pickSug(i) {
  const s = sugList[i]; if (!s) return;
  A.cmdin.value = '';
  hideSug();
  cmdHistory.push(s.name); histPos = -1;
  runCommand(s.name);
}

function togglePalette() { showPalette(A.$('#palette').hidden); }
function showPalette(on) {
  A.$('#palette').hidden = !on;
  if (on) renderPalette();
  setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
}

// ================================================================ 對話方塊
const dlgStack = [];
function syncDlgBackdrop() {
  const bd = A.$('#dlgBackdrop');
  if (bd) bd.hidden = dlgStack.length === 0;
}
function dialog(title, bodyHTML, footHTML = '', opts = {}) {
  const d = document.createElement('div');
  d.className = 'dlg';
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-modal', 'true');
  d.innerHTML = `<div class="dlg-title"><span>${esc(title)}</span><button class="xbtn" data-x title="關閉"><svg><use href="#i-close"/></svg></button></div>
    <div class="dlg-body">${bodyHTML}</div>${footHTML ? `<div class="dlg-foot">${footHTML}</div>` : ''}`;
  A.$('#dlgs').appendChild(d);
  if (opts.width) d.style.width = `min(${opts.width}px, calc(100vw - 12px))`;
  const place = () => {
    const r = d.getBoundingClientRect();
    const vr = A.viewEl ? A.viewEl.getBoundingClientRect() : { top: 0, height: innerHeight };
    d.style.left = Math.max(6, (innerWidth - r.width) / 2) + 'px';
    const topMin = Math.max(6, vr.top + 8);
    const centered = vr.top + (vr.height - r.height) / 2;
    d.style.top = Math.max(6, Math.min(Math.max(topMin, centered), innerHeight - r.height - 8)) + 'px';
  };
  place();
  const close = () => { d.remove(); const i = dlgStack.indexOf(api); if (i >= 0) dlgStack.splice(i, 1); syncDlgBackdrop(); opts.onClose && opts.onClose(); };
  d.querySelector('[data-x]').addEventListener('click', close);
  // 拖曳
  const tb = d.querySelector('.dlg-title');
  tb.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = d.getBoundingClientRect(); const ox = e.clientX - r.left, oy = e.clientY - r.top;
    tb.setPointerCapture(e.pointerId);
    const mv = (ev) => { d.style.left = Math.min(innerWidth - 60, Math.max(-r.width + 80, ev.clientX - ox)) + 'px'; d.style.top = Math.min(innerHeight - 30, Math.max(0, ev.clientY - oy)) + 'px'; };
    const up = () => { tb.removeEventListener('pointermove', mv); tb.removeEventListener('pointerup', up); };
    tb.addEventListener('pointermove', mv); tb.addEventListener('pointerup', up);
  });
  const api = { el: d, close, place };
  dlgStack.push(api);
  syncDlgBackdrop();
  return api;
}
function closeTopDialog() { const d = dlgStack[dlgStack.length - 1]; if (d) { d.close(); return true; } return false; }

function infoDialog(title, rows) {
  const d = dialog(title, `<div class="tablebox"><table class="ltab">${rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('')}</table></div>`, `<button class="btn" data-ok>確定</button>`, { width: 460 });
  d.el.querySelector('[data-ok]').onclick = d.close;
}

function textInputDialog(title, label) {
  return new Promise((res) => {
    let done = false;
    const d = dialog(title, `<label>${esc(label)}<br><textarea rows="3" style="width:100%;font-size:16px;margin-top:4px" id="mkTextIn"></textarea></label>`,
      `<button class="btn" data-ok>確定</button><button class="btn" data-cancel>取消</button>`, { width: 380, onClose: () => { if (!done) res(null); } });
    const ta = d.el.querySelector('textarea');
    setTimeout(() => ta.focus(), 30);
    d.el.querySelector('[data-ok]').onclick = () => { done = true; res(ta.value); d.close(); };
    d.el.querySelector('[data-cancel]').onclick = () => { d.close(); };
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { done = true; res(ta.value); d.close(); } });
  });
}

// ---- 圖層性質管理員
let layerDlg = null;
function layerLengths() {
  const D = S.D;
  if (D.layerLen) return D.layerLen;
  const len = new Float64Array(D.layers.length);
  const P = D.pts;
  for (let i = 0; i < D.pk.length; i++) {
    if (D.pk[i] !== 0 || (D.pf[i] & 20)) continue;
    const s = D.ps[i], n = D.pn[i];
    let l = 0;
    for (let j = 1; j < n; j++) { const a = 2 * (s + j - 1); l += Math.hypot(P[a + 2] - P[a], P[a + 3] - P[a + 1]); }
    if (D.pf[i] & 1 && n > 2) { const a = 2 * (s + n - 1), b = 2 * s; l += Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1]); }
    len[D.pl[i]] += l;
  }
  D.layerLen = len;
  return len;
}
function layerDialog() {
  if (layerDlg) { layerDlg.close(); }
  const D = S.D;
  const lens = layerLengths();
  let filter = '', onlyUsed = false, sortKey = 'name', sortDir = 1;
  const body = `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
      <input type="search" id="laFilter" placeholder="搜尋圖層名稱" style="flex:1;min-width:140px">
      <label class="row" style="margin:0"><input type="checkbox" id="laUsed"> 只顯示有物件的圖層</label></div>
    <div class="tablebox" style="max-height:min(56vh,520px)"><table class="ltab" id="laTab"></table></div>
    <div class="small muted" style="margin-top:4px">長度＝該圖層線段總長（含圖塊內、不含填充線），換算依目前圖面單位。</div>`;
  const foot = `<span class="left"><button class="btn" data-a="on">全部開啟</button><button class="btn" data-a="off">全部關閉</button><button class="btn" data-a="inv">反轉</button><button class="btn" data-a="csv">複製表格</button></span><button class="btn" data-ok>關閉</button>`;
  const d = dialog(`圖層性質管理員 — ${D.layers.length} 個圖層`, body, foot, { width: 820, onClose: () => { layerDlg = null; } });
  const tab = d.el.querySelector('#laTab');
  const unitM = () => LENK();
  const rows = () => {
    let idx = D.layers.map((L, i) => i);
    if (filter) idx = idx.filter(i => D.layers[i].name.toLowerCase().includes(filter));
    if (onlyUsed) idx = idx.filter(i => D.layers[i].count > 0);
    const val = (i) => sortKey === 'name' ? D.layers[i].name : sortKey === 'count' ? D.layers[i].count : sortKey === 'len' ? lens[i] : sortKey === 'color' ? D.layers[i].aci : D.layers[i].lt;
    idx.sort((a, b) => { const va = val(a), vb = val(b); return (typeof va === 'string' ? va.localeCompare(vb, 'zh-Hant') : va - vb) * sortDir; });
    return idx;
  };
  const head = `<tr><th>開</th><th>凍結</th><th>鎖定</th><th data-s="name">名稱</th><th data-s="color">顏色</th><th data-s="lt">線型</th><th>線寬</th><th data-s="count">物件數</th><th data-s="len">長度 (m)</th></tr>`;
  const draw = () => {
    tab.innerHTML = head + rows().map(i => {
      const L = D.layers[i];
      const col = '#' + ((L.rgb === -7 ? 0xffffff : L.rgb) >>> 0 & 0xffffff).toString(16).padStart(6, '0');
      return `<tr class="${L.off || L.frozen ? 'dim' : ''}" data-li="${i}">
        <td class="c"><button class="ibtn" data-lt="off" data-li="${i}"><svg><use href="#i-bulb-${L.off ? 'off' : 'on'}"/></svg></button></td>
        <td class="c"><button class="ibtn" data-lt="frz" data-li="${i}"><svg><use href="#i-${L.frozen ? 'snow' : 'sun'}"/></svg></button></td>
        <td class="c"><svg width="14" height="14"><use href="#i-${L.locked ? 'lock' : 'lock-open'}"/></svg></td>
        <td>${esc(L.name)}</td><td><i class="sw" style="background:${col};vertical-align:-1px"></i> ${L.aci === 7 ? '白' : L.aci}</td>
        <td>${esc(L.lt)}</td><td>${L.lw < 0 ? '預設' : (L.lw / 100).toFixed(2)}</td><td class="num">${L.count.toLocaleString()}</td>
        <td class="num">${lens[i] ? fmtN(lens[i] * unitM(), 2) : ''}</td></tr>`;
    }).join('');
  };
  draw();
  tab.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lt]');
    if (b) { setLayer(+b.dataset.li, b.dataset.lt === 'off' ? 'off' : 'frozen'); return; }
    const th = e.target.closest('th[data-s]');
    if (th) { if (sortKey === th.dataset.s) sortDir = -sortDir; else { sortKey = th.dataset.s; sortDir = 1; } draw(); }
  });
  d.el.querySelector('#laFilter').addEventListener('input', (e) => { filter = e.target.value.trim().toLowerCase(); draw(); });
  d.el.querySelector('#laUsed').addEventListener('change', (e) => { onlyUsed = e.target.checked; draw(); });
  d.el.querySelector('.dlg-foot').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'csv') { copyText(['圖層\t顏色\t線型\t物件數\t長度(m)', ...rows().map(i => { const L = D.layers[i]; return `${L.name}\t${L.aci}\t${L.lt}\t${L.count}\t${(lens[i] * unitM()).toFixed(3)}`; })].join('\n')); return; }
    saveLayers();
    const list = rows();
    for (const i of list) { const L = D.layers[i]; if (a === 'on') { L.off = false; L.frozen = false; } else if (a === 'off') L.off = true; else L.off = !L.off; }
    refreshLayerUI(); requestRender();
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
  layerDlg = { close: d.close, refresh: draw };
}

// ---- 尋找文字
function findDialog(initial) {
  const D = S.D;
  const d = dialog('尋找文字', `<div style="display:flex;gap:6px;margin-bottom:6px"><input type="search" id="fdQ" placeholder="輸入要找的文字，例如 樁號、人孔、800" style="flex:1"><button class="btn" id="fdGo">尋找</button></div>
    <div class="tablebox" style="max-height:50vh"><table class="ltab" id="fdTab"><tr><th>內容</th><th>圖層</th><th>類型</th></tr></table></div><div class="small muted" id="fdInfo" style="margin-top:4px">點選結果可縮放到該位置。</div>`,
    `<button class="btn" data-ok>關閉</button>`, { width: 560 });
  const q = d.el.querySelector('#fdQ'), tab = d.el.querySelector('#fdTab'), info = d.el.querySelector('#fdInfo');
  let results = [];
  const go = () => {
    const s = q.value.trim().toLowerCase();
    if (!s) return;
    results = [];
    D.texts.forEach((t, i) => { if (t.s.toLowerCase().includes(s)) results.push(i); });
    const shown = results.slice(0, 500);
    tab.innerHTML = `<tr><th>內容</th><th>圖層</th><th>類型</th></tr>` + shown.map(i => { const t = D.texts[i]; return `<tr class="click" data-ti="${i}"><td>${esc(t.s.replace(/\n/g, ' ').slice(0, 80))}</td><td>${esc(D.layers[t.l]?.name)}</td><td>${esc(typeName(D.ents[t.e]?.t))}</td></tr>`; }).join('');
    info.textContent = `找到 ${results.length} 筆${results.length > 500 ? '（只列出前 500 筆）' : ''}。點選結果可縮放到該位置。`;
  };
  d.el.querySelector('#fdGo').onclick = go;
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  tab.addEventListener('click', (e) => {
    const r = e.target.closest('[data-ti]'); if (!r) return;
    const t = D.texts[+r.dataset.ti];
    const b = t.bb, m = Math.max(b[2] - b[0], b[3] - b[1]) * 4;
    zoomTo([b[0] - m, b[1] - m, b[2] + m, b[3] + m]);
    S.sel.clear(); S.sel.add(t.e); updateSelectionUI();
    for (const x of tab.querySelectorAll('tr.sel')) x.classList.remove('sel');
    r.classList.add('sel');
  });
  d.el.querySelector('[data-ok]').onclick = d.close;
  if (initial) { q.value = initial; go(); }
  setTimeout(() => q.focus(), 30);
}

// ---- 圖塊數量
function blockCountDialog() {
  const D = S.D;
  const rows = D.blockCount;
  const d = dialog('圖塊數量統計', rows.length ? `<div class="tablebox" style="max-height:56vh"><table class="ltab" id="bcTab"><tr><th>圖塊名稱</th><th>數量</th></tr>${rows.map(([n, c]) => `<tr class="click" data-b="${esc(n)}"><td>${esc(n)}</td><td class="num">${c.toLocaleString()}</td></tr>`).join('')}</table></div>
    <div class="small muted" style="margin-top:4px">統計模型空間中直接插入的圖塊（不含巢狀與匿名圖塊）。點選一列可選取並縮放到全部該圖塊。</div>` : '<p>這張圖沒有插入任何具名圖塊。</p>',
    `<span class="left"><button class="btn" data-csv>複製表格</button></span><button class="btn" data-ok>關閉</button>`, { width: 440 });
  d.el.querySelector('[data-ok]').onclick = d.close;
  d.el.querySelector('[data-csv]').onclick = () => copyText(['圖塊名稱\t數量', ...rows.map(r => r.join('\t'))].join('\n'));
  const tab = d.el.querySelector('#bcTab');
  if (tab) tab.addEventListener('click', (e) => {
    const r = e.target.closest('[data-b]'); if (!r) return;
    const name = r.dataset.b;
    S.sel.clear();
    D.ents.forEach((E, i) => { if (E.t === 'INSERT' && E.p?.name === name) S.sel.add(i); });
    updateSelectionUI(); zoomToEnts([...S.sel]);
    msg(`已選取 ${S.sel.size} 個「${name}」。`);
  });
}

// ---- 長度 / 面積統計
function statsDialog(sel) {
  const D = S.D;
  const by = new Map();
  for (const e of sel) {
    const E = D.ents[e];
    const key = D.layers[E.l]?.name || '0';
    let r = by.get(key); if (!r) { r = { n: 0, len: 0, area: 0, types: new Map() }; by.set(key, r); }
    r.n++;
    r.types.set(E.t, (r.types.get(E.t) || 0) + 1);
    if (E.p?.len) r.len += E.p.len;
    if (E.p?.area && (E.p.closed || E.t === 'CIRCLE' || E.t === 'HATCH' || E.t === 'ELLIPSE')) r.area += E.p.area;
  }
  const k = LENK();
  const list = [...by.entries()].sort((a, b) => b[1].len - a[1].len);
  let tl = 0, ta = 0, tn = 0; for (const [, r] of list) { tl += r.len; ta += r.area; tn += r.n; }
  const d = dialog(`長度 / 面積統計 — ${sel.length} 個物件`, `<div class="tablebox" style="max-height:56vh"><table class="ltab"><tr><th>圖層</th><th>物件數</th><th>長度 (m)</th><th>封閉面積 (m²)</th><th>坪</th><th>類型</th></tr>
    ${list.map(([n, r]) => `<tr><td>${esc(n)}</td><td class="num">${r.n}</td><td class="num">${fmtN(r.len * k, 3)}</td><td class="num">${r.area ? fmtN(r.area * k * k, 3) : ''}</td><td class="num">${r.area ? fmtN(r.area * k * k / 3.305785, 3) : ''}</td><td>${esc([...r.types.entries()].map(([t, c]) => typeName(t) + '×' + c).join('、'))}</td></tr>`).join('')}
    <tr><td><b>合計</b></td><td class="num"><b>${tn}</b></td><td class="num"><b>${fmtN(tl * k, 3)}</b></td><td class="num"><b>${ta ? fmtN(ta * k * k, 3) : ''}</b></td><td class="num"><b>${ta ? fmtN(ta * k * k / 3.305785, 3) : ''}</b></td><td></td></tr></table></div>
    <div class="small muted" style="margin-top:4px">長度含線、聚合線、弧、圓周、雲形線以外的可計算物件；面積只計封閉物件。換算依圖面單位（${S.units}）。</div>`,
    `<span class="left"><button class="btn" data-csv>複製表格</button></span><button class="btn" data-ok>關閉</button>`, { width: 720 });
  d.el.querySelector('[data-ok]').onclick = d.close;
  d.el.querySelector('[data-csv]').onclick = () => copyText(['圖層\t物件數\t長度(m)\t面積(m2)\t坪', ...list.map(([n, r]) => `${n}\t${r.n}\t${(r.len * k).toFixed(3)}\t${(r.area * k * k).toFixed(3)}\t${(r.area * k * k / 3.305785).toFixed(3)}`), `合計\t${tn}\t${(tl * k).toFixed(3)}\t${(ta * k * k).toFixed(3)}\t${(ta * k * k / 3.305785).toFixed(3)}`].join('\n'));
  msg(`長度合計 = ${lenText(tl)}`, 'res');
  if (ta) msg(`封閉面積合計 = ${areaText(ta)}`, 'res');
}

// ---- 選項
function optionsDialog() {
  const M = settings.osnapModes;
  const ck = (k, label) => `<label class="row"><input type="checkbox" data-os="${k}" ${M[k] ? 'checked' : ''}> ${label}</label>`;
  const d = dialog('選項', `
    <fieldset><legend>物件鎖點模式（F3 開關）</legend><div class="grid2">
      ${ck('end', '□ 端點')}${ck('mid', '△ 中點')}${ck('cen', '○ 中心點')}${ck('qua', '◇ 四分點')}${ck('int', '╳ 交點')}${ck('nod', '⊗ 節點')}${ck('ins', '插入點（文字）')}${ck('nea', '⌛ 最近點')}
    </div></fieldset>
    <fieldset><legend>顯示</legend>
      <label class="row">十字游標大小 <input type="number" id="opCross" min="1" max="100" value="${settings.crosshair}" style="width:64px"> %（100 = 全螢幕）</label>
      <label class="row">文字大小微調 <input type="number" id="opText" min="0.5" max="2" step="0.05" value="${settings.textScale}" style="width:64px"> 倍</label>
      <label class="row"><input type="checkbox" id="opWheel" ${settings.wheelInvert ? 'checked' : ''}> 反轉滾輪縮放方向</label>
      <label class="row"><input type="checkbox" id="opContrast" ${settings.autoContrast ? 'checked' : ''}> 自動調整圖元對比（白底加深黃／淺色、深底提亮深藍）</label>
    </fieldset>
    <fieldset><legend>本機資料（標註、點位、視圖、出圖清單）</legend>
      <div id="opStore" class="small"></div>
      <button class="btn" type="button" id="opClean" style="margin-top:6px">清除其他圖檔的資料</button>
      <div class="small muted" style="margin-top:4px">只清除「目前開啟的圖檔」以外的標註、測量點、校正、視圖與出圖清單；最近使用的圖檔清單不受影響。</div>
    </fieldset>`, `<button class="btn" data-ok>確定</button>`, { width: 440 });
  const PFX = /^cadv:(mk|sv|cal|views|pub|org|unit|crs):(.*)$/;
  const cur = S.file ? S.file.name + ':' + S.file.size : null;
  const scan = () => {
    const files = new Map(); let bytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i), m = k && k.match(PFX); if (!m) continue;
      const n = (localStorage.getItem(k) || '').length * 2; bytes += n;
      files.set(m[2], (files.get(m[2]) || 0) + n);
    }
    return { files, bytes };
  };
  const showStore = () => {
    const { files, bytes } = scan();
    d.el.querySelector('#opStore').textContent = `共 ${files.size} 張圖檔的資料，約 ${(bytes / 1024).toFixed(0)} KB（瀏覽器上限約 5 MB）。`;
  };
  showStore();
  d.el.querySelector('#opClean').onclick = () => {
    const del = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), m = k && k.match(PFX); if (m && m[2] !== cur) del.push(k); }
    if (!del.length) { msg('沒有其他圖檔的資料。'); return; }
    if (!confirm(`要清除 ${new Set(del.map(k => k.match(PFX)[2])).size} 張其他圖檔的標註、點位等資料嗎？此動作無法復原。`)) return;
    for (const k of del) localStorage.removeItem(k);
    showStore(); msg(`已清除 ${del.length} 筆其他圖檔的資料。`, 'res');
  };
  d.el.querySelector('[data-ok]').onclick = () => {
    for (const c of d.el.querySelectorAll('[data-os]')) M[c.dataset.os] = c.checked;
    settings.crosshair = Math.max(1, Math.min(100, +d.el.querySelector('#opCross').value || 5));
    const ts = Math.max(0.5, Math.min(2, +d.el.querySelector('#opText').value || 1));
    if (ts !== settings.textScale) { settings.textScale = ts; if (S.D) for (const t of S.D.texts) t.lay = null; }
    settings.wheelInvert = d.el.querySelector('#opWheel').checked;
    settings.autoContrast = d.el.querySelector('#opContrast').checked;
    saveSettings(); applySettingsUI(); requestRender(); d.close();
  };
}

// ---- 說明
function helpDialog() {
  const rows = [
    ['EDIT', '', '編輯模式開 / 關（開啟後 M 移動、CO 複製、RO 旋轉、SC 縮放、MI 鏡射、E 刪除、L 線、PL 聚合線、T 文字、ED 改文字）'], ['O / TR / EX', '', '偏移 / 修剪 / 延伸（編輯模式）'], ['F / CHA / AR', '', '圓角 / 倒角 / 陣列'], ['S / BR / J / X', '', '拉伸 / 打斷 / 接合 / 分解'], ['H / I / B', '', '填充 / 插入圖塊 / 建立圖塊'], ['FONTCHK', '', '字型檢查與替換'], ['NEW', '', '新增空白圖'], ['STAMARK / PROFILE', '', '標樁號 / 縱斷面圖'], ['PNODE / PIPETABLE', '', '節點編號 / 管線匯整表'], ['RTKLINE / PRESULT', '', '測點連線 / 測量成果表'], ['DLI / DAL / QDIM', '', '線性 / 對齊 / 整條標註（編輯模式）'], ['DRA / DDI / DAN / LE', '', '半徑 / 直徑 / 角度 / 引線（編輯模式）'], ['LAYEDIT / LEGEND', '', '圖層管理 / 圖例表'], ['XREF / XWRITE', '', '底圖套疊 / 寫入底圖'], ['TITLEBLOCK / PUBFRAME', '', '加入圖框 / 依圖框出圖'], ['SAVE', 'Ctrl+S', '另存 DXF'],
    ['OPEN', 'Ctrl+O', '開啟 DWG / DXF'], ['Z / ZOOM', 'Z E、Z W、Z P', '實際範圍 / 視窗 / 前一個'], ['P / PAN', '中鍵拖曳', '即時平移'],
    ['RTK', '', '匯入 RTK 測量點'], ['RTKLIST', '', '測量點表'],
    ['STA', '', '樁號查詢 / 跳樁號'], ['GPS', '', '我的位置'], ['MLOG', '', '量測紀錄表'],
    ['QM', '', '快速量測（游標四方向距離）'], ['DLI / DAL', '', '線性 / 對齊尺寸標註'], ['DAN / 角度', '', '角度標註'], ['DRA / DDI', '', '半徑 / 直徑'],
    ['QSELECT', '', '快速選取'], ['SELECTSIMILAR', '', '選取類似'], ['DATAEXTRACTION', '', '圖塊屬性擷取 → Excel'],
    ['ROTV / PLAN', '', '旋轉畫面對齊道路 / 轉回'], ['V / VIEW', '', '具名視圖'], ['LAYWALK', '', '逐一檢視圖層'], ['SCALECAL', '', '比例校正'],
    ['PUBLISH', '', '批次出圖：一次多張 PDF / PNG'], ['CRS', '', '座標系統 TWD97 / TWD67'], ['MKSHARE / MKLOAD', '', '分享 / 匯入量測資料'], ['REC / C / LE', '', '矩形 / 圓 / 引線（標註層）'], ['M / CO / E', '', '移動 / 複製 / 刪除標註'],
    ['MEA', '', '量長度（各段＋合計）'], ['OLEN', '', '物件長度（可累加）'], ['PLEN', '', '沿線長度'], ['PT', '', '點位 P1、P2…'], ['PTLIST', '', '點位表 / 定位座標'],
    ['DI / DIST', '', '量距離（M 多點累計）'], ['AA / AREA', '', '量面積，O 點選封閉物件'], ['ID', '', '點位座標'], ['LI / LIST', '', '列示物件資料'],
    ['TLEN', '', '選取物件的長度、面積統計（依圖層）'], ['BCOUNT', '', '圖塊數量統計'], ['FIND', '', '尋找圖面文字'],
    ['LA / LAYER', '', '圖層性質管理員（含各圖層總長）'], ['LAYOFF', '', '點物件關閉其圖層'], ['LAYISO', '', '只顯示選取物件的圖層'], ['LAYUNISO', '', '還原圖層'], ['LAYON', '', '開啟全部圖層'],
    ['PR', 'Ctrl+1', '特性選項板'], ['RL', '', '紅線標註'], ['RC / REVCLOUD', '', '修訂雲形標註'], ['MKT', '', '文字註記'], ['U', 'Ctrl+Z', '復原標註'],
    ['PLOT', 'Ctrl+P', '列印 / 存成 PDF'], ['PNGOUT', '', '匯出圖片'], ['DXFOUT', '', 'DWG 轉存 DXF'], ['MKDXF', '', '標註匯出成 DXF（同座標）'],
    ['UN / UNITS', '', '設定圖面單位'], ['OP', '', '選項（鎖點模式、游標）'], ['RE', '', '重生'],
  ];
  const d = dialog('使用說明', `<div class="helpdoc">
    <h3>基本操作</h3>
    <p>跟 AutoCAD 一樣：直接用鍵盤打指令縮寫，按 <code>Enter</code> 或 <code>空白鍵</code> 執行；空白鍵在指令列空著時會重複上一個指令。<code>Esc</code> 取消。點滑鼠右鍵等於 Enter。</p>
    <p><b>介面</b>：上方功能區分「常用、編輯、測量、道路管線、註解、檢視、輸出與說明」頁籤，雙按頁籤或按右側箭頭可縮小功能區。指令列浮在繪圖區下方，打字時會自動建議指令（可打中文搜尋，例如「面積」），↑↓ 選擇、Tab 或 Enter 執行。</p>
    <p><b>滑鼠</b>：滾輪縮放、按住中鍵拖曳平移、雙按中鍵縮放到實際範圍。左鍵點物件可選取；由左往右框選＝完全框住才選（藍色），由右往左＝碰到就選（綠色虛線）。雙按物件開啟特性。</p>
    <p><b>手機 / 平板</b>：單指拖曳平移、兩指縮放、點一下選取、<b>長按物件</b>看特性。iPhone / iPad 匯出的檔案會出現分享表單，選「儲存到檔案」即可。量測時點一下放點，會自動鎖點到端點、中點、交點等。</p>
    <p><b>輸入座標</b>：要求指定點時可打 <code>x,y</code>（絕對座標）、<code>@dx,dy</code>（相對座標）、<code>@距離&lt;角度</code>，或直接打一個數字沿游標方向。</p>
    <h3>量長度與點位（主要功能）</h3>
    <p><b>量長度 MEA</b>：連續點選，每段長度和合計都會標在圖上；U 復原上一點，Enter（或「完成」按鈕）結束。<br>
    <b>物件長度 OLEN</b>：點選管線、聚合線、弧、圓，直接得到整條長度，可連續點選累加。<br>
    <b>沿線長度 PLEN</b>：先點一條線，再點起點、終點（例如兩個人孔），量沿著線（含彎曲段）的長度，而不是直線距離。<br>
    <b>點位 PT</b>：連續點選，依序標示 P1、P2…，顯示 E / N 座標（公尺）；TWD97 圖面另外換算經緯度。<br>
    <b>匯入測量點 RTK</b>：匯入 RTK 匯出的 CSV / TXT（預設欄位：點號, E, N, 高程, 代碼），圖上顯示點號與高程，依代碼分色；點測量點看座標與高程，量測時可鎖點到測量點。「測量點表」可搜尋、依代碼篩選、匯出 CSV / DXF。<br>
    <b>樁號 STA</b>：點選中心線並輸入起點樁號，之後點任何位置顯示「0K+123.45　左 3.20 m」；輸入 G 可跳到指定樁號，R 反向，N 重選中心線。<br>
    <b>我的位置 GPS</b>：TWD97 圖面可用手機定位顯示目前位置（精度依手機約 3～10 m），可「記成點位」；需用 https 網址開啟。<br>
    <b>量測紀錄表 MLOG</b>：所有量測（長度、面積、樁號）整理成表，可複製到 Excel、匯出 CSV。<br>
    <b>點位表 PTLIST</b>：列出全部點位與相鄰點距離，可複製到 Excel、匯出 CSV、開 Google 地圖，或輸入 E,N 定位。</p>
    <h3>量測與單位</h3>
    <p>距離與面積會同時顯示圖面單位，以及換算的公尺、台尺、平方公尺、坪。圖面單位會從圖檔判斷，圖檔沒設定時依圖面大小推測，可在狀態列「單位」修改。</p>
    <p>F3 物件鎖點、F7 格線、F8 正交、F12 動態輸入（游標旁顯示提示、距離與角度）。量測結果會以紅色標註留在圖上，可用 U 復原，也會隨匯出圖片 / 列印一起輸出。</p>
    <h3>中文亂碼</h3>
    <p>舊版 DWG / DXF 常用 Big5。預設「自動」會判斷 Big5 或 UTF-8；如果還是亂碼，在狀態列「編碼」改選後會重新讀取。</p>
    <h3>指令一覽</h3>
    <table><tr><th>指令</th><th>快速鍵</th><th>說明</th></tr>${rows.map(r => `<tr><td><code>${r[0]}</code></td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</table>
    <h3>限制</h3>
    <p>只檢視模型空間；配置（圖紙空間）、3D 實體、OLE 物件與影像內容不顯示。字型以系統字型代替 SHX，字寬可能略有差異。圖檔只在本機處理，不會上傳到任何伺服器。</p>
    <h3>安裝成 App</h3>
    <p>iPhone / iPad：用 Safari 開啟，按「分享」→「加入主畫面」。Android / 電腦 Chrome、Edge：網址列的安裝圖示或選單「安裝應用程式」。安裝後沒有網路也能使用。</p>
  </div>`, `<span class="left"><button class="btn" data-docs>完整說明網頁（含圖解）</button></span><button class="btn" data-ok>關閉</button>`, { width: 700 });
  d.el.querySelector('[data-ok]').onclick = d.close;
  d.el.querySelector('[data-docs]').onclick = () => { d.close(); runCommand('DOCS'); };
}

// ---- 匯出 / 列印
function exportDialog(mode) {
  const isPrint = mode === 'print';
  if (isPrint) return printScaleDialog();
  const d = dialog(isPrint ? '列印 / 存成 PDF' : '匯出圖片', `
    <fieldset><legend>範圍</legend>
      <label class="row"><input type="radio" name="exR" value="view" checked> 目前畫面</label>
      <label class="row"><input type="radio" name="exR" value="ext"> 實際範圍（整張圖）</label></fieldset>
    <fieldset><legend>色彩</legend>
      <label class="row"><input type="radio" name="exC" value="mono" ${isPrint ? 'checked' : ''}> 白底黑線（單色列印）</label>
      <label class="row"><input type="radio" name="exC" value="light" ${isPrint ? '' : ''}> 白底彩色</label>
      <label class="row"><input type="radio" name="exC" value="cur" ${isPrint ? '' : 'checked'}> 目前背景</label></fieldset>
    <fieldset><legend>其他</legend>
      <label class="row"><input type="checkbox" id="exMk" checked> 包含紅線、量測等標註</label>
      <label class="row"><input type="checkbox" id="exLw" ${settings.lwt ? 'checked' : ''}> 顯示線寬</label>
      <label class="row">解析度 <select id="exRes"><option value="2000">一般（2000 px）</option><option value="3500" ${isPrint ? 'selected' : ''}>高（3500 px）</option><option value="6000">很高（6000 px）</option></select></label>
      ${isPrint ? `<label class="row">紙張方向 <select id="exOri"><option value="auto">自動</option><option value="landscape">橫向</option><option value="portrait">直向</option></select></label>` : ''}
    </fieldset>${isPrint ? '<p class="small muted">按「列印」後在列印視窗選擇印表機，或選「另存為 PDF」。</p>' : ''}`,
    `<button class="btn" data-go>${isPrint ? '列印' : '匯出 PNG'}</button><button class="btn" data-cancel>取消</button>`, { width: 380 });
  d.el.querySelector('[data-cancel]').onclick = d.close;
  d.el.querySelector('[data-go]').onclick = async () => {
    const range = d.el.querySelector('[name=exR]:checked').value;
    const color = d.el.querySelector('[name=exC]:checked').value;
    const withMk = d.el.querySelector('#exMk').checked;
    const lwt = d.el.querySelector('#exLw').checked;
    const res = +d.el.querySelector('#exRes').value;
    const ori = isPrint ? d.el.querySelector('#exOri').value : 'auto';
    d.close();
    const canvas = renderImage(range, color, withMk, lwt, res);
    if (!canvas) return;
    if (isPrint) printCanvas(canvas, ori);
    else canvas.toBlob((b) => {
      const w = canvas.width, h = canvas.height;
      canvas.width = canvas.height = 0; // 釋放記憶體（iOS 很重要）
      if (!b) { msg('匯出失敗：圖片太大，請改用較低解析度。', 'err'); return; }
      download(b, S.file.name.replace(/\.(dwg|dxf)$/i, '') + '.png'); msg(`已匯出 PNG（${w}×${h}）。`, 'res');
    }, 'image/png');
  };
}
function renderImage(range, color, withMk, lwt, res) {
  const D = S.D;
  let v, W, H;
  if (range === 'ext') {
    const e = D.ext; const w = e[2] - e[0], h = e[3] - e[1];
    const ar = w / Math.max(h, 1e-9);
    W = ar >= 1 ? res : Math.round(res * ar); H = ar >= 1 ? Math.round(res / ar) : res;
    W = Math.max(200, W); H = Math.max(200, H);
    const s = Math.min(W / (w * 1.04), H / (h * 1.04));
    v = { cx: (e[0] + e[2]) / 2, cy: (e[1] + e[3]) / 2, s };
  } else {
    const k = res / Math.max(S.W, S.H);
    W = Math.round(S.W * k); H = Math.round(S.H * k);
    v = { cx: S.view.cx, cy: S.view.cy, s: S.view.s * k };
  }
  const maxPx = S.ios ? 16e6 : 40e6; // iOS canvas 上限 16,777,216 像素
  if (W * H > maxPx) { const f = Math.sqrt(maxPx / (W * H)); W = Math.floor(W * f); H = Math.floor(H * f); v.s *= f; }
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const cx = c.getContext('2d');
  const T = color === 'mono' ? THEMES.print : color === 'light' ? THEMES.light : theme();
  const lineScale = Math.max(1, Math.min(W, H) / 1400);
  renderTo(cx, v, W, H, 1, { theme: T, sel: false, grid: false, lwt, lineScale });
  if (withMk) { cx.setTransform(1, 0, 0, 1, 0, 0); drawMarkups(cx, v, W, H, T, lineScale); }
  return c;
}

// ================================================================ 按比例列印
const PAPERS = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] };
const PRINT_MARGIN = 8;
const PSCALES = [50, 100, 200, 250, 300, 500, 600, 1000, 1200, 1500, 2000, 2500, 3000, 5000];
let printState = null;
function printScaleDialog() {
  const inLay = S.layout != null;
  const pfk = S.file ? S.file.name + ':' + S.file.size : '';
  if (printState && printState.fk !== pfk) Object.assign(printState, { win: null, center: null, range: 'view' }); // 換了圖檔：上一張圖的框選範圍不能沿用
  const st = printState = Object.assign({ paper: 'A3', ori: 'landscape', scale: inLay ? '1' : '500', custom: '', range: 'view', win: null, color: 'mono', mk: true, lwt: settings.lwt, dpi: 200, center: null }, printState || {}, inLay ? { range: 'paper', scale: '1' } : {});
  st.fk = pfk;
  if (!inLay && st.range === 'paper') st.range = 'view';
  const d = dialog('列印 / 存成 PDF', `
    <div class="grid2" style="grid-template-columns:1fr 1fr;gap:6px 14px">
      <label class="row">紙張 <select id="prP">${Object.keys(PAPERS).map(k => `<option ${k === st.paper ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <label class="row">方向 <select id="prO"><option value="landscape" ${st.ori === 'landscape' ? 'selected' : ''}>橫向</option><option value="portrait" ${st.ori === 'portrait' ? 'selected' : ''}>直向</option></select></label>
      <label class="row">比例 <select id="prS"><option value="fit">符合紙張</option>${inLay ? '<option value="1">1:1（配置）</option>' : ''}${PSCALES.map(n => `<option value="${n}">1:${n}</option>`).join('')}<option value="custom">自訂…</option></select></label>
      <label class="row" id="prCw" hidden>1: <input type="number" id="prC" min="1" step="any" style="width:90px" value="${st.custom}"></label>
    </div>
    <fieldset><legend>範圍</legend>
      ${inLay ? '<label class="row"><input type="radio" name="prR" value="paper" checked> 整張配置圖紙</label>' : `
      <label class="row"><input type="radio" name="prR" value="view" ${st.range === 'view' ? 'checked' : ''}> 目前畫面中心</label>
      <label class="row"><input type="radio" name="prR" value="ext" ${st.range === 'ext' ? 'checked' : ''}> 實際範圍（整張圖）</label>
      <label class="row"><input type="radio" name="prR" value="win" ${st.range === 'win' ? 'checked' : ''}> 框選範圍 <button class="btn" id="prWin" type="button">${st.win ? '重新框選' : '框選…'}</button></label>
      <label class="row"><input type="radio" name="prR" value="center" ${st.range === 'center' ? 'checked' : ''}> 拖曳圖框 <button class="btn" id="prMove" type="button">在圖上放置…</button></label>`}
    </fieldset>
    <fieldset><legend>輸出</legend>
      <label class="row">色彩 <select id="prCol"><option value="mono">白底黑線</option><option value="light">白底彩色</option></select></label>
      <label class="row"><input type="checkbox" id="prMk" ${st.mk ? 'checked' : ''}> 包含標註</label>
      <label class="row"><input type="checkbox" id="prLw" ${st.lwt ? 'checked' : ''}> 顯示線寬</label>
      <label class="row">品質 <select id="prD"><option value="150">草稿 150 dpi</option><option value="200">一般 200 dpi</option><option value="300">高 300 dpi</option></select></label>
    </fieldset>
    <div id="prInfo" class="small" style="margin-top:6px"></div>
    <p class="small muted">畫面上的橘色框是列印範圍。按「列印」後選印表機，或「另存為 PDF」；印表機請選「實際大小 / 100%」才會符合比例。</p>`,
    `<button class="btn" data-go>列印</button><button class="btn" data-cancel>取消</button>`, { width: 440, onClose: () => { S.ovHook = null; drawOverlay(); } });
  const q = (x) => d.el.querySelector(x);
  q('#prS').value = st.scale; q('#prCol').value = st.color; q('#prD').value = String(st.dpi);
  const read = () => {
    st.paper = q('#prP').value; st.ori = q('#prO').value; st.scale = q('#prS').value; st.custom = q('#prC').value;
    st.range = d.el.querySelector('[name=prR]:checked')?.value || st.range; st.color = q('#prCol').value; st.mk = q('#prMk').checked; st.lwt = q('#prLw').checked; st.dpi = +q('#prD').value;
    q('#prCw').hidden = st.scale !== 'custom';
  };
  const update = () => {
    read();
    const job = printJob(st);
    if (!job) { q('#prInfo').textContent = '請先框選範圍。'; S.ovHook = null; drawOverlay(); return; }
    q('#prInfo').innerHTML = `比例 <b>${job.label}</b>　紙張 ${st.paper} ${st.ori === 'landscape' ? '橫' : '直'}（可印 ${job.pw}×${job.ph} mm）${inLay ? '' : '　圖上範圍 ' + lenShort(job.ww) + ' × ' + lenShort(job.wh)}${job.capped ? '<br><span style="color:#e8a33d">影像過大，已自動降低解析度。</span>' : ''}`;
    S.ovHook = (c) => {
      const cs = job.corners.map(p => toScreen(p[0], p[1]));
      c.strokeStyle = '#ff9f1a'; c.lineWidth = 2; c.setLineDash([8, 5]);
      c.beginPath(); cs.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath(); c.stroke(); c.setLineDash([]);
      c.fillStyle = 'rgba(255,159,26,.06)'; c.fill();
    };
    drawOverlay();
  };
  d.el.addEventListener('change', update); d.el.addEventListener('input', update);
  update(); d.place();
  q('[data-cancel]').onclick = d.close;
  q('#prWin')?.addEventListener('click', () => { read(); d.close(); runCommand('PLOTWIN'); });
  q('#prMove')?.addEventListener('click', () => { read(); d.close(); runCommand('PLOTMOVE'); });
  q('[data-go]').onclick = () => {
    read();
    const job = printJob(st); if (!job) { msg('請先框選範圍。', 'err'); return; }
    d.close();
    const canvas = renderPrint(job, st);
    printCanvas(canvas, st.ori, { w: job.pw, h: job.ph, paper: st.paper });
    msg(`列印：${st.paper} ${st.ori === 'landscape' ? '橫向' : '直向'}，比例 ${job.label}。印表機請選「實際大小」。`, 'res');
  };
}
def('PLOTWIN', [], async () => {
  const st = printState;
  try {
    const a = await getPoint('列印範圍 — 指定第一個角點:'); if (!a) return;
    S.rubber = (c, p) => { const A2 = toScreen(a[0], a[1]), B = toScreen(p[0], p[1]); c.strokeStyle = '#ff9f1a'; c.lineWidth = 2; c.setLineDash([6, 4]); c.strokeRect(Math.min(A2[0], B[0]), Math.min(A2[1], B[1]), Math.abs(B[0] - A2[0]), Math.abs(B[1] - A2[1])); };
    const b = await getPoint('指定對角點:'); if (!b) return;
    st.win = [a, b]; st.range = 'win';
  } finally { setTimeout(printScaleDialog, 0); }
});
def('PLOTMOVE', [], async () => {
  const st = printState;
  try {
    S.rubber = (c, p) => { const j = printJob(Object.assign({}, st, { range: 'center', center: p })); if (!j) return; const cs = j.corners.map(x => toScreen(x[0], x[1])); c.strokeStyle = '#ff9f1a'; c.lineWidth = 2; c.setLineDash([8, 5]); c.beginPath(); cs.forEach((x, i) => i ? c.lineTo(x[0], x[1]) : c.moveTo(x[0], x[1])); c.closePath(); c.stroke(); };
    const p = await getPoint('點選列印圖框的中心（可先平移、縮放畫面）:', { noSnap: true }); if (!p) return;
    st.center = p; st.range = 'center';
  } finally { setTimeout(printScaleDialog, 0); }
});

// ================================================================ 批次出圖（一次多張）
// 頁面：{ kind:'model', cx, cy, r, name } 或 { kind:'layout', li, name }
let pubPages = [];
const pubKey = () => 'pub:' + S.file.name + ':' + S.file.size;
function pubSettings() {
  return Object.assign({ paper: 'A3', ori: 'landscape', scale: '500', custom: '', color: 'mono', mk: true, lwt: settings.lwt, dpi: 200, overlap: 10, title: true }, A.store.get('pubSet', {}));
}
function pageJob(st, pg) {
  let [pw, ph] = PAPERS[st.paper]; if (st.ori === 'portrait') [pw, ph] = [ph, pw];
  pw -= 2 * PRINT_MARGIN; ph -= 2 * PRINT_MARGIN;
  const D = S.D;
  let cx, cy, r = 0, upm, label;
  if (pg.kind === 'layout') {
    const L = D.layoutSets[pg.li]; if (!L || L.empty) return null;
    const p = L.paper || L.ext; cx = (p[0] + p[2]) / 2; cy = (p[1] + p[3]) / 2;
    const bw = p[2] - p[0], bh = p[3] - p[1];
    const fitU = Math.max(bw / pw, bh / ph) * 1.0;
    upm = fitU <= 1.0001 ? 1 : fitU; label = upm === 1 ? '1:1（配置）' : '符合紙張';
  } else {
    cx = pg.cx; cy = pg.cy; r = pg.r || 0;
    const N = pg.fw ? pg.fw * LENK() * 1000 / PAPERS[st.paper][0] : st.scale === 'custom' ? parseFloat(st.custom) : +st.scale; // 圖框頁：比例由圖框寬度決定
    if (!(N > 0)) return null;
    upm = N / 1000 / LENK(); label = `1:${(+N.toFixed(2)).toLocaleString()}`;
  }
  const c = Math.cos(r), n = Math.sin(r), ww = pw * upm, wh = ph * upm;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + c * a * ww / 2 - n * b * wh / 2, cy + n * a * ww / 2 + c * b * wh / 2]);
  let pxmm = st.dpi / 25.4, W = Math.round(pw * pxmm), H = Math.round(ph * pxmm);
  const maxPx = S.ios ? 16e6 : 60e6;
  if (W * H > maxPx) { const f = Math.sqrt(maxPx / (W * H)); W = Math.floor(W * f); H = Math.floor(H * f); pxmm *= f; }
  return { pw, ph, upm, ww, wh, cx, cy, r, W, H, pxmm, label, corners, li: pg.kind === 'layout' ? pg.li : null };
}
def('PUBLISH', ['批次出圖', '多張輸出', 'BATCHPLOT', 'PUB'], async () => publishDialog());
function publishDialog() {
  const D = S.D;
  const st = pubSettings();
  if (!pubPages.length || pubPages._file !== pubKey()) { pubPages = A.store.get(pubKey(), []); pubPages._file = pubKey(); }
  const savePages = () => { const a = pubPages.map(p => ({ ...p })); A.store.set(pubKey(), a); };
  const layouts = D.layoutSets.map((L, i) => [i, L]).filter(([, L]) => !L.empty);
  const views = A.store.get('views:' + S.file.name + ':' + S.file.size, []);
  const d = dialog('批次出圖（一次多張）', `
    <div class="grid2" style="grid-template-columns:1fr 1fr 1fr;gap:6px 12px">
      <label class="row">紙張 <select id="pbP">${Object.keys(PAPERS).map(k => `<option ${k === st.paper ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <label class="row">方向 <select id="pbO"><option value="landscape">橫向</option><option value="portrait">直向</option></select></label>
      <label class="row">比例 <select id="pbS">${PSCALES.map(n => `<option value="${n}">1:${n}</option>`).join('')}<option value="custom">自訂…</option></select></label>
      <label class="row" id="pbCw" hidden>1: <input type="number" id="pbC" min="1" step="any" style="width:80px" value="${esc(st.custom)}"></label>
      <label class="row">色彩 <select id="pbCol"><option value="mono">白底黑線</option><option value="light">白底彩色</option></select></label>
      <label class="row">品質 <select id="pbD"><option value="150">150 dpi</option><option value="200">200 dpi</option><option value="300">300 dpi</option></select></label>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:12px;margin:4px 0 8px">
      <label class="row" style="margin:0"><input type="checkbox" id="pbMk" ${st.mk ? 'checked' : ''}> 包含標註</label>
      <label class="row" style="margin:0"><input type="checkbox" id="pbLw" ${st.lwt ? 'checked' : ''}> 線寬</label>
      <label class="row" style="margin:0"><input type="checkbox" id="pbT" ${st.title ? 'checked' : ''}> 圖面左下標示頁名</label>
    </div>
    <fieldset><legend>加入圖紙</legend>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        <button class="btn" type="button" data-add="along" title="點一條道路中心線或管線，依比例自動切成多張，每張轉正對齊線">沿線自動分張…</button>
        <button class="btn" type="button" data-add="grid" title="把整張圖依比例切成格狀多張">整張圖格狀分張</button>
        <button class="btn" type="button" data-add="place" title="在圖上一張一張點選圖框中心">在圖上放圖框…</button>
        <button class="btn" type="button" data-add="frame" title="自動找出圖上的圖框，每個圖框一張，比例由圖框大小決定">依圖框出圖</button>
        <button class="btn" type="button" data-add="view">目前畫面</button>
        ${views.length ? `<button class="btn" type="button" data-add="views">具名視圖（${views.length}）</button>` : ''}
        ${layouts.length ? `<button class="btn" type="button" data-add="layouts">所有配置（${layouts.length}）</button>` : ''}
      </div>
      <label class="row" style="margin-top:6px">沿線分張重疊 <input type="number" id="pbOv" min="0" max="40" step="1" style="width:60px" value="${st.overlap}"> mm（紙面）</label>
    </fieldset>
    <div class="tablebox" style="max-height:28vh;margin-top:8px"><table class="ltab" id="pbTab"></table></div>
    <div id="pbInfo" class="small" style="margin-top:6px"></div>
    <p class="small muted" style="margin:4px 0 0">畫面上橘色框是每張的範圍。「列印 / PDF」會一次出成多頁，在列印視窗選「另存為 PDF」就是一份多頁 PDF；印表機請選「實際大小」。</p>`,
    `<span class="left"><button class="btn" data-a="clear">清空</button><button class="btn" data-a="png">匯出 PNG（ZIP）</button></span><button class="btn" data-cancel>關閉</button><button class="btn" data-go>列印 / PDF</button>`,
    { width: 640, onClose: () => { S.ovHook = null; drawOverlay(); } });
  const q = (x) => d.el.querySelector(x);
  q('#pbO').value = st.ori; q('#pbS').value = st.scale; q('#pbCol').value = st.color; q('#pbD').value = String(st.dpi);
  const read = () => {
    Object.assign(st, { paper: q('#pbP').value, ori: q('#pbO').value, scale: q('#pbS').value, custom: q('#pbC').value, color: q('#pbCol').value, dpi: +q('#pbD').value, mk: q('#pbMk').checked, lwt: q('#pbLw').checked, title: q('#pbT').checked, overlap: Math.max(0, +q('#pbOv').value || 0) });
    q('#pbCw').hidden = st.scale !== 'custom';
    A.store.set('pubSet', st);
  };
  const draw = () => {
    read();
    q('#pbTab').innerHTML = pubPages.length ? `<tr><th>#</th><th>名稱</th><th>內容</th><th></th></tr>` + pubPages.map((p, i) => `<tr class="click" data-i="${i}"><td class="num">${i + 1}</td><td><input type="text" data-name="${i}" value="${esc(p.name || '')}" style="width:100%;min-width:120px"></td><td class="muted">${p.kind === 'layout' ? '配置 ' + esc(D.layoutSets[p.li]?.name || '') : (p.r ? '模型・旋轉 ' + (p.r * 180 / Math.PI).toFixed(1) + '°' : '模型')}</td><td class="c" style="white-space:nowrap"><button class="ibtn" data-up="${i}" title="上移">↑</button><button class="ibtn" data-dn="${i}" title="下移">↓</button><button class="ibtn" data-del="${i}" title="刪除">×</button></td></tr>`).join('')
      : '<tr><td class="muted">還沒有圖紙。用上面的按鈕加入，例如「沿線自動分張」。</td></tr>';
    const jobs = pubPages.map(p => pageJob(st, p));
    q('#pbInfo').textContent = pubPages.length ? `共 ${pubPages.length} 張，${st.paper} ${st.ori === 'landscape' ? '橫向' : '直向'}${pubPages.some(p => !p.fw && p.kind !== 'layout') ? '，比例 1:' + (st.scale === 'custom' ? st.custom : st.scale) : ''}${pubPages.some(p => p.fw) ? '，圖框頁依圖框比例 ' + [...new Set(jobs.filter((j, i) => j && pubPages[i].fw).map(j => j.label))].slice(0, 4).join('、') : ''}${pubPages.some(p => p.kind === 'layout') ? '，配置頁 1:1' : ''}。` : '';
    S.ovHook = S.layout != null ? null : (c) => {
      jobs.forEach((j, i) => {
        if (!j || pubPages[i].kind !== 'model') return;
        const cs = j.corners.map(p => toScreen(p[0], p[1]));
        c.strokeStyle = '#ff9f1a'; c.lineWidth = 2; c.setLineDash([8, 5]);
        c.beginPath(); cs.forEach((p, k) => k ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath(); c.stroke(); c.setLineDash([]);
        c.fillStyle = 'rgba(255,159,26,.05)'; c.fill();
        const m = [(cs[0][0] + cs[2][0]) / 2, (cs[0][1] + cs[2][1]) / 2];
        c.font = 'bold 14px sans-serif'; const t = String(i + 1); const w = c.measureText(t).width + 12;
        c.fillStyle = '#ff9f1a'; c.fillRect(m[0] - w / 2, m[1] - 10, w, 20); c.fillStyle = '#000'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(t, m[0], m[1]); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
      });
    };
    drawOverlay();
    d.place();
  };
  draw();
  d.el.addEventListener('change', (e) => { if (e.target.dataset.name != null) { pubPages[+e.target.dataset.name].name = e.target.value; savePages(); return; } draw(); });
  q('#pbTab').addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.del != null) { pubPages.splice(+t.dataset.del, 1); savePages(); draw(); return; }
    if (t.dataset.up != null || t.dataset.dn != null) {
      const i = +(t.dataset.up ?? t.dataset.dn), j = i + (t.dataset.up != null ? -1 : 1);
      if (j < 0 || j >= pubPages.length) return;
      [pubPages[i], pubPages[j]] = [pubPages[j], pubPages[i]]; savePages(); draw(); return;
    }
    if (t.tagName === 'INPUT') return;
    const r = t.closest('[data-i]'); if (!r) return;
    const p = pubPages[+r.dataset.i], j = pageJob(st, p); if (!j) return;
    if (p.kind === 'layout') { setLayout(p.li); return; }
    if (S.layout != null) setLayout(null);
    pushView(); Object.assign(S.view, { cx: p.cx, cy: p.cy, r: p.r || 0, s: Math.min(S.W / j.ww, S.H / j.wh) * 0.9 }); updateViewDecor(); requestRender();
  });
  const addPages = (arr) => { for (const p of arr) pubPages.push(p); savePages(); draw(); msg(`已加入 ${arr.length} 張，共 ${pubPages.length} 張。`); };
  q('fieldset').addEventListener('click', (e) => {
    const a = e.target.closest('[data-add]')?.dataset.add; if (!a) return;
    read();
    const base = pubPages.length;
    if (a === 'frame') {
      if (S.layout != null) setLayout(null); const fr = findFrames().slice(0, 200); if (!fr.length) { msg(`模型空間找不到圖框。${S.D.layoutSets?.length ? '這張圖有配置，可以改按「所有配置」；或' : '請'}先用「加入圖框」（圖框要是一個圖塊或封閉的長方形）。`, 'err'); return; }
      const pp = fr.find(f => f.paper && PAPERS[f.paper])?.paper; if (pp) q('#pbP').value = pp; q('#pbO').value = fr[0].w >= fr[0].h ? 'landscape' : 'portrait'; q('#pbT').checked = false; read();
      for (let i = pubPages.length - 1; i >= 0; i--) if (pubPages[i].fw) pubPages.splice(i, 1);
      addPages(fr.map((f, i) => ({ kind: 'model', cx: f.cx, cy: f.cy, r: f.r, fw: Math.max(f.w, f.h), name: f.name || `圖框 ${i + 1}` })));
    }
    else if (a === 'view') { if (S.layout != null) addPages([{ kind: 'layout', li: S.layout, name: D.layoutSets[S.layout].name }]); else addPages([{ kind: 'model', cx: S.view.cx, cy: S.view.cy, r: S.view.r || 0, name: `第 ${base + 1} 張` }]); }
    else if (a === 'views') addPages(views.map(v => v.layout != null ? { kind: 'layout', li: v.layout, name: v.name } : { kind: 'model', cx: v.cx, cy: v.cy, r: v.r || 0, name: v.name }));
    else if (a === 'layouts') addPages(layouts.map(([i, L]) => ({ kind: 'layout', li: i, name: L.name })));
    else if (a === 'grid') {
      const j0 = pageJob(st, { kind: 'model', cx: 0, cy: 0, r: 0 }); if (!j0) { msg('比例錯誤。', 'err'); return; }
      const e2 = D.ext, nx = Math.max(1, Math.ceil((e2[2] - e2[0]) / j0.ww)), ny = Math.max(1, Math.ceil((e2[3] - e2[1]) / j0.wh));
      if (nx * ny > 60) { msg(`這個比例要 ${nx * ny} 張，太多了，請改用較小的比例（例如 1:${(+st.scale || 500) * 2}）或沿線分張。`, 'err'); return; }
      const ox = (e2[0] + e2[2]) / 2 - nx * j0.ww / 2, oy = (e2[1] + e2[3]) / 2 + ny * j0.wh / 2;
      const arr = [];
      for (let yi = 0; yi < ny; yi++) for (let xi = 0; xi < nx; xi++) {
        const cx = ox + (xi + 0.5) * j0.ww, cy = oy - (yi + 0.5) * j0.wh;
        if (!gridHasContent(cx, cy, j0.ww, j0.wh)) continue;
        arr.push({ kind: 'model', cx, cy, r: 0, name: `第 ${base + arr.length + 1} 張` });
      }
      addPages(arr);
    }
    else if (a === 'along' || a === 'place') { d.close(); runCommand(a === 'along' ? 'PUBALONG' : 'PUBPLACE'); }
  });
  q('[data-cancel]').onclick = d.close;
  d.el.querySelector('.dlg-foot').addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'clear') { pubPages.length = 0; savePages(); draw(); return; }
    if (a === 'png') { read(); d.close(); await publishRun(st, 'png'); }
  });
  q('[data-go]').onclick = async () => { read(); d.close(); await publishRun(st, 'print'); };
}
function gridHasContent(cx, cy, w, h) {
  const D = S.D, x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
  for (const t of D.tiles) {
    const b = t.bb; if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) continue;
    for (const i of t.prims) { const k = 4 * i; if (D.pb[k + 2] >= x0 && D.pb[k] <= x1 && D.pb[k + 3] >= y0 && D.pb[k + 1] <= y1 && !layerHidden(D.pl[i])) return true; }
  }
  return false;
}
def('PUBALONG', [], async () => {
  const st = pubSettings();
  try {
    if (pubPages._file !== pubKey()) { pubPages = A.store.get(pubKey(), []); pubPages._file = pubKey(); }
    const r = await ask('select', '沿線分張 — 點選道路中心線或管線（聚合線、線、弧）:', { single: true, immediate: true, enterNull: true });
    if (!r || !r.length) return;
    const at = S.lastClick || [0, 0];
    const pi = pickPrimOfEnt(r[0], at[0], at[1]);
    S.sel.clear(); updateSelectionUI();
    if (pi < 0) { msg('請點選線條。', 'err'); return; }
    // 同一物件的多段（例如含弧的聚合線）串起來
    const path = (S.D.sta && S.D.sta.e === r[0]) ? S.D.sta.path : entPath(r[0], pi);
    const total = path.cum[path.cum.length - 1];
    const j0 = pageJob(st, { kind: 'model', cx: 0, cy: 0, r: 0 }); if (!j0) { msg('比例錯誤。', 'err'); return; }
    const ov = st.overlap * j0.upm;
    const step = Math.max(j0.ww * 0.2, j0.ww - ov);
    const n = Math.max(1, Math.ceil((total - ov) / step));
    if (n > 80) { msg(`沿線要 ${n} 張，太多了，請改用較小的比例。`, 'err'); return; }
    const at2 = (s) => { const sp = subPath(path, 0, Math.max(0, Math.min(total, s))); return sp[sp.length - 1]; };
    const pages = [];
    const L = S.D.sta && S.D.sta.e === r[0] ? S.D.sta : null;
    const start = (total - (n - 1) * step - j0.ww) / 2; // 置中
    for (let i = 0; i < n; i++) {
      const s1 = start + i * step, s2 = s1 + j0.ww, sm = (s1 + s2) / 2;
      const a = at2(s1), b = at2(s2), m = at2(sm);
      // 圖框中心：取該段線的外框中心（以弦方向）
      let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (Math.cos(ang) < 0) ang += Math.PI; // 不要上下顛倒
      ang = Math.atan2(Math.sin(ang), Math.cos(ang));
      const seg = subPath(path, Math.max(0, s1), Math.min(total, s2));
      const c = Math.cos(ang), sn = Math.sin(ang);
      let w0 = Infinity, w1 = -Infinity; for (const p of seg) { const w = -sn * (p[0] - m[0]) + c * (p[1] - m[1]); w0 = Math.min(w0, w); w1 = Math.max(w1, w); }
      const wc = (w0 + w1) / 2;
      const cx = m[0] - sn * wc, cy = m[1] + c * wc;
      let name = `第 ${pubPages.length + i + 1} 張`;
      if (L) { const k = LENK(); const f = (x) => fmtSta(L.s0 + (L.rev ? L.total - x : x) * k); const A1 = f(Math.max(0, s1)), B1 = f(Math.min(total, s2)); name = L.rev ? `${B1}～${A1}` : `${A1}～${B1}`; }
      pages.push({ kind: 'model', cx, cy, r: ang, name });
    }
    for (const p of pages) pubPages.push(p);
    A.store.set(pubKey(), pubPages.map(p => ({ ...p })));
    msg(`沿線長 ${lenShort(total)}，比例 1:${st.scale === 'custom' ? st.custom : st.scale}，分成 ${n} 張（重疊 ${st.overlap} mm）。`, 'res');
  } finally { setTimeout(publishDialog, 0); }
});
function entPath(e, pi) {
  // 把同一物件的所有線段（依頭尾相接）串成一條路徑；接不上就只用點到的那一段
  const D = S.D, list = [];
  for (let i = 0; i < D.pk.length; i++) if (D.pe[i] === e && D.pk[i] !== 1 && D.pk[i] !== 3) list.push(i);
  let path = pathOfPrim(pi);
  if (list.length > 1) {
    let pts = path.pts.slice(); const used = new Set([pi]); let grown = true;
    const close = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6 * (1 + Math.abs(p[0]) + Math.abs(p[1]));
    while (grown) {
      grown = false;
      for (const i of list) {
        if (used.has(i)) continue; const pp = pathOfPrim(i).pts;
        if (close(pts[pts.length - 1], pp[0])) { pts = pts.concat(pp.slice(1)); used.add(i); grown = true; }
        else if (close(pts[pts.length - 1], pp[pp.length - 1])) { pts = pts.concat(pp.slice(0, -1).reverse()); used.add(i); grown = true; }
        else if (close(pts[0], pp[pp.length - 1])) { pts = pp.slice(0, -1).concat(pts); used.add(i); grown = true; }
        else if (close(pts[0], pp[0])) { pts = pp.slice(1).reverse().concat(pts); used.add(i); grown = true; }
      }
    }
    const cum = [0]; for (let j = 1; j < pts.length; j++) cum.push(cum[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
    path = { pts, cum };
  }
  return path;
}
def('PUBPLACE', [], async () => {
  const st = pubSettings();
  try {
    if (pubPages._file !== pubKey()) { pubPages = A.store.get(pubKey(), []); pubPages._file = pubKey(); }
    let n = 0;
    for (; ;) {
      S.rubber = (c, p) => { const j = pageJob(st, { kind: 'model', cx: p[0], cy: p[1], r: S.view.r || 0 }); if (!j) return; const cs = j.corners.map(x => toScreen(x[0], x[1])); c.strokeStyle = '#ff9f1a'; c.lineWidth = 2; c.setLineDash([8, 5]); c.beginPath(); cs.forEach((x, i) => i ? c.lineTo(x[0], x[1]) : c.moveTo(x[0], x[1])); c.closePath(); c.stroke(); };
      S.ovHook = (c) => { for (const p of pubPages) { if (p.kind !== 'model') continue; const j = pageJob(st, p); if (!j) continue; const cs = j.corners.map(x => toScreen(x[0], x[1])); c.strokeStyle = '#ff9f1a'; c.lineWidth = 1.5; c.setLineDash([]); c.beginPath(); cs.forEach((x, i) => i ? c.lineTo(x[0], x[1]) : c.moveTo(x[0], x[1])); c.closePath(); c.stroke(); } };
      const p = await getPoint(`點選第 ${pubPages.length + 1} 張圖框中心（可平移、縮放；旋轉畫面可轉圖框）<完成>:`, { noSnap: true });
      if (!p) break;
      pubPages.push({ kind: 'model', cx: p[0], cy: p[1], r: S.view.r || 0, name: `第 ${pubPages.length + 1} 張` }); n++;
      A.store.set(pubKey(), pubPages.map(x => ({ ...x })));
    }
    if (n) msg(`已放置 ${n} 張圖框。`);
  } finally { S.ovHook = null; setTimeout(publishDialog, 0); }
});
async function publishRun(st, mode) {
  if (!pubPages.length) { msg('沒有圖紙可以輸出。', 'err'); return; }
  const jobs = pubPages.map(p => pageJob(st, p));
  if (jobs.some(j => !j)) { msg('比例設定錯誤。', 'err'); return; }
  const base = S.file.name.replace(/\.(dwg|dxf)$/i, '');
  const blobs = [];
  for (let i = 0; i < jobs.length; i++) {
    loading(true, `出圖中… ${i + 1} / ${jobs.length}`);
    await new Promise(r => setTimeout(r, 0));
    const j = jobs[i]; j.frame = !!pubPages[i].fw; if (st.title && !j.frame) j.title = `${pubPages[i].name || '第 ' + (i + 1) + ' 張'}　（${i + 1}/${jobs.length}）`;
    const c = renderPrint(j, st);
    const b = await new Promise(r => c.toBlob(r, 'image/png'));
    c.width = c.height = 0;
    if (!b) { loading(false); msg(`第 ${i + 1} 張產生失敗（影像太大），請降低品質。`, 'err'); return; }
    blobs.push(b);
  }
  loading(false);
  if (mode === 'png') {
    const names = blobs.map((b, i) => `${base}_${String(i + 1).padStart(2, '0')}_${(pubPages[i].name || '').replace(/[\\/:*?"<>|～~\s]+/g, '_').replace(/^_+|_+$/g, '')}.png`.replace(/_\.png$/, '.png'));
    if (S.ios && navigator.canShare) {
      const files = blobs.map((b, i) => new File([b], names[i], { type: 'image/png' }));
      if (navigator.canShare({ files })) {
        const d = dialog('圖檔已準備好', `<p style="margin:0">${files.length} 張 PNG。按「儲存 / 分享」後選「儲存影像」或「儲存到檔案」。</p>`, `<button class="btn" data-zip>下載 ZIP</button><button class="btn" data-ok>儲存 / 分享</button>`, { width: 360 });
        d.el.querySelector('[data-ok]').onclick = async () => { try { await navigator.share({ files }); d.close(); } catch (e) { if (e?.name !== 'AbortError') msg('分享失敗：' + e.message, 'err'); } };
        d.el.querySelector('[data-zip]').onclick = async () => { anchorDownload(await makeZip(blobs, names), base + '_批次出圖.zip'); d.close(); };
        return;
      }
    }
    anchorDownload(await makeZip(blobs, names), base + '_批次出圖.zip');
    msg(`已匯出 ${blobs.length} 張 PNG（ZIP）。`, 'res');
    return;
  }
  // 多頁列印 → 另存 PDF
  const area = A.$('#printArea');
  for (const u of area._urls || []) URL.revokeObjectURL(u);
  const urls = blobs.map(b => URL.createObjectURL(b)); area._urls = urls;
  const j0 = jobs[0], o = st.ori;
  area.innerHTML = `<style>@page{size:${st.paper} ${o};margin:${PRINT_MARGIN}mm}#printArea img{display:block;width:${j0.pw}mm!important;height:${j0.ph}mm!important;max-width:none!important;max-height:none!important;break-after:page;page-break-after:always}#printArea img:last-child{break-after:auto;page-break-after:auto}</style>` + urls.map((u, i) => `<img src="${u}" alt="第 ${i + 1} 張">`).join('');
  await Promise.all([...area.querySelectorAll('img')].map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
  setTimeout(() => {
    try { window.print(); } catch { msg('此環境無法列印，請改用「匯出 PNG（ZIP）」。', 'err'); }
  }, 60);
  msg(`批次出圖：${blobs.length} 張，${st.paper} ${o === 'landscape' ? '橫向' : '直向'}。在列印視窗選「另存為 PDF」即得多頁 PDF；印表機請選「實際大小」。`, 'res');
}
// 簡易 ZIP（不壓縮；PNG 本身已壓縮）
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function makeZip(blobs, names) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const now = new Date(), dt = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)), dd = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate());
  for (let i = 0; i < blobs.length; i++) {
    const data = new Uint8Array(await blobs[i].arrayBuffer()), nm = enc.encode(names[i]), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dt, true); h.setUint16(12, dd, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    parts.push(h, nm, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dt, true); c.setUint16(14, dd, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(c, nm);
    off += 30 + nm.length + data.length;
  }
  const csize = central.reduce((a, x) => a + (x.byteLength ?? x.length), 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, blobs.length, true); e.setUint16(10, blobs.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e], { type: 'application/zip' });
}

function printJob(st) {
  const inLay = S.layout != null, D = S.D;
  let [pw, ph] = PAPERS[st.paper]; if (st.ori === 'portrait') [pw, ph] = [ph, pw];
  pw -= 2 * PRINT_MARGIN; ph -= 2 * PRINT_MARGIN;
  const r = inLay ? 0 : (S.view.r || 0);
  const c = Math.cos(r), n = Math.sin(r);
  // 範圍（以畫面方向的 u/w 軸）
  let cx, cy, bw = null, bh = null;
  const fitBox = (pts) => { const us = pts.map(p => c * p[0] + n * p[1]), ws = pts.map(p => -n * p[0] + c * p[1]); const u0 = Math.min(...us), u1 = Math.max(...us), w0 = Math.min(...ws), w1 = Math.max(...ws); const uc = (u0 + u1) / 2, wc = (w0 + w1) / 2; cx = c * uc - n * wc; cy = n * uc + c * wc; bw = u1 - u0; bh = w1 - w0; };
  if (inLay) { const L = D.layoutSets[S.layout], p = L.paper || L.ext; fitBox([[p[0], p[1]], [p[2], p[3]]]); }
  else if (st.range === 'ext') { const e = D.ext; fitBox([[e[0], e[1]], [e[2], e[1]], [e[2], e[3]], [e[0], e[3]]]); }
  else if (st.range === 'win') { if (!st.win) return null; const [a, b] = st.win; fitBox([a, b, [a[0], b[1]], [b[0], a[1]]]); }
  else if (st.range === 'center' && st.center) { [cx, cy] = st.center; bw = S.W / S.view.s; bh = S.H / S.view.s; } // 「符合紙張」時以目前畫面大小為準
  else { cx = S.view.cx; cy = S.view.cy; bw = S.W / S.view.s; bh = S.H / S.view.s; }
  // 每公釐紙面 = 多少圖面單位
  let upm, label;
  if (st.scale === 'fit' || (st.range === 'view' && st.scale === 'fit')) {
    upm = Math.max(bw / pw, bh / ph) * 1.02; const N = upm * (inLay ? 1 : LENK() * 1000); label = inLay ? `符合紙張（約 1:${fmtN(N, 2)}）` : `符合紙張（約 1:${Math.round(N).toLocaleString()}）`;
  } else {
    const N = st.scale === 'custom' ? parseFloat(st.custom) : +st.scale;
    if (!(N > 0)) return null;
    upm = inLay ? N : N / 1000 / LENK(); label = `1:${N.toLocaleString()}`;
  }
  const ww = pw * upm, wh = ph * upm;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + c * a * ww / 2 - n * b * wh / 2, cy + n * a * ww / 2 + c * b * wh / 2]);
  let pxmm = st.dpi / 25.4, W = Math.round(pw * pxmm), H = Math.round(ph * pxmm), capped = false;
  const maxPx = S.ios ? 16e6 : 60e6;
  if (W * H > maxPx) { const f = Math.sqrt(maxPx / (W * H)); W = Math.floor(W * f); H = Math.floor(H * f); pxmm *= f; capped = true; }
  return { pw, ph, upm, ww, wh, cx, cy, r, W, H, pxmm, label, corners, capped };
}
function renderPrint(job, st) {
  const c = document.createElement('canvas'); c.width = job.W; c.height = job.H;
  const cx = c.getContext('2d');
  const T = st.color === 'mono' ? THEMES.print : THEMES.light;
  const v = { cx: job.cx, cy: job.cy, s: job.pxmm / job.upm, r: job.r };
  const lineScale = Math.max(1, job.pxmm / 4);
  const lay = job.li !== undefined ? job.li : S.layout;
  renderTo(cx, v, job.W, job.H, 1, { theme: T, sel: false, grid: false, lwt: st.lwt, lineScale, layout: lay });
  cx.setTransform(1, 0, 0, 1, 0, 0);
  if (st.mk && lay == null) drawMarkups(cx, v, job.W, job.H, T, lineScale);
  if (job.frame) return c; // 圖框本身已有比例、圖名，不再疊上比例尺
  // 比例尺與說明
  if (lay == null) {
    const mm = job.pxmm, k = LENK();
    const target = 40 * job.upm * k; // 約 40 mm 長的比例尺（公尺）
    const nice = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].reduce((a, b) => Math.abs(b - target) < Math.abs(a - target) ? b : a);
    const len = nice / k / job.upm * mm;
    const x0 = job.W - 6 * mm - len, y0 = job.H - 6 * mm;
    cx.fillStyle = '#fff'; cx.fillRect(x0 - 3 * mm, y0 - 9 * mm, len + 6 * mm, 12 * mm);
    cx.strokeStyle = '#000'; cx.fillStyle = '#000'; cx.lineWidth = Math.max(1, mm * 0.25);
    for (let i = 0; i < 4; i++) { if (i % 2 === 0) cx.fillRect(x0 + len * i / 4, y0 - 1.5 * mm, len / 4, 1.5 * mm); }
    cx.strokeRect(x0, y0 - 1.5 * mm, len, 1.5 * mm);
    cx.font = `${2.6 * mm}px ${'"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif'}`; cx.textBaseline = 'bottom';
    cx.textAlign = 'left'; cx.fillText('0', x0 - 0.6 * mm, y0 - 2 * mm);
    cx.textAlign = 'right'; cx.fillText(`${nice} m`, x0 + len + 1.5 * mm, y0 - 2 * mm);
    cx.textAlign = 'center'; cx.fillText(job.label, x0 + len / 2, y0 - 2 * mm);
    cx.textAlign = 'left'; cx.textBaseline = 'alphabetic';
  }
  if (job.title) {
    const mm = job.pxmm;
    cx.font = `bold ${3.2 * mm}px "Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif`;
    const w = cx.measureText(job.title).width;
    cx.fillStyle = '#fff'; cx.fillRect(3 * mm, job.H - 10 * mm, w + 6 * mm, 7 * mm);
    cx.strokeStyle = '#000'; cx.lineWidth = Math.max(1, mm * 0.25); cx.strokeRect(3 * mm, job.H - 10 * mm, w + 6 * mm, 7 * mm);
    cx.fillStyle = '#000'; cx.textBaseline = 'middle'; cx.fillText(job.title, 6 * mm, job.H - 6.5 * mm); cx.textBaseline = 'alphabetic';
  }
  return c;
}

function printCanvas(canvas, ori, paper) {
  const isLand = canvas.width >= canvas.height;
  const url = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;
  const area = A.$('#printArea');
  const o = ori === 'auto' ? (isLand ? 'landscape' : 'portrait') : ori;
  area.innerHTML = paper
    ? `<style>@page{size:${paper.paper} ${o};margin:${PRINT_MARGIN}mm}#printArea img{width:${paper.w}mm!important;height:${paper.h}mm!important;max-width:none!important;max-height:none!important}</style><img src="${url}" alt="列印">`
    : `<style>@page{size:${o};margin:8mm}</style><img src="${url}" alt="列印">`;
  const img = area.querySelector('img');
  const go = () => {
    try { window.print(); } catch { msg('此環境無法列印，請改用「匯出圖片」。', 'err'); }
    if (S.ios) msg('iPhone / iPad：在列印畫面用兩指放大預覽，再按分享可存成 PDF。');
  };
  if (img.complete) setTimeout(go, 50); else img.onload = () => setTimeout(go, 50);
}

function download(blob, name) {
  // iPhone / iPad：用分享表單存到「檔案」或「照片」（需要使用者再點一下）
  if (S.ios && navigator.canShare) {
    const type = blob.type || (name.endsWith('.png') ? 'image/png' : 'application/octet-stream');
    const file = new File([blob], name, { type });
    if (navigator.canShare({ files: [file] })) {
      const sizeTxt = blob.size > 1048576 ? (blob.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(blob.size / 1024)) + ' KB';
      const d = dialog('檔案已準備好', `<p style="margin:0 0 6px">${esc(name)}（${sizeTxt}）</p><p class="small muted" style="margin:0">按「儲存 / 分享」後選「儲存到檔案」${type === 'image/png' ? '或「儲存影像」' : ''}。</p>`,
        `<button class="btn" data-dl>直接下載</button><button class="btn" data-ok>儲存 / 分享</button>`, { width: 360 });
      d.el.querySelector('[data-ok]').onclick = async () => {
        try { await navigator.share({ files: [file], title: name }); d.close(); }
        catch (e) { if (e && e.name !== 'AbortError') msg('分享失敗：' + e.message, 'err'); }
      };
      d.el.querySelector('[data-dl]').onclick = () => { anchorDownload(blob, name); d.close(); };
      return;
    }
  }
  anchorDownload(blob, name);
}
function anchorDownload(blob, name) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); msg('已複製到剪貼簿，可直接貼到 Excel。', 'res'); }
  catch {
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); msg('已複製到剪貼簿。', 'res'); } catch { msg('無法複製。', 'err'); }
    ta.remove();
  }
}

// ---- 標註 DXF（R12，所有版本 AutoCAD 都能開）
function markupDXF() {
  const ox = S.D.origin[0], oy = S.D.origin[1];
  const out = [];
  const g = (c, v) => { out.push(String(c), String(v)); };
  const uni = (s) => [...s].map(ch => { const c = ch.codePointAt(0); return c < 128 ? ch : c <= 0xffff ? '\\U+' + c.toString(16).toUpperCase().padStart(4, '0') : '?'; }).join('');
  const N = (v) => (Math.round(v * 1e6) / 1e6).toString();
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1009'); g(9, '$DWGCODEPAGE'); g(3, 'ANSI_950'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, 1); g(0, 'LAYER'); g(2, 'MARKUP'); g(70, 0); g(62, 1); g(6, 'CONTINUOUS'); g(0, 'ENDTAB');
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const poly = (pts, closed, bulge = 0) => {
    g(0, 'POLYLINE'); g(8, 'MARKUP'); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, closed ? 1 : 0);
    for (const p of pts) { g(0, 'VERTEX'); g(8, 'MARKUP'); g(10, N(p[0] + ox)); g(20, N(p[1] + oy)); g(30, 0); if (bulge) g(42, bulge); }
    g(0, 'SEQEND'); g(8, 'MARKUP');
  };
  const text = (p, h, s) => {
    const lines = s.split('\n');
    lines.forEach((l, i) => { g(0, 'TEXT'); g(8, 'MARKUP'); g(10, N(p[0] + ox)); g(20, N(p[1] + oy - i * h * 1.5)); g(30, 0); g(40, N(h)); g(1, uni(l)); });
  };
  const hNow = 3.5 / S.view.s * 4;
  const arrowDxf = (tip, from, size) => {
    const dx = from[0] - tip[0], dy = from[1] - tip[1], d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d, w = size * 0.32;
    const b1 = [tip[0] + ux * size - uy * w, tip[1] + uy * size + ux * w], b2 = [tip[0] + ux * size + uy * w, tip[1] + uy * size - ux * w];
    g(0, 'SOLID'); g(8, 'MARKUP');
    for (const [k, p] of [[0, tip], [1, b1], [2, b2], [3, b2]]) { g(10 + k, N(p[0] + ox)); g(20 + k, N(p[1] + oy)); g(30 + k, 0); }
  };
  for (const m of S.markups) {
    if (m.type === 'line') poly(m.pts, !!m.closed);
    else if (m.type === 'circle') { g(0, 'CIRCLE'); g(8, 'MARKUP'); g(10, N(m.pts[0][0] + ox)); g(20, N(m.pts[0][1] + oy)); g(30, 0); g(40, N(Math.hypot(m.pts[1][0] - m.pts[0][0], m.pts[1][1] - m.pts[0][1]))); }
    else if (m.type === 'leader') { poly(m.pts, false); arrowDxf(m.pts[0], m.pts[1], m.h * 0.9); if (m.text) text(m.pts[m.pts.length - 1], m.h, m.text); }
    else if (m.type === 'dim') {
      const gm = dimGeom(m); if (!gm) continue;
      for (const ln of gm.lines) poly(ln, false);
      for (const [tip, from] of gm.arrows) arrowDxf(tip, from, m.h * 0.9);
      const ang = gm.free ? 0 : gm.tang * 180 / Math.PI;
      let a2 = ((ang % 360) + 360) % 360; if (a2 > 90 && a2 <= 270) a2 -= 180;
      g(0, 'TEXT'); g(8, 'MARKUP'); g(10, N(gm.tpos[0] + ox)); g(20, N(gm.tpos[1] + oy)); g(30, 0); g(40, N(m.h)); g(1, uni(gm.text)); g(50, N(a2)); g(72, 1); g(73, 2); g(11, N(gm.tpos[0] + ox)); g(21, N(gm.tpos[1] + oy)); g(31, 0);
    }
    else if (m.type === 'cloud') poly(m.pts, true, m.b);
    else if (m.type === 'area') { poly(m.pts, true); let cx = 0, cy = 0; for (const p of m.pts) { cx += p[0]; cy += p[1]; } text([cx / m.pts.length, cy / m.pts.length], hNow, m.label.replace(' ／ ', '  ')); }
    else if (m.type === 'dist') { poly(m.pts, false); text([(m.pts[0][0] + m.pts[1][0]) / 2, (m.pts[0][1] + m.pts[1][1]) / 2], hNow, m.label); }
    else if (m.type === 'text') text(m.pts[0], m.h, m.text);
    else if (m.type === 'id') text(m.pts[0], hNow, m.label);
    else if (m.type === 'chain' || m.type === 'path') { poly(m.pts, false); for (const sg of (m.segs || [])) if (m.segs.length > 1) text([sg[0], sg[1]], hNow, sg[2]); const e = m.pts[m.pts.length - 1]; text(e, hNow, m.label); }
    else if (m.type === 'olen') text(m.pts[0], hNow, m.label);
    else if (m.type === 'sta') { poly(m.pts, false); text(m.pts[0], hNow, m.label); }
    else if (m.type === 'pt') { g(0, 'POINT'); g(8, 'MARKUP'); g(10, N(m.pts[0][0] + ox)); g(20, N(m.pts[0][1] + oy)); g(30, 0); text([m.pts[0][0] + hNow, m.pts[0][1] + hNow], hNow, m.label); }
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

export { getPoint, getString };
