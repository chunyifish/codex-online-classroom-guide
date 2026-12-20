# PROGRESS

- **更新日期**：2026-12-20
- **最新正式版本**：SOIL Meet D2，Worker `soil`，Version ID `8f2e1a4e-aa98-4f5b-a2f5-2b0b780671fe`，正式流量 100%。

## 2026-12-20 影音來源切換與裝置偵測

- GitHub main 已包含 58ad252 的課前與課中來源選單。本輪修正授權前提示、裝置記憶顯示、熱插拔清單更新與切換失敗回復。同步本機與雲端前端，未部署正式站。
- Worker 測試 29/29 通過。使用 Python Playwright、Chrome 與 Node.js 執行 `python scripts/check-device-sources.py`，以本機課堂、合成軌道和模擬 SFU 客戶端驗證教師與手機寬度學生端，含重新載入、切換失敗、拔除與預設來源回復。實體多裝置及跨網路收聽仍待驗收。

## 2026-12-19 SOIL Meet D2 正式發布

- GitHub main 程式提交 `6bb83a9` 包含 D2、兩份說明書及 9 張截圖。Worker 測試 29/29 通過。兩次確認空堂，部署預演成功後切版，移除舊品牌兩項變數，核對教室、R2、兩項一般變數及六組機密綁定，已清除私有暫存組態。
- 正式站 Chrome 檢查 /、/s、/t、/h 轉址及落點，均為 302 後 200，標誌載入且無舊校名或校徽。兩個 SVG、app.js、style.css 與本機逐位元組相符。未授權查詢紀錄回傳 403，本次未在正式站開測試課。
- 以下開發紀錄中的未發布狀態已由本次發布取代。實體手機與跨網路影音仍待試教。

## 2026-12-19 SOIL Meet 圖解說明書與版本比較

- 仿照 SOIL Class 的兩份 Markdown 文件，新增 docs/USER-GUIDE.md、docs/EDITIONS-HIGHLIGHTS.md 與 docs/screenshots/ 下的 9 張 D2 版截圖，README 提供教師、學生及版本比較入口。
- 本機 Chrome 以 Worker、記憶體 SQLite、模擬 Realtime 和兩個獨立瀏覽器情境操作備題、開課、入班、投票、公布、公告、結束課堂，紀錄頁查到 1 票與 1 則留言。已驗證文件及 README 新入口共 35 個連結與圖片引用。未測正式站、實體手機、跨網路影音與外部服務，未發布。

## 2026-12-19 SOIL Meet D2 雙綠色視訊標誌（尚未發布）

- 依使用者選定的 D2 製作橫式與方形 SVG，套用至師生入口、課中標頭、課堂紀錄與分頁。舊站的臺北大學抬頭與校徽不再注入。原入口網址不變。
- 本機 Chrome 1280／375 像素檢查師生頁與紀錄頁，使用本機 Worker 和模擬課堂資料。課中僅模擬標頭樣式，未開課或真機驗收。
- 正式站仍為先前版本。待授權發布時移除舊 CLASSROOM_BRAND_UNIT、CLASSROOM_BRAND_LOGO 設定，保留其他綁定，核對線上入口及 SVG。

## 2026-12-19 平台更名為 SOIL Meet（本機修改，尚未發布）

- 更新師生入口、教室品牌、課堂紀錄分頁、自架啟動訊息與閘道錯誤頁，保留單位抬頭、標誌和網址。
- 兩版入口 HTML 雜湊一致。Worker 測試 28/28 通過，品牌測試使用實際入口 HTML。尚未實機目視或發布。

## 2026-12-19 實作麥克風與相機來源選擇功能並發布上線

- **本輪完成事項**：
  - 依使用者選擇方案 1，於本專案重新實作純前端「麥克風與相機來源選擇」功能（修改 `public/index.html`、`public/style.css`、`public/app.js`，並透過 `sync-public` 同步 12 個共用前端檔至 `cloud/public/`）：
    - **課前大廳與課中雙入口**：課前大廳 `.entry-preview-card` 新增「麥克風來源」／「相機來源」下拉選單（桌面兩欄、手機單欄）；課中於「課堂工具」選單新增「影音裝置」分區（師生皆可用，不佔用頂部或底部工具列高度）。
    - **熱插拔、記憶與無縫切換**：監聽 `devicechange` 自動更新清單；選擇記住於 `localStorage`（`classroom-mic-device-id`／`classroom-camera-device-id`）；授權前顯示「授權後顯示名稱」，授權成功立即更新真實名稱；課中切換先擷取新軌道再釋放舊軌道並經既有 `syncTracks()` 替換（不斷線、同步更新即時字幕音軌與課前音量表）；若原裝置拔除或失效（`OverconstrainedError`／`NotFoundError`）自動退回系統預設並提示使用者。
  - 一併帶上 2026-12-18 完成之等候頁 `#fixed-wait` 加寬與 `text-wrap: balance` 排版修正。
- **已驗證（本機自動化）**：
  - `node cloud/scripts/sync-public.mjs`（同步 12 檔）、`node --check public/app.js` 通過。
  - `node --test cloud/test/classroom-hub.test.mjs`：**28/28 全數通過**。
- **已驗證（Cloudflare 正式站上線核對）**：
  - 發布前確認 `/ntputec/fixed-class` 回傳 `200 {}` 空堂，核對既有 Durable Object（`CLASSROOM`）、私有 R2（`CHAT_ATTACHMENTS`）、4 項環境變數與 6 組機密綁定完全保留；`--dry-run` 預演後以 `--durable-objects-code-update-mode immediate` 切版至 `c66d8e10-18b7-4381-b702-e4af0baec1f2`（100% 流量），並立即刪除私有暫存組態檔。
  - 線上實測核對：`/`、`/s`、`/t`、`/h` 均回傳 `302` 與正確落點；`/ntputec`、`/ntputec/teacher`（含品牌抬頭與麥克風／相機來源選單）與 `/ntputec/teacher/history` 均回傳 HTTP `200`；`/ntputec/fixed-class` 回傳 `200 {}` 與 `X-Classroom-Build: interact-v2-w3`；未授權 `POST /ntputec/class-history-list` 回傳 `403`；`app.js` 與 `style.css` SHA-256 雜湊與本機 `cloud/public/` 完全一致。
  - **仍待人工確認**：實體裝置多麥克風／多相機課前與課中切換實測，以及等候頁實機視覺確認。

## 2026-12-18 等候頁排版修改（尚未發布）與正式站版本落差

- **本輪完成事項**：
  - 修正「老師還沒開始上課」等候頁說明文字在 `候` 字單獨折行的問題：`public/style.css` 加寬 `#fixed-wait`（`max-width: 36rem`），並對 `#fixed-wait p`、`#closed-class p` 加上 `text-wrap: balance`、`word-break: keep-all`、`line-break: strict`；已以 `sync-public` 同步至 `cloud/public/style.css`。
  - 通過 `node --test cloud/test/classroom-hub.test.mjs`：**28/28**。尚未在瀏覽器實際檢視，也未發布。
  - 回答使用者：程式內建時限為課堂 12 小時自動結束、連線 45 秒無回報移出、分組倒數 1～60 分鐘、課堂紀錄權杖 4 小時、附件 90 天；沒有固定時段或閒置自動結束。
- **重要決策與理由**：
  - **暫停發布**：發布前以 `wrangler versions list／deployments list --name soil` 發現正式站有本專案沒有的版本（麥克風與相機來源選擇）。若從本專案發布，該功能會從正式站消失，因此未發布。
  - 使用者說明該功能是在另一台電腦完成，已決定**明天到另一台電腦處理**。
  - 因沙盒限制無法讀取工作區外的 `MicInterpreter` 等資料夾，未能在本機找到該版本。
- **未完成工作與待確認事項**：
  - 另一台電腦需先把含麥克風與相機選擇功能的程式 commit 並 push 到 GitHub `main`。
  - 本機未提交的修改：`PROGRESS.md`、`public/style.css`、`cloud/public/style.css`（`showcase/` 為既有未追蹤目錄，不納入）。
- **下次開工建議**：
  - **第一個具體動作**：確認另一台電腦已 push，再於本機 `git pull`（若與本機修改衝突，先處理 `public/style.css`、`PROGRESS.md`），重新執行 `node cloud/scripts/sync-public.mjs` 與 `node --test cloud/test/classroom-hub.test.mjs`。
  - **發布前確認**：`/ntputec/fixed-class` 為空堂（`{}`）、候選版保留既有 Durable Object、R2、品牌變數與機密綁定，發布後確認麥克風與相機選擇功能仍在、等候頁文字不再單字折行。

## 2026-12-13 200 人混合壓測工具與 Cloudflare 正式站滿載驗證

- **本輪完成事項**：
  - 新增零外部依賴之混合壓測工具 `cloud/scripts/load-test.mjs`：
    - 結合 **Node.js 虛擬學生**（完整執行 `/enter`、`/events` 長輪詢、自動回應教師發出的投票／文字雲／簡答／1–5 評分／限時搶答，並支援背景與手動觸發聊天、舉手、表情）與 **無頭 Edge 瀏覽器學生**（透過原生 CDP 建立獨立無痕分頁，載入真實前端並建立 WebRTC 影音連線）。
    - 內建 `--local-dev`（自動挑選空閒埠號啟動隔離之本機 `wrangler dev` 並於收尾清理）、`--self-test` 全套 7 大互動自動驗收、滿編第 201 人 `HTTP 409` 上限檢查，以及最長運行時間自動離場保險（避免誤耗 Cloudflare 額度）。
