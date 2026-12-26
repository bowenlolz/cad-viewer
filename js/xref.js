// 套疊底圖（外部參考）：把另一張 DWG / DXF 疊在目前圖面下方。只在這裡處理，用到才載入，不影響一般開圖速度。
import { S, msg, esc, app, UNIT_M, settings, callWorker, indexSet, guessUnits, guessCrs, bodyCenter, to97, CRS_NAME, requestRender, zoomTo, loading, skippedText, fmtN, LENK, blobPut, blobGet, blobDel } from './app.js';
import * as F from './pipe.js';
let K; const store = app.store, CLOUDY = 1e-9;
let owner = null, wait = [], seq = 0;           // wait：記得有、但還沒載入的底圖
const fk = () => S.file.name + ':' + S.file.size;
const base = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.(dwg|dxf)$/i, '').trim().toLowerCase();
const near = (t) => { if (owner !== S.D) { owner = S.D; wait = []; } if (t) K = t; F.setKit(K); };

// ================================================================ 仿射矩陣 [a,b,c,d,e,f]：x'=ax+cy+e，y'=bx+dy+f
const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const inv = (m) => { const D = m[0] * m[3] - m[1] * m[2], a = m[3] / D, b = -m[1] / D, c = -m[2] / D, d = m[0] / D; return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]; };
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const kOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const local = (m, o) => { const p = at(m, o[0], o[1]); return [m[0], m[1], m[2], m[3], p[0] - o[0], p[1] - o[1]]; }; // 世界座標的矩陣 → 相對原點 o
const C97 = (() => { const o = to97(0, 0), e = to97(1e6, 0), n = to97(0, 1e6); return [(e[0] - o[0]) / 1e6, (e[1] - o[1]) / 1e6, (n[0] - o[0]) / 1e6, (n[1] - o[1]) / 1e6, o[0], o[1]]; })();

// 把底圖的圖元直接換成主圖座標，之後繪製、鎖點、出圖都不必再換算
function bake(x, m) {
  const D = x.D, P = D.pts, k = kOf(m), a = Math.atan2(m[1], m[0]); x.T = mul(m, x.T);
  for (let i = 0; i < P.length; i += 2) { const u = P[i], v = P[i + 1]; P[i] = m[0] * u + m[2] * v + m[4]; P[i + 1] = m[1] * u + m[3] * v + m[5]; }
  const e = [Infinity, Infinity, -Infinity, -Infinity], grow = (b) => { if (b[0] < e[0]) e[0] = b[0]; if (b[1] < e[1]) e[1] = b[1]; if (b[2] > e[2]) e[2] = b[2]; if (b[3] > e[3]) e[3] = b[3]; };
  for (let i = 0; i < D.pk.length; i++) {
    let n = D.pn[i]; if (D.pk[i] === 1) { n = 0; for (let r = 0; r < D.prn[i]; r++) n += D.rings[D.prs[i] + r]; }
    let b0 = Infinity, b1 = Infinity, b2 = -Infinity, b3 = -Infinity;
    for (let j = 2 * D.ps[i], z = j + 2 * n; j < z; j += 2) { const u = P[j], v = P[j + 1]; if (u < b0) b0 = u; if (u > b2) b2 = u; if (v < b1) b1 = v; if (v > b3) b3 = v; }
    const q = 4 * i; D.pb[q] = b0; D.pb[q + 1] = b1; D.pb[q + 2] = b2; D.pb[q + 3] = b3; if (!(D.pf[i] & 20)) grow([b0, b1, b2, b3]);
    if (!isNaN(D.pcx[i])) { const c = at(m, D.pcx[i], D.pcy[i]); D.pcx[i] = c[0]; D.pcy[i] = c[1]; }
    D.pls[i] *= k;
  }
  for (const t of D.texts) {
    [t.x, t.y] = at(m, t.x, t.y); t.h *= k; t.r += a; if (t.ww) t.ww *= k; if (t.fit) t.fit *= k; const o = t.bb0 ||= t.bb;
    const c = [[o[0], o[1]], [o[2], o[1]], [o[2], o[3]], [o[0], o[3]]].map(p => at(x.T, p[0], p[1])); t.bb = [Math.min(...c.map(p => p[0])), Math.min(...c.map(p => p[1])), Math.max(...c.map(p => p[0])), Math.max(...c.map(p => p[1]))]; grow(t.bb);
  }
  for (let i = 0; i < D.ins.length; i += 4) [D.ins[i], D.ins[i + 1]] = at(m, D.ins[i], D.ins[i + 1]);
  D.ext = isFinite(e[0]) ? e : [0, 0, 1, 1]; D.body = null; indexSet(D);
}
function setM(x, M) { bake(x, local(mul(M, inv(x.M)), S.D.origin)); x.M = M; } // M：底圖世界座標 → 主圖世界座標

