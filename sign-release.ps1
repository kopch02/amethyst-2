# PowerShell 7. Uses the maintainer's Windows key, never exports it.
param([Parameter(Mandatory)][string]$KeyName)
$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot 'artifacts/Amethyst-Setup.exe'
$key = [Security.Cryptography.CngKey]::Open($KeyName)
$signer = [Security.Cryptography.ECDsaCng]::new($key)
try {
    $public = [Convert]::ToBase64String($signer.ExportSubjectPublicKeyInfo())
    if (!(Get-Content "$PSScriptRoot/app/Updates.cs" -Raw).Contains($public)) { throw 'Wrong key' }
    $hash = [Convert]::FromHexString((Get-FileHash -LiteralPath $path).Hash)
    [IO.File]::WriteAllBytes("$path.sig", $signer.SignHash($hash))
} finally {
    $signer.Dispose()
    $key.Dispose()
}
