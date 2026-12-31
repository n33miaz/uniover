# Runs the real preparation of install-windows.ps1 as on a new PC, under Windows PowerShell 5.1: from finding uv to the
# self-check, in the order of Invoke-AutomaticInstall, and stops before pairing. The PC is simulated by a user folder of
# its own, with a space and an accent in its name: no uv, no winget and no Python within reach, empty Python folder and cache.
# Nothing is registered in Windows: the permission prompt, the scheduled task, the shortcut, adb and the page stay out.
# Somente ASCII; roda no Windows PowerShell 5.1 (o mesmo do programa baixado).
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Package,
    [Parameter(Mandatory = $true)][string]$Work,
    [string]$Script,
    [ValidatePattern('^[0-9a-f]{40}$')][Parameter(Mandatory = $true)][string]$Commit,
    [int]$TimeoutSeconds = 600
)
$ErrorActionPreference = 'Stop'
if (-not $Script) { $Script = Join-Path $PSScriptRoot '..\..\agent\tools\install-windows.ps1' }
$Script = (Resolve-Path -LiteralPath $Script).Path
$Package = (Resolve-Path -LiteralPath $Package).Path
if (Test-Path -LiteralPath $Work) { throw "the work folder must be new: $Work" }
$Work = (New-Item -ItemType Directory -Path $Work).FullName

# The script itself, cut before it starts on its own, plus the first steps of Invoke-AutomaticInstall taken from it.
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Script, [ref]$tokens, [ref]$errors)
if ($errors) { throw "the installer does not parse: $($errors[0].Message)" }
$entry = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.IfStatementAst]) -and $node.Clauses[0].Item1.Extent.Text -eq '$automatic' -and $node.Extent.Text -like '*Invoke-AutomaticInstall*' -and $node.Parent.Parent -eq $ast }, $false)
$install = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and $node.Name -eq 'Invoke-AutomaticInstall' }, $false)
if (-not $entry -or -not $install) { throw 'the automatic install was not found in the installer' }
$steps = @()
$reachedPairing = $false
foreach ($statement in $install.Body.EndBlock.Statements) {
    if ($statement.Extent.Text -eq "`$script:currentStep = 'phone'") { $reachedPairing = $true; break }
    $steps += $statement.Extent.Text
}
$joined = $steps -join "`r`n"
if (-not $reachedPairing) { throw 'the start of the pairing was not found in the installer' }
foreach ($needed in @('Find-Uv', 'Get-AgentSource', 'Test-Candidate', 'Invoke-Prepare', 'Invoke-SelfCheck')) {
    if ($joined -notmatch [regex]::Escape($needed)) { throw "the preparation no longer calls $needed" }
}
if ($joined -match 'uniover-agent pair') { throw 'the preparation reached the pairing' }
$outside = @'

function Open-Page { }
function Set-SystemSettings { return 'skipped' }
function Stop-Agent { }
function Write-StartMenuShortcut { }
function Install-Adb { return 'skipped' }

'@
# The failure goes to the log, as in the real install: the child has no console to show it.
$body = "try {`r`nWrite-InstallLog ('Windows PowerShell ' + `$PSVersionTable.PSVersion)`r`n" + $joined + "`r`n}`r`ncatch { Write-InstallLog ('Falha: ' + `$_.Exception.ToString()); exit 1 }`r`nexit 0`r`n"
$rehearsal = Join-Path $Work 'install-windows.ps1'
[System.IO.File]::WriteAllText($rehearsal, $ast.Extent.Text.Substring(0, $entry.Extent.StartOffset - $ast.Extent.StartOffset) + $outside + $body, [System.Text.Encoding]::ASCII)