// 依原座標放置：單位換算＋（選用）TWD67 ↔ TWD97
function autoM(x) {
  if (x.at) return mul(x.at, [1, 0, 0, 1, -x.D.info.insbase[0], -x.D.info.insbase[1]]);
  const u = UNIT_M[x.u], h = UNIT_M[S.units], c = x.cv === '67-97' ? C97 : x.cv === '97-67' ? inv(C97) : I;
  return mul([1 / h, 0, 0, 1 / h, 0, 0], mul(c, [u, 0, 0, u, 0, 0]));
}

// ================================================================ 顯示：淡化與單色
const hex = (s) => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
function themeOf(x) {
  let last = null, key = '', out = null;
  return (T) => {
    const k = x.color + '|' + x.fade; if (last === T && key === k) return out; last = T; key = k; const bg = hex(T.bg), f = x.fade / 100, cache = new Map();
    out = { ...T, src: T, map: (b, c) => { const q = c === -1 ? T.bg : x.color && !T.mono ? x.color : b; let r = cache.get(q); if (!r) { const p = hex(q); r = '#' + p.map((v, i) => Math.round(v + (bg[i] - v) * f).toString(16).padStart(2, '0')).join(''); cache.set(q, r); } return r; } }; return out;
  };
}

// ================================================================ 載入與記憶
const FILES_MAX = 12, BYTES_MAX = 300 * 1048576;
async function keepFile(f) {
  const key = 'xref:' + f.name + '|' + f.size, L = [{ key, size: f.size }, ...store.get('xrfiles', []).filter(q => q.key !== key)]; if (f.size > BYTES_MAX / 2) return;
  try { await blobPut(key, f.buf); let t = 0; const keep = []; for (const q of L) { t += q.size; if (keep.length < FILES_MAX && t <= BYTES_MAX) keep.push(q); else await blobDel(q.key); } store.set('xrfiles', keep); } catch { }
}
const META = ['name', 'size', 'M', 'u', 'cv', 'hidden', 'color', 'fade', 'off', 'at', 'link'];
function save() { const l = [...S.xrefs, ...wait].map(x => Object.fromEntries(META.map(k => [k, x[k]]))); store.set('xr:' + fk(), l.length ? l : null); }

async function parse(f) {
  const buf = f.buf.slice(0), D = (await callWorker({ type: 'open', buf, name: f.name, encoding: settings.encoding }, [buf])).res;
  if (!D || !D.pk || !(D.pk.length + D.texts.length)) throw new Error('沒有任何圖形，或不是 DWG / DXF');
  D.nested = (D.xrefs || []).length; D.sk = skippedText(D.skipped); D.ents = { length: D.ents.length }; D.layoutSets = []; return D; // 只留顯示需要的資料
}
function attach(D, o) {
  const x = { hidden: false, color: '', fade: 50, cv: '', off: null, ...o, D, T: I.slice() }; x.u ||= guessUnits(D).u; x.theme = themeOf(x);
  const M = o.M || autoM(x); x.M = I.slice(); if (x.off) for (const l of D.layers) l.off = x.off.includes(l.name);
  bake(x, [1, 0, 0, 1, D.origin[0] - S.D.origin[0], D.origin[1] - S.D.origin[1]]); setM(x, M); S.xrefs.push(x); return x;
}
const overlap = (a, b, pad) => a[0] - pad <= b[2] && a[2] + pad >= b[0] && a[1] - pad <= b[3] && a[3] + pad >= b[1];
const farAway = (x) => { const e = S.D.ext, d = Math.hypot(e[2] - e[0], e[3] - e[1]); return !overlap(e, x.D.ext, d); };

