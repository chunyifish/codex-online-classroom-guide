# SOIL Meet｜自建線上同步教學平台

<img src="public/soil-meet-logo.svg" alt="SOIL Meet" width="260">

[圖解使用說明書](docs/USER-GUIDE.md) · [學生入班](docs/USER-GUIDE.md#student) · [雲端版與本機自架版比較](docs/EDITIONS-HIGHLIGHTS.md)

## 作者與使用說明

程式作者為李俊儀。歡迎用於教學。商業使用請先[聯絡李俊儀洽談](https://github.com/chunyifish)。

本儲存庫提供可執行的臺灣繁體中文教室，內建教師開課、學生入班、教材分享、聊天室、課堂出題（投票、文字雲、簡答、1–5 分評分）、抽籤點名、限時搶答、課堂加分、分組、舉手、表情和教師本機錄影。

- [Cloudflare 雲端版](docs/Cloudflare雲端部署指南.md)使用 Workers、SQLite Durable Objects 和 Cloudflare Realtime SFU／TURN。部署完成後由 Cloudflare 提供服務。
- 本機自架版使用 Node.js、瀏覽器原生 WebRTC 和 Go／Pion SFU。依下方說明啟動。

## 麥克風與相機來源

課前在影音預覽區選「麥克風來源」與「相機來源」。課中師生都能從「課堂工具」→「影音裝置」切換。首次使用時，請先開啟對應裝置並允許瀏覽器存取。

同一網址與瀏覽器會記住上次的選擇。插拔裝置會更新清單，切回教室視窗或重新展開課堂工具也會檢查。換電腦後請重新選擇裝置。

教師上課時若拔掉正在使用的 USB 麥克風，系統會嘗試改用內建麥克風並在教師畫面顯示結果。手動關麥、學生端與課前預覽不會自動開麥。

## 課前準備與課後紀錄

- 教師可從「課前工具 → 課堂出題」統一新增、編輯和刪除多則投票、文字雲、簡答題與量表評分草稿。課中從「課堂出題」側欄切換 4 種題型，按「選擇草稿」會先看到最近使用的三則，再按「查看全部」可挑其他題目；活動進行中畫面顯示「已繳交 N / M 人｜查看結果」進度膠囊，收合側欄也能掌握作答進度。草稿留在同一網址的同一瀏覽器。分組草稿可準備題目、組數和分鐘，開課後會帶入供教師確認。
- 課中「課堂互動」提供抽籤點名（不重複／可重設）、限時搶答（伺服器判時鎖定前 3 名）與低調課堂加分（僅教師看全班分數，學生僅於被加分時收到個人提示，不公開排行榜）；有學生舉手時，教師端會顯示高對比人數徽章與可點擊的舉手膠囊。
- Cloudflare 版的「課堂紀錄」是獨立教師頁面。可依課名、日期找課，查看全班留言、歷次投票、文字雲、簡答、量表評分、課堂加分、分組、字幕逐字稿和附件，並匯出整堂 JSON、留言 TXT、字幕 TXT／SRT 或活動 CSV。可用原開課瀏覽器保存的憑證，或在另一裝置輸入同一間教室的教師密碼解鎖。改版前的課堂可查看原已保存的留言。
- 已結束的課堂可從明細移到垃圾桶。教師可還原，或確認永久刪除這堂課的留言、投票、文字雲、分組及附件。
- 綁定私有 R2 後，全班聊天室可附上圖片或文件。圖片可直接貼到留言框，確認縮圖後再送出。教師可在課中開放學生上傳，課後從該堂課的「附件」頁下載。每則一檔，每檔上限 10 MB，每堂課 200 MB，保存 90 天。[部署方式](docs/Cloudflare雲端部署指南.md#啟用聊天室附件)
- Cloudflare 版使用支援 MP4 編碼的桌面 Chrome 或 Edge 時，教師按「停止錄影」即可下載 MP4。錄影檔存到教師電腦的下載位置。
- Cloudflare 版分享有聲 PowerPoint 或影片時，請在桌面瀏覽器的分享視窗選教材來源，並開啟可用的音訊選項。收到教材音軌時會顯示「正在分享畫面與教材音訊」。講者可獨立開關麥克風。若瀏覽器未提供音軌，畫面仍會分享。瀏覽器支援會依來源與環境而異。[Microsoft Edge 視窗音訊說明](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/release-notes/141#windowaudio-option-for-getdisplaymedia)，查閱日期為 2026-12-03。

## 分享給其他老師：用 AI 助手建一間自己的雲端教室

每位老師都可以用自己的 Cloudflare 帳號建立獨立教室（課堂紀錄、附件、密碼與額度完全隔離），部署完電腦即可關機，日後也能零衝突一鍵升級。完整流程見[新老師 AI 建置指南](docs/新老師AI建置指南.md)。

將 [GitHub 儲存庫](https://github.com/chunyifish/codex-online-classroom-guide) 與以下指令貼給 Codex／Antigravity／Claude Code 等 AI 助手即可開始：

> 請將 `https://github.com/chunyifish/codex-online-classroom-guide` 下載到本機獨立資料夾，並閱讀 `docs/新老師AI建置指南.md`。我想用自己的 Cloudflare 帳號建立一間全新的獨立雲端教室（不是維護原開發者的既有教室，不須處理歷史 `PROGRESS.md` 或 `TODO.md`）。請先檢查我的電腦環境並跑完自動化測試，接著一步步問我要設定的教室名稱、單位抬頭與選配功能，幫我建立本機專用的 `cloud/wrangler.local.jsonc`，並在需要我登入 Cloudflare、建立金鑰或輸入密碼時，明確告訴我在哪個網頁點哪裡。部署完成後請幫我驗證網址並整理專屬師生入口給我。

## 換電腦維護同一間既有教室

若您要在另一台電腦**接手維護既有的線上教室**，請改貼以下指令。實際踩過的問題、原因及重建後的驗收流程都在[換電腦重建與排錯](docs/重建與排錯.md)。

> 請將儲存庫複製到獨立資料夾，讀取 AGENTS.md、README.md、PROGRESS.md、TODO.md 與 docs/重建與排錯.md。先用鎖定檔安裝並跑測試，再依我指定的目標維護既有教室或部署新教室。需要登入、建立 Realtime 憑證或設定教師密碼時，告訴我該在哪裡操作。部署後請核對師生入口、後端版本與綁定，逐項驗證多則草稿、學生必填視窗與公布結果，並分開記錄本機測試及實機跨網路驗收。

## 本機自架版的下載和檢查

```sh
git clone https://github.com/chunyifish/codex-online-classroom-guide.git
cd codex-online-classroom-guide
node --version
go version
npm run check:local
```

| 缺少或出錯 | 補齊方式 |
| --- | --- |
| `git` 找不到 | 安裝 [Git](https://git-scm.com/downloads)，或使用 GitHub 的 **Code → Download ZIP**。 |
| `node` 或 `npm` 找不到 | 安裝 [Node.js](https://nodejs.org/en/download) 24 或更新的 LTS，重開終端機再查版本。Windows 若 PowerShell 擋住 `npm.ps1`，可用 `npm.cmd`。 |
| `go` 找不到或版本低於 1.26 | 依 [Go 官方安裝指南](https://go.dev/doc/install) 安裝後重開終端機，或用 `GO_BIN` 指定可攜版 Go 的完整路徑。 |
| Go 建置下載失敗 | 進入 `sfu` 執行 `go mod download`，核對網路及組織代理設定後再啟動。首次建置需要下載 Go 模組。 |
| 連接埠被占用 | 設定 `CLASSROOM_PORT`、`CLASSROOM_SFU_HTTP_PORT` 或 `CLASSROOM_SFU_UDP_PORT`。預設為 8794、8795、8446。改埠後使用終端機印出的網址。 |
| 相機、麥克風或分享被擋 | 用桌面 Edge 或 Chrome 開啟回環網址，確認瀏覽器與作業系統的裝置權限。手機分享能力需要另測。 |

`npm start` 會建置並啟動 SFU 和教室。基本啟動只需要 Node.js 與 Go，無須安裝 npm 套件。PowerShell 7.4 只用於選用的 Windows 腳本。也可直接執行 `node scripts/start-local.mjs --check` 和 `node scripts/start-local.mjs`。

## 設定自己的教師密碼並啟動

Windows PowerShell：

```powershell
$teacherSecret = Read-Host '請設定本機教師開課密碼' -AsSecureString
$env:MEETING_FIXED_TEACHER_CODE = [System.Net.NetworkCredential]::new('', $teacherSecret).Password
$teacherSecret.Dispose()
node scripts/start-local.mjs
```

macOS／Linux 在 Bash：

```bash
read -r -s -p '請設定本機教師開課密碼：' MEETING_FIXED_TEACHER_CODE
printf '\n'
export MEETING_FIXED_TEACHER_CODE
npm start
```

1. 用剛設定的密碼、測試課名和姓名從 [本機教師入口](http://127.0.0.1:8794/ntputec/teacher) 開課。
2. 用另一個瀏覽器工作階段開啟 [本機學生入口](http://127.0.0.1:8794/ntputec)，測試入班、聊天室、投票和下課。
3. 測試分享與影音後結束課堂。在啟動終端機按 Ctrl+C 停止服務。

啟動器為本機 SFU 產生隨機金鑰。留言預設存於 `.classroom-data/`。只有測試回環影音需要時，可用獨立 Edge 設定檔加上 `--allow-loopback-in-peer-connection`。公開試教需另行核對 UDP 與 TURN。

- [系統架構與驗收](docs/架構與驗收.md)
- [固定網址、GPT Sites 與 Tailscale 部署](docs/公開部署.md)

## 專案目錄與交接文件

本專案沿用既有軟體開發目錄結構（不另建空的 `materials/`、`assets/`、`outputs/`）：

- `public/`：共用前端介面（`index.html`、`style.css`、`app.js`、`classroom.js`、`breakout.js` 等）；執行 `npm --prefix cloud run sync-public` 會同步至 `cloud/public/`。
- `cloud/`：Cloudflare 雲端版 Worker、SQLite Durable Objects（`src/`）、自動化測試（`test/`）與部署設定（`wrangler.jsonc`、`scripts/`）。
- `docs/`：部署指南、系統架構與驗收文件（對應參考資料用途）。
- `server.mjs`、`chat-archive.mjs`、`sfu/`、`scripts/`、`sites/`：本機自架版伺服器、Go SFU 與固定入口閘道相關程式。
- `AGENTS.md`、`TODO.md`、`PROGRESS.md`：專案工作指引、待辦清單與交接進度紀錄。

此版本使用通用抬頭和本機生成的入班網址。新主機須設定自己的密碼、上游、Sites 身分與資料位置。程式預設採明亮介面，若要檢查舊原型可用 `/?demo=1`。實際跨網路容量須在新環境驗收。
