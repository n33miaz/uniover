# Desinstalador do uniover (Aplicativos instalados do Windows). Somente ASCII.
# Pergunta Sim/Nao do Windows antes de remover (padrao Nao) e aviso ao terminar. -NoDialogs roda sem janelas.
# A pasta de dados (configuracao e pareamento) so e apagada com -ForceRemoveFolder.
# Uma pasta escolhida na instalacao (location.txt) fora da area em que o script apaga fica no disco; o resto sai.
# Codigos de saida: 0 concluido; 1 falha inesperada; 2 pasta recusada pela trava de caminho (nada foi apagado);
# 3 a pessoa respondeu Nao (nada foi apagado).
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$ForceRemoveFolder,
    [switch]$NoDialogs,
    [switch]$DeclineQuestion,
    [string]$LogPath = (Join-Path $env:TEMP 'uniover-desinstalacao.log'),
    [string]$CredentialService = 'uniover-agent',
    [string]$UninstallKeyName = 'UniOver',
    [string]$UninstallKeyRoot = 'Software\Microsoft\Windows\CurrentVersion\Uninstall',
    [string]$StartupApprovedKey = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder',
    [string]$PowerCfg = ([Environment]::SystemDirectory + '\powercfg.exe'),
    [string]$NetworkClass = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e972-e325-11ce-bfc1-08002be10318}'
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# Items UniOver creates, split by the folder that holds them. Only these leave, one by one; anything else stays.
# Data folder (the chosen one, or the fixed one when nothing was chosen):
$DataItems = @('app', 'app.previous', 'app.staging', 'runtime', 'config', 'logs', 'web', 'venv', 'agent-src',
    'run-agent.ps1', 'run-agent.fallback.ps1', 'README.txt')
# Fixed folder (%LOCALAPPDATA%\UniOver) only: a chosen folder never receives these, so a file of the same name there
# belongs to the person.
$AnchorItems = @('launcher.ps1', 'launcher.vbs', 'location.txt', 'uniover.exe', 'uniover.exe.old', 'uniover.exe.new')

function Expand-Text([string]$Text) {
    # Textos das janelas ficam em ASCII no arquivo: \uXXXX vira o caractere e \n vira quebra de linha.
    $text = [regex]::Replace($Text, '[\x5c]u([0-9a-fA-F]{4})', { param($m) [string][char][Convert]::ToInt32($m.Groups[1].Value, 16) })
    return $text.Replace('\n', "`n")
}

function Say([string]$Message) {
    Write-Host $Message
    try { Add-Content -LiteralPath $LogPath -Value ((Get-Date -Format 's') + ' ' + $Message) -Encoding UTF8 } catch { }
}

function Show-Box([string]$Text, [uint32]$Flags, [string]$Kind, [string]$Path) {
    # Devolve 6 (Sim), 7 (Nao) ou 1 (OK). Com -NoDialogs nada aparece: o texto sai na saida padrao.
    # $Path entra no lugar de {caminho} depois das trocas: um \n ou \u dentro do caminho nao e quebra nem caractere.
    $title = Expand-Text 'Desinstalar o UniOver'
    $body = (Expand-Text $Text).Replace('{caminho}', $Path)
    if ($NoDialogs) {
        Write-Host ($Kind + ': ' + $body)
        if ($Kind -eq 'PERGUNTA') { if ($DeclineQuestion) { return 7 } else { return 6 } }
        return 1
    }
    if (-not ('UniOverUninstall.Native' -as [type])) {
        Add-Type -Namespace UniOverUninstall -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int MessageBoxW(System.IntPtr hWnd, string text, string caption, uint type);'
    }
    return [UniOverUninstall.Native]::MessageBoxW([System.IntPtr]::Zero, $body, $title, $Flags)
}