async function addFile(f) { // → 新增的底圖（可能多份：同一參照插入多次）
  const host = S.D, D = await parse(f); if (S.D !== host) return [];
  const b = base(f.name), link = (S.D.xrefs || []).find(q => q.at.length && (base(q.path) === b || (!q.path && q.name.toLowerCase() === b)) && !S.xrefs.some(x => x.link === q.name));
  let out; if (link) { wait = wait.filter(w => w.link !== link.name); out = link.at.slice(0, 20).map((p, i, l) => attach(i < l.length - 1 ? structuredClone(D) : D, { name: f.name, size: f.size, at: p.m, link: link.name })); }
  else {
    const g = guessCrs(D, guessUnits(D).u), c = store.get('crs:' + f.name + ':' + f.size, null), h = S.crs; // 開過並確認過座標系統的圖才自動換算
    out = [attach(D, { name: f.name, size: f.size, cv: S.crsSet && g !== 'LOCAL' && c === 'TWD67' && h === 'TWD97' ? '67-97' : S.crsSet && g !== 'LOCAL' && c === 'TWD97' && h === 'TWD67' ? '97-67' : '' })];
  }
  const x = out[0]; msg(`已套疊「${f.name}」${link ? '，位置照圖檔裡的參照' : `，依原座標放置（底圖單位 ${x.u}${x.u !== S.units ? '，已換算成 ' + S.units : ''}${x.cv ? `，已由 ${x.cv === '67-97' ? 'TWD67 轉 TWD97' : 'TWD97 轉 TWD67'}，誤差約 2 m 以內` : ''}）`}。`, 'res');
  if (!link && farAway(x)) msg('⚠ 底圖的座標和主圖差很遠，兩張圖不在同一個位置。請按「對齊」，點兩個共同點把它拉過來。', 'err');
  if (D.nested) msg(`底圖「${f.name}」裡面又引用了 ${D.nested} 個外部參考，那些不會顯示；需要的話請另外加入。`); if (D.sk) msg(`底圖「${f.name}」有 ${D.sk.n.toLocaleString()} 個物件無法顯示：${D.sk.text}。`);
  await keepFile(f); return out;
}
export async function addFiles(k, files) {
  near(k); const host = S.D, out = [];
  for (const file of files) { loading(true, `讀取底圖 ${file.name}…`); try { out.push(...await addFile({ name: file.name, size: file.size, buf: await file.arrayBuffer() })); } catch (e) { const t = String(e?.message || e); msg(`無法讀取底圖「${file.name}」：${/[\u4e00-\u9fff]/.test(t) ? t : '檔案格式異常或已損壞'}。`, 'err'); } finally { loading(false); } if (S.D !== host) return []; }
  if (out.length) { save(); requestRender(); } return out;
}
// 重新開啟同一張主圖：把上次的底圖放回去；圖檔裡登記但沒載入的參照提醒一次
export async function restore(k) {
  near(k); const host = S.D, me = ++seq, L = store.get('xr:' + fk(), null) || []; let n = 0; wait = L.slice(); const D0 = new Map();
  for (const o of L) {
    if (S.ios && o.size > 10 * 1048576) continue; // 手機記憶體有限，大檔不自動載入
    try { const key = o.name + '|' + o.size; let D = D0.get(key); if (D) D = structuredClone(D); else { const r = await blobGet('xref:' + key); if (!r || S.D !== host || me !== seq) { if (S.D !== host) return; continue; } D = await parse({ name: o.name, buf: r.buf }); if (L.filter(q => q.name === o.name && q.size === o.size).length > 1) D0.set(key, structuredClone(D)); }
      if (S.D !== host || me !== seq) return; if (!wait.includes(o)) continue; attach(D, o); wait = wait.filter(w => w !== o); n++; requestRender(); } catch { }
  }
  if (S.D !== host) return; if (n) msg(`已放回上次的底圖 ${n} 份（輸入 XREF 管理）。`); if (wait.length) msg(`有 ${wait.length} 份底圖沒有自動載入：${wait.map(w => w.name).slice(0, 4).join('、')}。請輸入 XREF 重新選擇。`, 'err');
  const m = missing(); if (m.length) msg(`這張圖引用了 ${m.length} 個外部參考，目前沒有顯示：${m.map(q => q.path.split(/[\\/]/).pop() || q.name).slice(0, 5).join('、')}。請輸入 XREF 選擇這些檔案，會自動放到正確位置。`, 'err');
}
const missing = () => (S.D.xrefs || []).filter(q => q.at.length && !S.xrefs.some(x => x.link === q.name) && !wait.some(w => w.link === q.name));

