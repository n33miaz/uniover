# Rebuild the small GUI entry shipped inside the verified agent archive, with the SDK pinned in global.json beside
# this script. -Check writes nothing in the repository: it fails when the committed program or its digest differs
# from a new build of the source.
[CmdletBinding()]
param(
    [string]$OutputDirectory,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot '..\agent\tools' }
if ($Check) {
    $OutputDirectory = Join-Path ([IO.Path]::GetTempPath()) ('uniover-tray-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $OutputDirectory | Out-Null
}
# dotnet looks for global.json from the current folder up.
Push-Location -LiteralPath $PSScriptRoot
try { $sdk = "$(dotnet --version)".Trim() } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw 'the SDK pinned in apps/windows-installer/global.json is not installed' }
$compiler = Join-Path (Split-Path (Get-Command dotnet).Source) "sdk\$sdk\Roslyn\bincore\csc.dll"
$framework = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$exe = Join-Path $OutputDirectory 'uniover.exe'
$icon = Join-Path $PSScriptRoot '..\agent\assets\tray\connected.ico'
& dotnet $compiler /nologo /noconfig /nostdlib+ /deterministic+ /target:winexe /optimize+ /warnaserror+ "/out:$exe" `
    "/win32icon:$icon" "/r:$framework\mscorlib.dll" "/r:$framework\System.dll" (Join-Path $PSScriptRoot 'TrayEntry.cs')
if ($LASTEXITCODE -ne 0) { throw 'tray entry compilation failed' }
$built = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$exe.sha256", $built)
if ($Check) {
    $committed = Join-Path $PSScriptRoot '..\agent\tools\uniover.exe'
    $program = (Get-FileHash -LiteralPath $committed -Algorithm SHA256).Hash.ToLowerInvariant()
    $digest = [IO.File]::ReadAllText("$committed.sha256").Trim()
    Write-Host "SDK $sdk; built $built; committed program $program; committed digest $digest"
    if ($program -cne $built -or $digest -cne $built) {
        throw 'apps/agent/tools/uniover.exe does not match its source: run apps/windows-installer/build-tray.ps1 and commit both files'
    }
}
