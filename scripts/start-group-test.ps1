#Requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)]
    [int] $Port = 8790,

    [ValidateRange(1024, 65535)]
    [int] $MediaPort = 8444,

    [ValidateRange(1024, 65535)]
    [int] $MediaApiPort = 8789,

    [ipaddress] $PublicAddress
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$worker = Join-Path $project '.dev-tools/meeting-sfu.exe'
if (-not (Test-Path -LiteralPath $worker)) { throw '請先建置 meeting-sfu.exe，見 README.md。' }

$mediaAddress = '127.0.0.1'
if ($PublicAddress) {
    if ($PublicAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
        [ipaddress]::IsLoopback($PublicAddress) -or $PublicAddress.Equals([ipaddress]::Any)) {
        throw '請指定這台主機的對外 IPv4 位址。'
    }
    $mediaAddress = $PublicAddress.ToString()
}

$settings = @{
    MEETING_SFU_KEY = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    MEETING_SFU_URL = "http://127.0.0.1:$MediaApiPort"
    MEETING_SFU_HTTP = "127.0.0.1:$MediaApiPort"
    MEETING_SFU_UDP = "${mediaAddress}:$MediaPort"
    MEETING_SFU_PUBLIC_IP = $(if ($PublicAddress) { $mediaAddress })
    MEETING_HOST = '127.0.0.1'
    MEETING_PORT = $Port.ToString()
    TLS_CERT = $null
    TLS_KEY = $null
}
$previous = @{}
$media = $null
try {
    foreach ($setting in $settings.GetEnumerator()) {
        $previous[$setting.Key] = [Environment]::GetEnvironmentVariable($setting.Key)
        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value)
    }
    $media = Start-Process -FilePath $worker -WindowStyle Hidden -PassThru
    $health = @{
        Uri = "$($settings.MEETING_SFU_URL)/activity"
        Headers = @{ Authorization = "Bearer $($settings.MEETING_SFU_KEY)" }
        TimeoutSec = 1
    }
    $ready = $false
    for ($attempt = 0; $attempt -lt 12 -and -not $media.HasExited; $attempt++) {
        try {
            $null = Invoke-RestMethod @health
            $ready = $true
            break
        } catch {
            Start-Sleep -Milliseconds 150
        }
    }
    if (-not $ready) { throw '本機影音伺服器未能啟動。請檢查 TCP 與 UDP 測試連接埠。' }
    if ($PublicAddress) {
        & (Join-Path $PSScriptRoot 'start-public-test.ps1') -Port $Port
    } else {
        & node (Join-Path $project 'server.mjs')
        if ($LASTEXITCODE) { throw "會議伺服器結束，代碼 $LASTEXITCODE。" }
    }
} finally {
    if ($media -and -not $media.HasExited) { Stop-Process -Id $media.Id }
    foreach ($setting in $previous.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value)
    }
}