- **已驗證（本機自動化與 `wrangler dev` 200 人混合壓測）**：
  - `node --check cloud/scripts/load-test.mjs` 與 `node --test cloud/test/classroom-hub.test.mjs`：**28/28 全數通過**。
  - 本機隔離 `wrangler dev` 滿編實測（1 教師 ＋ 5 位無頭 Edge 學生 ＋ 194 位 HTTP 虛擬學生 ＝ **200 人滿編**，38.0 秒，6,800+ 請求 **0 異常**）：
    - 無頭 Edge 5/5 成功入班；四階入班（50 → 100 → 150 → 199）194/194 成功（p50 182ms / p95 490ms）；第 201 人如預期回傳 `HTTP 409`。
    - 4 題型 1.2 秒併發作答全數零漏票（投票 194/194、文字雲 194/194、簡答 194/194、量表評分 194/194）；51 人搶答併發精準鎖定前 3 名（`200:3`、`409:48`）；抽籤點名、低調加分、25 則聊天、30 次舉手與放下、30 個表情、200 人分組 10 組與全班召回全數 `HTTP 200`。
- **已驗證（Cloudflare 正式站 200 人混合模擬壓測＋實機體感）**：
  - **模擬壓測（483.2 秒，滿載 200 人）**：正式站測試課由教師端實機開課並開啟相機、麥克風與共享簡報（共 2 位實機），搭配 **10 位無頭 Edge 真實瀏覽器學生** 與 **188 位 HTTP 虛擬學生**（合計 200 人滿編，第 201 人如預期遭拒 `HTTP 409`）：
    - **Cloudflare Realtime SFU 與 TURN**：10/10 無頭 Edge 全部入班、**10/10 收到視訊串流、10/10 看到共享簡報**；188/188 入班全數取得 Cloudflare TURN 憑證（12.68 秒全數進場，零限流）。
    - **Durable Object 與互動承載（累計 51,293 次請求，0 筆非預期異常）**：
      - `/events` 長輪詢：**49,603 / 49,603 成功（0 斷線）**，p50 **197ms** / p95 **423ms** / max **989ms**。
      - 教師於 200 人滿載下實發 4 種題型全數零漏票：`vote` 188/188（p50 181ms / p95 452ms）、`word-cloud` 188/188（p50 185ms / p95 231ms）、`short-answer` 188/188（p50 203ms / p95 504ms）、`rating` 188/188（p50 180ms / p95 399ms）。
      - `chat` 61/61、`hand` 172/174（2 筆為狀態切換正常 `409`）、`reaction` 136/136、`leave` 188/188 全部安全收尾釋放。
  - **實機體感**：使用者於正式站 200 人滿載下操作 4 題型課堂出題與檢視實機畫面，回報滿意。
- **重要決策與理由**：
  - 採用「**選項 B 混合壓測**（10 位無頭 Edge 真實 WebRTC 學生 ＋ 188 位 Node.js 虛擬互動學生 ＋ 實機教師與行動裝置）」而非單純開上百個瀏覽器分頁，避免受限於單機解碼 CPU／記憶體，同時驗證 Cloudflare Durable Object 200 人控制面／SQLite 承載與真實 SFU 影音轉送；另於腳本內建自動挑選空閒埠號、同源 `Origin` 標頭與安全自動逾時離場機制，方便日後無痛重跑回歸壓測。
  - 已依使用者授權設定本機 Git `safe.directory`、同步遠端 `32a39e9` 並將壓測工具與進度紀錄推送至 GitHub `main`（Commit `0cc3ac6`）。
- **未完成工作、已知問題與待確認事項**：
  - **未完成工作**：`TODO.md` 其餘實體跨網路試教驗收項目（Windows 桌面 PowerPoint 原音、教材播放中填答、日／越／泰字幕延遲量測與 TXT／SRT 匯出、R2 圖片上傳與課後下載、MP4 錄影直存、分組討論跨網路實測），以及選做之 `cloud/` `npm audit` 開發依賴檢查。
  - **已知問題與邊界**：本次已驗證 200 人滿編之控制面／互動層承載與 10 條無頭 Edge＋實機之 SFU 真實視訊／簡報訂閱；若未來需單獨驗證 200 條同時拉取 WebRTC RTP 封包的 SFU 上限，需先安裝 Go 後以 Pion 補測純媒體訂閱。本機工作區另存有未追蹤目錄 `showcase/`（維持不納入提交）。
  - **待確認事項**：目前無待決定事項。
- **下次開工建議**：
  - **第一個具體動作**：於正式教室以教師電腦搭配行動網路手機執行一次實體跨網路功能驗收（優先覆蓋 Windows 桌面 PowerPoint 原音穿透、長句日／越／泰即時字幕延遲量測、R2 圖片上傳、教師本機 MP4 錄影與課後紀錄匯出），並記得先確認剛才的 200 人壓測測試課已於「課堂紀錄」永久刪除清理。
  - **驗收方式**：確認實體跨網路開關麥原音、多語字幕無 JSON 截斷、以及課後所有匯出檔（MP4／附件／TXT／SRT／CSV／JSON）皆正常開啟，將實測數據回填至 `PROGRESS.md` 與 `TODO.md`。

## 2026-12-07 支援其他老師以 AI 助手獨立建置與無痛升級

- **本輪完成事項**：
  - **可自訂中性入口前綴（`CLASSROOM_ENTRY_PREFIX`）**：更新 `cloud/src/worker.js`、`public/index.html`、`public/app.js`、`cloud/public/history-page.js`（並同步至 `cloud/public/`），支援以環境變數設定中性入口（如 `/class` 或 `/系所簡稱`），自動對應 `/`、`/s`、`/t`、`/h` 短網址、靜態資源、課堂紀錄頁與 QR Code，內部無縫轉發至既有 Durable Object；未設定時預設維持 `/ntputec` 且永遠保留 `/ntputec` 向下相容。
  - **抽離本機私有組態與跨平台部署／升級腳本**：`.gitignore` 加入 `wrangler.local.jsonc`；新增 `cloud/wrangler.local.example.jsonc` 與跨平台 `cloud/scripts/deploy-local.mjs`（直接以 Node 執行 `wrangler.js` 避開 Windows 空白路徑問題），於 `cloud/package.json` 提供 `check:local-config`、`deploy:local`（首次部署）與 `upgrade:local`（同步前端、跑測試、檢查空堂並保留設定即時切版）。
  - **新老師 AI 建置指南與文件同步**：新增 `docs/新老師AI建置指南.md`（含首次建置與日後升級 AI 提示詞、5 步驟標準流程與 Cloudflare／Gemini 金鑰對照表），同步更新 `README.md`、`AGENTS.md` 與 `docs/Cloudflare雲端部署指南.md`。
- **已驗證（本機自動化與預演）**：
  - `node cloud/scripts/sync-public.mjs`：同步 12 個共用前端檔至 `cloud/public/` 成功。
  - `node --test cloud/test/classroom-hub.test.mjs`：**28/28 全數通過**（新增 `CLASSROOM_ENTRY_PREFIX` 自訂入口與 `/ntputec` 向下相容、JSONC 解析與 `loadLocalConfig` 欄位驗證 2 項測試）。
  - `deploy-local.mjs` 完成 `check`、`init --dry-run` 與 `upgrade --dry-run` 實測（打包 `140.23 KiB`／gzip `31.86 KiB`，含空白路徑之 Windows 環境無異常）。

## 2026-12-07 修復即時字幕 Gemini JSON 截斷錯誤並發布上線

- **問題現象與根因**：
  - 使用者測試即時字幕時出現 `Gemini 翻譯失敗（network：Unterminated string in JSON at position 834 (line 6 column 68)），暫時保留可用字幕。`
  - 排查 `cloud/src/caption.js` 確認：`maxOutputTokens` 原寫死為定稿 `300`／暫譯 `180`，但 Gemini API 的 `maxOutputTokens` 同時包含思考 Token（`thinkingLevel: 'LOW'`）與輸出 Token，長句翻為五語 JSON 時容易在最後一語（第 6 行 `"th"`）觸發 `MAX_TOKENS` 截斷；且 `JSON.parse()` 位於 `fetch()` 共用 `try / catch` 內，導致截斷被誤報為 `network` 並連打最多 6 個備援模型。
- **本輪完成事項**：
  - 更新 `cloud/src/caption.js`：
    - 依原文字數與目標語言數動態放大 `maxOutputTokens`（定稿 `1200`～`3072`、暫譯 `512`～`1024`），定稿逾時由 `5000ms` 放寬為 `8000ms`。
    - 依模型支援等級設定 `thinkingLevel`（`gemini-3.8-flash` 維持 `LOW`，`gemini-3.1-flash-lite` 等支援極簡思考之備援模型改用 `MINIMAL`）。
    - 新增 `finishReason === 'MAX_TOKENS'` 偵測：定稿遇截斷時對同一模型以加倍上限（最高 `4096`）重試一次；若極端情況下仍於尾端截斷，改以嚴格字串掃描救回已完整輸出的語言譯文（`partial: true`）避免整句作廢，且不再盲目連打其餘備援模型。
    - 分離網路、逾時與 JSON 解析錯誤，明確回報 `timeout`／`network`／`truncated`／`invalid-json`。
  - 更新 `cloud/test/classroom-hub.test.mjs`：新增動態 `maxOutputTokens`、`thinkingLevel`、`MAX_TOKENS` 同模型加碼重試、斷尾局部救援（含跳脫引號）及 `truncated`／`invalid-json` 分類測試案例。
