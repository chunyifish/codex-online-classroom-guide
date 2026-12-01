#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ipaddress] $Address,

    [ValidateRange(1024, 65535)]
    [int] $Port = 8443,

    [switch] $PrepareOnly
)

$ErrorActionPreference = 'Stop'
if ($Address.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw '請輸入 IPv4 位址。'
}
$first, $second = $Address.GetAddressBytes()
$isPrivate = ($first -eq 10) -or
    ($first -eq 172 -and $second -in 16..31) -or
    ($first -eq 192 -and $second -eq 168)
$isLoopback = $Address.ToString() -eq '127.0.0.1'
if (-not ($isPrivate -or $isLoopback)) {
    throw '此測試工具只接受 127.0.0.1 或私人區網 IPv4 位址。'
}

$project = Split-Path -Parent $PSScriptRoot
$date = [DateTimeOffset]::UtcNow
$folderName = '{0}-{1:yyyyMMdd}' -f $Address, $date
$tlsFolder = Join-Path $project '.lan-test' $folderName
$rootPath = Join-Path $tlsFolder 'meeting-test-ca.cer'
$certPath = Join-Path $tlsFolder 'server.pem'
$keyPath = Join-Path $tlsFolder 'server-key.pem'

if (-not ((Test-Path -LiteralPath $rootPath) -and
          (Test-Path -LiteralPath $certPath) -and
          (Test-Path -LiteralPath $keyPath))) {
    New-Item -ItemType Directory -Path $tlsFolder -Force | Out-Null
    $rootKey = [System.Security.Cryptography.RSA]::Create(2048)
    $serverKey = [System.Security.Cryptography.RSA]::Create(2048)
    try {
        $sha = [System.Security.Cryptography.HashAlgorithmName]::SHA256
        $padding = [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
        $rootRequest = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
            'CN=Online Meeting LAN Test CA', $rootKey, $sha, $padding)
        $rootRequest.CertificateExtensions.Add(
            [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new(
                $true, $true, 0, $true))
        $rootUsage = [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign
        $rootRequest.CertificateExtensions.Add(
            [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($rootUsage, $true))
        $root = $rootRequest.CreateSelfSigned($date.AddMinutes(-5), $date.AddDays(3))
        try {
            $leafRequest = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
                'CN=Online Meeting LAN Test', $serverKey, $sha, $padding)
            $names = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
            $names.AddIpAddress($Address)
            $leafRequest.CertificateExtensions.Add($names.Build())
            $leafRequest.CertificateExtensions.Add(
                [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new(
                    $false, $false, 0, $true))
            $serverUsage = [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature
            $leafRequest.CertificateExtensions.Add(
                [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($serverUsage, $true))
            $purposes = [System.Security.Cryptography.OidCollection]::new()
            [void] $purposes.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
            $leafRequest.CertificateExtensions.Add(
                [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($purposes, $false))
            $serial = [System.Security.Cryptography.RandomNumberGenerator]::GetBytes(16)
            $leaf = $leafRequest.Create($root, $date.AddMinutes(-4), $date.AddDays(2), $serial)
            try {
                [IO.File]::WriteAllBytes($rootPath, $root.RawData)
                [IO.File]::WriteAllText($certPath, $leaf.ExportCertificatePem())
                [IO.File]::WriteAllText($keyPath, $serverKey.ExportPkcs8PrivateKeyPem())
            } finally {
                $leaf.Dispose()
            }
        } finally {
            $root.Dispose()
        }
    } finally {
        $rootKey.Dispose()
        $serverKey.Dispose()
    }
}

Write-Host ('測試網址 https://{0}:{1}/' -f $Address, $Port)
Write-Host ('供測試裝置信任的公開憑證 {0}' -f $rootPath)
if ($PrepareOnly) { return }

$settings = @{
    MEETING_HOST = $Address.ToString()
    MEETING_PORT = $Port.ToString()
    TLS_CERT = $certPath
    TLS_KEY = $keyPath
}
$previous = @{}
try {
    foreach ($setting in $settings.GetEnumerator()) {
        $previous[$setting.Key] = [Environment]::GetEnvironmentVariable($setting.Key)
        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value)
    }
    & node (Join-Path $project 'server.mjs')
    if ($LASTEXITCODE) { throw "會議伺服器結束，代碼 $LASTEXITCODE。" }
} finally {
    foreach ($setting in $previous.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value)
    }
}
