# CAD 看圖（DWG / DXF 檢視器）

AutoCAD 經典介面的網頁看圖工具。免安裝，用瀏覽器開啟就能看 DWG / DXF，**圖檔只在自己的裝置上處理，不會上傳**。電腦、平板、手機都能用，加到主畫面後沒有網路也能開。

## 功能

- **DWG / DXF 開啟**：DWG R14 到 2018 以後版本、ASCII / 二進位 DXF。大型圖檔在背景解析，不會卡住畫面。
- **中文不亂碼**：自動判斷 Big5 / UTF-8，也可以手動切換（Big5、UTF-8、GBK）。
- **AutoCAD 經典操作**：功能表、工具列、圖層下拉、特性控制、指令列、狀態列、模型頁籤。直接打指令縮寫（DI、AA、LA、Z E…），Enter / 空白鍵執行，空白鍵重複上一個指令，Esc 取消，右鍵＝Enter。
- **滑鼠**：滾輪縮放、中鍵拖曳平移、雙按中鍵縮放實際範圍、左→右框選 / 右→左碰選、雙按物件看特性。
- **觸控**：單指平移、兩指縮放、點選物件；量測時點一下就放點並自動鎖點。
- **物件鎖點**（F3）：端點、中點、中心點、四分點、交點、節點、插入點、最近點。正交（F8）、格線（F7）。
- **量測**：距離（含多點累計）、面積（點選或選封閉物件）、座標；自動換算公尺、台尺、平方公尺、坪。
- **統計**：選取物件依圖層統計長度與面積（TLEN）、各圖層線段總長（圖層管理員）、圖塊數量（BCOUNT），表格可複製貼到 Excel。
- **圖層**：開關、凍結、LAYOFF / LAYISO / LAYUNISO / LAYON。
- **尋找文字**（FIND）：找樁號、人孔編號等，點結果直接縮放過去。
- **標註**：紅線、修訂雲形、文字註記；量測結果也會留在圖上。標註會記在這台裝置，可匯出成同座標的 DXF 貼回原圖。
- **輸出**：列印 / 存成 PDF、匯出 PNG（目前畫面或整張圖，彩色或單色）、DWG 轉存 DXF。
- **背景**：黑底（AutoCAD）、深灰、白底、工程藍晒。

## 使用

開啟網頁 → 按「開啟」或 Ctrl+O 選檔，也可以把檔案拖進畫面。按 F1 或工具列的「?」看完整說明。

**安裝成 App**：iPhone / iPad 用 Safari →「分享」→「加入主畫面」；Android / 電腦用 Chrome 或 Edge →「安裝應用程式」。

## 限制

只顯示模型空間；配置（圖紙空間）、3D 實體、外部參考、影像內容與 OLE 物件不顯示。SHX 字型以系統字型代替。

## 技術

純前端靜態網站（HTML / CSS / JavaScript，無建置步驟），可直接放在 GitHub Pages。DWG / DXF 解析使用 [libredwg-web](https://github.com/mlightcad/libredwg-web)（LibreDWG 的 WebAssembly 版本），在 Web Worker 中執行；繪圖使用 Canvas 2D，依區塊快取路徑以加快大型圖檔的縮放平移。

```
index.html          介面
css/app.css         AutoCAD 經典外觀
js/app.js           繪圖引擎、鎖點、選取、特性
js/commands.js      指令、輸入、對話方塊、匯出
js/worker.js        解析 DWG / DXF、編碼判斷、圖塊展開、填充線
vendor/libredwg/    libredwg-web（GPL-3.0）
sw.js               離線快取
```

本機測試：`python3 -m http.server` 後開啟 http://localhost:8000 。

## 授權

因為使用了 GPL-3.0 授權的 LibreDWG / libredwg-web，本專案同樣以 GPL-3.0 授權釋出。