- **已驗證（本機自動化與打包預演）**：
  - `node --check cloud/src/caption.js` 通過。
  - `node cloud/scripts/sync-public.mjs` 同步 12 個共用前端檔案成功。
  - `node --test cloud/test/classroom-hub.test.mjs`：**26/26 全數通過**（0 失敗）。
  - Wrangler 4.169.1 `--dry-run` 打包預演通過（`139.20 KiB`／gzip `31.57 KiB`）。
- **已驗證（Cloudflare 正式站上線核對）**：
  - 發布前確認 `/ntputec/fixed-class` 回傳 `200 {}` 空堂，核對候選版與前版（`e38c97b0`）完全一致之 13 項綁定（原課堂 Durable Object、私有 R2 `CHAT_ATTACHMENTS`、品牌變數與 6 組機密），並以 `--durable-objects-code-update-mode immediate` 切版至 `6255b148-0533-45d7-9dc6-1c60a3bd408d`（100% 流量），發布後立即刪除私有暫存組態檔。
  - 線上實測核對：`/`、`/s`、`/t`、`/h` 均回傳 `302` 與正確落點；`/ntputec`、`/ntputec/teacher`、`/ntputec/teacher/history` 均回傳 HTTP `200` 且保留品牌抬頭；`/ntputec/fixed-class` 回傳 `200 {}` 與 `X-Classroom-Build: interact-v2-w3`；未授權 `POST /ntputec/class-history-list` 回傳 `403`。
- **未完成工作與下次接續**：
  - 請於正式教室續測長句即時字幕（含日／越／泰翻譯與 SRT／TXT 匯出）以及 `TODO.md` 其餘實體跨網路試教驗收項目，實測後回填結果。

## 2026-12-05 整合互動強化版功能回本專案並發布上線

- **本輪完成事項**：
  - 依使用者「直接在本專案處理強化版功能並部署上線、同步 GitHub」之指示，將 `C:\Codex_Projects\20261205online-classroom-interact`（Commit `fb80305`）中已驗證完成的互動強化功能完整整合回本專案（15 個來源檔，並由 `sync-public` 同步產生共 12 個共用前端檔至 `cloud/public/`），另同步補齊自架版固定入口閘道 `sites/classroom-gateway/worker.js`（加入 `/class-interact` 端點與 `/interact-tools.js` 靜態資源）：
    - **第 1 波（授課進度與舉手提示）**：課堂工具 4 分區選單（`互動出題`／`課堂互動`／`即時字幕`／`課堂管理`）、浮動進度膠囊（`已繳交 N / M 人｜查看結果`）、教師端高對比舉手人數徽章與「✋ N 人舉手」浮動膠囊。
    - **第 2 波（抽籤／搶答／低調加分）**：新增 `public/interact-tools.js` 與 `/class-interact` 端點，支援不重複抽籤點名、Durable Object 伺服器判時限時搶答（前 3 名）與低調隱私課堂加分（僅教師看全班分數、當事人吐司提示、SQLite 持久化與課堂紀錄 CSV 匯出）。
    - **第 3 波（統一課堂出題＋簡答／評分）**：整合課前多題型草稿庫與課中 4 題型「課堂出題」側欄（`投票`／`文字雲`／`簡答`／`評分`），支援 200 字匿名簡答卡片流＋放大講評、1–5 分量表評分與平均分分布、必填視窗與互斥保護，以及「課堂紀錄」對應頁籤、CSV／JSON 匯出與垃圾桶永久刪除。
    - **跨版保護與視覺優化**：保留等候頁版本偵測自動重整保護（`X-Classroom-Build: interact-v2-w3` 標頭，空堂 `/fixed-class` 主體維持 `{}`），以及課堂工具選單對稱排版、彈窗一致性、精簡恢復膠囊、手機單行抬頭與課堂紀錄 9 分頁膠囊列優化；依既有範圍決議不納入第 4 波圖上點選（Hotspot）。
  - 同步更新 `README.md`、`TODO.md` 與本檔 `PROGRESS.md`。
- **已驗證（本機自動化與打包預演）**：
  - `node cloud/scripts/sync-public.mjs`：同步 12 個共用前端檔案至 `cloud/public/` 成功。
  - `node --test cloud/test/classroom-hub.test.mjs`：**25/25 全數通過**（0 失敗）。
  - `node --check`：12 支更新之 JS／MJS 檔案語法檢查全部通過。
  - 本機 `server.mjs` HTTP 煙霧測試：`/ntputec/teacher`（HTTP `200`，含新版進度膠囊元件）、`/ntputec/interact-tools.js`（HTTP `200`）與 `/ntputec/fixed-class`（HTTP `200`，`{}`）皆通過。
  - Wrangler 4.169.1 `--dry-run` 打包預演通過（`15` 個靜態資源、總上傳 `134.26 KiB`／gzip `30.44 KiB`）。
- **已驗證（Cloudflare 正式站上線核對）**：
  - 發布前確認 `/ntputec/fixed-class` 回傳 `200 {}` 空堂，核對候選版與前版（`973420f0`）完全一致之 13 項綁定（原課堂 Durable Object、私有 R2 `CHAT_ATTACHMENTS`、品牌變數與 6 組機密），並以 `--durable-objects-code-update-mode immediate` 切版至 `e38c97b0-1605-43f3-a2a1-22b0c33a82c6`（100% 流量），發布後立即清理私有暫存組態檔。
  - 線上實測核對：`/`、`/s`、`/t`、`/h` 均回傳 `302` 與正確落點；`/ntputec`、`/ntputec/teacher`（含品牌抬頭、校徽、進度膠囊）與 `/ntputec/teacher/history`（含簡答／評分／加分頁籤）均回傳 HTTP `200`；`/ntputec/fixed-class` 回傳 `200 {}` 與 `X-Classroom-Build: interact-v2-w3`；未授權 `POST /ntputec/class-history-list` 回傳 `403`；`app.js`、`classroom.js`、`group.js`、`interact-tools.js`、`teacher-tools.js`、`style.css`、`history-page.js` 等 7 支靜態資源 SHA-256 雜湊與本機 `cloud/public/` 完全一致。
- **未完成工作／已知問題／待確認事項**：
  - 核心待辦仍為正式站實體跨網路多人試教驗收（含原本 P0 清單與本次上線的第 1～3 波互動功能實機跨網路複測），以及選做的 `npm audit` 開發依賴檢查；目前無阻礙性問題。
- **下次開工建議**：
  - **第一個具體動作**：於正式教室以教師電腦搭配行動網路手機執行完整跨網路試教驗收（含多人影音、PowerPoint 原音、4 題型課堂出題與進度膠囊、抽籤／搶答／加分、舉手徽章、日／越／泰字幕延遲、R2 附件、MP4 錄影與課後紀錄匯出）。
  - **驗收方式**：確認跨網路互動與所有課後匯出檔（MP4／TXT／SRT／CSV／JSON／附件）正常，將實測結果回填至 `PROGRESS.md` 與 `TODO.md`。

## 2026-12-05 盤點 InterAct_New 並建立獨立互動強化版專案（v2）

- **本輪完成事項**：
  - 閱讀 `C:\Codex_Projects\InterAct_New` 之核心文件與原始碼結構（依安全規範未讀取其私人金鑰／備份檔），對照本平台盤點可借鏡之互動功能。
  - 依使用者「原版保留、新版另外處理（方案一）」決策，從本專案穩定提交 `7c8a3ea` 唯讀複製 69 個已追蹤乾淨檔案建立獨立專案資料夾 `C:\Codex_Projects\20261205online-classroom-interact`（未複製 `.git`、`.wrangler`、`.classroom-data`、`showcase/` 或任何私人設定），並於新專案完成專屬 `AGENTS.md`、`README.md`、`TODO.md`、`PROGRESS.md` 更新。
  - **已驗證（新專案基準測試）**：於 `C:\Codex_Projects\20261205online-classroom-interact` 完成 `npm --prefix cloud ci`（76 套件）、`node cloud/scripts/sync-public.mjs`（11 個共用前端檔）與 `node --test cloud/test/classroom-hub.test.mjs`（**22/22 全數通過**）；本原版專案程式碼與線上正式站皆未做任何更動。
- **重要決策與理由**：
  - **原版與 v2 徹底隔離**：保留本專案與現行 Cloudflare 正式站（`973420f0`）作為零風險穩定教學／備援環境；後續互動強化（項目 2 授課進度膠囊與舉手徽章 → 項目 3 抽籤／搶答／課堂加分 → 項目 1A 簡答與評分 → 項目 1B 擷取共享畫面與圖上點選 Hotspot）一律於獨立專案 `C:\Codex_Projects\20261205online-classroom-interact` 與獨立新 Cloudflare Worker 進行。
- **未完成工作／已知問題／待確認事項**：
  - 本原版專案待辦與上輪相同（見 `TODO.md`：正式站實體跨網路多人試教驗收與選做之 `npm audit` 開發依賴檢查）；無新增阻礙或待決定事項。
- **下次開工建議**：
  - **若接續開發互動強化版（v2）**：改開啟新工作區 `C:\Codex_Projects\20261205online-classroom-interact` 並輸入「開工」，先敲定項目 1、2、3 細部互動規格與課堂工具分區，再啟動第 1 波（項目 2）。
  - **若接續本原版專案**：於正式教室以教師電腦搭配行動網路手機完成 `TODO.md` 所列跨網路試教驗收並回填結果；驗證標準為影音、教材原音、活動填答、多語字幕與課後匯出檔皆正常。

## 2026-12-04 Gemini API 擴充可行性盤點（暫緩實作）

