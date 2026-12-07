# Cloudflare 雲端教室部署

這份指南用於在另一台電腦上建立一間獨立的教室。部署後，Workers 提供師生介面，SQLite Durable Objects 管理課堂和留言，Cloudflare Realtime SFU／TURN 處理多人影音。教室由 Cloudflare 提供服務，部署用電腦關機後仍可使用。若使用 Codex／Antigravity 等 AI 助手協助建置，建議直接參閱[新老師 AI 建置指南](新老師AI建置指南.md)。

## 1. 下載及測試

安裝 Git 和 Node.js 24 或較新的 LTS 版本，開啟終端機並執行下列指令。Windows PowerShell 若無法執行 `npm.ps1`，將指令中的 `npm` 改用 `npm.cmd`。

```sh
git clone https://github.com/chunyifish/codex-online-classroom-guide.git
cd codex-online-classroom-guide
node --version
npm --prefix cloud ci
npm --prefix cloud run sync-public
npm --prefix cloud test
```

目前基準為 28 項測試。測試涵蓋師生權限、課堂互動（投票／文字雲／簡答／評分／抽籤／搶答／低調加分）、即時字幕與截斷救援、可自訂入口前綴、品牌變數、R2 附件、離線 QR Code 與 Realtime 請求格式，使用 Node.js 的 SQLite 並以測試替身模擬 Realtime 與 R2。共用前端從根目錄的 `public/` 同步，雲端版 `cloud/public/group.js` 另行維護。

## 2. 準備自己的 Cloudflare 帳號

