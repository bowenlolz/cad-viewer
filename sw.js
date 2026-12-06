// 離線快取：第一次開啟後，沒有網路也能使用
const VERSION = 'cadv-1.3.2';
const FILES = [
  './', 'index.html', 'css/app.css', 'js/app.js', 'js/commands.js', 'js/worker.js', 'js/aci.js',
  'samples/road-pipeline-twd97.dxf',
  'vendor/libredwg/dist/libredwg-web.js', 'vendor/libredwg/wasm/libredwg-web.js', 'vendor/libredwg/wasm/libredwg-web.wasm',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // 先用網路取得最新版，失敗再用快取（wasm 等大檔直接用快取）
  const isBig = req.url.endsWith('.wasm');
  if (isBig) {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => { const cp = res.clone(); caches.open(VERSION).then(c => c.put(req, cp)); return res; })));
    return;
  }
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const cp = res.clone(); caches.open(VERSION).then(c => c.put(req, cp)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