- **本輪完成事項**：完成開工盤點與 Gemini API 擴充可行性研究（檢視 `cloud/src/caption.js`、`cloud/src/chat-store.js`、`cloud/src/classroom-hub.js`、`cloud/src/worker.js`、`cloud/public/history-page.js`、`public/index.html`、`public/teacher-tools.js`），彙整課前／課中／課後與分組、學生端、多模態等延伸構想（如課後 AI 課堂總結、字幕／截圖一鍵出題、字幕專業詞彙表、分組巡堂摘要、遲到生共用快取補進度、文字雲語意歸類等），未更動程式碼或線上部署。
- **重要決策與理由**：使用者評估目前尚無迫切新增的 AI 功能需求，決定**暫緩實作**；維持現有平台輕量、穩定與零多餘干擾，僅保留既有 Gemini 即時多語字幕與校對，待實際教學出現具體痛點時再精準規劃。
- **未完成工作／已知問題／待確認事項**：同前輪，核心待辦仍為 `TODO.md` 所列之正式站實體跨網路多人試教驗收（PowerPoint 原音、教材播放中填答、分組討論、日／越／泰字幕延遲、R2 圖片上傳與下載、MP4 錄影與 TXT／SRT 匯出）及選做的 `npm audit` 開發依賴檢查；無新增阻礙或待確認事項。
- **下次開工建議**：
  - **第一個具體動作**：於正式教室以教師電腦搭配實體手機（切行動網路）執行一次完整試教驗收，逐項檢核上述跨網路互動與匯出項目。
  - **驗收方式**：確認跨網路影音、教材原音、活動填答、多語字幕與課後匯出檔（MP4／TXT／SRT／附件）皆正常，將實測數據回填至 `PROGRESS.md` 與 `TODO.md`。

## 2026-12-04 學生入班網址 QR Code

- 新增零依賴離線純前端 ISO/IEC 18004 QR Code 產生模組 `public/qrcode.js`（同步至 `cloud/public/qrcode.js`，並加入 `cloud/scripts/sync-public.mjs`、`cloud/src/worker.js`、`server.mjs` 與 `sites/classroom-gateway/worker.js` 靜態資源清單）：
  - 支援 UTF-8 Byte Mode、Error Correction Level M（15% 容錯率）、版本 1–12（最高 287 bytes）、8 組標準 Mask 評分與標準 4 格靜音白邊；直接於瀏覽器本機產生 SVG 向量圖與 720px+ 高解析 PNG 圖檔，無須呼叫外部第三方服務。
- 更新 `public/index.html`、`public/app.js`、`public/style.css`（同步至 `cloud/public/`）：
  - **課前大廳入口**：固定教師入口頁的「課前工具」列新增「學生 QR Code」按鈕（手機版調整為 2×2 網格），開課前即可預先展示或下載 QR Code PNG 貼入簡報。
  - **課中頂部列入口**：上課中 `#invite-box` 於「複製入班連結」旁新增附圖示的「QR Code」按鈕（維持頂部列 43px 單排且學生端隔離隱藏），點擊彈出高對比白底黑碼視窗，內含課名、學生入班網址（Cloudflare 正式站自動對應根路徑短網址 `https://<domain>/`）、一鍵複製連結與「下載 PNG」。
- **已驗證（自動化單元測試）**：`node cloud/scripts/sync-public.mjs` 與 `node --test cloud/test/classroom-hub.test.mjs` 全數通過 **22/22**（新增獨立 QR 解碼器驗證 Version 1～10 矩陣、Format/Version Info、Reed-Solomon 症候群全為 0 並完整還原原網址，以及 Worker `/qrcode.js`、`/ntputec/qrcode.js`、`/tec/qrcode.js` 靜態路由）。
- **已驗證（本機瀏覽器預覽）**：以本機 `server.mjs` 搭配無頭 Edge 驗證教師課前大廳 QR 彈窗與 PNG 產檔（有效 PNG 標頭 23 KB）、上課中桌機（1280×760，頂部列 43px 零溢出）與手機（390×844）彈窗排版，以及學生端完全隱藏教師邀請與 QR 按鈕。
- **已驗證（正式站上線核對）**：空堂預演並即時切版至 `0a89e794-dfd9-4fb7-904f-107d90bd1a71`（100% 流量），保留原課堂 Durable Object、私有 R2、品牌變數與 6 組機密綁定，並已清理私有暫存組態；核對 `/`、`/t`、`/h`、`/s` 轉址 `302`、師生與紀錄頁 HTTP `200`（含品牌抬頭與 QR 介面元素）、未授權紀錄查詢 `403`，以及正式站 `/ntputec/qrcode.js`、`/ntputec/app.js`、`/ntputec/style.css` SHA-256 雜湊與工作副本完全一致。
- **2026-12-04 實機手機掃碼測試排查與修復（已發布上線 `973420f0-bdb1-43d3-8321-0494bb934c0f`）**：
  - 使用者以 Android 系統內建瀏覽器掃碼登入測試課後，電腦端看得到手機相機畫面，但手機端本機「你」與教師畫面均顯示全黑（非頭像），且底部工具列圖示顯示為實心方塊。
  - **已查出根因並修復**（`public/app.js`、`cloud/public/group.js`、`public/style.css`、`public/index.html`，已同步至 `cloud/public/`）：
    1. 本機 `#local` 先掛入空的 `localStream`、事後 `addTrack` 又未呼叫 `.play()`，且進教室搬移 `#local-tile` DOM 後未續播，導致部分行動瀏覽器／內建瀏覽器停在黑畫面；改為先解除 `hidden`、依軌道建立新 `MediaStream([video])` 並主動呼叫 `play()`＋`loadedmetadata`／點擊手勢喚醒。
    2. 遠端 `lessonTiles` 的 `<video>` 原本於 `hidden = true` 時指派 `srcObject`、缺 `muted`/`playsinline`/`webkit-playsinline` HTML 屬性且未呼叫 `.play()` 或監聽 `track.onunmute`；改為先顯示再掛流、補齊屬性、主動呼叫 `play()`，遭阻擋時透過 `#play-audio` 或手勢一併解鎖所有 `<video>` 與 `<audio>`。
    3. `public/style.css` 4 處 `mask:` 缺少 `-webkit-mask:` 前綴，導致較舊核心之 Android 內建瀏覽器將 SVG 圖示繪製為實心方塊；已補齊 `-webkit-mask:`。
  - **已驗證（自動化與正式站核對）**：通過語法檢查、`sync-public` 與 `node --test cloud/test/classroom-hub.test.mjs`（22/22）；空堂即時切版至 `973420f0-bdb1-43d3-8321-0494bb934c0f`（100% 流量），保留原課堂 Durable Object、私有 R2、品牌變數與 6 組機密綁定並清理暫存設定；核對 `/`、`/t`、`/h`、`/s` 轉址 `302`、師生與紀錄頁 HTTP `200`、未授權查詢 `403` 及 `/ntputec/qrcode.js`、`/ntputec/app.js`、`/ntputec/group.js`、`/ntputec/style.css` SHA-256 雜湊與工作副本完全一致。
  - **已驗證（實體手機與電腦複測）**：使用者於新版正式站以手機掃描學生入班 QR Code 並實測雙向視訊與介面顯示，回報功能完全正常，並已提交推送至 GitHub `main`（Commit `7c8a3ea`）。
- **重要決策與理由**：
  - 採用零依賴純前端 ISO/IEC 18004 QR Code 產生器（`public/qrcode.js`），不依賴外部圖片 API，確保離線／內網可用且不外洩教室連結或測試金鑰。
  - 行動端 `<video>` 改為先解除隱藏再為新軌道建立獨立 `MediaStream` 並主動 `play()`（搭配 `loadedmetadata`、`track.onunmute` 與手勢喚醒），避免 Android 系統內建瀏覽器對空串流加軌或 `display: none` 掛流造成黑畫面；另補齊 4 處 `-webkit-mask` 確保舊核心瀏覽器正常顯示按鈕圖示。
- **未完成工作、已知問題與待確認事項**：
  - **未完成工作**：多人跨網路試教（含分組討論、PowerPoint 教材原音、日／越／泰字幕延遲量測、教材播放中填答、R2 附件與 MP4／TXT／SRT 匯出）及 `npm audit` 開發依賴升級檢查仍列於 `TODO.md`。
  - **已知問題／待確認事項**：目前無阻礙性問題或待決定事項；本機工作區另存有未追蹤目錄 `showcase/`（本次未納入提交）。
- **下次開工建議**：
  - **第一個具體動作**：於正式教室以教師電腦搭配實體手機（切行動網路）執行一次完整試教驗收（PowerPoint 教材原音、教材播放中填答投票／文字雲、分組討論、日／越／泰字幕延遲、R2 圖片上傳與課後下載、MP4 錄影與 TXT／SRT 匯出）。
  - **驗收方式**：確認上述各項跨網路實測行為與匯出檔案皆正常，並將實測數據與結果回填至 `PROGRESS.md` 與 `TODO.md`。

## 2026-12-03 即時字幕防卡死與自動復活

- 針對連續講課或共享其他視窗時，瀏覽器 Web Speech API 偶發自動重啟失敗或靜默假死（燈號仍顯示收音中卻不再出字），更新 `public/captions.js`、`public/app.js`、`public/style.css`（同步至 `cloud/public/`）：
  - `rec.start()` 失敗時以指數退避自動重試，不再靜默死亡；啟動逾 5 秒無 `onstart` 回應時強制 `abort()` 重建。
  - 新增雙重看門狗：透過 `AudioContext` 監測麥克風即時音量，若偵測到正在講話卻逾 6.5 秒無任何辨識事件即主動無感重啟；且每 45 秒於句尾空檔（最長 55 秒）輪換乾淨實例，避開 Chrome 約 60 秒強制斷線。
  - 單句未定稿累積達 220 字自動切段定稿並輪換（送出上限 450 字，避開後端 500 字拒收）；`onend` 斷開時自動將最後未定稿內容補發為定稿不漏字。
  - 右下角燈號改為反映真實辨識狀態（收音中／重連中／待命），並支援直接點擊燈號一鍵手動重啟；另監聽 `online` 與 `visibilitychange` 自動喚醒。