function pickFiles() {
  return new Promise((res) => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'xrIn'; i.style.cssText = 'position:fixed;left:-999px'; document.body.appendChild(i); const end = (l) => { i.remove(); res(l); }; i.onchange = () => end([...i.files]); i.oncancel = () => end([]); i.click(); });
}

// ================================================================ 管理視窗
const COLORS = [['', '原色'], ['#8a949e', '灰'], ['#e03131', '紅'], ['#1c7ed6', '藍'], ['#2f9e44', '綠'], ['#e8890c', '橘'], ['#9c36b5', '紫']];
const opts = (l, v) => l.map(([k, t]) => `<option value="${k}"${String(k) === String(v) ? ' selected' : ''}>${t}</option>`).join('');
export async function manage(k) {
  near(k); let act = null; const d = K.dialog('底圖套疊（外部參考）', '<div class="xr"></div>', '<button class="btn" data-a="add">加入底圖…</button><button class="btn" data-x2>關閉</button>', { width: 560, onClose: () => done(act) }); let done; const p = new Promise(r => { done = r; });
  const box = d.el.querySelector('.xr'), draw = () => {
    const m = missing(); let h = S.xrefs.map((x, i) => `<div class="xr-i" data-i="${i}"><div class="xr-h"><label><input type="checkbox" data-k="vis"${x.hidden ? '' : ' checked'}><b>${esc(x.name)}</b></label><span class="small muted">${x.link ? '圖檔參照' : x.u}</span></div>
      <div class="xr-b"><label>顏色 <select data-k="color">${opts(COLORS, x.color)}</select></label><label>淡化 <select data-k="fade">${opts([[0, '不淡化'], [30, '30%'], [50, '50%'], [70, '70%'], [85, '85%']], x.fade)}</select></label><span class="xr-a"><button data-a="align">對齊</button><button data-a="move">移動</button><button data-a="place">位置</button><button data-a="layers">圖層</button><button data-a="rm">移除</button></span></div></div>`).join('');
    h += wait.map((w, i) => `<div class="xr-i"><div class="xr-h"><b>${esc(w.name)}</b><span class="small warn">尚未載入</span></div><div class="xr-b"><span class="small muted">這台裝置沒有保留檔案，或檔案較大</span><span class="xr-a"><button data-w="${i}" data-a="load">載入</button><button data-w="${i}" data-a="drop">移除</button></span></div></div>`).join('');
    h += m.map(q => `<div class="xr-i"><div class="xr-h"><b>${esc(q.path.split(/[\\/]/).pop() || q.name)}</b><span class="small warn">圖檔引用，未載入</span></div><div class="small muted xr-p">${esc(q.path)}</div></div>`).join('');
    box.innerHTML = (h || '<p class="muted">把另一張 DWG / DXF 疊在目前圖面下方，例如地形圖、都市計畫圖、別家管線圖。底圖可以量測、鎖點、一起出圖，不會改到原本的檔案。</p>') + (m.length ? '<p class="small">按「加入底圖」選擇上面這些檔案（可以一次選多個），檔名相同就會自動放到正確位置。</p>' : ''); d.place();
  };
  draw(); d.el.querySelector('[data-x2]').onclick = d.close;
  d.el.addEventListener('change', (e) => { const r = e.target.closest('[data-i]'), x = r && S.xrefs[+r.dataset.i]; if (!x) return; const q = e.target.dataset.k; if (q === 'vis') x.hidden = !e.target.checked; else if (q === 'color') x.color = e.target.value; else if (q === 'fade') x.fade = +e.target.value; save(); requestRender(); });
  d.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, r = b.closest('[data-i]'), x = r && S.xrefs[+r.dataset.i];
    if (a === 'add') { const l = await pickFiles(); if (l.length) { const o = await addFiles(K, l); if (d.el.isConnected) draw(); if (o.some(q => !q.link && farAway(q)) && o.length === 1) { act = { a: 'align', x: o[0] }; d.close(); } } }
    else if (a === 'rm') { S.xrefs.splice(S.xrefs.indexOf(x), 1); save(); requestRender(); draw(); msg(`已移除底圖「${x.name}」。`); }
    else if (a === 'drop') { wait.splice(+b.dataset.w, 1); save(); draw(); }
    else if (a === 'load') { const w = wait[+b.dataset.w]; let r2 = await blobGet('xref:' + w.name + '|' + w.size), o = w, nm = w.name, sz = w.size; if (!r2) { const l = await pickFiles(); if (!l.length) return; r2 = { buf: await l[0].arrayBuffer() }; nm = l[0].name; sz = l[0].size; } loading(true, `讀取底圖 ${nm}…`); try { attach(await parse({ name: nm, buf: r2.buf }), { ...o, name: nm, size: sz }); wait = wait.filter(q => q !== w); await keepFile({ name: nm, size: sz, buf: r2.buf }); save(); requestRender(); } catch { msg(`無法讀取底圖「${nm}」。`, 'err'); } finally { loading(false); } draw(); }
    else { act = { a, x }; d.close(); }
  });
  const r = await p; if (!r || !S.xrefs.includes(r.x)) return; await ({ align, move, place, layers }[r.a])(r.x);
}

