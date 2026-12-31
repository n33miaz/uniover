# The names a person sees after each start of the supervisor: Start menu, Startup folder and installed programs, as JSON.
# The real functions of run-agent.ps1 run in the folders of the caller (APPDATA and UNIOVER_TEST_BASE); the registry is a
# scratch key, removed at the end. One start per step: {"label", "product"}, empty = what the version installed there says.
# Used by clean-pc.ps1 and by tests/test_one_name_windows.py of the agent. Somente ASCII; roda no Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$base = $env:UNIOVER_TEST_BASE; $anchor = $base
$source = Join-Path $base 'app'; $runtime = Join-Path $base 'runtime'
$UninstallKeyName = 'UniOver'; $AboutUrl = 'https://example.invalid'
function Write-SupLog { param([string]$Level, [string]$Message) }
$diagnostics = @()
function Add-Diagnostic { param([string]$Kind, [string]$Severity, [string]$Detail) $script:diagnostics += $Kind }
function Get-Version { return $null }
# The Startup shortcut exists only with the scheduled task: without a scheduler of the caller, the answer is that it is there.
if (-not $env:UNIOVER_TEST_TASK_NAME) { function Get-ScheduledTask { return $true } }
$scratch = 'Software\UniOverNameTest-' + [Guid]::NewGuid().ToString('N')
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_RUNNER, [ref]$null, [ref]$null)
foreach ($wanted in @('Get-WindowsStartupNames', 'Get-DisplayVersion', 'Ensure-UninstallEntry', 'Move-StartupApproval',
        'Get-FullPath', 'Test-InsideRoot', 'Get-TrayShortcutFile', 'Test-OwnShortcut', 'Start-Hidden', 'Test-TrayProgram', 'Ensure-TrayShortcut')) {
    $found = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and $node.Name -eq $wanted }, $true)
    if (-not $found) { continue } # an earlier version has fewer functions
    # The real registry keys never enter the test.
    $text = $found.Extent.Text.Replace('Software\Microsoft\Windows\CurrentVersion\Uninstall', $scratch + '\Uninstall')
    $text = $text.Replace('Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder', $scratch + '\Approved')
    if ($text -match 'Windows\\CurrentVersion') { throw 'a real registry key stayed in the test' }
    Invoke-Expression $text
}
$parameter = $ast.ParamBlock.Parameters | Where-Object { $_.Name.Extent.Text -eq '$ProductName' }
$shell = New-Object -ComObject WScript.Shell
$programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$startup = Join-Path $programs 'Startup'
New-Item -ItemType Directory -Path $startup, (Join-Path $source 'tools') -Force | Out-Null
foreach ($file in 'tray-open.vbs', 'uninstall-windows.ps1') {
    $path = Join-Path $source ('tools\' + $file)
    if (-not (Test-Path -LiteralPath $path)) { Set-Content -LiteralPath $path -Value "' x" -Encoding Ascii }
}
$hostFile = Join-Path (Split-Path -Parent $env:UNIOVER_TEST_RUNNER) 'uniover.exe'
$installedHost = Join-Path $source 'tools\uniover.exe'
# The program of the tray in the installed version, by step: the one of this version (empty), none ("legacy"), one that does not
# know the argument ("old"), one that is not what the package says ("changed") or one that nothing may open ("blocked").
function Set-TrayProgram([string]$Kind) {
    if ($hostFile -eq $installedHost) { return }
    if ($Kind -eq 'legacy') { Remove-Item -LiteralPath $installedHost, "$installedHost.sha256" -ErrorAction SilentlyContinue; return }
    if (-not (Test-Path -LiteralPath $hostFile)) { return }
    Copy-Item -LiteralPath $hostFile -Destination $installedHost -Force
    Copy-Item -LiteralPath "$hostFile.sha256" -Destination "$installedHost.sha256" -Force
    if ($Kind -eq 'changed') { [IO.File]::AppendAllText($installedHost, 'x') }
    if ($Kind -eq 'old') {
        Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\whoami.exe') -Destination $installedHost -Force
        $sha = [Security.Cryptography.SHA256]::Create()
        $digest = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($installedHost))).Replace('-', '')
        [IO.File]::WriteAllText("$installedHost.sha256", $digest)
    }
}
function Add-Link([string]$Path, [string]$Target, [string]$Arguments, [string]$Description) {
    $link = $shell.CreateShortcut($Path)
    $link.TargetPath = $Target; $link.Arguments = $Arguments; $link.Description = $Description
    $link.Save()
}
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
# What was there before: the link to the site that the installer leaves, or a program of someone else.
if ($env:UNIOVER_TEST_BEFORE -eq 'site') { Add-Link (Join-Path $programs 'uniover.lnk') 'https://example.invalid/' '' 'Abrir o UniOver' }
if ($env:UNIOVER_TEST_BEFORE -eq 'other') {
    Add-Link (Join-Path $startup 'Other.lnk') $wscript '"C:\other\start.vbs"' 'Other'
    Add-Link (Join-Path $programs 'uniover.lnk') $wscript '"C:\other\start.vbs"' 'Other'
}
$hkcu = [Microsoft.Win32.Registry]::CurrentUser
$approved = $hkcu.CreateSubKey($scratch + '\Approved')
try {
    # The person switched the icon off in the Startup apps, under the first name.
    $approved.SetValue('UniOver.lnk', [byte[]](3, 0, 0, 0), [Microsoft.Win32.RegistryValueKind]::Binary)
    foreach ($step in ($env:UNIOVER_TEST_STEPS | ConvertFrom-Json)) {
        $startupNames = Get-WindowsStartupNames
        if ($step.label) { $startupNames.startup_app_name = $step.label }
        if ($env:UNIOVER_TEST_TASK_NAME) { $startupNames.scheduled_task_name = $env:UNIOVER_TEST_TASK_NAME }
        $ProductName = $(if ($step.product) { $step.product } else { $parameter.DefaultValue.Value })
        $lock = $null
        Set-TrayProgram ([string]$step.host)
        if ($step.host -eq 'blocked') { $lock = [IO.File]::Open($installedHost, 'Open', 'Read', 'None') }
        try { Ensure-TrayShortcut } finally { if ($lock) { $lock.Dispose() } }
        Ensure-UninstallEntry
    }
    $answer = [ordered]@{ entries = @(); approved = @(); diagnostics = $diagnostics }
    foreach ($folder in @($programs, $startup)) {
        $links = @(Get-ChildItem -LiteralPath $folder -File)
        $answer[(Split-Path -Leaf $folder)] = @($links | ForEach-Object { $_.Name })
        $answer[(Split-Path -Leaf $folder) + 'Opens'] = @($links | ForEach-Object { $shell.CreateShortcut($_.FullName).Arguments })
        $answer[(Split-Path -Leaf $folder) + 'Identity'] = @($links | ForEach-Object {
            $info = (Get-Item -LiteralPath $shell.CreateShortcut($_.FullName).TargetPath).VersionInfo
            $info.FileDescription
            $info.ProductName
        })
    }
    $root = $hkcu.OpenSubKey($scratch + '\Uninstall')
    foreach ($id in $root.GetSubKeyNames()) { $entry = $root.OpenSubKey($id); $answer.entries += ($id + '=' + $entry.GetValue('DisplayName')); $entry.Dispose() }
    $root.Dispose()
    $answer.approved = @($approved.GetValueNames() | ForEach-Object { $_.ToLowerInvariant() + '=' + $approved.GetValue($_)[0] })
    $answer | ConvertTo-Json
} finally { $approved.Dispose(); $hkcu.DeleteSubKeyTree($scratch, $false) }