- **已驗證（自動化測試與模擬驗證）**：`npm --prefix cloud run sync-public` 與 `npm --prefix cloud test` 全數通過 **20/20**；本機模擬腳本驗證 `start()` 連拋例外重試恢復、說話音量假死偵測重啟、啟動逾時重啟、點擊燈號手動重啟、超長句自動切段與 `onend` 補定稿全數通過。
- **已驗證（正式站上線核對）**：空堂預演並即時切版，保留課堂 Durable Object、私有 R2、品牌變數與 6 組機密綁定；`/`、`/t`、`/h`、`/s` 轉址 `302`、師生與紀錄頁 HTTP `200`、未授權紀錄查詢 `403`，正式站 `/captions.js`、`/app.js`、`/style.css` 雜湊與工作副本相符。
- **仍待驗收**：實際長時間講課（含切換共享視窗）之實體字幕穩定度與多語（日／越／泰）延遲量測，仍依 `TODO.md` 續驗。

## 2026-12-03 修復跨地點／手機單向無聲

- 針對跨地點電腦與 Android 手機測試出現的單向無聲（先開相機再補開麥克風缺音軌 `a=ssrc`、行動網路／NAT 250 毫秒提早截斷 TURN 候選、主通道缺版本號與斷線自動重連、`<audio>` 反覆重建觸發手機自動播放阻擋），修正 `cloud/src/classroom-hub.js` 與 `cloud/public/group.js`：
  - 主影音改為只向 Cloudflare Realtime SFU 發布實際已開啟的軌道；若先開相機再補開麥克風（或反之），自動重新發布雙軌並遞增 `pub` 版本號，全關時呼叫 `unpublish` 釋放 session；後端檢查 `publish` 與 `subscribe` 回傳的軌道 `errorCode`，部分軌道未就緒時回傳 `partial: true` 觸發補連。
  - `waitForIce` 改為依候選類型收斂，有設定 TURN 時不再於僅取得內網 `host` 候選後 250 毫秒截斷，保留時間取得 `srflx`／`relay` 候選（拿到 `relay` 後 150 毫秒收斂，上限 2200 毫秒）。
  - 發送端與接收端均監聽 `connectionState` 與 `iceConnectionState`，`disconnected` 逾 4 秒或 `failed` 時自動退避重連；`<audio>` 元素改為依參與者復用不於切換空窗重建，並於使用者操作手勢時自動解鎖播放。
- **已驗證（自動化測試與模擬驗證）**：`npm --prefix cloud test` 通過 **20/20**（新增單軌重發／`pub` 版本遞增／`unpublish` 與 SFU `errorCode`／`partial` 攔截 2 項測試）；本機前端行為腳本通過 TURN 延遲收斂、先開相機再開麥重發、`pub` 變動重訂、`<audio>` 復用與手勢解鎖、以及 `failed` 單次退避自動重連。
- **已驗證（正式站上線與實體跨地點複測）**：空堂預演並即時切版，保留課堂 Durable Object、私有 R2、品牌變數與 6 組機密綁定；核對 `/`、`/t`、`/h`、`/s` 轉址 `302`、師生與紀錄入口 HTTP `200`、未授權紀錄查詢 `403` 及 `/group.js` 雜湊相符。使用者隨後以電腦與跨地點 Android 系統瀏覽器實機複測正式站雙向語音，回報完全正常並指示同步至 GitHub。
- **仍待驗收**：多人跨網路試教（含分組討論、PowerPoint 教材原音、日／越／泰字幕延遲量測、教材播放中填答、R2 附件與 MP4／TXT／SRT 匯出）仍依 `TODO.md` 逐項驗收。

## 2026-12-03 即時字幕縮短等待

- 瀏覽器一回傳繁中暫稿，講者端立即顯示並送往學生端。雲端只對本房間目前有人選用的外語，將可辨識的短句提前送 Gemini 暫譯。暫譯有節流與逾時限制，定稿後原位更新，五語定稿仍供課後逐字稿匯出。
- 18 項自動化測試通過。三個本機 Edge 分頁驗證講者可在網路請求放行前看到繁中暫稿，學生可在句子定稿前看到繁中或英文，英文畫面未閃現中文，最後以正式譯文更新同一行，逐字稿只存定稿。測試由合成辨識事件觸發，模擬翻譯延遲 450 毫秒，從放行暫稿到學生顯示測得繁中約 48 毫秒、英文約 494 毫秒。真實開口到出字仍需雙端實測。
- 空堂即時切版，保留課堂 Durable Object、私有 R2、品牌和六組機密綁定。正式師生與紀錄入口回傳 HTTP 200，新版 `app.js`、`captions.js` 雜湊相符。
- 正式站的獨立診斷房以模擬暫稿、真實 Gemini 和兩個 Edge 學生分頁驗證。第一輪未收到英文暫譯。重跑時，從送出模擬暫稿到繁中顯示約 0.27 秒，英文暫譯約 2.37 秒，定稿更新同一行。另一次 API 測試首句及後續英文暫譯約 1.97 秒及 1.05 秒，五語定稿成功。診斷房均已關閉。這些時間從送出文字開始，實體裝置從開口到顯示與日／越／泰暫譯仍待驗收。
- 使用者回報新版可用，並確認同步至 GitHub。各語言的實體裝置測量結果仍待補記。

## 2026-12-03 分享教材音訊

- 雲端版會向桌面瀏覽器要求取得分享畫面及選用的音訊。教材音訊與共享畫面使用同一共享通道的兩條軌道，與講者麥克風、相機通道分開。音訊擷取結束或瀏覽器只回傳視訊時，教材畫面仍可繼續。停止分享、離場或換小組會釋放教材音軌。
- 13 項雲端測試通過。本機以兩個 Edge 分頁及 WebRTC 轉送替身驗證學生在講者關麥時收到教材音軌和音訊 RTP，開關麥克風保持教材音軌，以及音軌結束與僅分享畫面的流程。
- 空堂時完成部署預演並即時切版，保留原課堂 Durable Object、私有 R2、品牌設定與 6 組機密綁定。師生及紀錄入口回傳 HTTP 200，正式站 `app.js` 和 `group.js` 雜湊與工作副本相同。
- 在正式 Worker 的獨立 Edge 診斷房使用合成音訊和共享畫面，經實際 Cloudflare Realtime SFU 轉送。講者的麥克風關閉時，學生端開始播放教材音軌，WebRTC 記錄收到音訊 RTP 封包且總音訊能量大於零。停止分享後學生端的音訊和畫面皆移除，診斷房已關閉。仍需以桌面 PowerPoint 原生分享選單與兩台實體裝置驗收實際聽感。

## 2026-12-03 GitHub 與跨電腦交接

- 使用者確認正式站的新功能可用。GitHub 這輪收錄雲端必填投票與文字雲、全班匿名結果、再次公布、兩類多則草稿及相關測試。
- [換電腦重建與排錯](docs/重建與排錯.md)彙整已遇到的部署、影音、字幕、課堂互動與自架固定入口問題，並區分建立新教室、另一台電腦維護同一間教室和重建自架版。README 內有可直接交給 Codex 的指令。
- 獨立 Git 副本完成 `npm --prefix cloud ci`、前端同步、13 項雲端測試、Wrangler 4.169.1 部署預演、本機 Workerd 與 Edge 的草稿及發布流程。自架版環境檢查及 Go SFU 基礎測試也通過。全新 Cloudflare 帳號實際部署仍待驗收。
- 乾淨安裝的 `npm audit` 回報三項高嚴重性項目，涉及 `wrangler`、`miniflare`、`ws` 開發工具依賴。`npm ls --omit=dev --depth=0` 顯示雲端套件沒有生產依賴。升級及重新驗收列入待辦。
- 下一次開工先按重建指南確認目標 Worker 與本機測試基準。實體跨網路、教材播放中的填答、日／越／泰字幕和課後匯出仍按 TODO 逐項驗收。

## 2026-12-03 投票與文字雲草稿清單

- 兩種活動可各自新增多則草稿，並帶入舊版各一則草稿。課前顯示完整清單，課中優先顯示最近使用的三則，支援查看全部並選題。臨時修改可直接發布或另存新題，刪除前會顯示題目供教師確認。刪除已選草稿會清空待發布預覽。
- 13 項 Cloudflare 自動化測試通過。本機 Edge 以舊投票與舊文字雲各一則為起點，新增至各五則，驗證重整、編輯、取消與確認刪除、選用、修改、另存、保留原稿，以及師生端必填和公布結果。草稿保存在同一個網址的同一瀏覽器。
- 發布前確認空堂，保留課堂 Durable Object、私有 R2、品牌設定與六組機密綁定。正式師生及紀錄入口和課堂查詢皆回傳 HTTP 200，四項前端資源雜湊相符。使用獨立 Edge 設定檔從正式教師入口驗證兩類舊草稿帶入、各存五則後重整仍保留、編輯投票，以及逐則刪除投票與文字雲。

## 2026-12-03 必填課堂活動與全班公布結果

