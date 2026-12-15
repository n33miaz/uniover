# Captures, on a disposable Windows runner, the real screens a person meets when downloading the UniOver installer:
# the browser's download warning (Edge and Chrome) and the Windows SmartScreen prompt. Nothing here draws a window: each
# picture is a desktop screenshot of the real browser or dialog, driven through UI Automation like a person would.
# Run only on a throwaway machine: it changes policies, the hosts file and the trusted root store.
param(
  [string]$Out = (Join-Path $PWD 'shots'),
  [string]$CmdUrl = 'https://uniover.onrender.com/conectar/conectar-uniover.cmd',
  [string]$Lang = 'pt-BR'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type -Namespace Native -Name Mouse -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr i);
'@
$work = Join-Path $env:RUNNER_TEMP 'download-help'
New-Item -ItemType Directory -Force $Out, $work | Out-Null
$log = [ordered]@{}
$UIA = [System.Windows.Automation.AutomationElement]

function Save-Screen([string]$Name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $Out "$Name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

# Named controls a person could click, anywhere on the desktop (browser chrome, flyouts and system dialogs).
function Get-Controls {
  $types = 'Button', 'MenuItem', 'Hyperlink', 'SplitButton', 'ListItem' | ForEach-Object {
    [System.Windows.Automation.PropertyCondition]::new($UIA::ControlTypeProperty, [System.Windows.Automation.ControlType]::$_)
  }
  $cond = [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]$types)
  foreach ($e in $UIA::RootElement.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
    try { if ($e.Current.Name -and -not $e.Current.IsOffscreen) { $e } } catch { }
  }
}

function Invoke-Click($Element) {
  $r = $Element.Current.BoundingRectangle
  [Native.Mouse]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
  [Native.Mouse]::mouse_event(0x2, 0, 0, 0, [IntPtr]::Zero); [Native.Mouse]::mouse_event(0x4, 0, 0, 0, [IntPtr]::Zero)
}

# Clicks through the warning, most decisive button first; every screen is saved before the next click.
$keep = 'Manter mesmo assim|Keep anyway|Baixar (arquivo|mesmo)|Download (unverified|suspicious|dangerous|anyway)',
        'Mostrar mais|Show more', '^(Manter|Keep)$', 'Mais (ações|opções)|More (actions|options)'
function Step-Browser([string]$Tag, [string]$File, [string]$Folder) {
  $steps = @(); $clicked = @{}
  for ($i = 1; $i -le 7; $i++) {
    Start-Sleep -Seconds ($i -eq 1 ? 15 : 4)
    Save-Screen "$Tag-$i"
    $controls = @(Get-Controls)
    $steps += , @{ shot = "$Tag-$i"; controls = @($controls | ForEach-Object { "$($_.Current.ControlType.ProgrammaticName -replace 'ControlType.'):$($_.Current.Name)" } | Select-Object -First 80) }
    if (Test-Path (Join-Path $Folder $File)) { break }
    $next = $null
    foreach ($p in $keep + [regex]::Escape($File)) {
      $next = $controls | Where-Object { $_.Current.Name -match $p -and -not $clicked[$_.Current.Name] } | Select-Object -First 1
      if ($next) { break }
    }
    if (-not $next) { break }
    $clicked[$next.Current.Name] = $true
    $steps[-1].clicked = $next.Current.Name
    Invoke-Click $next
  }
  $steps += , @{ kept = (Test-Path (Join-Path $Folder $File)) }
  $log[$Tag] = $steps
}

function Start-Browser([string]$Exe, [string]$Tag, [string]$Url, [string]$Folder) {
  $prof = Join-Path $work "profile-$Tag"
  New-Item -ItemType Directory -Force (Join-Path $prof 'Default'), $Folder | Out-Null
  @{ download = @{ default_directory = $Folder; prompt_for_download = $false }; intl = @{ accept_languages = "$Lang,pt" } } |
    ConvertTo-Json -Depth 4 | Set-Content (Join-Path $prof 'Default\Preferences') -Encoding utf8
  Start-Process $Exe -ArgumentList "--user-data-dir=$prof", '--no-first-run', '--no-default-browser-check', "--lang=$Lang", '--start-maximized', $Url
}

# Windows display language: best effort, a new UI language usually needs a new sign-in.
$langJob = Start-Job { param($l) try { Install-Language $l -ErrorAction Stop | Out-Null; Set-WinUILanguageOverride $l; 'installed' } catch { "$_" } } -ArgumentList $Lang

