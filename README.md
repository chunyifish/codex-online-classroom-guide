# 自建線上同步教學平台

本儲存庫提供可執行的臺灣繁體中文教室，使用瀏覽器原生 WebRTC、Node.js 和 Go／Pion SFU。內建明亮介面、教師開課、學生入班、教材分享、聊天室、投票、文字雲、分組、舉手、浮動表情和教師本機錄影。

## 交給另一台電腦的 Codex

將 [這個 GitHub 儲存庫](https://github.com/chunyifish/codex-online-classroom-guide) 和以下指令一起貼上。

> 請下載這個儲存庫到獨立資料夾，閱讀 AGENTS.md 和 README.md。先確認本機作業系統、Node.js、Go 和瀏覽器。能完成的安裝、建置與啟動請直接完成。如果缺工具、PATH、管理員權限或帳號設定，請逐項告訴我缺什麼、用哪個官方來源補齊、完成後如何驗證，再接續操作。教師密碼由我在本機設定。請走完教師開課、學生入班、教材分享、聊天、投票與下課。若我要求上網，再依公開部署文件使用我自己的站台與上游，並分開回報本機、合成影音和實體跨網路的驗收結果。

## 下載和檢查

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

此版本使用通用抬頭和本機生成的入班網址。新主機須設定自己的密碼、上游、Sites 身分與資料位置。程式預設採明亮介面，若要檢查舊原型可用 `/?demo=1`。實際跨網路容量須在新環境驗收。
