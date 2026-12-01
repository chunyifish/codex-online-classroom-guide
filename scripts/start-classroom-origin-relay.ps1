#Requires -Version 7.4
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$keyFile = Join-Path $env:LOCALAPPDATA 'OnlineClassroom/origin-relay-key.dpapi'
if (-not (Test-Path -LiteralPath $keyFile)) {
    throw '找不到此 Windows 帳號的教室上游轉送金鑰。'
}

$secureKey = Get-Content -Raw -LiteralPath $keyFile | ConvertTo-SecureString
$previousKey = $env:CLASSROOM_ORIGIN_RELAY_KEY
try {
    $env:CLASSROOM_ORIGIN_RELAY_KEY = [System.Net.NetworkCredential]::new('', $secureKey).Password
    & node (Join-Path $PSScriptRoot 'classroom-origin-relay.mjs')
    if ($LASTEXITCODE) { throw "教室上游轉送結束，代碼 $LASTEXITCODE。" }
} finally {
    $env:CLASSROOM_ORIGIN_RELAY_KEY = $previousKey
    $secureKey.Dispose()
}
