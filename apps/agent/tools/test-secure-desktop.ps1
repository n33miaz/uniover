# Manual check of the secure desktop service (ADR 0033): lock screen, UAC prompt and Ctrl+Alt+Del screen.
# Read-only: it changes nothing, needs no administrator and sends no input. It prints what it finds and the steps to
# try from the phone, then the tail of the service and helper logs (those need an administrator PowerShell).
param(
    [int]$LogLines = 30
)

$ErrorActionPreference = 'Continue'
$ServiceName = 'UniOverDesktop'
$DataDir = Join-Path $env:ProgramData 'UniOver\desktop'
$LogDir = Join-Path $DataDir 'logs'

function Show-Check([string]$Label, [bool]$Ok, [string]$Detail) {
    $mark = if ($Ok) { 'OK  ' } else { 'FAIL' }
    Write-Output ("[{0}] {1}: {2}" -f $mark, $Label, $Detail)
}

$session = (Get-Process -Id $PID).SessionId
$service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($null -eq $service) {
    Show-Check 'service' $false 'not installed (run: uniover-agent secure-desktop install)'
} else {
    Show-Check 'service' ($service.Status -eq 'Running') ([string]$service.Status)
}

$pipe = "UniOverDesktop-$session"
$pipes = @([System.IO.Directory]::GetFiles('\\.\pipe\') | Where-Object { $_ -like "*\$pipe" })
$pipeUp = $pipes.Count -gt 0

$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
$pythons = @(Get-CimInstance Win32_Process -Filter "Name = 'pythonw.exe' OR Name = 'python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $session })
$helpers = @($pythons | Where-Object { $_.CommandLine -and $_.CommandLine -like '*uniover_agent.main desktop-helper*' })
if ($helpers.Count -gt 0) {
    Show-Check 'helper' $true ("pid {0} in session {1}" -f $helpers[0].ProcessId, $session)
} elseif (-not $elevated) {
    # Without administrator rights Windows hides the command line of SYSTEM processes, so infer the helper from the pipe.
    $hidden = @($pythons | Where-Object { -not $_.CommandLine }).Count
    $state = if ($pipeUp) { 'pipe is up' } else { 'pipe is down' }
    Show-Check 'helper' $pipeUp ("{0}, {1} hidden python process(es) in session {2}; run as administrator for the pid" -f $state, $hidden, $session)
} else {
    Show-Check 'helper' $false "no helper in session $session"
}

Show-Check 'pipe' $pipeUp ("\\.\pipe\" + $pipe)

$key = Join-Path $DataDir "session-$session.key"
Show-Check 'session secret' (Test-Path -LiteralPath $key) $key

$cad = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name DisableCAD -ErrorAction SilentlyContinue).DisableCAD
$policy = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -Name DisableCAD -ErrorAction SilentlyContinue).DisableCAD
if ($null -ne $policy) { $cad = $policy }
$cadText = if ($cad -eq 0) { 'Ctrl+Alt+Del is required before the password: press it on the PC keyboard' } else { 'not required' }
Show-Check 'Ctrl+Alt+Del' ($cad -ne 0) $cadText

Write-Output ''
Write-Output 'Steps (from the phone, PC screen open in the app):'
Write-Output '  1. Press Win+L on the PC. The app keeps showing the screen; type the password with the phone keyboard.'
Write-Output '  2. Signed in again: open something that asks for administrator (for example regedit). On the UAC prompt,'
Write-Output '     move the mouse and click Yes or No from the phone.'
Write-Output '  3. Press Ctrl+Alt+Del on the PC keyboard. From the phone, pick Cancel.'
Write-Output '  If a step fails, send the two log files below.'

foreach ($name in @('desktop.log', 'desktop-helper.log')) {
    $file = Join-Path $LogDir $name
    Write-Output ''
    Write-Output "--- $file"
    try {
        Get-Content -LiteralPath $file -Tail $LogLines -ErrorAction Stop
    } catch [System.UnauthorizedAccessException] {
        Write-Output '(audit logs are for administrators: run this script from an administrator PowerShell)'
    } catch {
        if ($_.Exception -is [System.UnauthorizedAccessException] -or $_.CategoryInfo.Category -eq 'PermissionDenied') {
            Write-Output '(audit logs are for administrators: run this script from an administrator PowerShell)'
        } else {
            Write-Output '(missing)'
        }
    }
}
