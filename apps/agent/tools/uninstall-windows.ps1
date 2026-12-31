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
    [string]$PowerCfg = ([Environment]::SystemDirectory + '\powercfg.exe')
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$NetworkClass = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e972-e325-11ce-bfc1-08002be10318}'

# Items UniOver creates, split by the folder that holds them. Only these leave, one by one; anything else stays.
# Data folder (the chosen one, or the fixed one when nothing was chosen):
$DataItems = @('app', 'app.previous', 'app.staging', 'runtime', 'config', 'logs', 'web', 'venv', 'agent-src',
    'run-agent.ps1', 'run-agent.fallback.ps1', 'README.txt')
# Fixed folder (%LOCALAPPDATA%\UniOver) only: a chosen folder never receives these, so a file of the same name there
# belongs to the person.
$AnchorItems = @('launcher.ps1', 'launcher.vbs', 'location.txt', 'uniover.exe', 'uniover.exe.old', 'uniover.exe.new',
    'power-previous.json')

function Expand-Text([string]$Text) {
    # Textos das janelas ficam em ASCII no arquivo: \uXXXX vira o caractere e \n vira quebra de linha.
    $text = [regex]::Replace($Text, '[\x5c]u([0-9a-fA-F]{4})', { param($m) [string][char][Convert]::ToInt32($m.Groups[1].Value, 16) })
    return $text.Replace('\n', "`n")
}

function Say([string]$Message) {
    Write-Host $Message
    try { Add-Content -LiteralPath $LogPath -Value ((Get-Date -Format 's') + ' ' + $Message) -Encoding UTF8 } catch { }
}

