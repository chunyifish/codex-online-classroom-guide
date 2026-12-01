#Requires -Version 5.1
[CmdletBinding()]
param(
    [string] $AccountId = $env:CLOUDFLARE_ACCOUNT_ID,
    [string] $SfUAppId = '',
    [string] $TurnKeyId = ''
)

$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath 'C:\Program Files\nodejs') {
    $env:PATH = "C:\Program Files\nodejs;" + $env:PATH
}
$cloudDir = Split-Path -Parent $PSScriptRoot
$wrangler = Join-Path $cloudDir 'node_modules\.bin\wrangler.cmd'

function Read-Secret([string]$Prompt, [switch]$Optional) {
    $sec = Read-Host -Prompt $Prompt -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try {
        $val = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
        if (-not $Optional -and -not $val) { throw "$Prompt 不可為空。" }
        return $val
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}

Push-Location $cloudDir
try {
    if (-not (Test-Path -LiteralPath $wrangler)) {
        Write-Host '=== 0/4 安裝 Wrangler 相依套件 ===' -ForegroundColor Cyan
        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw 'npm ci 失敗。' }
    }

    Write-Host '=== 1/4 檢查 Cloudflare 認證狀態 ===' -ForegroundColor Cyan
    if (-not $env:CLOUDFLARE_API_TOKEN) {
        & $wrangler whoami *> $null
        if ($LASTEXITCODE -ne 0) {
            Write-Host '尚未設定 CLOUDFLARE_API_TOKEN，也尚未登入 Wrangler。' -ForegroundColor Yellow
            Write-Host '建議貼上「Edit Cloudflare Workers」API Token（最穩、不會逾時）；直接按 Enter 則改用瀏覽器 wrangler login。' -ForegroundColor Yellow
            $apiToken = Read-Secret -Prompt 'Cloudflare Workers API Token（選填，按 Enter 改走瀏覽器登入）' -Optional
            if ($apiToken) {
                $env:CLOUDFLARE_API_TOKEN = $apiToken
                if (-not $AccountId) {
                    $AccountId = Read-Host -Prompt '請輸入 Cloudflare Account ID（可從 Dashboard 網址取得）'
                }
                if ($AccountId) { $env:CLOUDFLARE_ACCOUNT_ID = $AccountId.Trim() }
            } else {
                & $wrangler login
                if ($LASTEXITCODE -ne 0) { throw 'Cloudflare 登入未完成。' }
            }
        }
    } elseif ($AccountId) {
        $env:CLOUDFLARE_ACCOUNT_ID = $AccountId.Trim()
    }

    Write-Host ''
    Write-Host '=== 2/4 同步共用前端並部署 Worker ===' -ForegroundColor Cyan
    & node scripts/sync-public.mjs
    if ($LASTEXITCODE -ne 0) { throw '同步共用前端失敗。' }
    & $wrangler deploy
    if ($LASTEXITCODE -ne 0) { throw 'Worker 部署失敗。' }

    Write-Host ''
    Write-Host '=== 3/4 寫入機密環境變數（輸入時不會顯示字元） ===' -ForegroundColor Cyan
    function Set-Secret([string]$Name, [string]$Value) {
        $Value | & $wrangler secret put $Name
        if ($LASTEXITCODE -ne 0) { throw "設定機密 $Name 失敗。" }
    }

    $teacherCode = Read-Secret '請輸入教師開課密碼 (MEETING_FIXED_TEACHER_CODE)'
    if (-not $SfUAppId) { $SfUAppId = (Read-Host -Prompt '請輸入 Realtime SFU App ID (CF_REALTIME_APP_ID)').Trim() }
    if (-not $SfUAppId) { throw 'CF_REALTIME_APP_ID 不可為空。' }
    $sfuSecret = Read-Secret '請貼上 Realtime SFU API Token (CF_REALTIME_APP_SECRET)'

    Set-Secret 'MEETING_FIXED_TEACHER_CODE' $teacherCode
    Set-Secret 'CF_REALTIME_APP_ID' $SfUAppId
    Set-Secret 'CF_REALTIME_APP_SECRET' $sfuSecret

    if (-not $TurnKeyId) {
        $TurnKeyId = (Read-Host -Prompt '請輸入 Realtime TURN Key ID (CF_TURN_KEY_ID，可留空略過)').Trim()
    }
    if ($TurnKeyId) {
        $turnToken = Read-Secret '請貼上 Realtime TURN API Token (CF_TURN_API_TOKEN)'
        Set-Secret 'CF_TURN_KEY_ID' $TurnKeyId
        Set-Secret 'CF_TURN_API_TOKEN' $turnToken
    }

    Write-Host ''
    Write-Host '=== 4/4 部署完成！ ===' -ForegroundColor Green
    Write-Host '提示：若這是全新註冊的 *.workers.dev 子網域，SSL 憑證約需等待 3–5 分鐘生效。'
    Write-Host '生效後即可開啟上方網址的 /ntputec（學生）與 /ntputec/teacher（教師）進行驗收。'
} finally {
    Pop-Location
}