# --- install-rules.ps1: start ---
function Get-FullPath([string]$Path) {
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Test-InsideRoot([string]$Path, [string]$Root) {
    # Strictly below $Root: both resolved first (`..`), then compared up to the separator, so C:\a\UniOver2 is not inside
    # C:\a\UniOver. A relative path, or one that cannot be resolved, is outside.
    try {
        if (-not $Path -or -not $Root) { return $false }
        if (-not [System.IO.Path]::IsPathRooted($Path) -or -not [System.IO.Path]::IsPathRooted($Root)) { return $false }
        return (Get-FullPath $Path).StartsWith((Get-FullPath $Root) + '\', [System.StringComparison]::OrdinalIgnoreCase)
    } catch { return $false }
}

function Resolve-InsideRoot([string]$Relative, [string]$Root) {
    # The full path of a relative one that came from a file or a package. Nothing if it is absolute, has `..` or leaves $Root.
    try {
        if (-not $Relative -or $Relative.Length -gt 260) { return $null }
        if ([System.IO.Path]::IsPathRooted($Relative) -or $Relative -match '(^|[\\/])\.\.([\\/]|$)') { return $null }
        $full = [System.IO.Path]::GetFullPath((Join-Path $Root $Relative))
        if (Test-InsideRoot $full $Root) { return $full }
    } catch { }
    return $null
}

function Assert-InsideRoot([string]$Path, [string]$Root) {
    # For a folder about to be removed whole: the resolved path, or an error if it is not below $Root or is reached through a
    # link: what is behind it is not ours. $Root itself may be a link, as when the installation was moved to another disk. A
    # level that cannot be read counts as a link.
    if (-not (Test-InsideRoot $Path $Root)) { throw "fora da pasta ${Root}: $Path" }
    $full = Get-FullPath $Path
    $top = Get-FullPath $Root
    $level = [System.IO.Path]::GetDirectoryName($full)
    while ($level -and $level.Length -gt $top.Length) {
        $linked = $true
        try { $linked = [bool]([System.IO.File]::GetAttributes($level) -band [System.IO.FileAttributes]::ReparsePoint) } catch { }
        if ($linked) { throw "a pasta $level e um link ou nao pode ser lida" }
        $level = [System.IO.Path]::GetDirectoryName($level)
    }
    return $full
}

function Test-OwnedPath([string]$Path, [string]$Base) {
    # A program or script of this install: the first name below $Base decides, compared whole and without wildcards.
    if (-not (Test-InsideRoot $Path $Base)) { return $false }
    return (Get-FullPath $Path).Substring((Get-FullPath $Base).Length + 1).Split('\')[0] -match (Get-OwnedItemPattern)
}

function Get-CommandWords([string]$CommandLine) {
    return @([regex]::Matches($CommandLine, '(?:"[^"]*"?|[^\s"])+') | ForEach-Object { $_.Value.Replace('"', '') })
}

function Test-OwnProcess($Process, [string]$Base) {
    # The process runs a program of this install, or a host (PowerShell, Script Host, uv) opened to run one of its scripts.
    # A path of ours in any other argument proves nothing: an editor or a backup may have it open.
    if (Test-OwnedPath $Process.ExecutablePath $Base) { return $true }
    $words = @(Get-CommandWords $Process.CommandLine)
    if ($words.Count -eq 0) { return $false }
    # The Python of a venv shows the image of the base Python, and the path of the venv only as its first word.
    if (Test-OwnedPath $words[0] $Base) { return $true }
    $image = if ($Process.ExecutablePath) { [string]$Process.ExecutablePath } else { $words[0] }
    $hostName = ($image -split '[\\/]')[-1] -replace '\.exe$', ''
    for ($i = 1; $i -lt $words.Count; $i++) {
        $word = $words[$i]
        $next = if ($i + 1 -lt $words.Count) { $words[$i + 1] } else { '' }
        if ($hostName -match '^(powershell|pwsh)$') {
            if ($word -match '^[-/](c|command|e|ec|enc|encodedcommand)$') { return $false }
            if ($word -match '^[-/]f(i|il|ile)?$') { return (Test-OwnedPath $next $Base) }
            # The first word that is neither an option nor the value of one starts what the host runs: the rest is its own.
            if ($word -match '^[-/](ex[a-z]*|ep|w[a-z]*|v[a-z]*|o[a-z]*|if|inp[a-z]*|psc[a-z]*|config[a-z]*|settings[a-z]*|cus[a-z]*)$') { $i++ }
            elseif ($word -notmatch '^[-/]') { return $false }
        } elseif ($hostName -match '^[wc]script$') {
            if (-not $word.StartsWith('/')) { return (Test-OwnedPath $word $Base) }
        } elseif ($hostName -eq 'uv') {
            if ($word -eq '--project') { return (Test-OwnedPath $next $Base) }
        } else { return $false }
    }
    return $false
}
# --- install-rules.ps1: end ---

function Test-Inside([string]$Path, [string]$Root) {
    # Igual a pasta ou dentro dela.
    return [string]::Equals((Get-FullPath $Path), (Get-FullPath $Root), [System.StringComparison]::OrdinalIgnoreCase) -or (Test-InsideRoot $Path $Root)
}

function Test-Reparse([string]$Path) {
    try { return [bool]((Get-Item -LiteralPath $Path -Force -ErrorAction Stop).Attributes -band [System.IO.FileAttributes]::ReparsePoint) }
    catch { return $false }
}

function Assert-SafeBase([string]$Candidate) {
    # Devolve o caminho resolvido ou levanta erro. Aceita %LOCALAPPDATA%\UniOver (ou abaixo dele) e, para a pasta que a
    # pessoa escolheu, so uma pasta estritamente dentro do perfil e fora de AppData. Nunca raiz de disco, C:\Users, o
    # perfil, AppData, o Windows ou Arquivos de Programas, nem junction/link em qualquer ponto do caminho.
    if (-not $Candidate -or -not [System.IO.Path]::IsPathRooted($Candidate)) { throw "caminho invalido: '$Candidate'" }
    $full = Get-FullPath $Candidate
    $profileDir = Get-FullPath $env:USERPROFILE
    $local = Get-FullPath $env:LOCALAPPDATA
    $anchorDir = Join-Path $local 'UniOver'
    if ($full.Length -le 3) { throw "raiz de disco recusada: $full" }
    if (Test-Inside $full $anchorDir) {
        # permitido
    } elseif ((Test-Inside $full $profileDir) -and ($full -ine $profileDir) -and -not (Test-Inside $full (Join-Path $profileDir 'AppData'))) {
        $marker = (Test-Path -LiteralPath (Join-Path $full 'runtime') -PathType Container) -or
            (Test-Path -LiteralPath (Join-Path $full 'app') -PathType Container) -or
            (Test-Path -LiteralPath (Join-Path $full 'location.txt') -PathType Leaf)
        if (-not $marker) { throw "pasta sem marca de instalacao do UniOver: $full" }
    } else {
        throw "fora da area permitida: $full"
    }
    foreach ($protected in @($env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, 'C:\Users', 'C:\dev')) {
        if ($protected -and ($full -ieq (Get-FullPath $protected))) { throw "pasta protegida: $full" }
    }
    $walk = $full
    while ($walk -and $walk.Length -gt 3) {
        if (Test-Reparse $walk) { throw "link ou junction no caminho: $walk" }
        $walk = Split-Path -Parent $walk
    }
    return $full
}

function Resolve-RefusedFolder([string]$Pointer, [string]$Anchor) {
    # A pasta do location.txt em que nada pode ser apagado, para achar os processos e os nomes desta instalacao. Um
    # ponteiro que o lancador ignora (relativo, pasta que nao existe) ou uma raiz de disco vale como a pasta fixa.
    try {
        if ([System.IO.Path]::IsPathRooted($Pointer) -and (Test-Path -LiteralPath $Pointer -PathType Container)) {
            $full = Get-FullPath $Pointer
            if ($full.Length -gt 3) { return $full }
        }
    } catch { }
    return $Anchor
}

function Remove-OwnedTree([string]$Path, [string]$Root) {
    # Um item por vez, sempre conferido contra a raiz. Link ou junction sai como link (o alvo nao e tocado).
    if (-not (Test-InsideRoot $Path $Root)) { throw "fora da raiz: $Path" }
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) { return }
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        if ($item.PSIsContainer) { [System.IO.Directory]::Delete($item.FullName) } else { [System.IO.File]::Delete($item.FullName) }
        return
    }
    if ($item.PSIsContainer) {
        foreach ($child in @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue)) {
            Remove-OwnedTree $child.FullName $Root
        }
        Remove-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue
    } else {
        Remove-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue
    }
}

