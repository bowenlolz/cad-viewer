// 建置「離線單檔版」：把介面、程式、背景程序、DWG 解析元件（WASM）與範例圖檔全部打包成一個 HTML。
// 用法：cd tools && npm install && npm run offline
// 產出：offline/cad-viewer-offline.html（雙擊即可在 Chrome / Edge 開啟，不需網路、不需伺服器）
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const r = (p) => path.join(ROOT, p);
const read = (p, enc = 'utf8') => fs.readFileSync(r(p), enc);

// 單檔內沒有真實網址；DWG 解析元件只拿它組路徑，實際改用內嵌的 wasmBinary
const FAKE_URL = '"https://offline.invalid/js/x.js"';
const common = { external: ['node:*', 'fs', 'path', 'module', 'url', 'worker_threads', 'crypto'], bundle: true, format: 'esm', write: false, minify: true, legalComments: 'none', target: ['es2020', 'safari15'], define: { 'import.meta.url': FAKE_URL } };

const [appB, workerB] = await Promise.all([
  build({ ...common, entryPoints: [r('js/app.js')] }),
  build({ ...common, format: 'iife', entryPoints: [r('js/worker.js')] }),
]);
const appJs = appB.outputFiles[0].text;
const workerJs = workerB.outputFiles[0].text;
const wasmB64 = fs.readFileSync(r('vendor/libredwg/wasm/libredwg-web.wasm')).toString('base64');
const sampleB64 = fs.existsSync(r('samples/road-pipeline-twd97.dxf')) ? fs.readFileSync(r('samples/road-pipeline-twd97.dxf')).toString('base64') : '';
const iconB64 = fs.readFileSync(r('icons/icon-192.png')).toString('base64');
const css = read('css/app.css');
const version = (read('js/commands.js').match(/\['版本', '([^']+)'\]/) || [])[1] || '';
const built = new Date().toISOString().slice(0, 10);

// 放進 <script type="text/plain"> 時避免提早結束標籤
const safe = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

let html = read('index.html');
html = html
  .replace(/<link rel="manifest"[^>]*>\s*/, '')
  .replace(/<link rel="apple-touch-icon"[^>]*>\s*/, '')
  .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="data:image/png;base64,${iconB64}">`)
  .replace(/<link rel="stylesheet" href="css\/app.css">/, () => `<style>\n${css}\n</style>`)
  .replace(/href="docs\/"/g, 'href="https://bowenlolz.github.io/cad-viewer/docs/"')
  .replace(/<title>([^<]*)<\/title>/, '<title>$1（離線版）</title>');

const boot = `
<script type="text/plain" id="cadv-worker-src">${safe(workerJs)}</script>
<script type="text/plain" id="cadv-wasm">${wasmB64}</script>
<script>
// 離線版啟動：把背景程序與內嵌的解析元件組成 Blob，不需要讀取任何外部檔案
(function () {
  var src = document.getElementById('cadv-worker-src').textContent;
  var wasm = document.getElementById('cadv-wasm').textContent;
  var blob = new Blob(['self.__CADV_WASM_B64=' + JSON.stringify(wasm) + ';\\n', src], { type: 'text/javascript' });
  window.__CADV_OFFLINE = { workerUrl: URL.createObjectURL(blob), sampleB64: ${JSON.stringify(sampleB64)}, version: ${JSON.stringify(version)}, built: ${JSON.stringify(built)} };
  document.getElementById('cadv-worker-src').remove();
  document.getElementById('cadv-wasm').remove();
})();
</script>
<script type="module">${safe(appJs)}</script>`;
html = html.replace(/<script type="module" src="js\/app.js"><\/script>/, () => boot);
if (html.includes('src="js/app.js"')) throw new Error('沒有替換到 app.js');

fs.mkdirSync(r('offline'), { recursive: true });
const out = r('offline/cad-viewer-offline.html');
fs.writeFileSync(out, html);
console.log(`已產生 ${path.relative(ROOT, out)}（${(html.length / 1048576).toFixed(1)} MB，版本 ${version}，${built}）`);
