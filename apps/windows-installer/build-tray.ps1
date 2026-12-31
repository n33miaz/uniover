# Rebuild the small GUI entry shipped inside the verified agent archive.
[CmdletBinding()]
param([string]$OutputDirectory = (Join-Path $PSScriptRoot '..\agent\tools'))
$ErrorActionPreference = 'Stop'
$sdk = (dotnet --version).Trim()
$compiler = Join-Path (Split-Path (Get-Command dotnet).Source) "sdk\$sdk\Roslyn\bincore\csc.dll"
$framework = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$exe = Join-Path $OutputDirectory 'uniover.exe'
$icon = Join-Path $PSScriptRoot '..\agent\assets\tray\connected.ico'
& dotnet $compiler /nologo /noconfig /nostdlib+ /deterministic+ /target:winexe /optimize+ /warnaserror+ "/out:$exe" `
    "/win32icon:$icon" "/r:$framework\mscorlib.dll" "/r:$framework\System.dll" (Join-Path $PSScriptRoot 'TrayEntry.cs')
if ($LASTEXITCODE -ne 0) { throw 'tray entry compilation failed' }
[IO.File]::WriteAllText("$exe.sha256", (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant())
