[CmdletBinding()]
param([switch]$Tests, [switch]$Public7TV)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_NOLOGO = '1'
if (Test-Path -LiteralPath '.tools/dotnet/dotnet.exe') {
    $env:DOTNET_ROOT = Join-Path $PWD '.tools/dotnet'
    $env:PATH = $env:DOTNET_ROOT + ';' + $env:PATH
    $env:DOTNET_CLI_HOME = Join-Path $PWD '.tools/home'
    $env:NUGET_PACKAGES = Join-Path $PWD '.tools/nuget'
}
function Invoke-AmethystBuildStep {
    param([string]$Tool, [string[]]$Arguments)
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Tool exited with $LASTEXITCODE" }
}
if ($Tests) {
    Invoke-AmethystBuildStep 'node' @('--test','tests/core.test.mjs','tests/video.test.mjs','tests/watch-page.test.mjs','tests/score.test.mjs','tests/player.test.mjs')
    $testArgs = @('run','--project','tests','--configuration','Release','--')
    if ($Public7TV) { $testArgs += '--public' }
    Invoke-AmethystBuildStep 'dotnet' $testArgs
    $env:CONFIGURATION = 'Release'
    Invoke-AmethystBuildStep 'node' @('tests/ui.cjs')
    Invoke-AmethystBuildStep 'node' @('tests/score-ui.cjs')
}
$publishArgs = @('publish','app/Amethyst.csproj','-c','Release','-r','win-x64','--self-contained','true',
    '-p:PublishSingleFile=true','-p:IncludeNativeLibrariesForSelfExtract=true','-p:EnableCompressionInSingleFile=true',
    '-o','artifacts/v0.4.1')
Invoke-AmethystBuildStep 'dotnet' $publishArgs
$standalone = Join-Path $PWD 'artifacts/v0.4.1/Amethyst.exe'
$installer = Join-Path $PWD 'artifacts/Amethyst-Setup.exe'
Copy-Item -LiteralPath $standalone -Destination $installer -Force

if ($Tests) {
    foreach ($flag in @('--smoke','--verify-install')) {
        $p = Start-Process -FilePath $installer -WorkingDirectory $PWD -ArgumentList $flag -PassThru -WindowStyle Hidden
        if (-not $p.WaitForExit(40000)) { throw "Timeout $($p.Id)" }
        if ($p.ExitCode -ne 0) { throw "Failed $flag" }
        Write-Output "OK $flag"
    }
    $latest = Get-ChildItem 'artifacts/native-test' -Directory | Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
    Get-Content -Raw -LiteralPath (Join-Path $latest.FullName 'result.json')
}
Get-FileHash -LiteralPath $installer -Algorithm SHA256 | Format-List