function Remove-OwnedItems([string]$Folder, [string[]]$Names) {
    Say "Removendo itens do UniOver em: $Folder"
    foreach ($name in $Names) {
        $path = Join-Path $Folder $name
        if (Test-Path -LiteralPath $path) { Remove-OwnedTree $path $Folder }
    }
    # A pasta so sai se ficou vazia: o que a pessoa guardou la dentro nunca e apagado.
    if (-not (Get-ChildItem -LiteralPath $Folder -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
        Remove-Item -LiteralPath $Folder -Force -ErrorAction SilentlyContinue
    } else {
        Say "A pasta tem outros arquivos e foi mantida: $Folder"
    }
}

function Get-StartupNames([string]$Base) {
    $names = @{ startup_app_name = 'uniover'; scheduled_task_name = 'uniover' }
    try {
        $file = Join-Path $Base 'app\tools\windows-startup.json'
        $chosen = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        foreach ($key in @('startup_app_name', 'scheduled_task_name')) {
            $value = [string]$chosen.$key
            if ($value -and $value.Length -le 80 -and $value -notmatch '[\\/:*?"<>|\[\]''\x00-\x1F]' -and $value.Trim() -eq $value) { $names[$key] = $value }
        }
    } catch { }
    return $names
}

function Get-CredentialService([string]$Base, [string]$Default) {
    # O nome do servico do cofre vem do mesmo arquivo que o agente Python usa; sem ele vale o padrao do parametro.
    try {
        $file = Join-Path $Base 'app\src\uniover_agent\adapters\secret_store_keyring.py'
        $text = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
        $m = [regex]::Match($text, '(?m)^SERVICE\s*=\s*"([A-Za-z0-9._-]{1,64})"')
        if ($m.Success) { return $m.Groups[1].Value }
    } catch { }
    return $Default
}

function Get-AgentPython([string]$Base) {
    # O Python da versao em uso, como o supervisor escolhe: a do ponteiro runtime\current.json (atualizacao sem queda,
    # `runtime\venv-<sha>`), a anterior dele, e por fim o layout de sempre `runtime\venv`. Caminhos do ponteiro sao
    # relativos e ficam dentro da instalacao. Nulo se nenhuma versao estiver inteira.
    $slots = @()
    try {
        $file = Join-Path $Base 'runtime\current.json'
        if ((Get-Item -LiteralPath $file -ErrorAction Stop).Length -le 4096) {
            $pointer = [System.IO.File]::ReadAllText($file) | ConvertFrom-Json
            foreach ($name in @('current', 'previous')) {
                $slot = $pointer.$name
                if ($null -ne $slot) { $slots += , @([string]$slot.app, [string]$slot.venv) }
            }
        }
    } catch { }
    $slots += , @('app', 'runtime\venv')
    foreach ($slot in $slots) {
        $paths = @()
        foreach ($relative in $slot) {
            $full = Resolve-InsideRoot $relative $Base
            if (-not $full) { break }
            $paths += $full
        }
        if ($paths.Count -ne 2) { continue }
        $python = Join-Path $paths[1] 'Scripts\python.exe'
        if ((Test-Path -LiteralPath (Join-Path $paths[0] 'pyproject.toml')) -and (Test-Path -LiteralPath $python)) { return @{ Python = $python; App = $paths[0] } }
    }
    return $null
}

function Remove-SecureDesktopService([string]$Base) {
    # O servico do desktop seguro (ADR 0036) e do sistema: tira-lo pede administrador uma vez. Quem pede e o proprio
    # agente (`secure-desktop uninstall`), que confere o script antes do UAC. Recusado, sem dialogos ou sem o agente, o
    # resto da desinstalacao segue e o servico fica; `uniover-agent secure-desktop uninstall` tira depois.
    if (-not (Get-Service -Name 'UniOverDesktop' -ErrorAction SilentlyContinue)) { return }
    if ($NoDialogs) { Say 'Servico da tela de bloqueio mantido: remover pede o UAC (rode uniover-agent secure-desktop uninstall).'; return }
    $agent = Get-AgentPython $Base
    if (-not $agent) { Say 'Servico da tela de bloqueio mantido: agente nao achado.'; return }
    $previousApp = $env:UNIOVER_APP_DIR
    try {
        # O script de instalacao vem da mesma versao do Python escolhido, mesmo que o ponteiro aponte outra.
        $env:UNIOVER_APP_DIR = $agent.App
        & $agent.Python -I -m uniover_agent.main secure-desktop uninstall | Out-Null
        $code = $LASTEXITCODE
    } catch {
        $code = -1
    } finally {
        $env:UNIOVER_APP_DIR = $previousApp
    }
    if ($code -eq 0) { Say 'Servico da tela de bloqueio removido.' }
    elseif ($code -eq 9) { Say 'Servico da tela de bloqueio mantido: permissao recusada.' }
    else { Say "Servico da tela de bloqueio mantido (codigo $code)." }
}

function Remove-FirewallRules {
    # Tira do Firewall do Windows a regra do canal direto desta conta e a da descoberta da TV. Esta ultima e do computador:
    # fica enquanto outra conta ainda tiver a sua regra do canal direto. Pede administrador uma vez, so se ha o que tirar;
    # recusado, o resto da remocao segue. Devolve uma frase, ou nada. (O mesmo texto no instalador e no desinstalador.)
    $shared = 'UniOver-SSDP-In'
    $prefix = 'UniOver-Direct-UDP-In-'
    $own = $prefix + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    try {
        $present = @(Get-NetFirewallRule -Name @($shared, ($prefix + '*')) -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.Name })
        $others = @($present | Where-Object { $_ -ne $shared -and $_ -ne $own })
        $leaving = @($present | Where-Object { $_ -eq $own -or ($_ -eq $shared -and $others.Count -eq 0) })
        if ($leaving.Count -eq 0) { return }
        # O bloco elevado comeca pelas pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1).
        $command = @'
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'
try { Remove-NetFirewallRule -Name '__RULES__' -ErrorAction Stop; exit 0 } catch { exit 4 }
'@.Replace('__RULES__', ($leaving -join "','"))
        $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($command))
        $systemShell = [Environment]::SystemDirectory + '\WindowsPowerShell\v1.0\powershell.exe'
        $process = Start-Process -FilePath $systemShell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded)
        if ($process.ExitCode -eq 0) { return 'Regras do UniOver removidas do Firewall do Windows.' }
        return ('Regras do Firewall mantidas (codigo ' + $process.ExitCode + ').')
    }
    catch { return ('Regras do Firewall mantidas: ' + $_.Exception.Message) }
}