function Show-Box([string]$Text, [uint32]$Flags, [string]$Kind, [string]$Path, [string]$Notice) {
    # Devolve 6 (Sim), 7 (Nao) ou 1 (OK). Com -NoDialogs nada aparece: o texto sai na saida padrao.
    # $Path entra no lugar de {caminho} depois das trocas: um \n ou \u dentro do caminho nao e quebra nem caractere.
    $title = Expand-Text 'Desinstalar o UniOver'
    $body = (Expand-Text $Text).Replace('{caminho}', $Path) + $Notice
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

function Get-TrayShortcutFile($Link) {
    # The file of ours that a tray shortcut opens: tools\uniover.exe --tray, or tray-open.vbs through wscript.exe. Else, empty.
    $target = [string]$Link.TargetPath
    $arguments = ([string]$Link.Arguments).Trim()
    if ($target -like '*\tools\uniover.exe' -and $arguments -ceq '--tray') { return $target }
    if ([System.IO.Path]::GetFileName($target) -ieq 'wscript.exe' -and $arguments -match '^"([^"]+\\tray-open\.vbs)"$') { return $Matches[1] }
    return ''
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

function Test-InstallMark([string]$Folder) {
    # O commit da versao instalada, que o instalador e as atualizacoes gravam em `app\.version`. Pastas com os nomes `app`
    # ou `runtime` nao provam nada: um projeto da pessoa tambem as tem.
    foreach ($name in @('app', 'app.previous')) {
        try {
            if ([System.IO.File]::ReadAllText((Join-Path $Folder ($name + '\.version'))).Trim() -match '^[0-9a-f]{40}$') { return $true }
        } catch { }
    }
    return $false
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
        if (-not (Test-InstallMark $full)) { throw "pasta sem marca de instalacao do UniOver: $full" }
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

# --- install-rules.ps1 (removal): start ---
function Initialize-FolderGuard {
    # Compiles, once per process, what holds a folder open. False where PowerShell cannot compile (policy, full disk).
    if ($null -eq $script:folderGuard) {
        try {
            Add-Type -Namespace UniOverRules -Name Folder -ErrorAction Stop -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle, [Out] uint[] info);
'@
        } catch { }
        $script:folderGuard = [bool]('UniOverRules.Folder' -as [type])
    }
    return $script:folderGuard
}

function Get-HeldFolderId($Held) {
    # Volume and number of the open folder: another one at the same path has others. An error if it became a link.
    $info = [uint32[]]::new(13)
    if (-not [UniOverRules.Folder]::GetFileInformationByHandle($Held, $info)) { throw 'a pasta aberta nao pode ser conferida' }
    if (($info[0] -band 0x410) -ne 0x10) { throw 'a pasta conferida agora e um link ou nao e uma pasta' }
    return '{0}:{1}:{2}' -f $info[7], $info[11], $info[12]
}

function Open-OwnedFolder([string]$Path) {
    # Opens the folder itself, never what a link points to. While it is open (no FILE_SHARE_DELETE), neither it nor the ones
    # above can be renamed or exchanged. Nothing if it does not exist or cannot be opened; an error if it is a link.
    if (-not (Initialize-FolderGuard)) { throw 'este computador nao deixa conferir a pasta aberta' }
    # FILE_LIST_DIRECTORY; read and write shared; OPEN_EXISTING; BACKUP_SEMANTICS and OPEN_REPARSE_POINT.
    $held = [UniOverRules.Folder]::CreateFileW($Path, 1, 3, [System.IntPtr]::Zero, 3, 0x02200000, [System.IntPtr]::Zero)
    if ($held.IsInvalid) { return $null }
    try { [void](Get-HeldFolderId $held) } catch { $held.Dispose(); throw }
    return $held
}

function Remove-OwnedTree([string]$Path, [string]$Root) {
    # One item at a time, always checked against the root. A link leaves as a link: what is behind it is not touched.
    if (-not (Test-InsideRoot $Path $Root)) { throw "fora da raiz: $Path" }
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) { return }
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        if ($item.PSIsContainer) { [System.IO.Directory]::Delete($item.FullName) } else { [System.IO.File]::Delete($item.FullName) }
        return
    }
    if ($item.PSIsContainer) {
        # Held first, so the path stays as it is checked. Without the guard it is checked again before each item instead.
        $held = $null
        if ((Initialize-FolderGuard) -and -not ($held = Open-OwnedFolder $item.FullName)) { return }
        try {
            [void](Assert-InsideRoot $item.FullName $Root)
            foreach ($child in @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue)) {
                if ($held) { [void](Get-HeldFolderId $held) } else { [void](Assert-InsideRoot $child.FullName $Root) }
                # A plain file leaves right here. A folder, a link or a file that did not leave goes through every check.
                $plain = -not ($child.Attributes -band [System.IO.FileAttributes]'Directory, ReparsePoint')
                if ($plain) { try { [System.IO.File]::Delete($child.FullName); continue } catch { } }
                Remove-OwnedTree $child.FullName $Root
            }
        } finally { if ($held) { $held.Dispose() } }
        # Not recursive: only an empty folder leaves, and a link put here now would leave as a link.
        try {
            [System.IO.File]::SetAttributes($item.FullName, 'Normal')
            [System.IO.Directory]::Delete($item.FullName)
        } catch { }
    } else {
        Remove-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue
    }
}
# --- install-rules.ps1 (removal): end ---

function Get-FolderId([string]$Path) {
    $held = Open-OwnedFolder $Path
    if ($null -eq $held) { return '' }
    try { return (Get-HeldFolderId $held) } finally { $held.Dispose() }
}