1. 從 Cloudflare 管理介面的 **Workers & Pages** 設定帳號的 `workers.dev` 子網域。建議複製 [wrangler.local.example.jsonc](../cloud/wrangler.local.example.jsonc) 為本機專用的 `cloud/wrangler.local.jsonc`（已被 `.gitignore` 忽略，日後 `git pull` 升級不衝突），修改 `name`、`CLASSROOM_ENTRY_PREFIX`（新建教室建議使用中性路徑 `/class`）、單位抬頭 `CLASSROOM_BRAND_UNIT` 與選配校徽 `CLASSROOM_BRAND_LOGO`。正式網址由 Worker 名稱與帳號子網域組成。 [Cloudflare 的 workers.dev 說明](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
2. 從 **Realtime → Serverless SFU** 建立 App，保存 App ID 和 API Token。如果介面要求先開通計費，依帳號畫面完成。 [Realtime SFU 說明](https://developers.cloudflare.com/realtime/sfu/) · [Realtime 定價](https://developers.cloudflare.com/realtime/pricing/)
3. 若需 TURN 中繼，從 **Realtime → TURN Server** 建立 Key，保存 Key ID 和 API Token。 [TURN 說明](https://developers.cloudflare.com/realtime/turn/)
4. 準備教師開課密碼。部署可使用 Wrangler 瀏覽器登入。若 OAuth 回呼逾時，可使用 **Edit Cloudflare Workers** 範本建立限目標帳號的 API Token，並從帳號頁取得 Account ID。 [Wrangler 驗證說明](https://developers.cloudflare.com/workers/wrangler/commands/general/)

Cloudflare 文件查閱日期為 2026-12-01。試教前可核對帳號適用的 Workers、Durable Objects 和 Realtime 用量限制。 [Workers 定價](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects 定價](https://developers.cloudflare.com/durable-objects/platform/pricing/)

## 3. 部署雲端教室

以下是建立新 Worker 的流程。已有正式教室時，依[既有教室的版本更新步驟](重建與排錯.md#更新既有-cloudflare-教室)保留原資料綁定、機密與設定。

### 跨平台本機設定部署與升級（推薦，Windows／macOS／Linux 皆適用）

先複製 `cloud/wrangler.local.example.jsonc` 為 `cloud/wrangler.local.jsonc` 並填入自己的 Worker 名稱與外觀／R2 設定：

```sh
npm --prefix cloud run check:local-config
npx --prefix cloud wrangler login
npm --prefix cloud run deploy:local
```

首次部署後設定必要機密（加上 `--config cloud/wrangler.local.jsonc`）：

```sh
npx --prefix cloud wrangler secret put MEETING_FIXED_TEACHER_CODE --config cloud/wrangler.local.jsonc
npx --prefix cloud wrangler secret put CF_REALTIME_APP_ID         --config cloud/wrangler.local.jsonc
npx --prefix cloud wrangler secret put CF_REALTIME_APP_SECRET     --config cloud/wrangler.local.jsonc
```

選配 TURN 與多語字幕：

```sh
npx --prefix cloud wrangler secret put CF_TURN_KEY_ID    --config cloud/wrangler.local.jsonc
npx --prefix cloud wrangler secret put CF_TURN_API_TOKEN --config cloud/wrangler.local.jsonc
npx --prefix cloud wrangler secret put GEMINI_API_KEY    --config cloud/wrangler.local.jsonc
```

日後拉取新版程式碼安全升級（自動跑測試、檢查空堂並保留既有設定即時切版）：

```sh
git pull
npm --prefix cloud ci
npm --prefix cloud run upgrade:local -- --url https://<worker-name>.<account-subdomain>.workers.dev
```

### Windows 互動式腳本（舊版快速流程）

從儲存庫根目錄執行 [部署腳本](../cloud/scripts/setup-and-deploy.ps1)，依提示登入或輸入部署權杖、教師開課密碼及 Realtime 憑證。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "cloud/scripts/setup-and-deploy.ps1"
```

### 手動部署

在 Windows、macOS 或 Linux 可使用下列步驟。若終端機已設定 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`，可以略過 `wrangler login`。Windows PowerShell 若擋住指令檔，可使用 `npx.cmd`、`npm.cmd`。

```sh
cd cloud
npx wrangler login
npx wrangler whoami
npm run deploy
npx wrangler secret put MEETING_FIXED_TEACHER_CODE
npx wrangler secret put CF_REALTIME_APP_ID
npx wrangler secret put CF_REALTIME_APP_SECRET
```

`secret put` 會提示輸入值。教師密碼、SFU App ID、SFU API Token 依上方順序設定。有啟用 TURN 再設定兩個值。

```sh
npx wrangler secret put CF_TURN_KEY_ID
npx wrangler secret put CF_TURN_API_TOKEN
```

如果需要即時字幕校對及翻譯，在 Worker 中另設 `GEMINI_API_KEY`。`GEMINI_CAPTION_MODEL` 是選用的模型設定，模型可用性依自己的帳號而定。未設定金鑰時，字幕可用瀏覽器語音辨識提供原文。

```sh
npx wrangler secret put GEMINI_API_KEY
```

正式機密存放在 Cloudflare 的 Worker Secrets。本機開發若需憑證，可複製 [`.dev.vars.example`](../cloud/.dev.vars.example) 為 `.dev.vars`，再填入測試帳號的值。GitHub 只需保留範例檔。 [Cloudflare 的機密設定說明](https://developers.cloudflare.com/workers/configuration/secrets/)

### 啟用聊天室附件

為這個教室的 Cloudflare 帳號建立私有 R2 bucket，保持公開存取關閉。在 `cloud/wrangler.jsonc` 啟用 `r2_buckets` 範例，將 `bucket_name` 改為該 bucket 的名稱，綁定名稱使用 `CHAT_ATTACHMENTS`。上傳、預覽與下載都由教室的 Worker 驗證身分後處理。[Cloudflare R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)，查閱日期 2026-12-02。

附件以 90 天為期，Durable Object 的排程刪除過期物件及未送出的暫存檔。部署後先用測試課核對教師發圖、學生上傳開關、課後下載與撤下。沒有 R2 綁定的教室可繼續使用文字聊天室和原有紀錄。

## 4. 驗收新教室

使用 Wrangler 輸出的網址，例如 `https://<worker-name>.<account-subdomain>.workers.dev`。

1. 以學生身分開啟 `/`（自動轉址至設定的入口前綴，例如 `/class` 或 `/ntputec`），確認明亮介面載入，未開課時顯示等候。可另查 `/class/fixed-class`（或 `/ntputec/fixed-class`），確認回傳 HTTP 200，未開課時內容為 `{}`。
2. 從 `/t`（自動轉址至教師開課頁）輸入自己設定的密碼開課，並可從 `/h` 開啟課堂紀錄頁。從教師頁複製學生入口或開啟 QR Code，確認網址指向這次部署，再用另一個瀏覽器工作階段入班。
3. 用教師電腦與行動網路手機實測雙向相機和聲音、教材分享及聊天。投票與文字雲各存多則草稿，確認可在課中選用並發布，學生立即看到必填視窗，結束後全班可看結果。分組至少需要兩位學生。再確認教師可召回全班、結束課堂及匯出留言。完整步驟見[師生驗收順序](重建與排錯.md#師生驗收順序)。
4. 首次開啟子網域若遇到 TLS 憑證錯誤，可稍候重試，並在 **Workers & Pages → Settings → Domains & Routes** 確認 `workers.dev` 已啟用。

兩個公開入口與課堂查詢已在原始部署通過 HTTP 檢查。2026-12-01 的實測紀錄確認修正後可開課、入班、傳送相機和分享畫面。跨網路實機影音與容量須在各自部署的環境驗收。

## 5. 相機或分享畫面無法接通

若看到「暫時無法接通 Cloudflare Realtime 影音伺服器」，先確認 Worker 使用含此修正的版本。建立影音工作階段時，`POST /sessions/new` 必須省略請求主體。程式會清除 SFU 和 TURN 憑證值首尾的空白與換行，避免 PowerShell 管線帶入的換行影響驗證。若仍無法接通，確認 Worker Secrets 中的 App ID 與 API Token 屬於同一個 SFU App。 [Realtime 工作階段說明](https://developers.cloudflare.com/realtime/sfu/concepts/sessions-tracks/) · [Realtime 錯誤碼](https://developers.cloudflare.com/realtime/sfu/observability/error-codes/)
