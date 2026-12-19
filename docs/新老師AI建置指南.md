# 新老師 AI 建置與升級指南（Cloudflare 雲端版）

本指南專為**使用 Codex、Antigravity、Claude Code 等 AI 助手的老師**設計。每位老師使用自己的 Cloudflare 帳號建立獨立教室，課堂紀錄、附件、開課密碼與流量額度彼此完全隔離；部署完成後電腦可關機，日後也能一行指令無痛升級。

---

## 一、複製給 AI 助手的提示詞

### 1. 首次建立「自己的全新教室」

將儲存庫網址 `https://github.com/chunyifish/codex-online-classroom-guide` 與以下文字一起貼給您的 AI 助手：

> 請將 `https://github.com/chunyifish/codex-online-classroom-guide` 下載到本機獨立資料夾，並閱讀 `docs/新老師AI建置指南.md`。我想用自己的 Cloudflare 帳號建立一間**全新的獨立雲端教室**（不是維護原開發者的既有教室，不須處理歷史 `PROGRESS.md` 或 `TODO.md`）。請先檢查我的電腦環境並跑完自動化測試，接著一步步問我要設定的教室名稱、單位抬頭與選配功能，幫我建立本機專用的 `cloud/wrangler.local.jsonc`，並在需要我登入 Cloudflare、建立金鑰或輸入密碼時，明確告訴我在哪個網頁點哪裡。部署完成後請幫我驗證網址並整理專屬師生入口給我。

### 2. 日後「更新到最新版」（保留原本密碼、紀錄與設定）

之後原儲存庫推出新功能或修正錯誤時，在您原本的教室資料夾對 AI 助手說：

> 請先 `git pull` 同步最新版程式碼並安裝更新後的套件，確認我的 `cloud/wrangler.local.jsonc` 完整保留且目前教室為空堂，再幫我跑測試並使用 `npm --prefix cloud run upgrade:local` 安全升級，完成後驗證師生入口與課堂紀錄頁正常。

---

## 二、給 AI 助手執行的標準 5 步驟

### 步驟 1：檢查環境與基準測試
- 辨識作業系統與 Shell（Windows PowerShell 擋住 `npm.ps1` 時改用 `npm.cmd`／`npx.cmd`）。
- 確認已安裝 **Git** 與 **Node.js 24+**（若缺少，提供對應作業系統的官方下載連結與重開終端機後的檢查指令）。
- 執行安裝與測試：
  ```sh
  npm --prefix cloud ci
  npm --prefix cloud run sync-public
  npm --prefix cloud test
  ```
- 確認全部單元測試通過後再進入下一步。

### 步驟 2：收集老師偏好並建立本機設定檔（不修改版控檔）
請一次向老師確認以下設定（選填項若不設皆有預設值）：
1. **Worker 名稱**（必填，全小寫英文／數字／連字號，例如 `prof-chen-class`）：將組成專屬網址 `https://<worker名稱>.<workers.dev子網域>.workers.dev`。
2. **單位或課程抬頭**（選填，留空時只顯示「SOIL Meet」，例如 `某某大學○○系`）。
3. **標誌／校徽圖片網址**（選填，HTTPS 圖片網址；未設則顯示預設圖示）。
4. **入口路徑前綴**（選填，建議使用中性預設 `/class`，或改為 `/系所簡稱`；短網址 `/`、`/t`、`/h` 會自動導向）。
5. **本次是否一併啟用進階選配**（可先開基本版，日後隨時補開）：
   - **TURN 中繼**（跨校園網路／手機 4G/5G 強烈建議啟用）
   - **聊天室圖片／檔案附件**（需在 Cloudflare R2 建立一個關閉公開存取的私有儲存桶）
   - **Gemini 即時多語字幕**（需 Google AI Studio 的 `GEMINI_API_KEY`）

確認後，複製 [cloud/wrangler.local.example.jsonc](../cloud/wrangler.local.example.jsonc) 為 `cloud/wrangler.local.jsonc`（已被 `.gitignore` 忽略，日後 `git pull` 絕不衝突），填入上述設定並執行檢查：

```sh
npm --prefix cloud run check:local-config
```

> **重要**：不可將教師密碼、SFU／TURN 憑證或 `GEMINI_API_KEY` 寫入 `wrangler.local.jsonc` 或任何檔案。

### 步驟 3：引導老師在網頁完成帳號與憑證準備
請清楚提示老師在瀏覽器完成以下步驟（僅需操作一次）：

