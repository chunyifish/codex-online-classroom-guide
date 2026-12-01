#Requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)]
    [int] $Port = 8788
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$testFolder = Join-Path $project '.public-test'
$bundled = Join-Path $testFolder 'cloudflared-windows-amd64.exe'
$installed = Get-Command cloudflared -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath $bundled) { $binary = $bundled }
elseif ($installed) { $binary = $installed.Source }
else { throw '找不到 cloudflared，請先從 Cloudflare 官方下載。' }

$portCheck = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
try {
    $portCheck.Start()
} catch {
    throw "本機連接埠 $Port 已占用，請改用另一個測試連接埠。"
} finally {
    $portCheck.Stop()
}

$logs = Join-Path $testFolder ([guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$stdout = Join-Path $logs 'stdout.log'
$stderr = Join-Path $logs 'stderr.log'
$launch = @{
    FilePath = $binary
    WindowStyle = 'Hidden'
    PassThru = $true
    ArgumentList = @('tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', "http://127.0.0.1:$Port")
    RedirectStandardOutput = $stdout
    RedirectStandardError = $stderr
}
$tunnel = Start-Process @launch
$previous = @{}
try {
    $deadline = [DateTimeOffset]::UtcNow.AddSeconds(40)
    $publicOrigin = $null
    while ([DateTimeOffset]::UtcNow -lt $deadline -and -not $tunnel.HasExited) {
        $match = Select-String -LiteralPath $stderr -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' |
            Select-Object -First 1
        if ($match) {
            $publicOrigin = $match.Matches[0].Value
            break
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $publicOrigin) {
        throw "Cloudflare 未能建立公開網址。請查看 $stderr"
    }

    $testKey = if ($env:MEETING_TEST_KEY) { $env:MEETING_TEST_KEY }
    else { [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24)) }
    $settings = @{
        MEETING_HOST = '127.0.0.1'
        MEETING_PORT = $Port.ToString()
        MEETING_PUBLIC_ORIGIN = $publicOrigin
        MEETING_TEST_KEY = $testKey
        TLS_CERT = $null
        TLS_KEY = $null
    }
    foreach ($setting in $settings.GetEnumerator()) {
        $previous[$setting.Key] = [Environment]::GetEnvironmentVariable($setting.Key)
        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value)
    }
    Write-Host ('公開測試網址 {0}/#key={1}' -f $publicOrigin, $testKey)
    & node (Join-Path $project 'server.mjs')
    if ($LASTEXITCODE) { throw "會議伺服器結束，代碼 $LASTEXITCODE。" }
} finally {
    if (-not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id }
    foreach ($setting in $previous.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value)
    }
}