- 發布投票或文字雲後，學生立即看到必填視窗。已送出者直接回到課堂，遲到或重整後尚未作答者會看到同一題。送出失敗會保留已填內容。
- 教師可查看作答人數，結束後全班直接看到匿名統計。投票結果顯示票數與百分比，文字雲顯示各詞的出現次數。結果可收合，教師可再次公布。每次只開放一項活動，與分組討論互斥。
- 自動化測試 13 項通過。本機 Workerd 與 Edge 的教師、桌面學生、390 像素學生三端驗證通過，涵蓋必填視窗、Esc 防略過、遲到入班、送出失敗重試、重整後保留已作答狀態、結束後公布及再次公布。
- 發布前確認空堂。新版保留課堂 Durable Object、私有 R2 附件、品牌設定及 6 組機密綁定。發布後確認師生與課堂紀錄短網址均回傳 HTTP 200，師生頁含必填視窗，三項前端資源雜湊相符，未授權的課堂紀錄查詢回傳 HTTP 403。正式站師生實機填答與教材播放待驗收。
- 使用者回報剛發布後，學生端仍未彈出投票。原部署使用 Cloudflare 的預設延後更新策略，房間 Durable Object 最多可繼續使用舊程式 5 分鐘。當時的房間回應未留存，因此這是最可能的原因。後續在同一正式 Worker 的獨立診斷房確認房間後端回傳必填活動狀態，Edge 學生端可立即看到投票與文字雲、成功提交，並在教師結束後看到結果。診斷房已關閉。固定入口和實體裝置待複驗。[Cloudflare Durable Objects 更新策略](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)，查閱日期為 2026-12-03。

## 2026-12-02 專屬字幕帶（1A）、雙路視訊教材＋老師鏡頭（2A）與短網址正式站遷移

- **獨立專屬字幕帶（方案 1A）**（`public/index.html`、`public/captions.js`、`public/classroom.js`、`public/style.css`、`cloud/public/group.js`，同步至 `cloud/public/`）：
  - 將 `#caption-bar` 改為貼齊底部工具列正上方的滿寬專屬字幕帶，顯示最新 1 句（正中央置中對齊、最多 2 行、加寬減少折行），並將收音狀態徽章與語言下拉選單獨立靠右排在同一列。
  - `classroom.js`（`fitShare`）、`group.js`（`refreshGallery`）與側欄 CSS 同步監聽並扣除 `--caption-height`，開啟字幕時簡報／視訊舞台自動微縮讓位，**100% 不遮擋簡報畫面**；關閉字幕後自動回復滿版。
- **Cloudflare SFU 雙路視訊：共享教材＋老師鏡頭（方案 2A）**（`cloud/src/classroom-hub.js`、`cloud/public/group.js`、`public/app.js`）：
  - 後端新增獨立的共享教材 SFU 發布／訂閱通道（`publish-share`／`unpublish-share`／`subscribe-share`／`subscribe-share-answer`／`unsubscribe-share`），與既有的相機＋音訊主通道完全分離（開關分享不中斷老師鏡頭與聲音），並修正 `member.sharing` 不再被相機關閉誤擋。
  - 學生端大舞台以獨立 `remoteShareTile` 顯示共享教材（搬移 DOM 後主動 `video.play()`），老師個人卡片保留並置頂於右側參與者欄第一格（`order: -1`），同步顯示老師即時鏡頭或頭像。
  - 針對 Cloudflare Realtime ICE-Lite 特性優化 `waitForIce`（取得首個 ICE 候選後 250ms 即送出 SDP，保底 1200ms；共享訂閱排程縮至 50ms），將分享畫面與影音連線建立時間從約 10 秒縮短至 1～2 秒。
- **短網址正式站切換與舊站清理**：
  - 使用者完成 Cloudflare 帳號子網域縮短並建立全新短名正式教室，完成 6 組機密設定與實機全功能驗證；已刪除舊版 `ntputec-online-classroom` Worker，保留共用私有 R2 儲存桶 `CHAT_ATTACHMENTS`。
- **今日踩坑與解法紀錄（重要決策與理由）**：
  1. **Cloudflare Static Assets 預設攔截根路徑 `GET /`**：新增 `/` → `/ntputec` 302 轉址後，線上打 `/` 仍被靜態資源層直接吐出 `200 index.html`；透過在 `wrangler.jsonc` 加入 `assets.run_worker_first: ["/"]` 並於 `worker.js` 同時支援 `GET`/`HEAD` 解決。
  2. **單一 SFU PeerConnection 硬塞「相機＋螢幕分享」兩路視訊與空軌缺 `a=ssrc`**：預先建立無 track 的 `sendonly` transceiver 不會產生 `a=ssrc`，導致事後 `replaceTrack` 無法被 Cloudflare SFU 識別；加上單一 session 重建會干擾主相機連線，最終改採**獨立共享教材 SFU 通道**（`publish-share`／`subscribe-share`），1 軌進 1 軌出完全隔離、穩定零干擾。
  3. **`/media-state` 舊防呆誤擋純分享**：原本 `member.sharing = member.camera && data.sharing === true` 會在未開相機時強制清掉 `sharing` 狀態；改為 `member.sharing = data.sharing === true` 並補入單元測試回歸保護。
  4. **DOM 搬移 `<video>` 可能造成瀏覽器暫停播放**：學生端將 `remoteShareTile` 移入 `#share-stage` 後主動補呼叫 `video.play().catch(() => {})`。
  5. **`waitForIce` 等滿 4.5 秒導致共享延遲高達 ~10 秒**：透過 `wrangler tail` 即時日誌抓出師生兩端各枯等 4500ms ICE gathering timeout；利用 Cloudflare SFU 為 ICE-Lite 特性，收到首個候選後 250ms 即送出 SDP（保底 1200ms），連線速度縮短為 1～2 秒。
  6. **部署避免覆寫正式站私有綁定**：因公開版 `wrangler.jsonc` 不含正式站 Worker 名稱、R2 bucket 名稱與品牌變數，部署前必先以 `wrangler versions view` 核對既有綁定與 6 組 Secrets，並以 `.wrangler/tmp/` 暫存設定部署後即刪，維持公開儲存庫乾淨無私有設定。
- **已驗證與仍需人工確認區分**：
  - **已驗證（自動化單元測試）**：`npm --prefix cloud run sync-public` 與 `npm --prefix cloud test` 全部通過 **12/12**（含獨立共享通道發布／訂閱／釋放、無相機純分享狀態、跨裝置課堂紀錄權杖、短路徑轉址、即時字幕與教師公告）。
  - **已驗證（本機瀏覽器預覽）**：本機無頭 Edge（1280×760）確認浮動狀態 Toast 3.5 秒淡出、頂部列小綠點、課堂紀錄頁 7+ 筆獨立捲動與跨裝置密碼解鎖，以及專屬字幕帶置中（高 54px、與教材舞台重疊 0px）。
  - **已驗證（正式站實機雙端驗收）**：使用者於新版短網址正式站（Version ID `7cb5e94d-a5e7-445f-9256-c4fba10ca389`）實測確認字幕、聊天室、專屬置中字幕帶、共享教材大畫面＋右側首格老師鏡頭、以及 ICE 加速後秒出速度均正常。
  - **仍需人工確認（未完成）**：正式教室日／越／泰翻譯與課後 SRT／TXT 匯出實測；以及正式跨網路多人（電腦＋行動網路手機）之多人雙向影音、分組討論與留言／附件匯出實測紀錄。
- **未完成工作、已知問題與下次開工建議**：
  - **未完成工作**：上述跨網路多人試教驗收（P0）與多語（日／越／泰）實機驗證。
  - **已知問題**：本機若需重新登入 Wrangler，須於系統 PowerShell 搭配 Edge／Chrome 執行 `wrangler login`（避免內建 webview 授權回呼卡住）。
  - **待確認事項**：目前無待決定事項。
  - **下次開工第一個具體動作**：以教師電腦搭配行動網路手機於正式短網址教室執行一次完整試教流程（日／越／泰即時字幕切換、多人雙向影音、分組討論、聊天室圖片上傳與課後 SRT／TXT／附件匯出），並將實測結果回填至本檔與 `TODO.md`。
  - **驗收方式**：確認跨網路音訊、視訊、教材與老師鏡頭雙軌、分組切換與課後課堂紀錄（含跨裝置密碼載入與檔案匯出）均無異常。

## 2026-12-02 短路徑轉址、上課中浮動狀態提示與跨裝置課堂紀錄頁

- **短路徑轉址與精簡入班連結（方案 3）**（`cloud/src/worker.js`、`cloud/wrangler.jsonc`、`public/app.js`，同步至 `cloud/public/`）：
  - 新增 `GET/HEAD` 短路徑 302 轉址：`/` 與 `/s` 導向 `/ntputec`、`/t` 導向 `/ntputec/teacher`、`/h` 導向 `/ntputec/teacher/history`（保留 `/?demo=1`、`/?room=...` 與所有舊網址相容）；於 `wrangler.jsonc` 加上 `assets.run_worker_first: ["/"]` 避免靜態資源層攔截根路徑。
  - 雲端版教師「複製入班連結」改為直接複製根路徑短網址（`https://<domain>/`）。
  - 補齊轉址測試（11/11 通過），已發布至 Cloudflare 正式站（Version ID `599ad2fa-b1f1-4d32-897f-990a6bebaf37`）並驗證 `/`、`/t`、`/h`、`/s` 均回傳 `302` 與正確 `Location`。

- **上課中狀態提示與頂部列精簡（方案 C）**（`public/index.html`、`public/app.js`、`public/style.css`，同步至 `cloud/public/`）：
  - 上課中將 `#status` 改為頂部列正下方置中的浮動膠囊 Toast，完全不佔據頂部高度或推擠主畫面；一般操作回報（下載錄影、啟閉即時字幕、複製連結等）不攔截後方點擊並於 3.5 秒後自動淡出，警示／錯誤訊息改用淡紅警示樣式停留 8 秒（滑鼠懸停暫停計時）並附「✕」手動關閉鈕；大廳（開課／入班）頁仍維持於表單下方原位顯示。
  - 頂部列課名旁的連線狀態（`#connection-detail`）在課堂連線正常時自動收斂為低調小綠點（滑鼠懸停保留完整提示文字），僅在切換影音或連線異常時展開警示文字。