function Get-OwnedItemPattern {
    return '^(app(\.(previous|staging|new))?|runtime|agent-src|venv|launcher\.(ps1|vbs)|run-agent(\.fallback)?\.ps1|uniover\.exe(\.(old|new))?)$'
}

function Stop-InstalledProcesses([string]$Base) {
    $mine = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { ($_.ProcessId -ne $PID) -and (Test-OwnProcess $_ $Base) })
    foreach ($process in $mine) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
    # Um programa que ainda esta saindo nao pode ser apagado.
    foreach ($process in $mine) { Wait-Process -Id $process.ProcessId -Timeout 10 -ErrorAction SilentlyContinue }
}

function Remove-StartupApproval([string]$FileName) {
    $key = $null
    try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($StartupApprovedKey, $true)
        if ($null -ne $key) { $key.DeleteValue($FileName, $false) }
    } catch { } finally { if ($null -ne $key) { $key.Dispose() } }
}

function Remove-UninstallEntry([string]$KeyName) {
    try {
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($UninstallKeyRoot + '\' + $KeyName, $false)
    } catch { }
}

function Remove-OwnedShortcuts([string[]]$Labels, [string[]]$Bases) {
    # So um atalho para wscript.exe com o argumento "<pasta>\...\tray-open.vbs" de uma pasta nossa e removido.
    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $startup = Join-Path $programs 'Startup'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($label in $Labels | Select-Object -Unique) {
        if (-not $label -or $label -match '[\\/:*?"<>|\[\]]') { continue }
        foreach ($folder in @($programs, $startup)) {
            $path = Join-Path $folder ($label + '.lnk')
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
            $link = $shell.CreateShortcut($path)
            $argument = ([string]$link.Arguments).Trim()
            $ours = $false
            if ((Split-Path -Leaf ([string]$link.TargetPath)) -ieq 'wscript.exe' -and $argument.Length -gt 2 -and
                $argument.StartsWith('"') -and $argument.EndsWith('"')) {
                $script = $argument.Substring(1, $argument.Length - 2)
                if ((Split-Path -Leaf $script) -ieq 'tray-open.vbs') {
                    foreach ($b in $Bases) { if ($b -and (Test-InsideRoot $script $b)) { $ours = $true } }
                }
            }
            if ($ours) {
                Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
                if ($folder -eq $startup) { Remove-StartupApproval ($label + '.lnk') }
            } else {
                Say "Atalho mantido (nao aponta para o UniOver): $path"
            }
        }
    }
}

function Remove-AgentCredentials([string]$Service) {
    # O keyring do Windows grava o alvo "<servico>" ou "<nome>@<servico>" (Cofre de Credenciais, tipo generico).
    $targets = @()
    foreach ($line in @(cmdkey /list 2>$null)) {
        $m = [regex]::Match([string]$line, 'target=(.+?)\s*$')
        if ($m.Success) {
            $t = $m.Groups[1].Value
            if ($t -ceq $Service -or $t.EndsWith('@' + $Service, [System.StringComparison]::Ordinal)) { $targets += $t }
        }
    }
    foreach ($t in $targets | Select-Object -Unique) { cmdkey ('/delete:' + $t) 2>$null | Out-Null }
}

# --- power-record: start ---
# Energia de antes da instalacao (runtime\power-previous.json). O mesmo texto nos dois scripts; usa $PowerCfg e $NetworkClass.
function Get-PowerNow([string]$Setting, [string]$Scheme = 'SCHEME_CURRENT') {
    $name = if ($Setting -eq 'standby-timeout-ac') { 'STANDBYIDLE' } else { 'HIBERNATEIDLE' }
    try {
        $text = [string](& $PowerCfg /qh $Scheme SUB_SLEEP $name | Out-String)
        $plan = [regex]::Match($text, '[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
        $hex = [regex]::Matches($text, '0x[0-9a-fA-F]{8}')
        if (-not $plan.Success -or $hex.Count -lt 2) { return $null }
        return @{ scheme = $plan.Value; seconds = [Convert]::ToInt64($hex[$hex.Count - 2].Value, 16) }
    } catch { return $null }
}

function Get-AdapterKey([string]$Guid) {
    foreach ($key in @(Get-ChildItem -LiteralPath $NetworkClass -ErrorAction SilentlyContinue)) {
        $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
        if ($item.NetCfgInstanceId -eq $Guid) { return @{ Path = $key.PSPath; Value = $item.PnPCapabilities } }
    }
    return $null
}

function Read-PowerRecord([string]$Base) {
    $record = @{ adapters = @{} }
    try {
        $saved = [System.IO.File]::ReadAllText((Join-Path $Base 'runtime\power-previous.json')) | ConvertFrom-Json
        foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
            $entry = $saved.$setting
            if ([string]$entry.scheme -match '^[0-9a-fA-F-]{36}$' -and [string]$entry.seconds -match '^\d{1,9}$') {
                $record[$setting] = @{ scheme = [string]$entry.scheme; seconds = [int64]$entry.seconds }
            }
        }
        foreach ($adapter in @($saved.adapters.PSObject.Properties)) {
            if ($adapter.Name -match '^\{[0-9a-fA-F-]{36}\}$' -and [string]$adapter.Value -match '^\d{0,9}$') { $record.adapters[$adapter.Name] = $adapter.Value }
        }
    } catch { }
    return $record
}

function Write-PowerRecord([string]$Base, $Record) {
    $file = Join-Path $Base 'runtime\power-previous.json'
    try {
        if ($Record.Count -eq 1 -and $Record.adapters.Count -eq 0) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue; return }
        [void][System.IO.Directory]::CreateDirectory((Join-Path $Base 'runtime'))
        [System.IO.File]::WriteAllText($file, ($Record | ConvertTo-Json -Depth 4))
    } catch { }
}

