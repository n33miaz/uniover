# Builds the downloaded installer, uniover.exe, with the C# compiler that ships with Windows (.NET Framework 4.x): no third-party tool.
# The program carries install-windows.ps1 and the agent package of this commit (git archive, with the commit id in the
# zip comment that install-windows.ps1 checks). -Test runs the unit tests; -Smoke runs the built program headless.
# Somente ASCII; roda no Windows PowerShell 5.1 e no PowerShell 7.
[CmdletBinding()]
param(
    [string]$Output = (Join-Path $PSScriptRoot 'out'),
    [switch]$Test,
    [switch]$Smoke
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$work = Join-Path $Output 'build'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$sources = @('Installer.cs', 'Setup.cs', 'PageStatus.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }

function Invoke-Checked([string]$What, [scriptblock]$Block) {
    & $Block
    if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

if ($Test) {
    $tests = Join-Path $work 'tests.exe'
    Invoke-Checked 'test compile' { & $csc /nologo /target:exe /codepage:65001 /warnaserror+ "/out:$tests" /main:UniOver.Installer.Tests.Runner "/resource:$(Join-Path $PSScriptRoot 'uniover.ico'),uniover.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll (Join-Path $PSScriptRoot 'tests\Tests.cs') $sources }
    Invoke-Checked 'unit tests' { & $tests (Join-Path $PSScriptRoot 'tests\fixtures') $work }
}

$commit = (git -C $repo rev-parse HEAD).Trim()
$version = [System.IO.File]::ReadAllText((Join-Path $repo 'VERSION')).Trim()
$channel = ([System.IO.File]::ReadAllText((Join-Path $repo 'apps\agent\tools\update-channel.json')) | ConvertFrom-Json).production_ref
if ($commit -notmatch '^[0-9a-f]{40}$' -or $version -notmatch '^\d+\.\d+\.\d+$' -or $channel -notin @('main', 'develop', 'homolog')) {
    throw "unexpected build inputs: commit=$commit version=$version channel=$channel"
}
$package = Join-Path $work 'agent.zip'
Invoke-Checked 'git archive' { git -C $repo archive --format=zip "--prefix=uniover-$commit/" -o $package HEAD apps/agent ':(exclude)apps/agent/tests' apps/web/public/icons/icon-192.png }
$info = Join-Path $work 'BuildInfo.cs'
[System.IO.File]::WriteAllText($info, @"
[assembly: System.Reflection.AssemblyVersion("$version.0")]
[assembly: System.Reflection.AssemblyFileVersion("$version.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("$version")]
namespace UniOver.Installer { static class BuildInfo { public const string Version = "$version"; public const string Commit = "$commit"; public const string Channel = "$channel"; } }
"@)
$exe = Join-Path $Output 'uniover.exe'
$icon = Join-Path $PSScriptRoot 'uniover.ico'
# The script comes out of the package, so both are the content of $commit even with local edits.
$script = Join-Path (Resolve-Path -LiteralPath $work).ProviderPath 'install-windows.ps1'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $package).ProviderPath)
try {
    $entry = $zip.GetEntry("uniover-$commit/apps/agent/tools/install-windows.ps1")
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $script, $true)
}
finally { $zip.Dispose() }
Invoke-Checked 'compile' {
    & $csc /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 /warnaserror+ "/out:$exe" "/win32icon:$icon" `
        "/win32manifest:$(Join-Path $PSScriptRoot 'uniover.manifest')" "/resource:$script,install-windows.ps1" "/resource:$package,agent.zip" `
        "/resource:$icon,uniover.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll $sources $info
}

if ($Smoke) {
    $report = Join-Path $work 'check.txt'
    $run = Start-Process -FilePath $exe -ArgumentList @('--check', ('"' + $report + '"')) -Wait -PassThru
    if ($run.ExitCode -ne 0) { throw "--check failed: $([System.IO.File]::ReadAllText($report))" }
    Get-Content -LiteralPath $report
    $details = (Get-Item -LiteralPath $exe).VersionInfo
    if ($details.ProductName -cne 'uniover' -or $details.FileVersion -ne "$version.0" -or $details.ProductVersion -ne $version) {
        throw "file properties: $($details.ProductName) $($details.FileVersion) $($details.ProductVersion)"
    }
    & (Join-Path $PSScriptRoot 'tests\icon-check.ps1') -Exe $exe
    # Run mode, as the scheduled task calls it: the launcher next to uniover.exe runs hidden and its exit code comes back.
    $anchor = Join-Path $work 'anchor'
    New-Item -ItemType Directory -Force -Path $anchor | Out-Null
    Copy-Item -LiteralPath $exe -Destination (Join-Path $anchor 'uniover.exe') -Force
    [System.IO.File]::WriteAllText((Join-Path $anchor 'launcher.ps1'), "Set-Content -LiteralPath (Join-Path `$PSScriptRoot 'started.txt') -Value ok`r`nexit 7`r`n")
    $run = Start-Process -FilePath (Join-Path $anchor 'uniover.exe') -ArgumentList '--run' -Wait -PassThru
    if ($run.ExitCode -ne 7 -or -not (Test-Path -LiteralPath (Join-Path $anchor 'started.txt'))) { throw "--run failed with $($run.ExitCode)" }
    # The window: welcome screen plus every fixture page, drawn offscreen to PNG files.
    $screens = Join-Path $Output 'screens'
    $pages = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'tests\fixtures') -Filter '*.html' | ForEach-Object { '"' + $_.FullName + '"' })
    $run = Start-Process -FilePath $exe -ArgumentList (@('--screenshots', ('"' + $screens + '"')) + $pages) -Wait -PassThru
    $drawn = @(Get-ChildItem -LiteralPath $screens -Filter '*.png' | Where-Object { $_.Length -gt 0 })
    if ($run.ExitCode -ne 0 -or $drawn.Count -ne $pages.Count + 1) { throw "--screenshots drew $($drawn.Count) of $($pages.Count + 1)" }
}

$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText("$exe.sha256", "$hash  uniover.exe`n")
Write-Host ("uniover.exe {0} bytes sha256 {1} commit {2} channel {3}" -f (Get-Item -LiteralPath $exe).Length, $hash, $commit, $channel)