function Remove-OwnedItems([string]$Folder, [string[]]$Names, [string]$Id) {
    # $Id e a pasta conferida no comeco: a conferencia se repete com a pasta aberta, e outra no lugar dela para tudo.
    $held = Open-OwnedFolder $Folder
    if ($null -eq $held) {
        if (Test-Path -LiteralPath $Folder) { Say "A pasta nao pode ser aberta e foi mantida: $Folder" }
        return
    }
    try {
        [void](Assert-SafeBase $Folder)
        if ((Get-HeldFolderId $held) -ne $Id) { throw "a pasta nao e a que foi conferida: $Folder" }
        Say "Removendo itens do UniOver em: $Folder"
        foreach ($name in $Names) {
            $path = Join-Path $Folder $name
            [void](Get-HeldFolderId $held)
            if (Test-Path -LiteralPath $path) { Remove-OwnedTree $path $Folder }
        }
    } finally { $held.Dispose() }
    # A pasta so sai se ficou vazia: o que a pessoa guardou la dentro nunca e apagado.
    if (-not (Get-ChildItem -LiteralPath $Folder -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
        try { [System.IO.Directory]::Delete($Folder) } catch { }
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

function Get-OwnTask([string[]]$Names, [string]$Anchor) {
    # As tarefas nossas com estes nomes: na raiz do Agendador e com um sinal do UniOver, a descricao que ele grava ou uma acao
    # que abre o lancador na pasta fixa (as versoes antigas nao gravavam descricao). O nome sozinho nao prova nada: parar,
    # mudar e remover passam por aqui. (O mesmo texto no instalador e no desinstalador.)
    foreach ($name in $Names | Sort-Object -Unique) {
        Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue | Where-Object {
            $_.Description -ieq 'uniover' -or @($_.Actions | Where-Object {
                $program = [Environment]::ExpandEnvironmentVariables([string]$_.Execute).Trim('"')
                # Uma versao antiga gravou a variavel como o PowerShell a escreve.
                $words = [Environment]::ExpandEnvironmentVariables(([string]$_.Arguments).Replace('$env:LOCALAPPDATA', '%LOCALAPPDATA%'))
                Test-OwnProcess ([pscustomobject]@{ ExecutablePath = $program; CommandLine = '"' + $program + '" ' + $words }) $Anchor
            }).Count -gt 0
        }
    }
}

# --- install-presence.ps1: start ---
function Test-BroadAccess([string]$Path, [int]$Rights, [string[]]$Owners, [switch]$Capabilities) {
    # Alguma regra que vale no proprio caminho (as so de heranca nao contam) da algum dos direitos a quem esta fora da
    # lista de permitidos? Lista de permitidos, nao de proibidos: um usuario ou grupo criado neste PC tambem conta.
    $acl = Get-Acl -LiteralPath $Path
    # DACL nula = sem lista de acesso, todos podem tudo: conta como aberto, sem depender de regras para iterar.
    $raw = New-Object System.Security.AccessControl.RawSecurityDescriptor($acl.GetSecurityDescriptorBinaryForm(), 0)
    if ($null -eq $raw.DiscretionaryAcl) { return $true }
    $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
        if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
        if ($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
        if ($Owners -contains $rule.IdentityReference.Value) { continue }
        # SIDs de pacote e de capacidade (S-1-15-*) so existem em processos de pacote: nao dao acesso a outra conta.
        # Contam com -Capabilities, para as pastas em que so administradores gravam.
        if (-not $Capabilities -and $rule.IdentityReference.Value.StartsWith('S-1-15-')) { continue }
        if (([int]$rule.FileSystemRights) -band $Rights) { return $true }
    }
    return $false
}

function Test-OpenToOthers([string]$Path, [int]$Rights, [string[]]$Owners, [switch]$Capabilities) {
    # Dono fora da lista (o dono pode trocar a ACL) ou algum direito dado a quem esta fora dela.
    $owner = (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    return (($Owners -notcontains $owner) -or (Test-BroadAccess $Path $Rights $Owners -Capabilities:$Capabilities))
}
# --- install-presence.ps1: end ---

function Test-AdministratorsPath([string]$Path, [string]$Root) {
    # Nada no caminho e um link e, de $Root para baixo, so os Administradores, o SYSTEM e o TrustedInstaller sao donos ou podem
    # gravar, apagar ou trocar algo. Acima dela contam os direitos de Assert-ClosedPath, do install-windows.ps1: criar algo ao
    # lado (0x2, 0x4, 0x10) nao troca a pasta, e a raiz do disco nao pode ser apagada (0x10000). O que falta ou nao pode ser
    # lido e recusado.
    $WriteRights = 0x2 -bor 0x4 -bor 0x10 -bor 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x40000000 -bor 0x10000000
    $owners = @('S-1-5-32-544', 'S-1-5-18', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    try {
        for ($level = $Path; $level; $level = [System.IO.Path]::GetDirectoryName($level)) {
            if ([System.IO.File]::GetAttributes($level) -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
            $rights = $WriteRights
            # `x` so da a conferencia uma pasta abaixo: assim $Root tambem entra nela.
            if (-not (Test-InsideRoot (Join-Path $level 'x') $Root)) {
                $rights = $WriteRights -band (-bnot $(if ([System.IO.Path]::GetDirectoryName($level)) { 0x16 } else { 0x10016 }))
            }
            if (Test-OpenToOthers $level $rights $owners -Capabilities) { return $false }
        }
        return $true
    } catch { return $false }
}

function Get-ServiceScript([string]$Service, [string]$Programs = [Environment]::GetFolderPath('ProgramFiles')) {
    # O script que remove o servico, na copia em que so administradores gravam. A copia da tela de bloqueio tambem traz o da
    # presenca. Nada se nenhuma copia puder ser usada.
    $places = @(, @('desktop', @('install-desktop.ps1', 'install-presence.ps1')))
    if ($Service -eq 'UniOverPresence') { $places = @(@('presence', @('install-presence.ps1')), @('desktop', @('install-presence.ps1'))) }
    foreach ($place in $places) {
        $files = @($place[1] | ForEach-Object { $Programs + '\UniOver\' + $place[0] + '\app\tools\' + $_ })
        if (@($files | Where-Object { -not (Test-AdministratorsPath $_ $Programs) }).Count -eq 0) { return $files[0] }
    }
    return ''
}

function Get-PowerNow([string]$Setting, [string]$Scheme = 'SCHEME_CURRENT') {
    # O plano e os segundos de agora, na tomada. O powercfg traduz os textos: so os numeros sao lidos. Nada se ele falhar.
    $name = if ($Setting -eq 'standby-timeout-ac') { 'STANDBYIDLE' } else { 'HIBERNATEIDLE' }
    try {
        $text = [string](& $PowerCfg /qh $Scheme SUB_SLEEP $name | Out-String)
        $plan = [regex]::Match($text, '[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
        $hex = [regex]::Matches($text, '0x[0-9a-fA-F]{8}')
        if ($plan.Success -and $hex.Count -ge 2) { return @{ scheme = $plan.Value; seconds = [Convert]::ToInt64($hex[$hex.Count - 2].Value, 16) } }
    } catch { }
    return $null
}

function Get-AdapterValue([string]$Guid) {
    # A economia de energia da placa: `Value` vazio e o ajuste ausente. Nada se a placa nao existe mais.
    foreach ($key in @(Get-ChildItem -LiteralPath $NetworkClass -ErrorAction SilentlyContinue)) {
        $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
        if ($item.NetCfgInstanceId -eq $Guid) { return @{ Value = $item.PnPCapabilities } }
    }
    return $null
}

function Read-PowerRecord([string]$Anchor) {
    # Os ajustes de energia de antes do UniOver (power-previous.json, na pasta fixa). So numeros e identificadores passam:
    # parte deles entra no passo de administrador.
    $record = @{ adapters = @{} }
    try {
        $saved = [System.IO.File]::ReadAllText((Join-Path $Anchor 'power-previous.json')) | ConvertFrom-Json
        foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
            $entry = $saved.$setting
            if ([string]$entry.scheme -match '\A[0-9a-fA-F-]{36}\z' -and [string]$entry.seconds -match '\A[0-9]{1,10}\z') {
                $record[$setting] = @{ scheme = [string]$entry.scheme; seconds = [int64]$entry.seconds }
            }
        }
        foreach ($adapter in @($saved.adapters.PSObject.Properties)) {
            if ($adapter.Name -match '\A\{[0-9a-fA-F-]{36}\}\z' -and $adapter.Value -isnot [array] -and [string]$adapter.Value -match '\A[0-9]{0,9}\z') { $record.adapters[$adapter.Name] = $adapter.Value }
        }
        # A tampa, guardada pelo agente quando o app pede a troca: "<plano>/ac" ou "<plano>/dc".
        foreach ($lid in @($saved.lid.PSObject.Properties)) {
            if ($lid.Name -match '\A[0-9a-fA-F-]{36}/(ac|dc)\z' -and [string]$lid.Value.before -match '\A[0-3]\z' -and [string]$lid.Value.set -match '\A[0-3]\z') {
                if (-not $record.lid) { $record.lid = @{} }
                $record.lid[$lid.Name] = @{ before = [int]$lid.Value.before; set = [int]$lid.Value.set }
            }
        }
    } catch { }
    return $record
}

function Get-AdapterRestore([string]$Anchor) {
    # As placas que continuam como o instalador deixou (24), com o valor de antes, no texto que o passo de administrador le.
    try {
        $adapters = (Read-PowerRecord $Anchor).adapters
        return @($adapters.Keys | Where-Object { (Get-AdapterValue $_).Value -eq 24 } | ForEach-Object { "'$_' = '$($adapters[$_])'" }) -join '; '
    } catch { return '' }
}

function Restore-PowerSettings([string]$Anchor, [bool]$AdaptersLeft) {
    # Devolve os tempos da tomada que continuam como o instalador deixou (0); um valor que a pessoa mudou depois, ou que nao
    # pode ser lido, fica. As placas voltam em Remove-SystemParts, que pede o administrador. Uma falha aqui vira uma frase (sem
    # acento: ela tambem aparece na janela final) e a remocao segue.
    $left = @()
    try {
        $record = Read-PowerRecord $Anchor
        if (-not $record['standby-timeout-ac'] -and -not $record['hibernate-timeout-ac'] -and $record.adapters.Count -eq 0) {
            if ((Get-PowerNow 'standby-timeout-ac').seconds -eq 0) { $left += 'O PC continua sem suspender na tomada: o ajuste de antes do UniOver nunca foi guardado. Para mudar, abra Sistema > Energia nos ajustes do Windows.' }
            if (-not $record.lid) { return $left -join ' ' }
        }
        foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
            $old = $record[$setting]
            if (-not $old) { continue }
            $now = Get-PowerNow $setting $old.scheme
            if ($now -and $now.seconds -ne 0) { continue }
            $name = if ($setting -eq 'standby-timeout-ac') { 'STANDBYIDLE' } else { 'HIBERNATEIDLE' }
            $global:LASTEXITCODE = 1
            if ($now) { try { & $PowerCfg /setacvalueindex $old.scheme SUB_SLEEP $name $old.seconds | Out-Null } catch { } }
            if ($LASTEXITCODE -ne 0) { $left = @('O tempo para o PC suspender na tomada ficou como o UniOver deixou. Para mudar, abra Sistema > Energia nos ajustes do Windows.') }
        }
        $lidLeft = $false
        foreach ($key in @($record.lid.Keys | Where-Object { $_ })) {
            $scheme, $side = $key -split '/'
            $global:LASTEXITCODE = 1
            try {
                $hex = [regex]::Matches([string](& $PowerCfg /qh $scheme SUB_BUTTONS LIDACTION | Out-String), '0x[0-9a-fA-F]{8}')
                if ($hex.Count -ge 2) {
                    $now = [Convert]::ToInt32($hex[$hex.Count - $(if ($side -eq 'ac') { 2 } else { 1 })].Value, 16)
                    if ($now -ne $record.lid[$key].set) { continue }
                    & $PowerCfg "/set$($side)valueindex" $scheme SUB_BUTTONS LIDACTION $record.lid[$key].before | Out-Null
                }
            } catch { $global:LASTEXITCODE = 1 }
            if ($LASTEXITCODE -ne 0) { $lidLeft = $true }
        }
        if ($lidLeft) { $left += 'O que o PC faz ao fechar a tampa ficou como o UniOver deixou. Para mudar, abra Painel de Controle > Opcoes de Energia.' }
        try { & $PowerCfg /setactive SCHEME_CURRENT | Out-Null } catch { }
        if ($AdaptersLeft) { $left += 'A economia de energia da placa de rede continua desligada. Para ligar, abra o Gerenciador de Dispositivos, na aba Gerenciamento de Energia da placa.' }
        if ($left.Count -eq 0) { Remove-Item -LiteralPath (Join-Path $Anchor 'power-previous.json') -Force -ErrorAction SilentlyContinue }
    } catch { $left += 'Os ajustes de energia ficaram como o UniOver deixou: ' + $_.Exception.Message }
    return $left -join ' '
}

function Remove-SystemParts([switch]$NoPrompt, [string]$Adapters) {
    # O que e do computador sai num unico pedido de administrador: os servicos da presenca e da tela de bloqueio, a regra do
    # canal direto desta conta e a da descoberta da TV. Os servicos e esta ultima ficam enquanto outra conta ainda tiver a sua
    # regra do canal direto. As placas de rede de $Adapters (Get-AdapterRestore) voltam ao valor de antes no mesmo pedido.
    # Recusado, o resto da remocao segue. Devolve as linhas do registro, os servicos que ficaram, como tira-los, se e outra
    # conta que os usa e se alguma placa ficou como estava. (O mesmo texto no instalador e no desinstalador.)
    $shared = 'UniOver-SSDP-In'
    $prefix = 'UniOver-Direct-UDP-In-'
    $own = $prefix + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $result = @{ Lines = @(); Services = @(); Command = ''; InUse = $false; AdaptersLeft = [bool]$Adapters }
    $bits = [ordered]@{ UniOverPresence = 1; UniOverDesktop = 2 }
    $installed = { @($bits.Keys | Where-Object { Get-Service -Name $_ -ErrorAction SilentlyContinue }) }
    $services = @(& $installed)
    $leaving = @()
    $gone = @()
    if ($NoPrompt -and $services.Count -eq 0) { return $result }
    try {
        $present = @(Get-NetFirewallRule -Name @($shared, ($prefix + '*')) -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.Name })
        $others = @($present | Where-Object { $_ -ne $shared -and $_ -ne $own })
        $leaving = @($present | Where-Object { $_ -eq $own -or ($_ -eq $shared -and $others.Count -eq 0) })
        $result.InUse = $services.Count -gt 0 -and $others.Count -gt 0
        # A presenca sai primeiro: ela pode depender da copia da tela de bloqueio.
        $steps = [ordered]@{}
        if (-not $result.InUse) {
            foreach ($service in $services) {
                $script = Get-ServiceScript $service
                if ($script) { $steps[$service] = $script }
            }
        }
        if (-not $NoPrompt -and ($leaving.Count -gt 0 -or $steps.Count -gt 0 -or $Adapters)) {
            # O bloco elevado comeca pelas pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1). A
            # saida 8 diz que ele chegou ao fim; soma-se o que falhou: 1 (presenca), 2 (tela de
            # bloqueio), 4 (Firewall) e 16 (placa de rede).
            $command = @'
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'
$code = 8
foreach ($step in @(__STEPS__)) {
    $bit, $script = $step -split '\|', 2
    $global:LASTEXITCODE = 1
    try { & $script -Action uninstall | Out-Null } catch { }
    if ($LASTEXITCODE -ne 0) { $code += [int]$bit }
}
$rules = @(__RULES__)
try { if ($rules) { Remove-NetFirewallRule -Name $rules -ErrorAction Stop } } catch { $code += 4 }
$old = @{ __ADAPTERS__ }
$missed = 0
foreach ($key in @(if ($old.Count) { Get-ChildItem -LiteralPath '__CLASS__' -ErrorAction SilentlyContinue })) {
    $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
    $value = $old[[string]$item.NetCfgInstanceId]
    if ($null -eq $value -or $item.PnPCapabilities -ne 24) { continue }
    try {
        if ($value) { Set-ItemProperty -LiteralPath $key.PSPath -Name PnPCapabilities -Value ([int]$value) -Type DWord -ErrorAction Stop }
        else { Remove-ItemProperty -LiteralPath $key.PSPath -Name PnPCapabilities -ErrorAction Stop }
    } catch { $missed = 16 }
}
$code += $missed
exit $code
'@
            $quoted = @($steps.Keys | ForEach-Object { "'" + $bits[$_] + '|' + $steps[$_].Replace("'", "''") + "'" })
            $command = $command.Replace('__STEPS__', ($quoted -join ','))
            $command = $command.Replace('__RULES__', (@($leaving | ForEach-Object { "'$_'" }) -join ','))
            $command = $command.Replace('__ADAPTERS__', $Adapters).Replace('__CLASS__', $NetworkClass)
            $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($command))
            $systemShell = [Environment]::SystemDirectory + '\WindowsPowerShell\v1.0\powershell.exe'
            $process = Start-Process -FilePath $systemShell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded)
            $code = if ($null -eq $process.ExitCode) { -1 } else { [int]$process.ExitCode }
            # Fora da soma (processo encerrado no meio), nada esta provado: conta como falha de tudo.
            $failed = if (($code -band (-bnot 23)) -eq 8) { $code - 8 } else { 23 }
            $result.AdaptersLeft = [bool]($Adapters -and ($failed -band 16))
            foreach ($service in $steps.Keys) {
                if (-not ($failed -band $bits[$service])) { $gone += $service }
                else { $result.Lines += "A remocao de $service falhou; o motivo fica no registro dela, em ProgramData\UniOver." }
            }
            if ($gone.Count -gt 0) { $result.Lines += 'Servicos do UniOver removidos: ' + ($gone -join ', ') + '.' }
            if ($leaving.Count -gt 0) {
                $result.Lines += $(if ($failed -band 4) { "Regras do Firewall mantidas (codigo $code)." } else { 'Regras do UniOver removidas do Firewall do Windows.' })
            }
        }
    }
    catch { $result.Lines += 'Regras do Firewall e servicos do UniOver mantidos: ' + $_.Exception.Message }
    # Um servico que o passo removeu pode ainda aparecer ate o Windows soltar o registro dele.
    $result.Services = @(& $installed | Where-Object { $gone -notcontains $_ })
    $result.Command = @($result.Services | ForEach-Object {
        $script = Get-ServiceScript $_
        if ($script) { 'powershell -ExecutionPolicy Bypass -File "' + $script + '" -Action uninstall' } else { "sc.exe delete $_" }
    }) -join '; '
    if ($result.Services.Count -gt 0) { $result.Lines += 'Servicos do UniOver mantidos: ' + ($result.Services -join ', ') + '.' }
    return $result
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

function Test-OwnShortcut($Link, [string[]]$Roots) {
    # Ours: it opens the tray from inside one of these folders of the installation. Its name and description prove nothing.
    $file = Get-TrayShortcutFile $Link
    foreach ($root in $Roots) { if (Test-InsideRoot $file $root) { return $true } }
    return $false
}

function Remove-OwnedShortcuts([string[]]$Labels, [string[]]$Bases) {
    # So um atalho NOSSO (Test-OwnShortcut) e removido.
    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $startup = Join-Path $programs 'Startup'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($label in $Labels | Select-Object -Unique) {
        if (-not $label -or $label -match '[\\/:*?"<>|\[\]]') { continue }
        foreach ($folder in @($programs, $startup)) {
            $path = Join-Path $folder ($label + '.lnk')
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
            $link = $shell.CreateShortcut($path)
            if (Test-OwnShortcut $link $Bases) {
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

function Invoke-Uninstall {
    # Sim/Nao (0x4), icone de pergunta (0x20), botao padrao Nao (0x100), em primeiro plano e por cima (0x50000).
    $answer = Show-Box 'Deseja remover o UniOver deste computador?\n\nO programa, o atalho e o in\u00edcio autom\u00e1tico ser\u00e3o removidos. O Windows pode pedir permiss\u00e3o para tirar os servi\u00e7os e as regras do Firewall.' 0x50124 'PERGUNTA'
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
        # So a remocao completa esvazia pastas.
        if ($ForceRemoveFolder) {
            $anchorId = Get-FolderId $anchor
            $baseId = if ($keepFolder) { '' } else { Get-FolderId $base }
        }
    } catch {
        Say "Desinstalacao recusada, nada foi apagado: $($_.Exception.Message)"
        try { [void](Show-Box ('Nada foi apagado. A pasta de instala\u00e7\u00e3o n\u00e3o foi aceita como segura.\n\nDetalhes em: {caminho}') 0x50010 'AVISO' $LogPath) } catch { }
        return 2
    }
    Say "Pasta de instalacao: $base"
    # De uma pasta recusada nada roda e nada e lido: ela so serve para achar os processos e os atalhos que saem.
    $trusted = if ($keepFolder) { $anchor } else { $base }
    $names = Get-StartupNames $trusted
    # Os nomes de hoje e os antigos; `uniover` tambem acha `UniOver`: para o Windows as letras nao mudam o nome.
    # A copia `-spare` e a que a troca das letras do nome pode deixar (installation.py).
    $taskNames = @($names.scheduled_task_name, 'uniover', 'UniOver agente', 'UniOver Agent')
    $taskNames += @($taskNames | ForEach-Object { $_ + '-spare' })
    foreach ($task in @(Get-OwnTask $taskNames $anchor)) {
        Stop-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -ErrorAction SilentlyContinue
    }
    Stop-InstalledProcesses $base
    # O lancador e o uniover.exe ficam na pasta fixa mesmo quando os dados estao em outra.
    if ($anchor -ine $base) { Stop-InstalledProcesses $anchor }
    if ($NoDialogs) { Say 'Regras do UniOver no Firewall, se houver, mantidas: remover pede o UAC.' }
    $system = Remove-SystemParts -NoPrompt:$NoDialogs -Adapters (Get-AdapterRestore $anchor)
    foreach ($line in $system.Lines) { Say $line }
    $power = Restore-PowerSettings $anchor $system.AdaptersLeft
    if ($power) { Say $power }
    foreach ($task in @(Get-OwnTask $taskNames $anchor)) {
        Unregister-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -Confirm:$false -ErrorAction SilentlyContinue
    }
    $labels = @($names.startup_app_name, 'uniover', 'UniOver Agente', 'UniOver agente', 'UniOver Agent')
    try { $labels += [System.IO.File]::ReadAllText((Join-Path $trusted 'runtime\startup-label.txt'), [System.Text.Encoding]::UTF8).Trim() } catch { }
    Remove-OwnedShortcuts $labels @($base, $anchor)
    # O nome do servico so e lido de uma pasta aceita; nas outras vale o padrao.
    $service = if ($keepFolder) { $CredentialService } else { Get-CredentialService $base $CredentialService }
    Remove-AgentCredentials $service
    Remove-UninstallEntry $UninstallKeyName
    if ($ForceRemoveFolder) {
        if ($keepFolder) {
            Remove-OwnedItems $anchor $AnchorItems $anchorId
        } elseif ($anchor -ieq $base) {
            Remove-OwnedItems $base ($DataItems + $AnchorItems) $baseId
        } else {
            Remove-OwnedItems $base $DataItems $baseId
            Remove-OwnedItems $anchor $AnchorItems $anchorId
        }
    } else {
        # So o lancador e o uniover.exe saem; configuracao, pareamento e logs ficam (sem -ForceRemoveFolder nada e perguntado).
        foreach ($name in @('launcher.ps1', 'launcher.vbs', 'run-agent.fallback.ps1', 'uniover.exe', 'uniover.exe.old', 'uniover.exe.new')) {
            $path = Join-Path $anchor $name
            if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-OwnedTree $path $anchor }
        }
        if (-not $keepFolder) { Say "Configuracao e pareamento mantidos em $base. Rode com -ForceRemoveFolder para apagar tambem." }
    }
    $notice = ''
    if ($system.Services) {
        $notice = Expand-Text ('\n\nO servi\u00e7o ' + ($system.Services -join ' e ') + ' ficou no Windows')
        if ($system.InUse) { $notice += ': outra conta deste computador ainda usa o UniOver.' }
        else { $notice += '; para tirar, abra o PowerShell como administrador e rode: ' + $system.Command }
    }
    $serviceLeft = [bool]$notice
    if ($power) { $notice += "`n`n" + $power }
    if ($keepFolder -and $base -ine $anchor) {
        Say "O UniOver foi desinstalado. Pasta mantida no disco: $base"
        [void](Show-Box 'O UniOver foi desinstalado. A pasta {caminho} ficou no disco: apague-a se n\u00e3o precisar mais dela.' 0x50040 'AVISO' $base $notice)
        return 0
    }
    # Com um servico no lugar, o aviso nao diz que tudo saiu do computador.
    $gone = if ($serviceLeft) { 'O UniOver foi removido desta conta do Windows.' } else { 'O UniOver foi removido deste computador.' }
    Say $gone
    [void](Show-Box ($gone + '\n\nPara tirar este PC da lista do app, remova-o em Ajustes > Dispositivos.') 0x50040 'AVISO' '' $notice)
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