- **課堂紀錄頁版面優化與跨裝置全量課堂查詢（A + B）**（`cloud/src/chat-store.js`、`cloud/src/classroom-hub.js`、`cloud/public/history.html`、`cloud/public/history-page.js`、`public/style.css`）：
  - 左側「歷次課堂」改為獨立捲動區＋緊湊卡片高度，筆電首屏即可直接顯示 7 堂以上，顯示總堂數／篩選筆數、`垃圾桶 (N)` 數量與一鍵「清除篩選」，捲動清單時右側課堂明細與 6 張總覽卡維持固定不跑位。
  - 新增 `POST /class-history-list` 端點，驗證既有 `MEETING_FIXED_TEACHER_CODE` 後簽發 4 小時有效之無狀態 HMAC-SHA256 短期權杖（僅存於該分頁 `sessionStorage`，不寫入 `localStorage`，可隨時按「鎖定全部課堂」清除）；解鎖後可載入伺服器 SQLite 內跨裝置／跨瀏覽器所有歷史課堂，並支援檢視明細、下載附件、移至垃圾桶、還原與永久刪除（同時保留免輸密碼查看本機開課紀錄）。
- **已驗證**：
  - 使用者線上實測確認即時字幕、聊天室、課堂錄影下載等既有核心功能均正常。
  - `npm --prefix cloud run sync-public` 與 `npm --prefix cloud test` 通過 **11/11**（新增第 11 項測試涵蓋錯誤密碼 403、非固定入口 403、跨裝置全量清單、短期權杖讀檔與管理、偽造與過期權杖 403，以及進行中課堂防誤刪 409）。
  - 本機無頭 Edge（1280×760）實測通過：上課頂部列 43px 零位移、小綠點就緒狀態、浮動提示 3.5 秒自動淡出與手動關閉；課堂紀錄頁本機 3 堂→錯誤密碼阻擋→正確教師密碼解鎖全部 11 堂＋垃圾桶 2 堂、首屏顯示 7 堂且獨立捲動不影響右側明細。
  - 已發布至 Cloudflare 正式站（Version ID `20c8a8ea-111a-4cbb-a8a3-7aef6c2d1b04`）：發布前確認 `/ntputec/fixed-class` 為 `{}` 空堂；發布後核對 `/ntputec/teacher`、`/ntputec`、`/ntputec/teacher/history` HTTP `200`、單位抬頭與校徽、新版元素就緒、未授權 `/ntputec/class-history-list` 回傳 `403`，且私有 R2 `CHAT_ATTACHMENTS` 與 6 組既有機密完整保留。

## 2026-12-02 即時字幕、Gemini 五語校對與課後逐字稿

- 實作「Web Speech API（零延遲草稿）＋ Cloudflare Worker 串接 Gemini API（標點校對與中／英／日／越／泰五語翻譯）」兩段式即時字幕架構，並整合至課堂紀錄管理頁：
  - 新增 `cloud/src/caption.js`：使用 `GEMINI_API_KEY`（自動 `.trim()` 並以 `x-goog-api-key` 標頭送出）與 `GEMINI_CAPTION_MODEL`（預設 `gemini-2.5-flash-lite`），帶入課名與前 2 句上下文，以結構化 JSON 回傳 `zh`／`en`／`ja`／`vi`／`th`；5 秒逾時、限流（`429`）或未設金鑰時自動無痛降級顯示原文。
  - 更新 `cloud/src/classroom-hub.js`、`cloud/src/chat-store.js`、`cloud/src/worker.js`、`server.mjs` 與 `sites/classroom-gateway/worker.js`：新增 `/class-caption`（限教師 403 隔離）、分組隔離廣播、序號與修訂版（`revision 0 → 1 → 2`）防亂序覆蓋、純語氣詞過濾、同時最多 2 筆並發精修＋限流退避，以及 SQLite `class_captions` 表（永久刪除課堂時一併清除）。
  - 新增前端 `public/captions.js`（同步至 `cloud/public/`）：教師從「課堂工具」啟閉即時字幕，連動麥克風開關自動啟停語音辨識（關麥暫停待命、60 秒自動續接＋連續錯誤退避）；底部工具列上方顯示半透明浮動字幕條（最多 2 句、10 秒無新句淡出、不擋簡報點擊），師生皆可切換 10 種模式（繁體中文、English、日本語、Tiếng Việt、ภาษาไทย、中英／中日／中越／中泰雙語、關閉字幕）。
  - 更新 `/ntputec/teacher/history`（`history.html`、`history-page.js`）：新增「字幕逐字稿」頁籤，支援全文搜尋、五語／全部語言篩選，以及 **TXT 逐字稿** 與 **SRT 時間碼字幕檔** 匯出。
- 已驗證：
  - `node --test cloud/test/classroom-hub.test.mjs` 全部通過 **10/10**（含 `refineCaption` 五語結構化回傳、金鑰換行清理、429 降級、草稿→原文定稿→五語精修、分組隔離與永久刪除清理）。
  - 本機 Workerd + 多視窗無頭 Edge 實測通過：10 種語言模式載入、學生無發送開關、草稿與定稿即時同步（無金鑰降級正常）、學生關閉與重啟字幕、教師關麥自動停音、課後「字幕逐字稿」頁籤與 TXT／SRT 匯出鈕驗證。
- 已發布至 Cloudflare 正式站（Version ID `0ac02ff9-e6a4-4053-9045-6767d8841039`），採用 **`gemini-3.8-flash`** 最快低延遲設定（`thinkingLevel: "LOW"`、`includeThoughts: false`、精簡提示與輸出上限，搭配自動模型探測與備援）、於 `/class-caption` 直接 `await` 翻譯與異常提示；字幕語言選單為單獨五語＋關閉，選擇非中文語言時直接呈現目標語言譯文不再閃過中文草稿；並完成「課堂工具」彈出選單分區優化。`GEMINI_API_KEY` 與其餘 5 組既有機密均已確認到位，實機已驗證英文翻譯接通。

## 2026-12-02 聊天室上方「教師公告」列

- 已完成聊天室上方單列「教師公告」實作（前端 `public/` 同步至 `cloud/public/`、Cloudflare Worker `cloud/src/classroom-hub.js` 與共用介面的 `server.mjs`）：
  - 教師勾選「發布為教師公告」送出後，自動於聊天室最上方顯示最新一則教師公告；發布新公告即取代上方內容，舊公告留在原時間軸與課後紀錄。
  - 教師可按「撤下公告」收起上方公告列，不影響原時間軸留言與課後匯出；移除一般留言的「選擇置頂」與單則置頂入口，後端同步停用 `action: 'pin'`（回傳 `400`），一般留言依時間排列。
  - 公告附帶圖片時，上方公告列顯示精簡小縮圖並可點開放大預覽，也支援直接下載；若教師撤下該公告附件，即時畫面與晚入班快照的上方公告附件狀態同步更新為「附件已撤下」。
- 已驗證：
  - `node --test cloud/test/classroom-hub.test.mjs` 全數通過 **8/8**（涵蓋學生權限 403、手動置頂拒絕 400、新公告取代舊公告、帶圖公告附件、附件撤下同步、撤下公告、晚入班同步與課後紀錄保留）。
  - 本機 Workerd（SQLite + 私有 R2）搭配多視窗無頭 Edge 實測通過：教師開課無手動置頂 UI、發布文字公告含自動連結、學生即時同步且無撤下／公告入口、學生一般留言依序排列、教師發布帶圖公告取代上方列且師生皆載入縮圖、學生點擊縮圖開啟放大預覽、晚入班同步最新帶圖公告、撤下公告後全員隱藏且保留原時間軸，以及下課後 `/ntputec/teacher/history` 保留新舊公告與圖片附件。
  - 本機 Node.js `server.mjs` API 抽測通過公告發布、替換、拒絕手動置頂、撤下與留言匯出。
- 已發布至 Cloudflare 正式站（Version ID `1e7d9110-6739-48d9-abf1-a56818b91114`）：發布前確認空堂；發布後核對 `/ntputec`、`/ntputec/teacher`、`/ntputec/teacher/history`、品牌抬頭與校徽、4 個新版靜態資源雜湊一致、未授權紀錄／附件／垃圾桶存取均回傳 `403`，以及 5 組機密設定完整保留。
- 同日再優化聊天室底部輸入區為單一一體式輸入盒（上方全寬輸入框＋精簡附件預覽列，下方單排對齊「附件」、「教師公告」與「送出／發布公告」），通過 8/8 自動化測試與本機多視窗 Edge 實測，並發布至 Cloudflare 正式站（Version ID `4faca4c5-3397-4975-9935-00c02e9ea55d`）且完成線上雜湊驗證。

## 教師開課工具列

- 教師開課頁將單題投票、文字雲和分組討論並列，右側獨立顯示「課堂紀錄」。移除「下載上次開課留言」捷徑，歷次留言仍可在課堂紀錄內下載。
- 已確認 1054、390、320 像素寬度的排版，並在 Edge 開啟三項準備工具與課堂紀錄頁。新版已發布至 Cloudflare。

## 課堂紀錄垃圾桶