function Restore-PowerSettings([string]$Base, [bool]$CanElevate = $true, [bool]$Forget = $true) {
    # Devolve uma frase so quando algo ficou por devolver. Um valor que a pessoa mudou depois fica como esta.
    $record = Read-PowerRecord $Base
    if ($record.Count -eq 1 -and $record.adapters.Count -eq 0) {
        $standby = Get-PowerNow 'standby-timeout-ac'
        if ($standby -and $standby.seconds -eq 0) { return 'O PC continua sem suspender na tomada: se quiser mudar, abra Configuracoes > Sistema > Energia.' }
        return
    }
    $left = @(); $changed = $false
    foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
        $old = $record[$setting]
        if (-not $old) { continue }
        $now = Get-PowerNow $setting $old.scheme
        if ($now -and $now.seconds -ne 0) { continue }
        $name = if ($setting -eq 'standby-timeout-ac') { 'STANDBYIDLE' } else { 'HIBERNATEIDLE' }
        $done = $false
        if ($now) {
            try { & $PowerCfg /setacvalueindex $old.scheme SUB_SLEEP $name $old.seconds | Out-Null; $done = ($LASTEXITCODE -eq 0) } catch { }
        }
        if ($done) { $changed = $true } else { $left += 'O tempo para suspender na tomada nao foi restaurado: ajuste em Configuracoes > Sistema > Energia.' }
    }
    if ($changed) { try { & $PowerCfg /setactive SCHEME_CURRENT | Out-Null } catch { } }
    $lines = @()
    foreach ($guid in @($record.adapters.Keys)) {
        $key = Get-AdapterKey $guid
        if (-not $key -or $key.Value -ne 24) { continue }
        $lines += "'$guid' = '$($record.adapters[$guid])'"
    }
    if ($lines.Count -gt 0) {
        $code = -1
        if ($CanElevate) {
            $command = @'
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'
$old = @{ __OLD__ }
$code = 0
foreach ($key in @(Get-ChildItem -LiteralPath '__CLASS__' -ErrorAction SilentlyContinue)) {
    $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
    $id = [string]$item.NetCfgInstanceId
    if (-not $old.ContainsKey($id) -or $item.PnPCapabilities -ne 24) { continue }
    try {
        if ($old[$id]) { Set-ItemProperty -LiteralPath $key.PSPath -Name PnPCapabilities -Value ([int]$old[$id]) -Type DWord -ErrorAction Stop }
        else { Remove-ItemProperty -LiteralPath $key.PSPath -Name PnPCapabilities -ErrorAction Stop }
    } catch { $code = 4 }
}
exit $code
'@.Replace('__OLD__', ($lines -join '; ')).Replace('__CLASS__', [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($NetworkClass))
            $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($command))
            $systemShell = [Environment]::SystemDirectory + '\WindowsPowerShell\v1.0\powershell.exe'
            try {
                $code = (Start-Process -FilePath $systemShell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded)).ExitCode
            } catch { }
        }
        if ($code -ne 0) { $left += 'A economia de energia da placa de rede continua desligada: religue no Gerenciador de Dispositivos, na aba Gerenciamento de Energia.' }
    }
    if ($left.Count -eq 0 -and $Forget) { Remove-Item -LiteralPath (Join-Path $Base 'runtime\power-previous.json') -Force -ErrorAction SilentlyContinue }
    if ($left.Count -eq 0) { return }
    return (@($left | Select-Object -Unique) -join ' ')
}
# --- power-record: end ---

