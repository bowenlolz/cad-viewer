// 離線快取：同一版本的介面、JavaScript 與 WASM 一起更新。
// 發佈核心資源變更時，必須同步更新 VERSION。
const PREFIX = 'cadv:' + self.registration.scope + ':';
const VERSION = PREFIX + '1.13.1';
const RUNTIME = VERSION + ':runtime';
const FILES = [
  './', 'index.html', 'css/app.css', 'js/app.js', 'js/commands.js', 'js/worker.js', 'js/aci.js', 'js/edit.js', 'js/dxfdoc.js', 'js/blank.js', 'js/pipe.js', 'js/modify.js', 'js/geom.js', 'js/annot.js', 'js/xref.js',
  'samples/road-pipeline-twd97.dxf',
  'vendor/libredwg/dist/libredwg-web.js', 'vendor/libredwg/wasm/libredwg-web.js', 'vendor/libredwg/wasm/libredwg-web.wasm',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
const CORE = new Set(FILES.map(path => new URL(path, self.registration.scope).href));
self.addEventListener('install', (e) => {
  // 不搶占仍在使用舊版的頁面；關閉舊版分頁後才切換。
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(path =>
    new Request(new URL(path, self.registration.scope), { cache: 'reload' })
  ))));
});
// 使用者在畫面上按「立即更新」才切換到新版
self.addEventListener('message', (e) => { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k =>
    (k.startsWith(PREFIX) || k === 'cadv-1.7.0') && k !== VERSION && k !== RUNTIME
  ).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  if (CORE.has(url.href) || (req.mode === 'navigate' && CORE.has(url.origin + url.pathname))) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      return await cache.match(req, { ignoreSearch: req.mode === 'navigate' }) || fetch(req);
    })());
    return;
  }
  // 非核心資源（例如使用說明）可更新；離線時只回傳相符的快取。
  e.respondWith((async () => {
    const cache = await caches.open(RUNTIME);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') {
        try { await cache.put(req, res.clone()); } catch { /* 儲存空間不足不影響瀏覽 */ }
      }
      return res;
    } catch {
      return await cache.match(req) || Response.error();
    }
  })());
});