- 教師可將已結束的課堂移到垃圾桶、還原，或確認永久刪除。進行中的課堂保留。永久刪除會清除 SQLite 課堂資料並安排清除私有 R2 附件。
- 八項自動測試通過。Edge 隔離測試確認重整後仍可查看垃圾桶、還原後附件可見、取消永久刪除會保留課堂，以及確認刪除只移除選定課堂。

## 聊天室置頂與 MP4 播放進度

- 教師可從聊天室標題列開啟「選擇置頂」，選定留言後自動收起各則置頂按鈕。已置頂公告仍可直接取消。
- MP4 在停止錄影時由瀏覽器產生含跳轉索引的檔案。本機 Edge 以相機與麥克風模擬來源錄製約 7.5 秒，下載後可跳至第 5 秒並退回第 2 秒，H.264 影像與 AAC 聲音均在。錄影與圖片貼上功能已一併發布。

## 2026-12-02 課堂紀錄管理頁與附件

- 新增獨立教師課堂紀錄頁。桌面並排課堂清單與明細，手機可在清單和明細間切換。依課名及日期查找，支援活動頁籤、JSON、留言 TXT 和活動 CSV。
- 全班聊天室支援圖片與文件。學生上傳預設關閉，教師可開啟和撤下附件。檔案由私有 R2 儲存，原留言及狀態保留在 SQLite。下課後僅該堂的教師紀錄憑證可下載。每檔 10 MB，每課 200 MB，附件 90 天到期。
- 七項自動測試通過。以本機 Workerd、SQLite、R2 和 Edge 驗收圖片縮圖、圖片與 PDF 上傳及課後下載、課名搜尋、活動頁籤、CSV 及 390 像素手機版。
- 已將綁定 `CHAT_ATTACHMENTS` 的新版發布至 Cloudflare 正式教室，並確認標準 R2 儲存桶的公開存取為關閉。
- 正式站驗證師生入口、六個紀錄頁籤、校名校徽、新版前端檔案雜湊，以及未授權的附件上傳、讀取與撤下均回傳 403。教師開課與 Realtime 機密設定仍存在。帶教師憑證的實機上傳與課後下載待正式試教。

## 2026-12-02 Cloudflare 正式發布

- 教師課前工具可儲存文字雲題目及分組題目、組數、分鐘，開課後帶入對應表單。
- Cloudflare 教師開課頁可搜尋、查看和匯出有原開課憑證的課堂。SQLite 保存已開出的單題投票統計、文字雲詞頻、各輪分組設定與名單，同一份紀錄也可查看全班留言。原有留言保留。
- 錄影優先使用 H.264／AAC 的 MP4，停止後由瀏覽器直接下載。Edge 隔離測試確認 MP4 容器、影音軌、草稿帶入與課堂紀錄匯出。既有六項 Worker 測試全部通過，包含歷次活動和學生權限檢查。
- 以 Wrangler 發布 Cloudflare Worker。發布前確認空堂。發布後核對正式師生入口、校名及校徽、新版 JS 雜湊、固定課堂查詢、課堂紀錄無權限時的 403，以及教師開課與 Realtime 必要機密設定仍存在。正式環境中的實機錄影和課堂全流程待試教。

## 2026-12-01 上一輪

- **更新日期**：2026-12-01
- **目前狀態**：本輪兩波線上教室改版（登入頁方案 A、聊天室排版＋教師專屬公告／置頂、選用品牌環境變數、上課畫面最大化＋小鏡頭開關）皆已完成單元測試（6/6）、Cloudflare 雲端部署更新、公開入口 HTTP 200 檢查、使用者線上畫面檢視確認，並全數提交推送至 GitHub `main`。

## 本輪完成事項與成果位置
1. **環境準備與全域工作流設定**
   - 環境：Windows PowerShell、Node.js `v24.16.0`、npm `11.13.0`、Wrangler `4.169.1`（已完成本機 OAuth 登入）。
   - 已補齊專案交接文件：`README.md`、`AGENTS.md`、`TODO.md`、`PROGRESS.md`。
   - 已於本機 Antigravity（`~/.gemini/config/skills/`）與 Codex（`~/.codex/skills/`）安裝 `project-initialize`、`project-start`、`project-end` 三個全域技能，並移除 Codex 舊版技能。
2. **第一波改版（已部署並推回 GitHub `0af826d`）**
   - **登入頁方案 A 改版**（`public/index.html`、`public/style.css`、`public/app.js`）：改為桌機免捲動左右雙欄大廳、修復 `.teacher-tools` 深淺主題權重 Bug 並整併為白底「課前工具」列、新增身分徽章／placeholder／密碼顯示切換／裝置按鈕 SVG 圖示。
   - **聊天室改版＋教師專屬公告／置頂訊息**（`public/index.html`、`public/style.css`、`public/classroom.js`、`cloud/src/classroom-hub.js`、`cloud/src/chat-store.js`、`server.mjs`、`cloud/test/classroom-hub.test.mjs`）：三段式滿高側欄、氣泡樣式、台灣時間、`Enter` 送出、安全網址自動連結化；教師可發送並置頂公告、單則置頂與取消置頂，後端強制檢查 `identity.teacher`（學生 403），晚進學生同步可見且匯出標記 `[老師公告]`。
   - **選用品牌環境變數支援**（`cloud/src/worker.js`）：支援 `CLASSROOM_BRAND_UNIT` 與 `CLASSROOM_BRAND_LOGO`，公開儲存庫維持通用版，線上部署保留單位校徽與抬頭。
3. **第二波改版（已部署至 Cloudflare 並推送至 GitHub）**
   - **上課畫面最大化與小鏡頭開關**（`public/index.html`、`public/style.css`、`public/app.js`、`public/classroom.js`、`public/group.js`、`cloud/public/*`、`.gitignore`）：
     - `#group-settings` 整併進頂部 `.room-heading` 單排並改為懸浮選單，壓縮共享標題列與底部控制列，放寬主容器至 `min(1920px, 100% - 1rem)`。
     - 移除 `#share-stage` 大片點點留白與強制 `16:9` 寬度鎖死，改為填滿全部可用高寬並以 `object-fit: contain` 自動放到最大；收窄側邊參與者欄、放寬 1–2 人一般視訊寬度（`84% → 96%`）。
     - 新增教師共享畫面時的「隱藏小鏡頭／顯示小鏡頭」開關（`#toggle-share-camera`），並微縮 `#local-share-camera`。
     - 將 `.wrangler/` 加入 `.gitignore`。

## 已執行的檢查與驗證區分
- **已驗證（自動化單元測試）**：`npm --prefix cloud run sync-public` 與 `npm --prefix cloud test` 通過 **6/6**（涵蓋固定課堂全流程、主題與路徑改寫、品牌變數注入、Realtime／TURN 請求格式、教師公告／置頂權限隔離與晚進同步）。
- **已驗證（本機瀏覽器預覽）**：以本機測試伺服器（`http://127.0.0.1:8799`）確認教師登入頁、教師公告／置頂、學生端權限隔離、單排頂部列（`~43px`）與懸浮影音設定選單、以及放大主畫面（`1280×760` 單人主畫面 `1040×650px`），並修正底部 `~3.7px` 微幅捲軸。
- **已驗證（公開部署 HTTP 檢查）**：兩次部署前均查 `/ntputec/fixed-class` 為 `{}`（無進行中課堂）；最新部署後確認 `/ntputec/teacher`（HTTP `200`，含品牌抬頭、校徽、雙欄大廳、置頂公告與 `toggle-share-camera`）、`/ntputec`（HTTP `200`）與 `/ntputec/fixed-class`（HTTP `200`、`{}`）皆正常。
- **已驗證（使用者線上畫面檢視）**：使用者已實際開啟線上教室並確認第二波上線畫面滿意。
- **仍需人工確認（尚未執行）**：合成影音驗收；以及正式多人跨網路實測（雙向影音、分組討論與留言匯出）紀錄補齊。

## 重要決策與理由
- **登入頁保留 `<form id="entry">` 與 `id="fixed-wait" class="activity-panel" hidden` 原始標記**：確保與 `cloud/src/worker.js` 的靜態 HTML 字串改寫相容。
- **教師公告複用 `/class-chat` 與 `classroomSnapshot`**：沿用既有 CORS／Origin 檢查，且晚進或重連學生自動同步置頂狀態；SQLite 以 `ALTER TABLE ... ADD COLUMN kind` 相容既有 Durable Object 資料庫。
- **共享教材以容器填滿＋原生 `object-fit: contain`**：取消強制 `16:9` 寬度計算與點點邊框，兼顧各種螢幕比例並最大化可視面積。
- **生產身分與憑證留在私有位置**：部署時以 Wrangler CLI 參數傳入目標 Worker 名稱與品牌變數，不將 API Token、OAuth 憑證、Account ID 或教師密碼寫入 Git 儲存庫。

## 未完成工作、已知問題與待確認事項
- **未完成工作**：正式多人跨網路雙向影音、分組討論與留言匯出實測紀錄尚待試教時補記。
- **已知問題**：內建 webview 瀏覽器執行 Cloudflare OAuth 授權時會停在 `Authorizing...` 無法回呼 `localhost:8976`，日後若需重新登入 Wrangler 應直接於本機 PowerShell 透過系統瀏覽器（Edge／Chrome）執行 `wrangler login`。
- **待確認事項**：目前無待決定事項。

## 下次開工建議
- **第一個具體動作**：於實際課堂或跨網路試教（教師電腦＋行動網路手機）驗證多人雙向影音、分組討論、教師置頂公告與留言匯出，並將實測結果寫回本檔。
- **驗收方式**：確認學生端與教師端跨網路音訊、視訊、螢幕分享、分組切換與留言匯出檔案（含 `[老師公告]` 標記）均正常無誤。
