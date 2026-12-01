# PROGRESS

- **更新日期**：2026-12-01
- **目前狀態**：登入頁方案 A 改版、聊天室排版優化、教師專屬公告／置頂訊息與選用品牌環境變數支援均已完成實作、單元測試（6/6）與 Cloudflare 雲端部署更新，並通過公開師生入口 HTTP 檢查；尚待實機跨網路影音與課堂全功能驗收。

## 已完成
1. **環境檢查與基準準備**
   - 作業系統與工具：Windows PowerShell、Node.js `v24.16.0`、npm `11.13.0`。
   - 已安裝 `cloud/` 相依套件並驗證原基準測試通過（4/4）。
2. **登入頁方案 A 改版**（`public/index.html`、`public/style.css`、`public/app.js`）
   - 改為左右雙欄（左側影音預覽卡＋右側開課／入班表單卡），桌機 `1280×760` 免捲動即可按「開始上課」。
   - 修正 `.teacher-tools` 因 `:has(#entry...)` 權重壓過明亮主題而變黑底的 Bug，整合為白底橫向「課前工具」列。
   - 新增「教師開課／學生入班」徽章、placeholder、密碼顯示切換與麥克風／相機 SVG 圖示。
3. **聊天室改版＋教師專屬公告／置頂訊息**（`public/index.html`、`public/style.css`、`public/classroom.js`、`cloud/src/classroom-hub.js`、`cloud/src/chat-store.js`、`server.mjs`）
   - 聊天室改為三段式滿高側欄（標題列＋捲動訊息區＋貼底輸入列），支援氣泡樣式、台灣時間、`Enter` 送出與安全網址自動超連結。
   - 新增教師專屬「以教師公告發送並置頂」、單則訊息「置頂」與「取消置頂」；後端嚴格檢查 `identity.teacher`（學生呼叫回傳 `403`），置頂公告透過 `classroomSnapshot` 同步給在線及晚進學生，並寫入 SQLite `chat_messages.kind`（匯出標記 `[老師公告]`）。
4. **選用品牌環境變數支援**（`cloud/src/worker.js`）
   - 支援選用變數 `CLASSROOM_BRAND_UNIT` 與 `CLASSROOM_BRAND_LOGO` 動態套用單位抬頭與標誌，使公開儲存庫保持通用版、各部署主機仍可保留各自校徽與單位名稱。
5. **已執行的驗證（分開記錄）**
   - **自動化單元測試**：`npm --prefix cloud run sync-public` 與 `npm --prefix cloud test` 通過 **6/6**（[classroom-hub.test.mjs](cloud/test/classroom-hub.test.mjs)）。
   - **本機瀏覽器驗收**：於本機預覽伺服器（`http://127.0.0.1:8799`，測試資料）驗證教師登入頁、教師公告／置頂與學生端權限隔離畫面。
   - **公開部署 HTTP 驗收**：變更前確認線上 `/ntputec/fixed-class` 回傳 `{}`（無進行中課堂）；部署更新後再次確認 `/ntputec/fixed-class`（HTTP 200、`{}`）、`/ntputec/teacher`（HTTP 200，含自訂品牌、雙欄大廳與置頂公告元件）與 `/ntputec`（HTTP 200，學生隱藏表單與品牌抬頭）皆正常回應。
   - **尚未執行**：合成影音驗收、實體跨網路多人雙向影音／教材分享／分組討論／留言匯出實測。

## 進行中
- 提交本次變更並推送至 GitHub 儲存庫。

## 重要決策
- **登入頁採用方案 A**：採現代視訊會議左右雙欄配置，同時保留 `<form id="entry">` 與 `id="fixed-wait" class="activity-panel" hidden` 原始標記，確保與 `cloud/src/worker.js` 靜態 HTML 改寫相容。
- **教師公告沿用 `/class-chat` 與 `classroomSnapshot`**：不新增額外 API 路由即可共用 CORS／Origin 檢查，晚進或重連學生可即時看到置頂公告；SQLite 以 `ALTER TABLE ... ADD COLUMN kind` 相容既有 Durable Object 資料庫。
- **生產身分與憑證不進公開儲存庫**：部署時透過 Wrangler CLI 參數指定目標 Worker 名稱與品牌變數，API Token 與 Worker Secrets 均留存於私有環境。

## 未完成或阻礙
- 尚需使用者以實際教師密碼與行動網路手機進行線上實機跨網路驗收（開課、入班、影音、分享、分組、教師公告／置頂、留言匯出）。

## 下一步建議
1. 用電腦開啟線上教室教師入口（`/ntputec/teacher`）開課，實測新版登入頁、聊天室排版與「以教師公告發送並置頂／取消置頂」功能。
2. 用手機行動網路開啟學生入口（`/ntputec`）入班，確認能看到置頂公告且無公告發送權限，同時完成雙向影音與分享實測後記錄於本檔。
