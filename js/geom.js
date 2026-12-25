// 平面曲線運算：線段 {k:'L',a,b}、圓弧 {k:'A',c,r,a0,sw}（sw 帶正負號）。純運算，不碰畫面。
const TAU = Math.PI * 2;
export const hyp = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const ptAt = (s, t) => s.k === 'L' ? [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t] : [s.c[0] + s.r * Math.cos(s.a0 + s.sw * t), s.c[1] + s.r * Math.sin(s.a0 + s.sw * t)];
export const segLen = (s) => s.k === 'L' ? hyp(s.a, s.b) : Math.abs(s.sw) * s.r;
export const sub = (s, t0, t1) => { const w = s.w && [s.w[0] + (s.w[1] - s.w[0]) * t0, s.w[0] + (s.w[1] - s.w[0]) * t1]; return s.k === 'L' ? { k: 'L', a: ptAt(s, t0), b: ptAt(s, t1), w } : { k: 'A', c: s.c, r: s.r, a0: s.a0 + s.sw * t0, sw: s.sw * (t1 - t0), w }; };
export const rev = (s) => s.k === 'L' ? { k: 'L', a: s.b, b: s.a, w: s.w && [s.w[1], s.w[0]] } : { k: 'A', c: s.c, r: s.r, a0: s.a0 + s.sw, sw: -s.sw, w: s.w && [s.w[1], s.w[0]] };
// 點在曲線上的參數；圓弧超出時取較近的一端外側（可小於 0 或大於 1）
export function param(s, p) {
  if (s.k === 'L') { const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], l = dx * dx + dy * dy; return l ? ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / l : 0; }
  const sg = s.sw < 0 ? -1 : 1, W = Math.abs(s.sw); let d = sg * (Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) - s.a0); d = ((d % TAU) + TAU) % TAU;
  if (d > W) { const over = d - W, under = TAU - d; if (under < over) d = -under; } return W ? d / W : 0;
}
export function nearest(s, p) { const t = Math.max(0, Math.min(1, param(s, p))); const q = ptAt(s, t); let b = [hyp(p, q), t]; for (const e of [0, 1]) { const d = hyp(p, ptAt(s, e)); if (d < b[0]) b = [d, e]; } return { d: b[0], t: b[1] }; }
// 兩條無限延伸曲線（直線、整圓）的交點
export function meet(A, B) {
  if (A.k === 'L' && B.k === 'L') {
    const r = [A.b[0] - A.a[0], A.b[1] - A.a[1]], q = [B.b[0] - B.a[0], B.b[1] - B.a[1]], d = r[0] * q[1] - r[1] * q[0], lr = Math.hypot(...r), lq = Math.hypot(...q);
    if (!lr || !lq || Math.abs(d) < 1e-11 * lr * lq) return []; const t = ((B.a[0] - A.a[0]) * q[1] - (B.a[1] - A.a[1]) * q[0]) / d; return [ptAt(A, t)];
  }
  if (A.k === 'A' && B.k === 'L') return meet(B, A);
  if (A.k === 'L') {
    const dx = A.b[0] - A.a[0], dy = A.b[1] - A.a[1], l = Math.hypot(dx, dy); if (!l) return []; const ux = dx / l, uy = dy / l, m = (B.c[0] - A.a[0]) * ux + (B.c[1] - A.a[1]) * uy, f = [A.a[0] + ux * m, A.a[1] + uy * m], h2 = B.r * B.r - (f[0] - B.c[0]) ** 2 - (f[1] - B.c[1]) ** 2, tol = 1e-9 * B.r * B.r;
    if (h2 < -tol) return []; if (h2 < tol) return [f]; const h = Math.sqrt(h2); return [[f[0] - ux * h, f[1] - uy * h], [f[0] + ux * h, f[1] + uy * h]];
  }
  const dx = B.c[0] - A.c[0], dy = B.c[1] - A.c[1], d = Math.hypot(dx, dy); if (d < 1e-12) return []; const a = (d * d + A.r * A.r - B.r * B.r) / (2 * d), h2 = A.r * A.r - a * a, tol = 1e-9 * A.r * A.r; if (h2 < -tol) return [];
  const m = [A.c[0] + dx * a / d, A.c[1] + dy * a / d]; if (h2 < tol) return [m]; const h = Math.sqrt(h2); return [[m[0] - dy * h / d, m[1] + dx * h / d], [m[0] + dy * h / d, m[1] - dx * h / d]];
}
const within = (s, t, tol) => { const e = tol / (segLen(s) || 1); return t >= -e && t <= 1 + e; };
// 路徑 P 上被 cutters（線段陣列）切到的參數（段號＋比例），由小到大
export function cuts(segs, cutters, closed, tol, self = true) {
  const o = [], n = segs.length, add = (i, t) => { t = Math.max(0, Math.min(1, t)); let u = i + t; if (closed && u > n - 1e-12) u -= n; o.push(u); };
  segs.forEach((s, i) => { for (const c of cutters) for (const p of meet(s, c)) { const t = param(s, p); if (within(s, t, tol) && within(c, param(c, p), tol)) add(i, t); }
    if (self) segs.forEach((c, j) => { const g = Math.abs(i - j); if (g < 2 || (closed && g === n - 1)) return; for (const p of meet(s, c)) { const t = param(s, p); if (within(s, t, 0) && within(c, param(c, p), 0)) add(i, t); } }); });
  o.sort((a, b) => a - b); return o.filter((u, i) => !i || Math.abs(dist(segs, u) - dist(segs, o[i - 1])) > tol * 2);
}
const dist = (segs, u) => { let l = 0; const i = Math.min(segs.length - 1, Math.floor(u)); for (let q = 0; q < i; q++) l += segLen(segs[q]); return l + segLen(segs[i]) * (u - i); };
export function slice(segs, u0, u1) { // 取 u0→u1；u1<u0 表示繞過起點（封閉路徑）
  if (u1 < u0) return [...slice(segs, u0, segs.length), ...slice(segs, 0, u1)];
  const o = []; for (let i = Math.floor(u0); i < segs.length && i < u1; i++) { const a = Math.max(0, u0 - i), b = Math.min(1, u1 - i); if (b - a > 1e-12) o.push(a === 0 && b === 1 ? segs[i] : sub(segs[i], a, b)); } return o;
}
export function locate(segs, p) { let b = { d: Infinity }; segs.forEach((s, i) => { const n = nearest(s, p); if (n.d < b.d) b = { d: n.d, i, t: n.t, u: i + n.t }; }); return b; }
export const sideOf = (s, p) => { if (s.k === 'L') return Math.sign((s.b[0] - s.a[0]) * (p[1] - s.a[1]) - (s.b[1] - s.a[1]) * (p[0] - s.a[0])) || 1; return (hyp(p, s.c) < s.r ? 1 : -1) * (s.sw < 0 ? -1 : 1); };
// 單段往左偏移 d（負值往右）；消失回傳 null
export function off1(s, d) {
  if (s.k === 'L') { const l = segLen(s); if (!l) return null; const nx = -(s.b[1] - s.a[1]) / l * d, ny = (s.b[0] - s.a[0]) / l * d; return { k: 'L', a: [s.a[0] + nx, s.a[1] + ny], b: [s.b[0] + nx, s.b[1] + ny], w: s.w }; }
  const r = s.r - d * (s.sw < 0 ? -1 : 1); return r > 1e-12 * s.r ? { ...s, r } : null;
}
const setEnd = (s, p, end) => { if (s.k === 'L') return end ? { ...s, b: p } : { ...s, a: p }; const t = param(s, p); const r = end ? sub(s, 0, t) : sub(s, t, 1); return r; };
// 整條路徑往左偏移。相鄰段延伸到交點；被擠掉的短段移除後重接
export function offset(segs, d, closed) {
  let idx = segs.map((s, i) => i);
  for (let guard = 0; guard < segs.length + 1; guard++) {
    const O = idx.map(i => off1(segs[i], d)); const dead = O.map((o, q) => o ? -1 : q).filter(q => q >= 0); if (dead.length) { idx = idx.filter((_, q) => O[q]); if (!idx.length) return null; continue; }
    const n = O.length, out = O.slice(); let fail = -1;
    for (let q = 0; q < (closed ? n : n - 1); q++) {
      const r = (q + 1) % n; if (r === q) break; const a = out[q], b = out[r], ea = ptAt(O[q], 1), sb = ptAt(O[r], 0); if (hyp(ea, sb) < 1e-9 * (Math.abs(d) + 1)) continue;
      const ref = [(ea[0] + sb[0]) / 2, (ea[1] + sb[1]) / 2]; const P = meet(O[q], O[r]).sort((x, y) => hyp(x, ref) - hyp(y, ref))[0];
      if (P && hyp(P, ref) < Math.abs(d) * 50 + hyp(ea, sb)) { out[q] = setEnd(a, P, true); out[r] = setEnd(r === q ? out[q] : out[r], P, false); }
      else out[q] = [a, { k: 'L', a: ptAt(a, 1), b: sb }]; // 接不起來：補一小段直線
    }
    // 方向反轉的段＝被兩側擠掉
    for (let q = 0; q < n; q++) { const f = Array.isArray(out[q]) ? out[q][0] : out[q], o = O[q]; const bad = o.k === 'L' ? (f.b[0] - f.a[0]) * (o.b[0] - o.a[0]) + (f.b[1] - f.a[1]) * (o.b[1] - o.a[1]) <= 0 : f.sw * o.sw <= 0; if (bad) { fail = q; break; } }
    if (fail >= 0 && n > 1) { idx.splice(fail, 1); continue; } if (fail >= 0) return null;
    const R = out.flat(), bad = R.filter(q => locate(segs, ptAt(q, .5)).d < Math.abs(d) * (1 - 1e-6)).length;
    return bad * 2 >= R.length ? null : R; // 大半都離原線太近＝圖形已經消失
  }
  return null;
}
export const area = (P) => { let s = 0; for (let i = 0; i < P.length; i++) { const q = P[(i + 1) % P.length]; s += P[i][0] * q[1] - q[0] * P[i][1]; } return s / 2; };
export const inside = (P, p) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > p[1]) !== (P[j][1] > p[1]) && p[0] < (P[j][0] - P[i][0]) * (p[1] - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; };
export const tess = (segs, step = Math.PI / 60) => { const o = []; for (const s of segs) { const n = s.k === 'L' ? 1 : Math.max(2, Math.ceil(Math.abs(s.sw) / step)); for (let i = 0; i < n; i++) o.push(ptAt(s, i / n)); } o.push(ptAt(segs[segs.length - 1], 1)); return o; };
// 由一堆線段找出包住 p 的最小封閉區域（逆時針頂點）；找不到回傳 null
export function region(lines, p, tol) {
  const N = [], grid = new Map(), node = (q) => { const gx = Math.round(q[0] / tol), gy = Math.round(q[1] / tol); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const k of grid.get((gx + i) + ',' + (gy + j)) || []) if (hyp(N[k], q) <= tol) return k; const k = N.length; N.push(q); const key = gx + ',' + gy; (grid.get(key) || grid.set(key, []).get(key)).push(k); return k; };
  const bb = lines.map(([a, b]) => [Math.min(a[0], b[0]) - tol, Math.min(a[1], b[1]) - tol, Math.max(a[0], b[0]) + tol, Math.max(a[1], b[1]) + tol]), T = lines.map(() => [0, 1]), S = lines.map(([a, b]) => ({ k: 'L', a, b }));
  const ord = lines.map((_, i) => i).sort((i, j) => bb[i][0] - bb[j][0]);
  for (let x = 0; x < ord.length; x++) { const i = ord[x]; for (let y = x + 1; y < ord.length; y++) { const j = ord[y]; if (bb[j][0] > bb[i][2]) break; if (bb[j][1] > bb[i][3] || bb[j][3] < bb[i][1]) continue;
    for (const q of meet(S[i], S[j])) { const a = param(S[i], q), b = param(S[j], q); if (within(S[i], a, tol) && within(S[j], b, tol)) { T[i].push(a); T[j].push(b); } }
    for (const [u, v] of [[i, j], [j, i]]) for (const e of [S[u].a, S[u].b]) { const t = param(S[v], e); if (t > 0 && t < 1 && hyp(ptAt(S[v], t), e) <= tol) T[v].push(t); } } }
  const adj = new Map(), seen = new Set(), E = [];
  lines.forEach((_, i) => { const t = T[i].map(v => Math.max(0, Math.min(1, v))).sort((a, b) => a - b); let l = node(ptAt(S[i], t[0])); for (let k = 1; k < t.length; k++) { const m = node(ptAt(S[i], t[k])); if (m === l) continue; const key = l < m ? l + '_' + m : m + '_' + l; if (!seen.has(key)) { seen.add(key); E.push([l, m]); (adj.get(l) || adj.set(l, []).get(l)).push(m); (adj.get(m) || adj.set(m, []).get(m)).push(l); } l = m; } });
  const ang = (a, b) => Math.atan2(N[b][1] - N[a][1], N[b][0] - N[a][0]);
  for (const [k, l] of adj) l.sort((a, b) => ang(k, a) - ang(k, b));
  // 往右射線碰到的邊，由近到遠
  const H = []; for (const [a, b] of E) { const A = N[a], B = N[b]; if ((A[1] > p[1]) === (B[1] > p[1])) continue; const x = A[0] + (B[0] - A[0]) * (p[1] - A[1]) / (B[1] - A[1]); if (x > p[0]) H.push([x, B[1] > A[1] ? a : b, B[1] > A[1] ? b : a]); }
  H.sort((a, b) => a[0] - b[0]); const isl = [], done = new Set();
  for (const [, a0, b0] of H.slice(0, 400)) { // 向上的邊：p 在左側
    if (done.has(a0 + '>' + b0)) continue; const loop = []; let a = a0, b = b0, g = 0; do { loop.push(a); done.add(a + '>' + b); const l = adj.get(b), i = l.indexOf(a), c = l[(i - 1 + l.length) % l.length]; a = b; b = c; } while ((a !== a0 || b !== b0) && ++g < 200000);
    // 去掉來回的懸空線
    let ch = true, L = loop.slice(); while (ch && L.length > 2) { ch = false; for (let i = 0; i < L.length; i++) if (L[(i + 2) % L.length] === L[i]) { const j = (i + 1) % L.length; const drop = new Set([i, j]); L = L.filter((_, q) => !drop.has(q)); ch = true; break; } }
    if (L.length < 3) continue; const P = L.map(i => N[i]), ar = area(P); if (ar > 0 && inside(P, p)) return { pts: P, holes: isl.filter(h => inside(P, h[0])), area: ar - isl.filter(h => inside(P, h[0])).reduce((s, h) => s + Math.abs(area(h)), 0) }; if (ar < 0 && !inside(P, p)) isl.push(P);
  }
  return null;
}
