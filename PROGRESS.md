# PROGRESS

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