// ================================================================ 放置
const W = (p) => [p[0] + S.D.origin[0], p[1] + S.D.origin[1]], len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
async function getOn(set, prompt, o = {}) { S.snapSets = set; try { return await K.getPoint(prompt, o); } finally { S.snapSets = null; } }
async function move(x) {
  const a = await K.getPoint(`移動底圖「${x.name}」：基準點:`); if (!a) return; S.rubber = (c, p) => K.rubberLine(c, a, p);
  try { const b = await K.getPoint('移到:', { base: a, free: true }); if (!b) return; setM(x, mul([1, 0, 0, 1, b[0] - a[0], b[1] - a[1]], x.M)); save(); requestRender(); msg(`底圖已移動 ${fmtN(len(a, b), 4)}。`, 'res'); } finally { S.rubber = null; }
}
async function align(x) {
  const old = x.M; let ok = false; x.hidden = false;
  try {
    if (farAway(x)) { // 先搬到畫面裡才點得到
      const h = S.D.ext, b = bodyCenter(x.D), c = [(h[0] + h[2]) / 2, (h[1] + h[3]) / 2]; setM(x, mul([1, 0, 0, 1, c[0] - b[0], c[1] - b[1]], x.M)); zoomTo([Math.min(S.D.ext[0], x.D.ext[0]), Math.min(S.D.ext[1], x.D.ext[1]), Math.max(S.D.ext[2], x.D.ext[2]), Math.max(S.D.ext[3], x.D.ext[3])], true, 1.06, true); requestRender(); msg('底圖已暫時移到主圖中央，請依序點共同點。');
    }
    const X = [x.D], H = [S.D], p1 = await getOn(X, `對齊「${x.name}」：點底圖上的第一點（只鎖底圖）:`); if (!p1) return; S.rubber = (c, p) => K.rubberLine(c, p1, p); const q1 = await getOn(H, '主圖上對應的第一點，可輸入座標:', { free: true }); S.rubber = null; if (!q1) return;
    const p2 = await getOn(X, '底圖上的第二點 <只移動，不旋轉>:'); let D = [1, 0, 0, 1, q1[0] - p1[0], q1[1] - p1[1]];
    if (p2) {
      if (len(p1, p2) < CLOUDY) { msg('兩點重疊，沒有對齊。', 'err'); return; } S.rubber = (c, p) => K.rubberLine(c, p2, p); const q2 = await getOn(H, '主圖上對應的第二點:', { free: true }); S.rubber = null; if (!q2) return; const l = len(p1, p2), m = len(q1, q2); if (m < CLOUDY) { msg('兩點重疊，沒有對齊。', 'err'); return; }
      let k = m / l; const big = Math.abs(k - 1) > .02, u = LENK() ; const t = `兩點距離：底圖 ${fmtN(l * u, 4)} m、主圖 ${fmtN(m * u, 4)} m`;
      if (Math.abs(k - 1) > 1e-6) { msg(`${t}，差 ${fmtN(Math.abs(m - l) * u * 1000, 1)} mm。`); const r = await K.getPoint(`是否依這兩點縮放底圖？[是(Y)/否(N)] <${big ? '是' : '否'}>:`, { keywords: ['Y', 'N'], noSnap: true }); if (!(r?.kw ? r.kw === 'Y' : big)) k = 1; }
      const a = Math.atan2(q2[1] - q1[1], q2[0] - q1[0]) - Math.atan2(p2[1] - p1[1], p2[0] - p1[0]), c = k * Math.cos(a), s = k * Math.sin(a); D = [c, s, -s, c, q1[0] - (c * p1[0] - s * p1[1]), q1[1] - (s * p1[0] + c * p1[1])];
      msg(`底圖已對齊：旋轉 ${(a * 180 / Math.PI).toFixed(4)}°，縮放 ${k.toFixed(6)}。${k === 1 ? '第一點完全重合，第二點只對準方向。' : ''}`, 'res');
    } else msg('底圖已移到第一點。', 'res');
    const o = S.D.origin, M = [D[0], D[1], D[2], D[3], D[4] + o[0] - (D[0] * o[0] + D[2] * o[1]), D[5] + o[1] - (D[1] * o[0] + D[3] * o[1])]; setM(x, mul(M, x.M)); ok = true; save();
  } finally { S.rubber = null; if (!ok) setM(x, old); requestRender(); }
}
async function place(x) {
  const v = await F.form('底圖位置', 'xrplace', `${x.at ? '<p class="small muted">這張底圖照圖檔裡的參照放置。按「依原座標放回」會回到參照的位置。</p>' : `<label class="pf">底圖單位<span><select name="u" data-nosave="1">${opts(Object.keys(UNIT_M).map(q => [q, q]), x.u)}</select></span></label><label class="pf">座標換算<span><select name="cv" data-nosave="1">${opts([['', '不換算'], ['67-97', '底圖 TWD67 → TWD97'], ['97-67', '底圖 TWD97 → TWD67']], x.cv)}</select></span></label><p class="small muted">換算用全台通用參數，誤差約 2 m 以內。要精確請改用「對齊」點兩個共同點。</p>`}`, '<button class="btn" data-ok>依原座標放回</button><button class="btn" data-no>取消</button>', { width: 400 });
  if (!v) return; if (!x.at) { x.u = v.u; x.cv = v.cv; } setM(x, autoM(x)); save(); requestRender(); msg('底圖已依原座標放回。', 'res'); if (farAway(x)) msg('⚠ 底圖和主圖不在同一個位置，請用「對齊」。', 'err');
}
async function layers(x) {
  const L = x.D.layers, use = new Set(x.D.pl); for (const t of x.D.texts) use.add(t.l); const l = L.map((q, i) => [q, i]).filter(q => use.has(q[1]) && !q[0].frozen).sort((a, b) => a[0].name.localeCompare(b[0].name, 'zh-Hant'));
  const v = await F.form(`底圖圖層：${x.name}`, 'xrlay', `<p class="small"><a href="#" data-all="1">全開</a>　<a href="#" data-all="">全關</a></p><div class="xr-l">${l.map(([q, i]) => `<label><input type="checkbox" name="l${i}" data-nosave="1"${q.off ? '' : ' checked'}> ${esc(q.name)}</label>`).join('')}</div>`, null, { width: 420, setup: (d) => d.el.querySelectorAll('[data-all]').forEach(a => { a.onclick = (e) => { e.preventDefault(); d.el.querySelectorAll('.xr-l input').forEach(c => { c.checked = !!a.dataset.all; }); }; }) });
  if (!v) return; for (const [q, i] of l) q.off = !v['l' + i]; x.off = L.filter(q => q.off).map(q => q.name); save(); requestRender();
}