| 項目 | 必要性 | 在哪裡操作 | 需記下的資料 |
| --- | --- | --- | --- |
| Cloudflare `workers.dev` 子網域 | **必選** | Cloudflare Dashboard → **Workers & Pages** → 設定自訂子網域 | 自己的 `<子網域>.workers.dev` |
| Realtime SFU App | **必選** | Cloudflare Dashboard → **Realtime → Serverless SFU → Create**（首次需開通免費額度計費） | `App ID` 與 `API Token` |
| 教師開課密碼 | **必選** | 老師自訂一組強密碼（請自行記下，開課與跨裝置看課堂紀錄會用到） | 教師開課密碼 |
| Realtime TURN Key | 建議 | Cloudflare Dashboard → **Realtime → TURN Server → Create** | `Key ID` 與 `API Token` |
| 私有 R2 儲存桶 | 選配（附件） | Cloudflare Dashboard → **R2 Object Storage → Create bucket**（保持公開存取為「關閉」） | 儲存桶名稱（填入 `wrangler.local.jsonc`） |
| Gemini API Key | 選配（多語字幕） | [Google AI Studio](https://aistudio.google.com/apikey) → **Create API key** | `GEMINI_API_KEY` |

### 步驟 4：登入 Wrangler、首次部署並寫入 Secrets
1. 在終端機登入老師的 Cloudflare 帳號（Windows 建議於系統終端機搭配 Edge／Chrome 完成回呼）：
   ```sh
   npx --prefix cloud wrangler login
   npx --prefix cloud wrangler whoami
   ```
2. 執行首次部署（會自動同步前端、跑測試並執行 `wrangler deploy --config wrangler.local.jsonc`）：
   ```sh
   npm --prefix cloud run deploy:local
   ```
3. 透過 `wrangler secret put` 讓老師親自於終端機輸入機密（輸入時不會顯示字元，也不經由對話記錄落地）：
   ```sh
   npx --prefix cloud wrangler secret put MEETING_FIXED_TEACHER_CODE --config cloud/wrangler.local.jsonc
   npx --prefix cloud wrangler secret put CF_REALTIME_APP_ID         --config cloud/wrangler.local.jsonc
   npx --prefix cloud wrangler secret put CF_REALTIME_APP_SECRET     --config cloud/wrangler.local.jsonc
   ```
   有啟用選配時再依序執行：
   ```sh
   npx --prefix cloud wrangler secret put CF_TURN_KEY_ID     --config cloud/wrangler.local.jsonc
   npx --prefix cloud wrangler secret put CF_TURN_API_TOKEN  --config cloud/wrangler.local.jsonc
   npx --prefix cloud wrangler secret put GEMINI_API_KEY     --config cloud/wrangler.local.jsonc
   ```

### 步驟 5：自動驗收並交付「專屬入口小卡」
部署與機密設定完成後，AI 應自動檢查以下端點（假設網址為 `https://<worker>.<subdomain>.workers.dev`，入口前綴為 `/class`）：
1. `GET /`、`GET /t`、`GET /h` 均回傳 `302` 並導向 `/class`、`/class/teacher`、`/class/teacher/history`。
2. `GET /class`、`GET /class/teacher`、`GET /class/teacher/history` 均回傳 HTTP `200`，且顯示老師設定的單位抬頭。
3. `GET /class/fixed-class` 回傳 HTTP `200` 且主體為 `{}`。
4. 未授權 `POST /class/class-history-list` 回傳 HTTP `403`。

全部通過後，將下方小卡填入實際網址交給老師收藏（若為全新子網域，SSL 憑證首次生效可能需等待 2–5 分鐘）：
- **學生入班網址（給學生／貼簡報）**：`https://<worker>.<subdomain>.workers.dev/`
- **教師開課網址（老師專用）**：`https://<worker>.<subdomain>.workers.dev/t`
- **課堂紀錄與匯出（老師專用）**：`https://<worker>.<subdomain>.workers.dev/h`

---

## 三、日後安全升級流程

當原儲存庫有新功能或修正時，請**先確認沒有正在進行的課堂**，再執行：

```sh
git pull
npm --prefix cloud ci
npm --prefix cloud run upgrade:local -- --url https://<worker>.<subdomain>.workers.dev
```

`upgrade:local` 會自動完成：驗證 `wrangler.local.jsonc` → 同步前端 → 執行全部單元測試 → 檢查線上是否空堂 → 上傳候選版本（`--keep-vars` 保留既有機密與變數）→ 以 `--durable-objects-code-update-mode immediate` 即時切版至 100% 流量。若只想先演練不影響正式站，可加上 `--dry-run`。

---

## 四、免費額度參考

- **Cloudflare Workers / SQLite Durable Objects / R2**：個人教學用量通常落於免費額度或極低月費方案內；Realtime SFU 與 TURN 提供每月免費流量額度（首次啟用依帳號介面完成計費設定）。
- **Gemini API**：未設定 `GEMINI_API_KEY` 時仍可使用瀏覽器內建中文即時字幕；設定後依 Google AI Studio 帳號方案（免費或按量計費）運作。
- 各項官方最新費率請參閱 [Cloudflare Workers 定價](https://developers.cloudflare.com/workers/platform/pricing/)、[Realtime 定價](https://developers.cloudflare.com/realtime/pricing/) 與 [Gemini API 定價](https://ai.google.dev/gemini-api/docs/pricing)（查閱日期 2026-12-07）。