function Invoke-Uninstall {
    # Sim/Nao (0x4), icone de pergunta (0x20), botao padrao Nao (0x100), em primeiro plano e por cima (0x50000).
    $answer = Show-Box 'Deseja remover o UniOver deste computador?\n\nO programa, o atalho e o in\u00edcio autom\u00e1tico ser\u00e3o removidos. O Windows pode pedir permiss\u00e3o para tirar as regras do Firewall.' 0x50124 'PERGUNTA'
    if ($answer -ne 6) {
        Say 'Remocao cancelada pela pessoa, nada foi apagado.'
        return 3
    }
    $anchor = Join-Path $env:LOCALAPPDATA 'UniOver'
    $base = $anchor
    $fromPointer = $false
    $keepFolder = $false
    if ($InstallDir) {
        $base = $InstallDir
    } else {
        try {
            $chosen = ([System.IO.File]::ReadAllText((Join-Path $anchor 'location.txt'), [System.Text.Encoding]::UTF8) -split "`n")[0].Trim()
            if ($chosen) { $base = $chosen; $fromPointer = $true }
        } catch { }
    }
    try {
        $anchor = Assert-SafeBase $anchor
        try { $base = Assert-SafeBase $base } catch {
            # A pasta que o instalador aceitou pode estar em outro disco: nada sai dela, mas o UniOver para de iniciar.
            if (-not $fromPointer) { throw }
            $keepFolder = $true
            Say "Nada sera apagado na pasta escolhida: $($_.Exception.Message)"
            $base = Resolve-RefusedFolder $base $anchor
        }
    } catch {
        Say "Desinstalacao recusada, nada foi apagado: $($_.Exception.Message)"
        try { [void](Show-Box ('Nada foi apagado. A pasta de instala\u00e7\u00e3o n\u00e3o foi aceita como segura.\n\nDetalhes em: {caminho}') 0x50010 'AVISO' $LogPath) } catch { }
        return 2
    }
    Say "Pasta de instalacao: $base"
    $names = Get-StartupNames $base
    # Os nomes de hoje e os antigos; `uniover` tambem acha `UniOver`: para o Windows as letras nao mudam o nome.
    $taskNames = @($names.scheduled_task_name, 'uniover', 'UniOver agente', 'UniOver Agent') | Select-Object -Unique
    foreach ($task in $taskNames) {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        }
    }
    Stop-InstalledProcesses $base
    # O lancador e o uniover.exe ficam na pasta fixa mesmo quando os dados estao em outra.
    if ($anchor -ine $base) { Stop-InstalledProcesses $anchor }
    Remove-SecureDesktopService $base
    if ($NoDialogs) { Say 'Regras do UniOver no Firewall, se houver, mantidas: remover pede o UAC.' }
    else {
        $firewall = Remove-FirewallRules
        if ($firewall) { Say $firewall }
    }
    $power = [string](Restore-PowerSettings $base (-not $NoDialogs) (-not $keepFolder)); if ($power) { Say $power }
    foreach ($task in $taskNames) {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
        }
    }
    $labels = @($names.startup_app_name, 'uniover', 'UniOver Agente', 'UniOver agente', 'UniOver Agent')
    try { $labels += [System.IO.File]::ReadAllText((Join-Path $base 'runtime\startup-label.txt'), [System.Text.Encoding]::UTF8).Trim() } catch { }
    Remove-OwnedShortcuts $labels @($base, $anchor)
    # O nome do servico so e lido de uma pasta aceita; nas outras vale o padrao.
    $service = if ($keepFolder) { $CredentialService } else { Get-CredentialService $base $CredentialService }
    Remove-AgentCredentials $service
    Remove-UninstallEntry $UninstallKeyName
    if ($ForceRemoveFolder) {
        if ($keepFolder) {
            Remove-OwnedItems $anchor $AnchorItems
        } elseif ($anchor -ieq $base) {
            Remove-OwnedItems $base ($DataItems + $AnchorItems)
        } else {
            Remove-OwnedItems $base $DataItems
            Remove-OwnedItems $anchor $AnchorItems
        }
    } else {
        # So o lancador e o uniover.exe saem; configuracao, pareamento e logs ficam (sem -ForceRemoveFolder nada e perguntado).
        foreach ($name in @('launcher.ps1', 'launcher.vbs', 'run-agent.fallback.ps1', 'uniover.exe', 'uniover.exe.old', 'uniover.exe.new')) {
            $path = Join-Path $anchor $name
            if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-OwnedTree $path $anchor }
        }
        if (-not $keepFolder) { Say "Configuracao e pareamento mantidos em $base. Rode com -ForceRemoveFolder para apagar tambem." }
    }
    if ($keepFolder -and $base -ine $anchor) {
        Say "O UniOver foi desinstalado. Pasta mantida no disco: $base"
        [void](Show-Box ('O UniOver foi desinstalado. A pasta {caminho} ficou no disco: apague-a se n\u00e3o precisar mais dela. ' + $power) 0x50040 'AVISO' $base)
        return 0
    }
    Say 'O UniOver foi removido deste computador.'
    [void](Show-Box ('O UniOver foi removido deste computador.\n\nPara tirar este PC da lista do app, remova-o em Ajustes > Dispositivos.\n\n' + $power) 0x50040 'AVISO')
    return 0
}

function Invoke-Guarded {
    try { return (Invoke-Uninstall) } catch {
        Say "Falha inesperada: $($_.Exception.Message)"
        [void](Show-Box ('N\u00e3o foi poss\u00edvel concluir a remo\u00e7\u00e3o do UniOver. Nada mais foi apagado al\u00e9m do que j\u00e1 estava removido.\n\nDetalhes em: {caminho}') 0x50010 'AVISO' $LogPath)
        return 1
    }
}

exit (Invoke-Guarded)