# SmartScreen on for Explorer, first run screens off for Edge.
$pol = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System'
New-Item -Force $pol | Out-Null
Set-ItemProperty $pol EnableSmartScreen 1 -Type DWord; Set-ItemProperty $pol ShellSmartScreenLevel 'Warn'
New-Item -Force 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' HideFirstRunExperience 1 -Type DWord
$log.os = "$([Environment]::OSVersion.VersionString) $([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Size)"
try { Invoke-WebRequest $CmdUrl -UseBasicParsing -TimeoutSec 120 | Out-Null } catch { $log.warmup = "$_" }
$log.policies = (reg query HKLM\SOFTWARE\Policies /s 2>&1 | Out-String)

# A tiny unsigned UniOver-Instalador.exe that does nothing, served over HTTPS under an Internet-zone host name.
$site = Join-Path $work 'site'
New-Item -ItemType Directory -Force $site | Out-Null
'class P { static void Main() { } }' | Set-Content (Join-Path $work 'p.cs')
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe "/out:$site\UniOver-Instalador.exe" (Join-Path $work 'p.cs')
$hostName = 'downloads.example.com'
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`n127.0.0.1 $hostName"
& "$env:ProgramFiles\Git\usr\bin\openssl.exe" req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$hostName" `
  -addext "subjectAltName=DNS:$hostName" -keyout "$work\key.pem" -out "$work\cert.pem" 2>$null
certutil -f -addstore Root "$work\cert.pem" | Out-Null
$server = Start-Process python -ArgumentList "$PSScriptRoot\serve.py", $site, "$work\cert.pem", "$work\key.pem" -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 2
$exeUrl = "https://$hostName/UniOver-Instalador.exe"

$browsers = @{ edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"; chrome = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" }
$files = @{ cmd = @('conectar-uniover.cmd', $CmdUrl); exe = @('UniOver-Instalador.exe', $exeUrl) }
foreach ($b in 'edge', 'chrome') {
  foreach ($k in 'cmd', 'exe') {
    $folder = Join-Path $work "dl-$b-$k"
    try {
      Start-Browser $browsers[$b] "$b-$k" $files[$k][1] $folder
      Step-Browser "$b-$k" $files[$k][0] $folder
    } catch { $log["$b-$k-error"] = "$_" }
    Get-Process msedge, chrome -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
  }
}

$log.language = Wait-Job $langJob -Timeout 600 | Receive-Job

# SmartScreen: open each kept file the way Explorer does. The real connector is swapped for a harmless script with the
# same name first, so nothing installs if the prompt never shows.
foreach ($k in 'cmd', 'exe') {
  $kept = Get-ChildItem (Join-Path $work "dl-*-$k") -Filter $files[$k][0] -ErrorAction SilentlyContinue | Select-Object -First 1
  $path = if ($kept) { $kept.FullName } else { Join-Path $site $files[$k][0] }
  if ($k -eq 'cmd') { if (-not $kept) { New-Item -Force $path | Out-Null }; Set-Content $path "@echo off`r`nexit /b 0" }
  $zone = Get-Content $path -Stream Zone.Identifier -ErrorAction SilentlyContinue
  if (-not $zone) { Set-Content $path -Stream Zone.Identifier "[ZoneTransfer]`r`nZoneId=3"; $zone = 'added' }
  $log["windows-$k-zone"] = "$zone"
  (New-Object -ComObject Shell.Application).ShellExecute($path)
  $seen = @()
  foreach ($i in 1, 2) {
    Start-Sleep -Seconds 6
    Save-Screen "windows-$k-$i"
    $controls = @(Get-Controls)
    $seen += , @($controls | ForEach-Object { $_.Current.Name } | Select-Object -First 60)
    $more = $controls | Where-Object { $_.Current.Name -match '^(Mais informações|More info)$' } | Select-Object -First 1
    if ($i -eq 1 -and $more) { Invoke-Click $more } elseif ($i -eq 1) { break }
  }
  $log["windows-$k"] = $seen
  $stop = Get-Controls | Where-Object { $_.Current.Name -match "^(Não executar|Don't run)$" } | Select-Object -First 1
  if ($stop) { Invoke-Click $stop }
}

Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
$log | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $Out 'log.json') -Encoding utf8