// ================================================================ 寫進圖檔：存成 AutoCAD 認得的外部參考
export async function write(core) {
  const L = S.xrefs.filter(x => !x.link && /\.dwg$/i.test(x.name)), dx = S.xrefs.filter(x => !x.link && !/\.dwg$/i.test(x.name)); if (dx.length) msg(`${dx.map(x => x.name).join('、')} 是 DXF，AutoCAD 的外部參考只接受 DWG，這幾份不會寫入。`, 'err'); if (!L.length) { msg('沒有可以寫入的底圖。', 'err'); return; }
  const [{ newBlock }, { get, set, num }] = await Promise.all([import('./modify.js'), import('./dxfdoc.js')]), d = core.E.doc, tx = new core.Tx('寫入外部參考'), made = new Set(), used = new Set(); let n = 0;
  for (const x of L) {
    const nm = x.name.replace(/\.dwg$/i, '').replace(/[<>\/\\":;?*|,=`]/g, '_'), raw = core.enc(nm), p = at(x.M, ...x.D.info.insbase), k = kOf(x.M), a = ((Math.atan2(x.M[1], x.M[0]) * 180 / Math.PI) % 360 + 360) % 360, geo = [[10, num(p[0])], [20, num(p[1])], [41, num(k)], [42, num(k)], [43, num(k)], [50, num(a)]];
    const has = [...d.blocks.values()].find(b => b.name.toUpperCase() === raw.toUpperCase()); if (has && !(parseInt(get(has.tags || d.tagsOf({ ...has, e: has.headEnd }), 70) || '0') & 4)) { msg(`圖檔裡已有同名圖塊「${nm}」，沒有寫入。`, 'err'); continue; }
    const old = has && [...d.recs.values()].find(r => r.t === 'INSERT' && !used.has(r.key) && (get(d.tagsOf(r), 2) || '').toUpperCase() === raw.toUpperCase());
    if (old) { used.add(old.key); const t = d.tagsOf(old).slice(); for (const [c, v] of geo) set(t, c, v); tx.put({ ...old, tags: t }); n++; continue; }
    if (!has && !made.has(raw.toUpperCase())) { made.add(raw.toUpperCase()); const b = newBlock(core, tx, nm, [0, 0], () => []); set(b.tags, 70, '4'); set(b.tags, 1, core.enc(x.name)); }
    tx.put(core.onLayer(tx, '外部參考', 8, () => core.ent('INSERT', [['AcDbBlockReference', 2, raw, 10, geo[0][1], 20, geo[1][1], 30, '0.0', 41, geo[2][1], 42, geo[3][1], 43, geo[4][1], 50, geo[5][1]]]))); n++;
  }
  if (!n) return; await core.commit(tx); msg(`已把 ${n} 份底圖寫成外部參考。用 Ctrl+S 另存 DXF 後，請把底圖 DWG 放在同一個資料夾，AutoCAD 開啟時就會一起顯示。`, 'res');
}