# The new user: everything the installer and uv keep goes into this folder.
$person = Join-Path $Work ('Jo' + [char]0xE3 + 'o Silva')
$local = Join-Path $person 'AppData\Local'
$temporary = Join-Path $local 'Temp'
foreach ($folder in @($temporary, (Join-Path $person 'AppData\Roaming'))) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
$shellFolder = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0'
$start = New-Object System.Diagnostics.ProcessStartInfo((Join-Path $shellFolder 'powershell.exe'))
$start.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $rehearsal + '" -Package "' + $Package + '" -PackageSha256 ' + (Get-FileHash -LiteralPath $Package -Algorithm SHA256).Hash + ' -Commit ' + $Commit + ' -NoBrowser'
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
foreach ($name in @($start.EnvironmentVariables.Keys)) {
    if ($name -match '^(UV_|UNIOVER_|PYTHON|VIRTUAL_ENV|XDG_|PSModulePath$)') { $start.EnvironmentVariables.Remove($name) }
}
$values = @{
    USERPROFILE = $person; HOMEDRIVE = [System.IO.Path]::GetPathRoot($person).TrimEnd('\'); HOMEPATH = $person.Substring(2)
    LOCALAPPDATA = $local; APPDATA = (Join-Path $person 'AppData\Roaming'); TEMP = $temporary; TMP = $temporary
    PATH = ((Join-Path $env:SystemRoot 'System32'), $env:SystemRoot, $shellFolder) -join ';'
    UV_PYTHON_INSTALL_DIR = (Join-Path $local 'python'); UV_CACHE_DIR = (Join-Path $local 'cache')
    # A Python that this machine happens to have is not on a new PC; and its PATH in the registry is not ours to change.
    UV_PYTHON_PREFERENCE = 'only-managed'; UV_NO_MODIFY_PATH = '1'
}
foreach ($name in $values.Keys) { $start.EnvironmentVariables[$name] = $values[$name] }

$clock = [System.Diagnostics.Stopwatch]::StartNew()
$process = [System.Diagnostics.Process]::Start($start)
$finished = $process.WaitForExit($TimeoutSeconds * 1000)
if (-not $finished) { $process.Kill() }
$clock.Stop()
$base = Join-Path $local 'UniOver'
$log = Join-Path $base 'logs\instalacao.log'
if (Test-Path -LiteralPath $log) { [System.IO.File]::ReadAllText($log, [System.Text.Encoding]::UTF8) | Write-Host }
if (-not $finished) { throw "the preparation did not finish in $TimeoutSeconds s" }
if ($process.ExitCode -ne 0) { throw "the preparation failed on a new PC (exit code $($process.ExitCode))" }
foreach ($expected in @((Join-Path $base 'app\pyproject.toml'), (Join-Path $base 'runtime\venv\Scripts\python.exe'), (Join-Path $local 'python'))) {
    if (-not (Test-Path -LiteralPath $expected)) { throw "missing after the preparation: $expected" }
}
# What the person then sees, by the supervisor that came in the package: one name on this new PC, and the same single name
# on a PC that had the program under the two older ones. No scheduled task: that part is in the tests of the agent.
function Get-ShownNames([string]$Roaming, [string]$Steps) {
    $start.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'one-name.ps1') + '"'
    $start.RedirectStandardOutput = $true
    $start.EnvironmentVariables['APPDATA'] = $Roaming
    $start.EnvironmentVariables['UNIOVER_TEST_BASE'] = $base
    $start.EnvironmentVariables['UNIOVER_TEST_RUNNER'] = Join-Path $base 'app\tools\run-agent.ps1'
    $start.EnvironmentVariables['UNIOVER_TEST_STEPS'] = $Steps
    $child = [System.Diagnostics.Process]::Start($start)
    $text = $child.StandardOutput.ReadToEnd()
    $child.WaitForExit()
    if ($child.ExitCode -ne 0) { throw "the names could not be read (exit code $($child.ExitCode))" }
    return ($text | ConvertFrom-Json)
}
$today = '{"label":"","product":""}'
$pcs = [ordered]@{
    'new PC' = "[$today]"
    'upgraded PC' = '[{"label":"UniOver Agente","product":"UniOver Agent"},{"label":"UniOver","product":"UniOver Agent"},' + $today + ']'
}
foreach ($pc in $pcs.Keys) {
    $seen = Get-ShownNames (Join-Path $person ('AppData\' + $pc)) $pcs[$pc]
    $shortcuts = (@($seen.Programs) + @($seen.Startup) | Select-Object -Unique) -join ', '
    $entries = @($seen.entries) -join ', '
    foreach ($folder in 'Programs', 'Startup') {
        if (($seen.($folder + 'Identity') -join '/') -cne 'uniover/uniover') { throw "wrong target identity in $folder on the $pc" }
    }
    if ($shortcuts -cne 'uniover.lnk' -or $entries -cne 'UniOver=uniover') { throw "names on the ${pc}: shortcuts $shortcuts; installed programs $entries" }
    Write-Host "One name on the ${pc}: uniover."
}
$shown = '{0:N1} s' -f $clock.Elapsed.TotalSeconds
Write-Host "Prepared on a new PC in $shown."
if ($env:GITHUB_STEP_SUMMARY) { [System.IO.File]::AppendAllText($env:GITHUB_STEP_SUMMARY, "### New PC`n`n- From finding uv to the self-check: $shown`n") }
