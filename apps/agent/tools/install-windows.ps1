[CmdletBinding()]
param(
    [ValidateSet('android', 'samsung', 'roku')]
    [string]$TvKind = 'android',
    [string]$TvHost,
    [string]$ApiUrl = 'https://uniover.onrender.com',
    # Branch de bootstrap de onde se baixa a primeira copia. O agente instalado segue a branch
    # indicada por tools/update-channel.json quando update_channel e main ou develop (valores legados de producao).
    [string]$Ref = 'develop',
    # Pasta onde o UniOver fica guardado (sem isto, uma janela pergunta na primeira instalacao; numa reinstalacao a
    # pasta que ja existe e mantida).
    [string]$InstallDir,
    # Servico do desktop seguro (controle e tela na tela de bloqueio, UAC e Ctrl+Alt+Del; ADR 0036): vai no unico pedido de
    # administrador, depois do pareamento. Recusado, a instalacao segue sem ele. So vale no modo automatico (sem -TvHost).
    [ValidateSet('on', 'off')][string]$SecureDesktop = 'on',
    # Servico de presenca (o app ve o PC ligado antes do logon; ADR 0025): vai no mesmo pedido, com as mesmas regras.
    [ValidateSet('on', 'off')][string]$Presence = 'on',
    # Quanto esperar pelo passo de administrador quando ele instala esse servico: baixa o Python dele e pode terminar com a
    # janela da trava aberta. Passado o prazo, a instalacao segue e o passo continua sozinho.
    [ValidateRange(60, 7200)][int]$AdministratorWaitSeconds = 1800,
    # Usados pelo instalador baixado: o pacote que ele traz (zip do commit indicado, sem download) e a janela dele no
    # lugar da pagina no navegador.
    [string]$Package,
    # O SHA-256 desse pacote, que o programa calcula do que traz embutido.
    [string]$PackageSha256,
    [string]$Commit,
    [switch]$NoBrowser,
    # Passos que dependem da internet: quantas vezes tentar e quantos segundos esperar antes da segunda vez (cada espera
    # seguinte e o triplo da anterior: 5, 15, 45).
    [ValidateRange(1, 10)][int]$NetworkAttempts = 4,
    [ValidateRange(0, 300)][int]$NetworkWaitSeconds = 5,
    [switch]$Uninstall
)

# Dois modos:
#  - Automatico (sem -TvHost): acha a TV na rede, pareia o agente (QR), pareia a TV e deixa o agente
#    iniciando sozinho com o Windows, sem perguntar nada. E o que o conectar-uniover.cmd roda.
#    Roda SEM console: todo o andamento aparece numa pagina local no navegador (a mesma do QR).
#  - Manual (com -TvHost): o comportamento de sempre, com a pergunta antes de criar a tarefa.
#
# Regra: nenhuma janela de console pode aparecer para a pessoa. Aqui os programas de console sao chamados direto
# (herdam o console oculto deste processo) e o que precisa de um processo novo usa CreateNoWindow. A unica janela
# aceitavel e o pedido de permissao do Windows (UAC), feito uma vez.

$ErrorActionPreference = 'Stop'
# O uv.lock manda em todo comando do uv do instalador (`uv run` incluido): um uv anterior a 0.9.8 nao entende o
# `exclude-dependencies` do pyproject e, sem isto, refaria a resolucao trazendo o pacote `av` (uns 70 MB, bibliotecas GPL).
$env:UV_FROZEN = '1'
# O grupo `dev` do pyproject (pytest, mypy, ruff...) e so do repositorio: no PC nunca entra. Cada `uv sync` e `uv run`
# do instalador leva `--no-dev` (aceito desde o uv 0.4). A variavel e so reforco: uv antigos a ignoram.
$env:UV_NO_DEV = '1'
# Bytecode compilado no preparo (`uv sync`): sem ele, a primeira partida depois de uma atualizacao ou de uma paginacao
# compila uns 800 modulos (medido: 4,4 s contra 1,1 s; ate 12 s no PC do dono). Custa +1,2 s no sync novo e +0,4 s no que
# nao muda nada; o codigo do proprio agente e compilado pelo auto-diagnostico da candidata, que importa tudo.
$env:UV_COMPILE_BYTECODE = '1'
# Internet lenta: o uv espera mais por cada arquivo e insiste mais antes de desistir (quem ja definiu o seu, fica com ele).
if (-not $env:UV_HTTP_TIMEOUT) { $env:UV_HTTP_TIMEOUT = '120' }
if (-not $env:UV_HTTP_RETRIES) { $env:UV_HTTP_RETRIES = '5' }
# A barra de progresso do Windows PowerShell 5.1 deixa o download dezenas de vezes mais lento.
$ProgressPreference = 'SilentlyContinue'
try {
    # O 5.1 pode vir so com TLS antigo, que o GitHub recusa.
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
}
catch { }
try {
    # Para o terminal mostrar acentos e o QR (blocos) do agente sem estragar.
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
}
catch { }
$env:PYTHONUTF8 = '1'

$taskName = 'uniover'
$startupAppName = 'uniover'

function Read-WindowsStartupNames {
    # O supervisor le este arquivo a cada atualizacao: mudar os rotulos nao exige reinstalacao nem UAC.
    $names = @{ scheduled_task_name = 'uniover'; startup_app_name = 'uniover' }
    try {
        $path = Join-Path $source 'tools\windows-startup.json'
        $chosen = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        foreach ($key in @('scheduled_task_name', 'startup_app_name')) {
            $value = [string]$chosen.$key
            if ($value -and $value.Length -le 80 -and $value -notmatch '[\\/:*?"<>|\[\]''\x00-\x1F]' -and $value.Trim() -eq $value) {
                $names[$key] = $value
            }
        }
    } catch { }
    return $names
}
# A pasta fixa guarda so o que o Windows precisa achar sempre no mesmo lugar: o lancador (a tarefa o abre), o launcher.vbs
# e o ponteiro (location.txt) da pasta que a pessoa escolheu. Tudo o mais (app, runtime, config, logs, web) fica na pasta
# de instalacao, que por padrao e a propria pasta fixa: quem ja tinha o UniOver instalado nao muda nada.
$anchor = Join-Path $env:LOCALAPPDATA 'UniOver'
$pointerFile = Join-Path $anchor 'location.txt'
$launcher = Join-Path $anchor 'launcher.ps1'
$launcherVbs = Join-Path $anchor 'launcher.vbs'
# O programa que a tarefa abre: o instalador baixado se copia para ca; sem ele, vale o do pacote (Install-AgentProgram).
$program = Join-Path $anchor 'uniover.exe'
$installerUrl = "https://raw.githubusercontent.com/n33miaz/uniover/$Ref/apps/agent/tools/install-windows.ps1"
$automatic = -not $PSBoundParameters.ContainsKey('TvHost')
$tvKindGiven = $PSBoundParameters.ContainsKey('TvKind')

function Set-Layout([string]$Root) {
    # Tudo o que depende da pasta de instalacao, num lugar so (e refeito quando a pessoa escolhe outra pasta).
    $script:base = $Root
    $script:source = Join-Path $Root 'app'
    $script:config = Join-Path $Root 'config\agent.toml'
    $script:fallback = Join-Path $Root 'run-agent.fallback.ps1'
    $script:pageFile = Join-Path $Root 'web\conectar.html'
}

function Set-StartupNames {
    $names = Read-WindowsStartupNames
    $script:taskName = [string]$names.scheduled_task_name
    $script:startupAppName = [string]$names.startup_app_name
}

function Set-InstalledNames {
    # Os nomes que a instalacao atual usa, lidos da pasta dela: so depois de a pasta ser aceita (Initialize-InstallFolder).
    Set-StartupNames
    try {
        $registeredName = ([System.IO.File]::ReadAllText((Join-Path $base 'runtime\launcher-task'), [System.Text.Encoding]::UTF8).Trim() -split '\|', 2)[1]
        if ($registeredName -and $registeredName.Length -le 80 -and $registeredName -notmatch '[\\/:*?"<>|\[\]''\x00-\x1F]') {
            $script:previousTaskName = $registeredName
        }
    } catch { }
}

function Get-ExistingBase {
    # A pasta de uma instalacao que ja existe: a do ponteiro (lido como UTF-8, o caminho pode ter acento) ou a fixa.
    # Sem nenhuma das duas e uma primeira instalacao: devolve $null.
    try {
        $text = ([System.IO.File]::ReadAllText($pointerFile, [System.Text.Encoding]::UTF8) -split "`n")[0].Trim()
        if ($text -and [System.IO.Path]::IsPathRooted($text) -and (Test-Path -LiteralPath $text -PathType Container)) { return $text }
    }
    catch { }
    if ((Test-Path -LiteralPath (Join-Path $anchor 'app')) -or (Test-Path -LiteralPath (Join-Path $anchor 'agent-src'))) { return $anchor }
    return $null
}

Set-Layout $anchor
$existingBase = Get-ExistingBase
if ($existingBase) { Set-Layout $existingBase }
$previousTaskName = 'UniOver agente'

# Simbolo do app (o mesmo da tela de entrar e do favicon, sem mudar nada nele), embutido na pagina: o MESMO texto de
# LOGO_SVG em src/uniover_agent/adapters/pairing_page.py (um teste confere).
$logoSvg = '<svg class="logo" viewBox="0 0 512 512" aria-hidden="true" focusable="false"><rect width="512" height="512" rx="112" fill="#3B6B4B"/><g fill="none" stroke="#FFFFFF" stroke-width="48" stroke-linecap="round"><circle cx="256" cy="256" r="70" fill="#FFFFFF" stroke="none"/><path d="M362.1 149.9A150 150 0 0 1 362.1 362.1"/><path d="M149.9 149.9A150 150 0 0 0 149.9 362.1"/></g></svg>'

# Estilo da pagina de conexao: o MESMO texto de PAGE_STYLE em src/uniover_agent/adapters/pairing_page.py (um teste
# confere), para a janela nao mudar de cara quando o agente passa a escreve-la (QR do celular). Cores do app, claro e escuro.
$pageStyle = @(
    ':root{color-scheme:light dark;--bg:#f2f5f1;--surface:#ffffff;--ink:#17201a;--ink2:#46544a;',
    '--line:#d0dad0;--accent:#3b6b4b;--accent-soft:#dcebdf;--on-accent:#ffffff;--ok:#0e7a5c;',
    '--bad:#b3261e;--bad-soft:#f8e3e1}',
    '@media (prefers-color-scheme: dark){:root{--bg:#101512;--surface:#181f1a;--ink:#e9efea;',
    '--ink2:#b0bdb3;--line:#2f3b33;--accent:#98c4a3;--accent-soft:#243a2b;--on-accent:#0a160d;',
    '--ok:#3fc7a3;--bad:#f0736b;--bad-soft:#3a1f1d}}',
    '*{box-sizing:border-box}',
    'body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;',
    'padding:24px 16px;background:var(--bg);color:var(--ink);',
    'font:17px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
    '.card{width:100%;max-width:560px;padding:28px 24px;text-align:center;',
    'border:1px solid var(--line);border-radius:20px;background:var(--surface);',
    'box-shadow:0 6px 16px -4px rgb(23 32 26 / .12)}',
    '.brand{display:flex;align-items:center;justify-content:center;gap:10px;margin:0 0 20px;',
    'font-weight:700;color:var(--accent)}',
    '.logo{flex:none;width:28px;height:28px;border-radius:22%}',
    'h1{margin:0 0 8px;font-size:1.6rem;line-height:1.25}',
    '.lead{margin:0 0 20px;color:var(--ink2);font-size:1.05rem}',
    '.lead.ok{color:var(--ok);font-weight:600}',
    '.lead.bad{padding:12px 14px;border-radius:12px;background:var(--bad-soft);color:var(--ink)}',
    '.qr{margin:0 0 20px;text-align:center}',
    '.qr img{display:block;width:min(100%,300px);height:auto;margin:0 auto 12px;padding:12px;',
    'border:1px solid var(--line);border-radius:16px;background:#ffffff}',
    '.code{margin:0 0 4px;font-size:clamp(1.8rem,7vw,2.6rem);font-weight:700;',
    'letter-spacing:.08em;font-variant-numeric:tabular-nums}',
    '.hint{margin:0 0 16px;color:var(--ink2);font-size:.95rem}',
    '.approve{display:inline-block;max-width:100%;min-height:44px;margin:0 0 4px;',
    'padding:12px 24px;border:2px solid var(--accent);border-radius:999px;color:var(--accent);',
    'font-weight:700;text-decoration:none}',
    '.approve:hover{background:var(--accent-soft)}',
    'a:focus-visible{outline:3px solid var(--accent);outline-offset:3px}',
    '.steps{width:fit-content;min-width:min(100%,320px);max-width:100%;margin:0 auto 16px;',
    'padding:0;list-style:none;text-align:left;border-top:1px solid var(--line)}',
    '.steps li{display:flex;align-items:center;gap:12px;padding:12px 0;',
    'border-bottom:1px solid var(--line);color:var(--ink2)}',
    '.mark{flex:none;display:grid;place-items:center;width:24px;height:24px;',
    'border:2px solid var(--line);border-radius:50%}',
    '.steps .done{color:var(--ink)}',
    '.steps .done .mark{border-color:var(--ok);background:var(--ok)}',
    '.steps .done .mark::after{content:"";width:6px;height:11px;border:solid var(--surface);',
    'border-width:0 2px 2px 0;transform:translateY(-1px) rotate(45deg)}',
    '.steps .now{color:var(--ink);font-weight:600}',
    '.steps .now .mark{border-color:var(--accent);border-top-color:transparent;',
    'animation:spin 1s linear infinite}',
    '.steps .fail{color:var(--ink)}',
    '.steps .fail .mark{border-color:var(--bad);background:var(--bad)}',
    '@keyframes spin{to{transform:rotate(360deg)}}',
    '@media (prefers-reduced-motion: reduce){.steps .now .mark{animation:none;',
    'border-top-color:var(--accent);background:var(--accent-soft)}}',
    '.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);',
    'white-space:nowrap}',
    '.foot{margin:0;color:var(--ink2);font-size:.9rem}',
    '@media (max-height: 820px){body{padding:16px}.card{padding:20px 24px}',
    '.brand,.lead,.qr{margin-bottom:12px}.qr img{width:min(100%,200px);padding:8px;',
    'margin-bottom:8px}.code{font-size:1.8rem}.hint{margin-bottom:10px}',
    '.steps li{padding:6px 0}}'
) -join ''

# As etapas que a pessoa ve, na ordem (as mesmas chaves e nomes de STEPS no agente).
$pageSteps = @(
    @('prepare', 'Preparar este computador'),
    @('phone', 'Ligar ao seu celular'),
    @('tv', 'Encontrar a TV'),
    @('ready', 'Deixar tudo pronto')
)
$stepStateText = @{ done = 'conclu&iacute;da'; now = 'agora'; todo = 'a seguir'; fail = 'n&atilde;o deu certo' }

function Get-StepsHtml([string]$Current, [bool]$Failed) {
    # Etapa vazia: todas concluidas (o fim). Antes da atual: concluidas; a atual: agora (ou falhou); depois: a seguir.
    $position = $pageSteps.Count
    for ($i = 0; $i -lt $pageSteps.Count; $i++) {
        if ($pageSteps[$i][0] -eq $Current) { $position = $i }
    }
    $items = ''
    for ($i = 0; $i -lt $pageSteps.Count; $i++) {
        $state = if ($i -lt $position) { 'done' } elseif ($i -eq $position) { if ($Failed) { 'fail' } else { 'now' } } else { 'todo' }
        $items += '<li class="' + $state + '"><span class="mark" aria-hidden="true"></span><span>' + $pageSteps[$i][1] +
            '</span><span class="sr"> (' + $stepStateText[$state] + ')</span></li>'
    }
    return '<ol class="steps" aria-label="Etapas">' + $items + '</ol>'
}

function Write-Page([string]$Title, [string]$Message, [string]$Step = '', [string]$Tone = 'info', [bool]$Reload = $true, [bool]$Failed = $false) {
    # Pagina de conexao (modo automatico). $Title e $Message ja vem com as entidades HTML (o arquivo e so ASCII). Troca por
    # renomeacao: a pagina se recarrega sozinha e nunca pode ler meio arquivo. Sem script: a pagina e um arquivo local.
    $refresh = ''
    $foot = 'Pode fechar esta janela.'
    if ($Reload) {
        $refresh = '<meta http-equiv="refresh" content="3">'
        $foot = 'Pode deixar esta janela aberta: ela se atualiza sozinha.'
    }
    $leadClass = if ($Tone -eq 'info') { 'lead' } else { 'lead ' + $Tone }
    $page = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' + $refresh +
        '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + $Title + ' &middot; UniOver</title>' +
        '<style>' + $pageStyle + '</style></head><body><main class="card" aria-labelledby="title">' +
        '<p class="brand">' + $logoSvg + 'UniOver</p>' +
        '<h1 id="title">' + $Title + '</h1><p class="' + $leadClass + '" role="status">' + $Message + '</p>' +
        (Get-StepsHtml $Step $Failed) + '<p class="foot">' + $foot + '</p></main></body></html>'
    try {
        New-Item -ItemType Directory -Path (Split-Path $pageFile -Parent) -Force | Out-Null
        $temporary = $pageFile + '.new'
        [System.IO.File]::WriteAllText($temporary, $page, [System.Text.UTF8Encoding]::new($false))
        try {
            Move-Item -LiteralPath $temporary -Destination $pageFile -Force
        }
        catch {
            [System.IO.File]::WriteAllText($pageFile, $page, [System.Text.UTF8Encoding]::new($false))
            Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
        }
    }
    catch { }
}

function Open-Page {
    if ($NoBrowser) { return }
    try {
        Start-Process -FilePath $pageFile
    }
    catch { }
}

function Get-OwnedItemPattern {
    return '^(app(\.(previous|staging|new))?|runtime|agent-src|venv|launcher\.(ps1|vbs)|run-agent(\.fallback)?\.ps1|uniover\.exe(\.(old|new))?)$'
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

function Remove-InstallFolder([string]$Path, [string]$Root = $base, [switch]$Required) {
    # Removes a folder whole, only below $Root and never through a link (Remove-OwnedTree). What does not leave stays and the
    # caller goes on, unless it is $Required.
    if (-not (Test-Path -LiteralPath $Path)) { return }
    try { Remove-OwnedTree (Assert-InsideRoot $Path $Root) $Root }
    catch {
        if ($Required) { throw }
        Write-InstallLog ('Nao apaguei uma pasta: ' + $_.Exception.Message)
        return
    }
    if ($Required -and (Test-Path -LiteralPath $Path)) { throw "a pasta nao saiu inteira: $Path" }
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

function Get-InstalledTasks {
    # Os nomes de hoje e os antigos, e a copia que a troca das letras do nome pode deixar (installation.py).
    $names = @($taskName, $previousTaskName, 'UniOver agente', 'UniOver Agent', 'UniOver')
    return Get-OwnTask ($names + @($names | ForEach-Object { $_ + '-spare' })) $anchor
}

function Stop-Agent {
    # Parar a tarefa e os processos que ela deixou: pasta em uso nao pode ser trocada.
    foreach ($task in @(Get-InstalledTasks)) {
        Stop-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -ErrorAction SilentlyContinue
    }
    $mine = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        if ($_.ProcessId -eq $PID) { return $false }
        # O programa instalado e o lancador dele ficam na pasta fixa. A janela do instalador (sem --run) continua.
        $ran = if ($_.ExecutablePath) { [string]$_.ExecutablePath } else { [regex]::Match([string]$_.CommandLine, '^\s*"?([^"]*?\.exe)').Groups[1].Value }
        if ($ran -match '\\uniover\.exe(\.(old|new))?$' -and (Test-OwnedPath $ran $anchor)) {
            return ($Package -or $Uninstall) -and ([string]$_.CommandLine -match '\s--run(\s|$)')
        }
        (Test-OwnProcess $_ $base) -or (($Package -or $Uninstall) -and (Test-OwnProcess $_ $anchor)) -or
            ($existingBase -and (Test-OwnProcess $_ $existingBase))
    }
    foreach ($process in $mine) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 1
}

function Backup-Environment {
    # O ambiente Python (runtime\venv) fica de lado ANTES da troca e do preparo do ambiente definitivo: o uv sync altera o
    # ambiente no lugar, e uma falha depois dele nao pode deixar o codigo antigo sem o ambiente que ele conhece. So renomeia
    # (nao copia). Se nao der para guardar, a instalacao para aqui, antes de mexer em qualquer coisa.
    $venv = Join-Path $base 'runtime\venv'
    $backup = Join-Path $base 'runtime\venv.previous'
    if (-not (Test-Path -LiteralPath $venv)) { return }
    try {
        Remove-InstallFolder $backup
        if (Test-Path -LiteralPath $backup) { throw 'a copia antiga do ambiente nao saiu do lugar' }
        Move-Folder $venv $backup
        $script:environmentBackup = $backup
    }
    catch {
        Write-InstallLog ('Nao consegui guardar o ambiente anterior: ' + $_.Exception.Message)
        throw 'O UniOver esta aberto por outro programa agora. Feche-o e tente de novo; a instalacao atual ficou como estava.'
    }
}

function Remove-EnvironmentBackup {
    # A instalacao deu certo: o ambiente guardado nao serve mais e libera o espaco.
    if ($script:environmentBackup) {
        Remove-InstallFolder $script:environmentBackup
        $script:environmentBackup = $null
    }
}

function Restore-PreviousVersion {
    # Falha DEPOIS da troca (preparar o ambiente definitivo, examinar a versao instalada): a versao que funcionava esta em
    # app.previous e volta ao lugar antes de o agente ser religado; sem isto o instalador religaria a candidata quebrada.
    # O ambiente Python guardado (Backup-Environment) volta junto: codigo antigo com ambiente novo pode nem iniciar.
    try {
        if ($script:environmentBackup -and (Test-Path -LiteralPath $script:environmentBackup)) {
            $venv = Join-Path $base 'runtime\venv'
            Remove-InstallFolder $venv
            Move-Folder $script:environmentBackup $venv
            Write-InstallLog 'O ambiente Python anterior voltou ao lugar.'
            $script:environmentBackup = $null
        }
    }
    catch {
        Write-InstallLog ('Nao consegui devolver o ambiente anterior: ' + $_.Exception.Message)
    }
    try {
        if ($script:swappedOut -and (Test-Path -LiteralPath $script:swappedOut) -and (Test-Path -LiteralPath $source)) {
            Remove-InstallFolder $source -Required
            Move-Folder $script:swappedOut $source
            Write-InstallLog 'A versao nova falhou depois da troca; a anterior voltou ao lugar.'
            $script:swappedOut = $null
        }
    }
    catch {
        Write-InstallLog ('Nao consegui devolver a versao anterior: ' + $_.Exception.Message)
    }
}

function Restore-RunningAgent {
    # Instalacao que falhou: o Stop-Agent parou a tarefa antes de tudo, entao o agente que ja estava instalado (e que a
    # falha nao tocou) volta a rodar. Sem instalacao anterior ou sem tarefa registrada, nao ha o que religar.
    # If Register-AgentTask already replaced the tasks, the ones it saved come back first (and a name that had no task
    # loses the new one): starting the new action again would fail like it just did, now and at every logon.
    # With the folder refused nothing was stopped, and the task would open that folder.
    if ($script:folderRefused) { return }
    if ($script:savedTasks) {
        foreach ($name in @($script:savedTasks.Keys)) {
            $task = $script:savedTasks[$name]
            try {
                if ($task) {
                    $label = @{}
                    if ($task.Description) { $label['Description'] = $task.Description }
                    Register-ScheduledTask @label -TaskName $name -TaskPath '\' -Action $task.Actions -Trigger $task.Triggers -Principal $task.Principal -Settings $task.Settings -Force -ErrorAction Stop | Out-Null
                }
                elseif (Get-OwnTask $name $anchor) {
                    Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false -ErrorAction Stop
                }
            }
            catch {
                try { Write-InstallLog ('Nao consegui devolver a tarefa ' + $name + ': ' + $_.Exception.Message) } catch { }
            }
        }
        $script:savedTasks = $null
    }
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $source 'tools\run-agent.ps1'))) {
            return
        }
        foreach ($name in @($taskName, $previousTaskName) | Select-Object -Unique) {
            if (Get-OwnTask $name $anchor) {
                Start-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
                return
            }
        }
    }
    catch { }
}

function Show-Step([string]$Step, [string]$Message) {
    Write-Page 'Conectando este PC' $Message $Step
}

function Get-TvState([bool]$Found, [int]$ExitCode, [string]$Kind) {
    # Achar a TV e ela aceitar o UniOver sao coisas diferentes: so a Samsung mostra um pedido na tela, e sem o Permitir o
    # que falta e a permissao, nao a TV.
    if (-not $Found) { return 'missing' }
    if ($ExitCode -eq 0) { return 'paired' }
    if ($ExitCode -eq 8) { return 'phone' }
    if ($Kind -eq 'samsung') { return 'permission' }
    return 'failed'
}

function Show-TvOutcome([string]$State) {
    switch ($State) {
        'paired' {
            Write-Page 'Tudo pronto' 'Este PC e a TV j&aacute; est&atilde;o no UniOver. Use o controle pelo celular.' '' 'ok' $false
        }
        'phone' {
            Write-Page 'Falta s&oacute; a TV' 'No celular, abra a TV no UniOver: a TV vai mostrar um c&oacute;digo de 6 letras e n&uacute;meros, e o app pede para voc&ecirc; digit&aacute;-lo. Isso a pr&oacute;pria TV exige, uma vez s&oacute;.' 'tv' 'info' $false
        }
        'permission' {
            Write-Page 'Falta a permiss&atilde;o na TV' 'A TV foi encontrada, mas ainda n&atilde;o aceitou o UniOver. Com ela ligada, abra a TV no UniOver pelo celular, toque em Pedir Agora e escolha Permitir na tela da TV.' 'tv' 'info' $false $true
        }
        'failed' {
            Write-Page 'A TV ainda n&atilde;o respondeu' 'A TV foi encontrada, mas n&atilde;o respondeu ao UniOver. Deixe a TV ligada e abra o conector de novo: ele s&oacute; completa o que faltar.' 'tv' 'info' $false $true
        }
        default {
            Write-Page 'PC pronto, TV n&atilde;o encontrada' 'Este PC j&aacute; est&aacute; no UniOver. Ligue a TV na mesma rede deste PC e abra o conector de novo: ele s&oacute; completa o que faltar.' 'tv' 'info' $false $true
        }
    }
}

function Update-ProcessPath {
    # Um programa recem-instalado (winget, instalador do uv) grava o PATH novo no registro, mas este processo continua com o
    # PATH de quando nasceu. Relemos o do usuario e o da maquina e somamos ao atual, sem repetir pastas.
    $parts = @()
    foreach ($scope in @('Machine', 'User')) {
        try { $parts += ([Environment]::GetEnvironmentVariable('Path', $scope) -split ';') } catch { }
    }
    $parts += ($env:Path -split ';')
    $seen = @{}
    $merged = @()
    foreach ($part in $parts) {
        $clean = [Environment]::ExpandEnvironmentVariables($part.Trim())
        if ($clean -and -not $seen.ContainsKey($clean.ToLowerInvariant())) {
            $seen[$clean.ToLowerInvariant()] = $true
            $merged += $clean
        }
    }
    $env:Path = $merged -join ';'
}

function Invoke-Native([scriptblock]$Run) {
    # O UNICO lugar que captura a saida de um programa. No PowerShell 5.1, com `Stop`, a primeira linha que um programa
    # escreve na saida de erro vira uma falha e o derruba no meio, e o uv escreve ali o andamento normal (baixar o Python, por
    # exemplo). Aqui essas linhas sao so texto: quem diz se deu certo e o codigo de saida. Um programa que nem abriu
    # (bloqueado, corrompido) nao deixa codigo: vale -1, nunca o codigo do programa anterior.
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = $null
    $nativeLines = New-Object System.Collections.Generic.List[string]
    try {
        & $Run 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { $nativeLines.Add($_.Exception.Message) } else { $nativeLines.Add([string]$_) }
        }
    }
    catch { $nativeLines.Add($_.Exception.Message) }
    $nativeCode = if ($null -eq $global:LASTEXITCODE) { -1 } else { [int]$global:LASTEXITCODE }
    return [pscustomobject]@{ Code = $nativeCode; Output = ($nativeLines -join [Environment]::NewLine) }
}

function Invoke-NativeLive([scriptblock]$Run) {
    # Programa cuja saida NAO e capturada: ele conversa com a pessoa (QR no terminal) ou deixa outro programa aberto (o adb),
    # que prenderia a captura para sempre. Sem captura o 5.1 nao mexe na saida de erro, a nao ser que quem chamou este script
    # a redirecione; o `Continue` cobre esse caso. O resultado fica em $LASTEXITCODE (-1 se o programa nem abriu).
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = $null
    try { & $Run }
    catch { Write-InstallLog ('programa nao abriu: ' + $_.Exception.Message) }
    if ($null -eq $global:LASTEXITCODE) { $global:LASTEXITCODE = -1 }
}

function Get-FailureKind([string]$Text, [Exception]$Exception = $null) {
    # O motivo da falha, pelo que o programa ou o Windows disseram: disk, blocked, internet ou other. Os numeros do Windows
    # (os error N) vem antes das palavras: nao mudam com o idioma. Nomes de pacotes tambem aparecem no texto (dnspython,
    # pyopenssl), por isso as palavras soltas nao bastam.
    for ($cause = $Exception; $cause; $cause = $cause.InnerException) {
        if (@(-2147024784, -2147024857) -contains $cause.HResult) { return 'disk' }
    }
    if ($Text -match '\(os error (112|39)\)|not enough space|no space left|espa.{1,2}o (in)?suficiente') { return 'disk' }
    if ($Text -match '\(os error (5|225|226|577|1260|4551)\)|contains a virus|cont.{1,2}m um v.{1,2}rus|access is denied|acesso negado|blocked by') { return 'blocked' }
    for ($cause = $Exception; $cause; $cause = $cause.InnerException) {
        if ($cause -is [System.Net.WebException]) { return 'internet' }
    }
    if ($Text -match '\(os error (100\d\d|110\d\d|12\d\d\d)\)|dns error|failed to (lookup|fetch|download)|error sending request|request failed|timed out|connection (refused|reset|closed|error|failed)|connect error|peer certificate|could not be resolved|unable to connect|HTTP status') { return 'internet' }
    return 'other'
}

function Get-FailureSentence([string]$Kind) {
    # O que a pessoa faz agora, em uma ou duas frases.
    switch ($Kind) {
        'disk' { return 'Falta espaco livre no disco deste computador. Libere pelo menos 1 GB e tente de novo.' }
        'blocked' { return 'O antivirus ou o Windows bloqueou um arquivo do UniOver. Libere o UniOver no antivirus e tente de novo.' }
        'internet' { return 'A internet deste computador falhou ou bloqueou o download. Confira a conexao e tente de novo.' }
        default { return 'O motivo nao ficou claro. Reinicie o computador e tente de novo.' }
    }
}

function Show-Retry([string]$Kind, [int]$Next, [int]$Total, [int]$Seconds) {
    # A pessoa ve que a instalacao segue viva, o que houve e que nao precisa fazer nada.
    $why = switch ($Kind) {
        'blocked' { 'O Windows ou o antiv&iacute;rus segurou um arquivo.' }
        'internet' { 'A internet falhou por um momento.' }
        default { 'Esta parte n&atilde;o deu certo ainda.' }
    }
    $when = if ($Seconds -gt 0) { " em $Seconds segundos" } else { ' agora' }
    Write-Host "Tentando de novo$when ($Next de $Total)..."
    if ($automatic) {
        $now = if ($script:currentStep) { $script:currentStep } else { 'prepare' }
        Show-Step $now ($why + " Vou tentar de novo$when (tentativa $Next de $Total). Voc&ecirc; n&atilde;o precisa fazer nada.")
    }
}

function Invoke-NetworkStep([string]$What, [string]$Failure, [scriptblock]$Attempt) {
    # Um passo que depende da internet: tenta de novo com esperas cada vez maiores e devolve o que $Attempt devolver. $Attempt
    # recebe $true na ultima vez e lanca uma falha quando nao deu certo. Cada falha fica no registro com a saida inteira. O que
    # nao se cura sozinho (disco cheio, regra da empresa que proibe o programa) para na primeira.
    $attemptTotal = [Math]::Max(1, [int]$NetworkAttempts)
    $attemptWait = [Math]::Max(0, [int]$NetworkWaitSeconds)
    for ($attemptNumber = 1; ; $attemptNumber++) {
        try { return (& $Attempt ($attemptNumber -eq $attemptTotal)) }
        catch {
            $attemptText = $_.Exception.Message
            $attemptKind = Get-FailureKind $attemptText $_.Exception
        }
        Write-InstallLog ("${What}: tentativa $attemptNumber de $attemptTotal falhou (motivo: $attemptKind): $attemptText")
        $hopeless = $attemptKind -eq 'disk' -or $attemptText -match '\(os error (1260|4551)\)'
        if ($hopeless -or $attemptNumber -ge $attemptTotal) { throw ($Failure + ' ' + (Get-FailureSentence $attemptKind)) }
        Show-Retry $attemptKind ($attemptNumber + 1) $attemptTotal $attemptWait
        if ($attemptWait -gt 0) { Start-Sleep -Seconds $attemptWait }
        $attemptWait = $attemptWait * 3
    }
}

function Invoke-UvSync([string]$What, [string]$Failure, [scriptblock]$Sync) {
    # Na ultima tentativa vale so o Python que o proprio uv baixa: o do computador pode estar quebrado. O ambiente que a
    # tentativa anterior comecou com ele sai antes. A escolha segue valendo para o resto desta instalacao.
    Invoke-NetworkStep $What $Failure {
        param([bool]$IsLast)
        if ($IsLast -and $NetworkAttempts -gt 1) {
            $env:UV_PYTHON_PREFERENCE = 'only-managed'
            $env:UV_PYTHON_DOWNLOADS = 'automatic'
            $started = $env:UV_PROJECT_ENVIRONMENT
            if ($started -and (Test-InsideRoot $started $base)) {
                Remove-InstallFolder $started
            }
        }
        $result = Invoke-Native $Sync
        if ($result.Code -ne 0) { throw ('codigo ' + $result.Code + ': ' + $result.Output) }
        Write-InstallLog ("${What}: pronto.")
    }
}

function Find-UvExecutable {
    # O PATH desta sessao, e depois cada lugar onde as formas de instalar o uv o deixam. O winget poe o programa em
    # WinGet\Packages\astral-sh.uv_*\uv.exe e so cria o atalho (Links) e o PATH para as sessoes novas.
    $command = Get-Command uv -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $candidates = @()
    foreach ($relative in @('Microsoft\WinGet\Links\uv.exe', 'Microsoft\WindowsApps\uv.exe', '.local\bin\uv.exe')) {
        $candidates += (Join-Path $env:LOCALAPPDATA $relative)
    }
    if ($env:USERPROFILE) {
        $candidates += (Join-Path $env:USERPROFILE '.local\bin\uv.exe')
        $candidates += (Join-Path $env:USERPROFILE '.cargo\bin\uv.exe')
    }
    try {
        $packages = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
        $candidates += @(Get-ChildItem -LiteralPath $packages -Directory -Filter 'astral-sh.uv_*' -ErrorAction Stop |
            Sort-Object LastWriteTime -Descending | ForEach-Object { Join-Path $_.FullName 'uv.exe' })
    } catch { }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    return $null
}

function Use-Uv([string]$Path) {
    # A pasta do uv entra no PATH deste processo (os filhos a herdam) e o caminho fica anotado para o supervisor achar o
    # mesmo uv mesmo sem o PATH novo (runtime\uv-path.txt; ver Find-Uv em run-agent.ps1).
    $folder = Split-Path $Path -Parent
    if (($env:Path -split ';') -notcontains $folder) { $env:Path = $folder + ';' + $env:Path }
    try {
        $runtime = Join-Path $base 'runtime'
        New-Item -ItemType Directory -Path $runtime -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $runtime 'uv-path.txt'), $Path, [System.Text.UTF8Encoding]::new($false))
    } catch { }
    return $Path
}

function Install-Uv {
    # Uma rodada: o winget e, sem ele (ou se ele falhou), o instalador oficial do uv, que poe o programa em
    # %USERPROFILE%\.local\bin. So vale o uv que abre e responde (codigo 0); senao lanca a falha com as duas saidas.
    $problems = @()
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        $result = Invoke-Native { & $winget.Source install --id astral-sh.uv -e --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity }
        Write-InstallLog ('winget uv (codigo ' + $result.Code + '): ' + $result.Output)
        Update-ProcessPath
        $found = Find-UvExecutable
        if ($found -and (Invoke-Native { & $found --version }).Code -eq 0) { return $found }
        $problems += 'winget (codigo ' + $result.Code + '): ' + $result.Output
    }
    Write-InstallLog 'uv ainda ausente: usando o instalador oficial do uv.'
    # Num PowerShell filho (herda o console oculto deste): o script de fora pode encerrar o proprio processo.
    $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $result = Invoke-Native { & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command '[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; irm https://astral.sh/uv/install.ps1 | iex' }
    Write-InstallLog ('instalador do uv (codigo ' + $result.Code + '): ' + $result.Output)
    Update-ProcessPath
    $found = Find-UvExecutable
    if ($found) {
        $check = Invoke-Native { & $found --version }
        if ($check.Code -eq 0) { return $found }
        $problems += 'uv --version (codigo ' + $check.Code + '): ' + $check.Output
    }
    $problems += 'instalador do uv (codigo ' + $result.Code + '): ' + $result.Output
    throw ($problems -join [Environment]::NewLine)
}

function Find-Uv {
    # Acha o uv ou o instala, e segue sozinho: nunca pede para a pessoa abrir outro terminal.
    $found = Find-UvExecutable
    if ($found) { return Use-Uv $found }
    Write-InstallLog 'uv ausente: instalando.'
    $installed = Invoke-NetworkStep 'instalar o uv' 'Nao consegui instalar uma ferramenta que o UniOver precisa.' { Install-Uv }
    return Use-Uv $installed
}

function Find-AdbExecutable {
    # Os mesmos lugares que o agente procura (locate_adb em adapters/tv_adb.py).
    $command = Get-Command adb -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $candidates = @(
        (Join-Path $base 'tools\platform-tools\adb.exe'),
        (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe')
    )
    try {
        $packages = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
        $candidates += @(Get-ChildItem -LiteralPath $packages -Directory -Filter 'Google.PlatformTools_*' -ErrorAction Stop |
            Sort-Object LastWriteTime -Descending | ForEach-Object { Join-Path $_.FullName 'platform-tools\adb.exe' })
    } catch { }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    return $null
}

function Install-Adb {
    # O adb da Google deixa o agente listar os apps da TV, abrir app e digitar. Falhar aqui nao para a instalacao: o
    # controle remoto funciona sem ele, e o app explica o que falta. Primeiro o winget (confere o pacote pelo hash do
    # manifesto); sem ele, o pacote oficial da Google, aceito so com a assinatura digital valida da Google.
    $found = Find-AdbExecutable
    if ($found) { return $found }
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        $result = Invoke-Native { & $winget.Source install --id Google.PlatformTools -e --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity }
        Write-InstallLog ('winget adb (codigo ' + $result.Code + '): ' + $result.Output)
        Update-ProcessPath
        $found = Find-AdbExecutable
        if ($found) { return $found }
    }
    $temporary = Join-Path $env:TEMP ('uniover-adb-' + [guid]::NewGuid())
    $target = Join-Path $base 'tools'
    $candidate = Join-Path $target 'platform-tools.new'
    try {
        New-Item -ItemType Directory -Path $temporary -Force | Out-Null
        $zip = Join-Path $temporary 'platform-tools.zip'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip
        New-Item -ItemType Directory -Path $target -Force | Out-Null
        Remove-InstallFolder $candidate
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $candidate)
        $adb = Join-Path $candidate 'platform-tools\adb.exe'
        $signature = Get-AuthenticodeSignature -LiteralPath $adb
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Google LLC') {
            throw ('assinatura do adb nao confere: ' + $signature.Status)
        }
        $final = Join-Path $target 'platform-tools'
        Remove-InstallFolder $final
        Move-Folder (Join-Path $candidate 'platform-tools') $final
        return (Join-Path $final 'adb.exe')
    }
    catch {
        Write-InstallLog ('adb nao instalado: ' + $_.Exception.Message)
        return $null
    }
    finally {
        Remove-InstallFolder $candidate
        Remove-InstallFolder $temporary $env:TEMP
    }
}

function Get-ConfigValue([string]$Path, [string]$Key) {
    # Le um valor de texto simples do agent.toml (o tv-find grava tv_kind ali). Sem o arquivo ou a chave: $null.
    try {
        foreach ($line in [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)) {
            if ($line -match ('^\s*' + [regex]::Escape($Key) + '\s*=\s*"([^"]*)"')) { return $Matches[1] }
        }
    } catch { }
    return $null
}

function Write-Config([string]$Path, [string[]]$Lines) {
    # O TOML precisa ser UTF-8 sem BOM; assim funciona tanto no Windows PowerShell quanto no pwsh.
    $content = ($Lines -join [Environment]::NewLine) + [Environment]::NewLine
    $encoding = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText($Path, $content, $encoding)
}

function Set-ConfigValues([string]$Path, [hashtable]$Values) {
    # Troca so as chaves dadas e preserva o resto (agent_id, listas do dono...). Nunca guarda token aqui.
    $keys = ($Values.Keys | ForEach-Object { [regex]::Escape($_) }) -join '|'
    $lines = @()
    if (Test-Path -LiteralPath $Path) {
        $lines = @(Get-Content -LiteralPath $Path -Encoding UTF8 | Where-Object { $_ -notmatch "^($keys)\s*=" })
    }
    foreach ($key in $Values.Keys) {
        $lines += "$key = " + ($Values[$key] | ConvertTo-Json -Compress)
    }
    Write-Config $Path $lines
}

function Get-MoveFailureReason([Exception]$Exception) {
    # A excecao pode trazer o perfil do usuario no caminho. O tipo, HRESULT e texto sem o caminho ainda dizem por que a
    # troca falhou, sem gravar esse dado no diagnostico exibido.
    $reasons = @()
    $current = $Exception
    while ($null -ne $current) {
        $message = $current.Message -replace '[A-Za-z]:\\[^\r\n''"]*', '<caminho omitido>'
        $hresult = [Convert]::ToString($current.HResult, 16).PadLeft(8, '0')
        $reasons += "$($current.GetType().Name): $message (HRESULT 0x$hresult)"
        $current = $current.InnerException
    }
    return $reasons -join ' <- '
}

function Move-Folder([string]$From, [string]$To) {
    # Renomeacao de verdade (Directory.Move): ou troca o nome inteiro ou falha sem tocar em nada. O Move-Item, quando ha um
    # arquivo aberto dentro da pasta, cai para copiar-e-apagar e deixa metade dos arquivos em cada lugar.
    # Uma renomeacao nao toca no que esta atras de um link, entao aqui basta os dois lados serem da instalacao.
    foreach ($path in @($From, $To)) { if (-not (Test-InsideRoot $path $base)) { throw "fora da pasta da instalacao: $path" } }
    $fromFull = [System.IO.Path]::GetFullPath($From)
    $toFull = [System.IO.Path]::GetFullPath($To)
    $fromVolume = [System.IO.Path]::GetPathRoot($fromFull)
    $toVolume = [System.IO.Path]::GetPathRoot($toFull)
    if (-not [string]::Equals($fromVolume, $toVolume, [StringComparison]::OrdinalIgnoreCase)) {
        throw "A candidata e o destino estao em volumes diferentes ($fromVolume e $toVolume)."
    }
    # Antivirus e indexador podem segurar por instantes um arquivo que acabou de ser extraido. So repetimos os erros
    # transitorios de compartilhamento/acesso; os demais continuam a mostrar o defeito real imediatamente.
    $retryable = @(-2147024891, -2147024864, -2147024863) # acesso negado, arquivo em uso, bloqueio de arquivo
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            [System.IO.Directory]::Move($fromFull, $toFull)
            return
        }
        catch {
            $current = $_.Exception
            $retry = $false
            while ($null -ne $current) {
                if ($retryable -contains $current.HResult) {
                    $retry = $true
                    break
                }
                $current = $current.InnerException
            }
            if (-not $retry -or $attempt -eq 4) {
                throw
            }
            Start-Sleep -Milliseconds (200 * ($attempt + 1))
        }
    }
}

function Get-Sha256([byte[]]$Bytes) {
    return [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant()
}

function Get-PackageBytes {
    # O pacote que veio com o instalador, lido e conferido uma vez so: dai em diante vale o que esta na memoria, nao o arquivo.
    if (-not $script:packageBytes) {
        $read = [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Package).ProviderPath)
        if ($PackageSha256 -and (Get-Sha256 $read) -ne $PackageSha256) {
            throw 'Os arquivos do instalador mudaram durante a instalacao. A instalacao atual ficou como estava; abra o instalador de novo.'
        }
        $script:packageBytes = $read
    }
    return , $script:packageBytes
}

function Get-ReleaseInputs($Bundle) {
    # O que o passo de administrador pode usar, calculado do pacote e nunca da pasta instalada (que e do usuario): o SHA-256
    # dos scripts dele e o resumo do codigo, os mesmos valores de step_data e inputs_digest (elevated_inputs.py).
    $scripts = @{}
    $lines = New-Object System.Collections.Generic.List[string]
    $sha = [Security.Cryptography.SHA256]::Create()
    foreach ($entry in $Bundle.Entries) {
        $name = ($entry.FullName -split '/', 2)[1]
        if ($name -cnotmatch '^apps/agent/(pyproject\.toml|uv\.lock|src/uniover_agent/.*[^/]|tools/(?:install-desktop|install-prelogon|install-presence|unlock-trust)\.ps1)$') { continue }
        $name = $Matches[1]
        $stream = $entry.Open()
        try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() } finally { $stream.Dispose() }
        if ($name.StartsWith('tools/')) { $scripts[$name.Substring(6)] = $hash } else { $lines.Add($hash + '  ' + $name + "`n") }
    }
    $lines.Sort([StringComparer]::Ordinal)
    return @{ Hashes = $scripts; InputsDigest = (Get-Sha256 ([Text.Encoding]::UTF8.GetBytes($lines -join ''))) }
}

function Get-ZipComment([byte[]]$Bytes) {
    # O comentario do fim do zip (o GitHub grava ali o codigo do commit). Procura o registro final do zip nos ultimos
    # 64 KB. Devolve $null se o conteudo nao tem esse registro (nao e um zip inteiro).
    try {
        $floor = [Math]::Max(0, $bytes.Length - 65557)
        for ($i = $bytes.Length - 22; $i -ge $floor; $i--) {
            if ($bytes[$i] -eq 0x50 -and $bytes[$i + 1] -eq 0x4B -and $bytes[$i + 2] -eq 0x05 -and $bytes[$i + 3] -eq 0x06) {
                $length = $bytes[$i + 20] + 256 * $bytes[$i + 21]
                if ($i + 22 + $length -ne $bytes.Length) { continue }
                return [System.Text.Encoding]::ASCII.GetString($bytes, $i + 22, $length).Trim()
            }
        }
    }
    catch { }
    return $null
}

function Get-AgentSource([string]$Destination, [scriptblock]$Verify = $null) {
    # Baixa o commit exato (e grava .version para a auto-atualizacao saber de onde partiu).
    # O pacote e extraido e conferido numa pasta candidata ao lado ($Destination.new); so depois disso ela troca de lugar
    # com a instalacao atual por renomeacao (a atual fica em $Destination.previous), o mesmo desenho da atualizacao
    # automatica. Download, extracao ou conferencia que falhem deixam a instalacao que funciona exatamente como estava.
    $candidate = $Destination + '.new'
    $oldFolder = $Destination + '.previous'
    try {
        if ($Package) {
            $reply = @{ sha = $Commit }
        }
        else {
            $reply = Invoke-NetworkStep 'versao mais nova' 'Nao consegui buscar a versao mais nova do UniOver.' {
                Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/n33miaz/uniover/commits/$Ref" -Headers @{ 'User-Agent' = 'uniover-installer' }
            }
        }
        if ($reply.sha -notmatch '^[0-9a-f]{40}$') {
            throw 'O servidor de downloads nao informou uma versao valida do UniOver.'
        }
        $sha = $reply.sha
        $address = "https://github.com/n33miaz/uniover/archive/$sha.zip"
        if ($Package) {
            $zip = Get-PackageBytes
        }
        else {
            Write-Host 'Baixando o UniOver...'
            # Um download que nao veio inteiro tambem tenta de novo; na ultima vez a conferencia logo abaixo e quem fala.
            # Fica na memoria: o que se confere e o que se instala sao os mesmos bytes.
            $received = Invoke-NetworkStep 'baixar o UniOver' 'Nao consegui baixar o UniOver.' {
                param([bool]$IsLast)
                $content = (Invoke-WebRequest -UseBasicParsing -Uri $address).RawContentStream
                if (-not $IsLast -and (Get-ZipComment $content.ToArray()) -ne $sha) { throw 'request failed: o pacote nao veio inteiro' }
                return $content
            }
            $zip = $received.ToArray()
        }
        # O pacote tem o codigo da versao gravado nele: um pacote de outra versao, ou que nao veio inteiro, nao passa.
        if ((Get-ZipComment $zip) -ne $sha) {
            throw 'O pacote baixado nao e da versao esperada. A instalacao atual ficou como estava.'
        }
        # So apps/agent sai do zip: o repositorio inteiro tem caminhos (da API) que passam do limite de 260
        # caracteres do Windows e derrubam a extracao completa.
        if (Test-Path -LiteralPath $candidate) {
            Remove-InstallFolder $candidate -Required
        }
        New-Item -ItemType Directory -Path $candidate -Force | Out-Null
        Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
        $bundle = New-Object System.IO.Compression.ZipArchive((New-Object System.IO.MemoryStream(, $zip)))
        $extracted = 0
        try {
            $script:releaseInputs = Get-ReleaseInputs $bundle
            foreach ($entry in $bundle.Entries) {
                # <repo>-<sha>/apps/agent/<resto>, mais o icone publico do app para a bandeja.
                $parts = $entry.FullName -split '/', 4
                $isAgent = $parts.Count -ge 4 -and $parts[1] -eq 'apps' -and $parts[2] -eq 'agent' -and $parts[3]
                $isIcon = $entry.FullName -match '/apps/web/public/icons/icon-192\.png$'
                if (-not $isAgent -and -not $isIcon) {
                    continue
                }
                $relative = if ($isAgent) { $parts[3] -replace '/', '\' } else { 'assets\uniover.png' }
                $target = Resolve-InsideRoot $relative $candidate
                if (-not $target) {
                    throw 'O pacote baixado tem um caminho invalido.'
                }
                if ($entry.FullName.EndsWith('/')) {
                    New-Item -ItemType Directory -Path $target -Force | Out-Null
                    continue
                }
                New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force | Out-Null
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
                $extracted++
            }
        }
        finally {
            $bundle.Dispose()
        }
        if ($extracted -eq 0 -or -not (Test-Path -LiteralPath (Join-Path $candidate 'pyproject.toml'))) {
            throw 'O pacote baixado esta incompleto.'
        }
        $png = Join-Path $candidate 'assets\uniover.png'
        $ico = Join-Path $candidate 'assets\uniover.ico'
        if (Test-Path -LiteralPath $png) {
            try {
                Add-Type -AssemblyName System.Drawing
                $bitmap = [System.Drawing.Bitmap]::new($png)
                $icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
                $stream = [System.IO.File]::Create($ico)
                try { $icon.Save($stream) } finally { $stream.Dispose(); $icon.Dispose(); $bitmap.Dispose() }
            }
            catch { }
            Remove-Item -LiteralPath $png -Force -ErrorAction SilentlyContinue
        }
        if ($sha) {
            [System.IO.File]::WriteAllText((Join-Path $candidate '.version'), $sha + "`n", [System.Text.UTF8Encoding]::new($false))
        }
        # A candidata esta inteira, mas ainda nao foi vista funcionando: $Verify (preparar e examinar a candidata no ambiente
        # dela) roda ANTES da troca. Se falhar, a instalacao que funciona nem chega a sair do lugar.
        if ($Verify) { & $Verify $candidate }
        # Agora sim, a troca. A anterior que sobrou de outra vez sai primeiro (se nao sair, nada
        # e movido: renomear uma pasta para cima de outra existente poria uma dentro da outra).
        if (Test-Path -LiteralPath $Destination) {
            Remove-InstallFolder $oldFolder
            if (Test-Path -LiteralPath $oldFolder) {
                throw 'Nao consegui liberar a pasta da versao anterior do UniOver. A instalacao atual ficou como estava.'
            }
            try {
                Move-Folder $Destination $oldFolder
                $script:swappedOut = $oldFolder
            }
            catch {
                $reason = Get-MoveFailureReason $_.Exception
                Write-InstallLog "Pasta em uso: $reason"
                throw 'O UniOver esta aberto por outro programa agora. Feche-o e tente de novo; a instalacao atual ficou como estava.'
            }
        }
        try {
            Move-Folder $candidate $Destination
        }
        catch {
            # A segunda renomeacao falhou: a anterior volta para o lugar e a instalacao nunca fica sem pasta do agente.
            $reason = Get-MoveFailureReason $_.Exception
            if ((Test-Path -LiteralPath $oldFolder) -and -not (Test-Path -LiteralPath $Destination)) {
                try { Move-Folder $oldFolder $Destination } catch { }
            }
            Write-InstallLog "Troca da versao falhou: $reason"
            throw 'Nao consegui colocar a versao nova no lugar. A instalacao atual ficou como estava.'
        }
    }
    catch {
        Remove-InstallFolder $candidate
        throw
    }
}

function Test-AgentProgram {
    # O uniover.exe existe e roda neste PC? Politica ou antivirus podem barra-lo com o arquivo no lugar. A mesma prova de
    # _program_works (installation.py): --check, sem janela e com prazo.
    if (-not (Test-Path -LiteralPath $program -PathType Leaf)) { return $false }
    # A name of its own for each probe: the cleanup below only ever removes the report this probe asked for.
    $probe = Join-Path $anchor ('program-probe-' + [guid]::NewGuid().ToString('N') + '.txt')
    $process = $null
    try {
        $start = [System.Diagnostics.ProcessStartInfo]::new($program, '--check "' + $probe + '"')
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $process = [System.Diagnostics.Process]::Start($start)
        if (-not $process.WaitForExit(20000)) {
            $process.Kill()
            return $false
        }
        return $process.ExitCode -eq 0
    }
    catch { return $false }
    finally {
        if ($process) { $process.Dispose() }
        Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
    }
}

function Start-AgentTask {
    # The task keeps the result of its last run, even when registered again: the run before this request is the reference.
    $before = (Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\' -ErrorAction Stop).LastRunTime
    Start-ScheduledTask -TaskName $taskName -TaskPath '\'
    Assert-AgentStarted $before
}

function Assert-AgentStarted($PreviousRun) {
    # Start-ScheduledTask so faz o pedido: se o Windows conseguiu abrir o programa da tarefa aparece no estado dela.
    # Terminar com 0 tambem vale (o lancador sai quando outra instancia ja esta de pe).
    # O resultado so conta quando a hora da ultima execucao muda; antes disso ele e de uma execucao anterior ao pedido.
    for ($try = 0; $try -lt 30; $try++) {
        $state = [string](Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop).State
        if ($state -eq 'Running') { return }
        $info = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\' -ErrorAction Stop
        $result = [long]$info.LastTaskResult
        if ($state -eq 'Ready' -and $info.LastRunTime -ne $PreviousRun) {
            if ($result -eq 0) { return }
            # 267009 rodando, 267011 ainda nao rodou, 267045 na fila: segue esperando. O resto e falha.
            if (@(267009, 267011, 267045) -notcontains $result) { break }
        }
        Start-Sleep -Milliseconds 500
    }
    throw 'O UniOver foi instalado, mas o Windows nao conseguiu inicia-lo. Reinicie o computador e abra o instalador de novo.'
}

function Register-AgentTask {
    # A tarefa abre o launcher.vbs pelo WScript, que nao tem console: o PowerShell nasce oculto e nada pisca no logon
    # (o PowerShell direto na tarefa pisca um console). So se o Windows nao tiver o Script Host
    # cai no PowerShell oculto. O padrao do Agendador mata a tarefa depois de 72 h e nao a inicia na bateria: o agente
    # precisa ficar de pe o tempo todo.
    # Instalado pelo instalador baixado, ela abre o programa instalado, tambem sem console, que sobe o mesmo lancador.
    # The tasks as they were before this install replaces them: if the install fails later (the new action does not
    # start, for one), the recovery puts these back, with the action that worked, before starting the agent again.
    $current = Get-OwnTask $taskName $anchor
    if (-not $current -and (Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue)) {
        throw "Outro programa ja usa o nome $taskName no Agendador de Tarefas do Windows. Mude o nome da tarefa dele e tente de novo."
    }
    if ($null -eq $script:savedTasks) {
        $saved = @{}
        foreach ($name in @($taskName, $previousTaskName) | Select-Object -Unique) {
            $saved[$name] = Get-OwnTask $name $anchor
        }
        $script:savedTasks = $saved
    }
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    if (Test-AgentProgram) {
        $action = New-ScheduledTaskAction -Execute $program -Argument '--run'
    }
    elseif ((Test-Path -LiteralPath $wscript) -and (Test-Path -LiteralPath $launcherVbs)) {
        $action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "' + $launcherVbs + '"')
    }
    else {
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $launcher + '"')
    }
    # Logon sobe na hora; a repeticao a cada 10 min sobe de novo se o agente ou o lancador morreram (o mutex do lancador
    # garante uma instancia so); o reinicio por falha cobre queda do processo. Interativa de proposito: o token fica no
    # Cofre de Credenciais do usuario, que uma tarefa sem logon nao abre, e o gatilho de inicializacao do sistema
    # exigiria administrador. Sem acordar o PC por agenda: o agente ja pede ao Windows que nao suspenda por ociosidade.
    $triggers = @(
        (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME),
        (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 10) -RepetitionDuration (New-TimeSpan -Days 3650))
    )
    $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
    # Prioridade alta (1): a 7, padrao do Agendador, deixa CPU, memoria e E/S baixas em tudo que a tarefa abre. A 0 e tempo
    # real e pode travar o mouse. O Windows recusa a 1 a quem nao e administrador: vale a primeira aceita e lida de volta.
    $wantedPriority = 1
    try {
        $chosen = [int](([System.IO.File]::ReadAllText((Join-Path $source 'tools\windows-startup.json')) | ConvertFrom-Json).scheduled_task_priority)
        if ($chosen -ge 1 -and $chosen -le 7) { $wantedPriority = $chosen }
    } catch { }
    foreach ($priority in (@($wantedPriority, 2, 4, 7) | Where-Object { $_ -ge $wantedPriority } | Select-Object -Unique)) {
        try {
            $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -Priority $priority
            # O rotulo de inicializacao tambem vai na descricao da tarefa.
            Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Description $startupAppName -Force -ErrorAction Stop | Out-Null
            $registered = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
            if ([int]$registered.Settings.Priority -eq $priority) { break }
        }
        catch { if ($priority -eq 7) { throw } }
    }
    if (@($registered.Actions).Count -ne 1 -or $registered.Actions[0].Execute -ne $action.Execute -or
        @($registered.Triggers).Count -ne 2 -or $registered.Settings.RestartCount -ne 999) {
        throw 'A tarefa de inicializacao nao passou na conferencia.'
    }
    if ($previousTaskName -ine $taskName -and (Get-OwnTask $previousTaskName $anchor)) {
        Unregister-ScheduledTask -TaskName $previousTaskName -TaskPath '\' -Confirm:$false -ErrorAction Stop
    }
}

function Move-LegacyLayout {
    # A primeira execucao nova organiza uma instalacao antiga sem tocar no Cofre de Credenciais.
    $moves = @(
        @((Join-Path $base 'agent-src'), $source),
        @((Join-Path $base 'agent-src.previous'), (Join-Path $base 'app.previous')),
        @((Join-Path $base 'venv'), (Join-Path $base 'runtime\venv')),
        @((Join-Path $base 'agent.toml'), $config),
        @((Join-Path $base 'agent.log'), (Join-Path $base 'logs\agent.log')),
        @((Join-Path $base 'conectar.html'), (Join-Path $base 'web\conectar.html')),
        @((Join-Path $base '.blocked-versions'), (Join-Path $base 'runtime\.blocked-versions')),
        @((Join-Path $base 'update-trial.txt'), (Join-Path $base 'runtime\update-trial.txt'))
    )
    foreach ($move in $moves) {
        if ((Test-Path -LiteralPath $move[0]) -and -not (Test-Path -LiteralPath $move[1])) {
            New-Item -ItemType Directory -Path (Split-Path $move[1] -Parent) -Force | Out-Null
            Move-Item -LiteralPath $move[0] -Destination $move[1] -ErrorAction SilentlyContinue
        }
    }
    foreach ($folder in @('runtime', 'config', 'logs', 'web')) {
        New-Item -ItemType Directory -Path (Join-Path $base $folder) -Force | Out-Null
    }
}

function Write-Readme {
    $readme = @'
UniOver

Esta pasta guarda o UniOver deste computador: o programa que liga o PC ao app e a TV.
Ele inicia sozinho quando voce entra no Windows, fica perto do relogio e se atualiza e se arruma sozinho.

O que tem aqui (voce nao precisa mexer em nada):
  app       o programa em si (troca sozinho a cada atualizacao; a versao anterior fica guardada ao lado)
  config    suas configuracoes
  logs      o que o UniOver fez e o que deu errado (agent.log, supervisor.log, instalacao.log)
  runtime   o que ele precisa para funcionar e o estado das atualizacoes
  web       a pagina de conexao
  tv        a chave de acesso a sua TV
  icons     as figuras dos apps da TV

Se algo nao funcionar, rode de novo o instalador do UniOver.
Para remover, abra Configuracoes > Aplicativos > Aplicativos instalados, escolha uniover
e clique em Desinstalar. Depois, se quiser, apague esta pasta.
'@
    [System.IO.File]::WriteAllText((Join-Path $base 'LEIA-ME.txt'), $readme, [System.Text.UTF8Encoding]::new($false))
}

function Write-StartMenuShortcut {
    try {
        $start = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
        $shortcut = Join-Path $start ($startupAppName + '.lnk')
        $shell = New-Object -ComObject WScript.Shell
        $link = $shell.CreateShortcut($shortcut)
        $link.TargetPath = ($ApiUrl.TrimEnd('/') + '/')
        $link.Description = 'Abrir o UniOver'
        $link.Save()
    }
    catch { }
}

function Cleanup-OldStartupShortcuts([switch]$IncludeCurrent) {
    # Remove atalhos antigos da pasta Inicializar e do menu Iniciar. Na desinstalacao, inclui o nome atual.
    # O nome nao basta: so sai um atalho que abre a bandeja (Get-TrayShortcutFile) de dentro da pasta de instalacao
    # (por exemplo `app\tools` ou `app.staging\<sha>\tools`), a mesma ideia de Ensure-TrayShortcut em run-agent.ps1.
    try {
        if (-not $env:APPDATA) { return }
        $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
        $startup = Join-Path $programs 'Startup'
        $oldStartupLabel = Join-Path $base 'runtime\startup-label.txt'
        $names = @('UniOver Agente', 'UniOver agente', 'UniOver Agent', 'UniOver')
        if ($IncludeCurrent) { $names += $startupAppName }
        try {
            $saved = [System.IO.File]::ReadAllText($oldStartupLabel, [System.Text.Encoding]::UTF8).Trim()
            if ($saved -and $saved -ne '.' -and $saved -ne '..' -and $saved -notmatch '[\\/:*?"<>|\[\]\x00-\x1F]') {
                $names += $saved
            }
        } catch { }
        $shell = New-Object -ComObject WScript.Shell
        foreach ($name in $names | Select-Object -Unique) {
            if (-not $name -or (-not $IncludeCurrent -and $name -ieq $startupAppName)) { continue }
            foreach ($folder in @($programs, $startup)) {
                try {
                    $path = Join-Path $folder ($name + '.lnk')
                    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
                    $link = $shell.CreateShortcut($path)
                    $script = Get-TrayShortcutFile $link
                    if (-not $script) { continue }
                    if (-not (Test-InsideRoot $script $base) -and -not ($Uninstall -and (Test-InsideRoot $script $existingBase))) { continue }
                    Remove-Item -LiteralPath $path -Force
                }
                catch { }
            }
        }
    } catch { }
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

function Get-InputAncestors([string]$Path) {
    # Cada pasta acima de um caminho, ate a raiz do disco.
    $parent = Split-Path -Parent $Path
    while ($parent) {
        $parent
        $next = Split-Path -Parent $parent
        if ($next -eq $parent) { break }
        $parent = $next
    }
}
# --- install-presence.ps1: end ---

# --- install-windows.ps1: start ---
function Get-OwnerSid([string]$Path) {
    return (Get-Item -LiteralPath $Path -Force).GetAccessControl('Owner').GetOwner([System.Security.Principal.SecurityIdentifier]).Value
}

function Get-FolderAccounts {
    return @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-32-544', 'S-1-5-18')
}

function Test-OwnFolder([string]$Path) {
    # Quem criou a pasta (a raiz do disco deixa qualquer conta criar uma) segue dono e pode trocar a ACL.
    try { return (Get-FolderAccounts) -contains (Get-OwnerSid $Path) } catch { return $false }
}

function Test-FolderLink([string]$Path) {
    # Uma juncao, uma pasta montada ou um link simbolico: poe outra pasta no lugar desta. A pasta de um cliente de nuvem tem o
    # mesmo atributo, mas so a etiqueta de um link traz o bit 0x20000000 (IsReparseTagNameSurrogate, do Windows). O que nao pode
    # ser lido conta como link.
    try {
        if (-not ([System.IO.File]::GetAttributes($Path) -band [System.IO.FileAttributes]::ReparsePoint)) { return $false }
        if (-not ('UniOverInstall.FolderTag' -as [type])) {
            Add-Type -Namespace UniOverInstall -Name FolderTag -ErrorAction Stop -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindFirstFile(string path, byte[] data);
[DllImport("kernel32.dll")] public static extern bool FindClose(IntPtr handle);
'@
        }
        # WIN32_FIND_DATAW: 592 bytes, com a etiqueta (dwReserved0) no byte 36.
        $data = New-Object byte[] 592
        $handle = [UniOverInstall.FolderTag]::FindFirstFile($Path.TrimEnd('\'), $data)
        if ($handle -eq [IntPtr](-1)) { return $true }
        [void][UniOverInstall.FolderTag]::FindClose($handle)
        return [bool]([System.BitConverter]::ToUInt32($data, 36) -band 0x20000000)
    } catch { return $true }
}

function Assert-ClosedPath([string]$Path) {
    # Nenhuma pasta acima desta pode ser um link nem ser renomeada, apagada ou reaberta por outra conta: ela poria outra pasta
    # no lugar. De cima para baixo: conferida a de cima, a de baixo ja nao troca. O que nao pode ser lido e recusado.
    # A raiz de um disco nao pode ser renomeada: nela o direito de apagar a propria pasta (0x10000) nao conta.
    $SwapRights = 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x40000000 -bor 0x10000000
    # OWNER RIGHTS (S-1-3-4) so repete o dono, que tambem e conferido; o ultimo e o TrustedInstaller.
    $owners = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-32-544', 'S-1-5-18', 'S-1-3-4',
        'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    $folders = @(Get-InputAncestors $Path)
    [array]::Reverse($folders)
    foreach ($folder in $folders) {
        if (-not (Test-Path -LiteralPath $folder)) { return }
        $rights = if (Split-Path -Parent $folder) { $SwapRights } else { $SwapRights -band (-bnot 0x10000) }
        $open = $true
        try {
            $open = (Test-FolderLink $folder) -or (Test-OpenToOthers $folder $rights $owners)
        } catch { }
        if ($open) { throw 'Outra conta deste computador pode mexer no caminho dessa pasta. Escolha uma pasta dentro do seu usuario ou direto na raiz de outro disco, como D:\UniOver.' }
    }
}

function New-InstallAcl {
    # Fica so esta conta, os Administradores e o SYSTEM, sem heranca (ADR 0017): fora do perfil a pasta herdaria a ACL do disco
    # (em C:\, Usuarios autenticados podem modificar) e outro usuario comum trocaria o codigo que o passo elevado da presenca roda.
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    foreach ($account in Get-FolderAccounts) {
        $sid = New-Object System.Security.Principal.SecurityIdentifier($account)
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', $inherit, 'None', 'Allow')))
    }
    return $acl
}

function Protect-InstallFolder([string]$Path, [switch]$OnlyOpen) {
    # A pasta escolhida pertence so a esta conta (New-InstallAcl). So a DACL muda: trocar o dono exigiria administrador.
    # Num link, ou abaixo de um, o dono lido e a DACL gravada seriam os do destino. Com -OnlyOpen (o lancador), uma pasta ja
    # fechada fica como esta, e uma abaixo de um link e so conferida: a DACL nao e gravada atraves dele.
    $belowLink = @(Get-InputAncestors $Path | Where-Object { Test-FolderLink $_ }).Count -gt 0
    if ((Test-FolderLink $Path) -or ($belowLink -and -not $OnlyOpen)) { throw 'Essa pasta e um link ou fica dentro de um. Escolha outra.' }
    if (-not (Test-OwnFolder $Path)) { throw 'Essa pasta pertence a outra conta deste computador. Escolha outra.' }
    # OWNER RIGHTS (S-1-3-4) so repete o dono, ja conferido.
    if ($OnlyOpen -and (-not (Test-BroadAccess $Path -1 (@(Get-FolderAccounts) + 'S-1-3-4')) -or $belowLink)) { return }
    (Get-Item -LiteralPath $Path -Force).SetAccessControl((New-InstallAcl))
}

function Test-SyncedFolder([string]$Path) {
    # Uma pasta que um cliente de nuvem sincroniza, ou dentro de uma: quem pode gravar nela por outro aparelho troca os arquivos
    # daqui, e a ACL deste computador nao impede. Nada do UniOver roda de la. O Windows responde pela pasta de verdade (tambem
    # atras de um link) quando o cliente a registrou; sem registro, vale o atributo que o cliente deixa, sem ser um link.
    $levels = @(@($Path) + @(Get-InputAncestors $Path) | Where-Object { Test-Path -LiteralPath $_ })
    if ($levels.Count -eq 0) { return $false }
    try {
        if (-not ('UniOverInstall.SyncRoot' -as [type])) {
            Add-Type -Namespace UniOverInstall -Name SyncRoot -ErrorAction Stop -MemberDefinition @'
[DllImport("cldapi.dll", CharSet = CharSet.Unicode)] public static extern int CfGetSyncRootInfoByPath(string path, int kind, byte[] data, int size, out int used);
'@
        }
        # CF_SYNC_ROOT_INFO_BASIC (0): 8 bytes. Fora de uma pasta sincronizada a resposta e um erro (0x80070186).
        $used = 0
        if ([UniOverInstall.SyncRoot]::CfGetSyncRootInfoByPath($levels[0], 0, (New-Object byte[] 8), 8, [ref]$used) -eq 0) { return $true }
    } catch { }
    foreach ($level in $levels) {
        try { $marked = [System.IO.File]::GetAttributes($level) -band [System.IO.FileAttributes]::ReparsePoint } catch { continue }
        if ($marked -and -not (Test-FolderLink $level)) { return $true }
    }
    return $false
}

function Remove-FolderShortcuts([string]$Root) {
    # Os atalhos do menu Iniciar e da inicializacao que abrem a bandeja de dentro desta pasta (Get-TrayShortcutFile).
    try {
        $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
        $shell = New-Object -ComObject WScript.Shell
        foreach ($file in @(Get-ChildItem -Path "$programs\*.lnk", "$programs\Startup\*.lnk" -File -ErrorAction SilentlyContinue)) {
            try {
                $link = $shell.CreateShortcut($file.FullName)
                $opens = Get-TrayShortcutFile $link
                if ($opens -and (Test-InsideRoot $opens $Root)) { Remove-Item -LiteralPath $file.FullName -Force -ErrorAction Stop }
            } catch { }
        }
    } catch { }
}
# --- install-windows.ps1: end ---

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

# Lidos por Get-PowerNow, Get-AdapterValue e Remove-SystemParts.
$PowerCfg = [Environment]::SystemDirectory + '\powercfg.exe'
$NetworkClass = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e972-e325-11ce-bfc1-08002be10318}'

if ($Uninstall) {
    # Uma pasta de outra conta nao da nomes nem e alterada: ela so serve para achar os processos e os atalhos que saem.
    if ($existingBase -and -not (Test-OwnFolder $existingBase)) { Set-Layout $anchor }
    Set-InstalledNames
    Stop-Agent
    foreach ($task in @(Get-InstalledTasks)) {
        Unregister-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -Confirm:$false -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $launcher -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $launcherVbs -Force -ErrorAction SilentlyContinue
    foreach ($file in @($program, "$program.old", "$program.new")) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $fallback -Force -ErrorAction SilentlyContinue
    Cleanup-OldStartupShortcuts -IncludeCurrent
    $system = Remove-SystemParts -Adapters (Get-AdapterRestore $anchor)
    foreach ($line in $system.Lines) { Write-Host $line }
    $power = Restore-PowerSettings $anchor $system.AdaptersLeft
    if ($power) { Write-Host $power }
    Write-Host 'O UniOver foi desligado: ele nao inicia mais com o Windows e parou de funcionar nesta conta.'
    $kept = if ($existingBase) { $existingBase } else { $anchor }
    Write-Host "Suas configuracoes e o pareamento ficaram em $kept; apague essa pasta se quiser tirar tudo."
    $stayed = 'O servico ' + ($system.Services -join ' e ') + ' ficou no Windows'
    if ($system.InUse) { Write-Host ($stayed + ': outra conta deste computador ainda usa o UniOver.') }
    elseif ($system.Services) { Write-Host ($stayed + '; para tirar, abra o PowerShell como administrador e rode: ' + $system.Command) }
    exit 0
}

function Install-AgentProgram {
    # Sem o programa do instalador baixado, a tarefa abre o do pacote, se ele confere com o resumo que veio junto: o
    # Windows mostra o nome do programa. Falhou: Register-AgentTask usa o Script Host.
    $packaged = Join-Path $source 'tools\uniover.exe'
    try {
        if ((Test-Path -LiteralPath $program) -or -not (Test-Path -LiteralPath $packaged)) { return }
        $expected = [System.IO.File]::ReadAllText("$packaged.sha256").Trim()
        $bytes = [System.IO.File]::ReadAllBytes($packaged)
        $hash = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)) -replace '-', ''
        if ($hash -ine $expected) { throw 'o programa do pacote nao confere' }
        [System.IO.File]::WriteAllBytes("$program.new", $bytes)
        [System.IO.File]::Move("$program.new", $program)
    }
    catch { Write-InstallLog ('Nao coloquei o uniover.exe: ' + $_.Exception.Message) }
}

function Write-AgentLauncher {
    $updatedWrapper = Join-Path $source 'tools\run-agent.ps1'
    $updatedLauncher = Join-Path $source 'tools\launcher.ps1'
    $updatedVbs = Join-Path $source 'tools\launcher.vbs'
    if (-not (Test-Path -LiteralPath $updatedWrapper) -or -not (Test-Path -LiteralPath $updatedLauncher)) {
        throw 'O pacote baixado nao tem os arquivos de inicializacao.'
    }
    # O lancador nao muda: ele sempre delega para o supervisor que veio dentro de app atualizado.
    Copy-Item -LiteralPath $updatedLauncher -Destination $launcher -Force
    if (Test-Path -LiteralPath $updatedVbs) {
        Copy-Item -LiteralPath $updatedVbs -Destination $launcherVbs -Force
    }
    Install-AgentProgram
    # Esta copia fica conhecida boa ate o proximo instalador; protege contra um supervisor futuro ruim.
    Copy-Item -LiteralPath $updatedWrapper -Destination $fallback -Force
}

function Get-PythonImage([scriptblock]$Ask) {
    # O executavel que o Firewall ve: o python.exe de um venv so abre o Python base, e e este que fica com a rede. $Ask
    # recebe o codigo e o roda num Python; o caminho volta sem links (o uv usa um link para a versao). Nulo se nao deu.
    $code = "import os,sys;print('UNIOVER-PYTHON='+os.path.realpath(sys._base_executable))"
    $result = Invoke-Native { & $Ask $code }
    if ($result.Code -eq 0 -and $result.Output -match '(?m)^UNIOVER-PYTHON=([A-Za-z]:\\[^\r\n]+\.exe)\r?$') { return $Matches[1] }
    Write-InstallLog ('nao achei o Python do agente (codigo ' + $result.Code + '): ' + $result.Output)
    return $null
}

function Find-AgentPython([string]$Uv) {
    # O Python que o `uv sync` vai escolher (mesma versao pedida que .python-version; um teste confere), baixado agora se
    # faltar: a regra do Firewall leva o caminho dele no unico pedido de administrador. Falhou: segue sem a regra.
    try {
        return Invoke-NetworkStep 'achar o Python do agente' 'Nao consegui preparar o Python.' {
            $image = Get-PythonImage { param($Code) & $Uv run --no-project --no-dev --python 3.14 python -I -X utf8 -c $Code }
            if (-not $image) { throw 'O programa de base nao foi encontrado.' }
            return $image
        }
    }
    catch {
        Write-InstallLog ('Regra do canal direto nao sera criada: ' + $_.Exception.Message)
        return $null
    }
}

function Confirm-AgentPython([string]$Expected) {
    # O ambiente pronto pode ter ficado com outro Python (a ultima tentativa do uv sync troca a escolha): a regra nao o
    # cobre e o registro diz isso. Nunca pede administrador de novo.
    if (-not $Expected) { return }
    $python = Join-Path $base 'runtime\venv\Scripts\python.exe'
    $actual = Get-PythonImage { param($Code) & $python -I -X utf8 -c $Code }
    if ($actual -and $actual -ine $Expected) {
        Write-InstallLog "A regra do canal direto vale para $Expected, mas o agente usa $actual; rode o instalador de novo para corrigir."
    }
}

function Write-PowerRecord([string]$Anchor, [hashtable]$Record) {
    $file = Join-Path $Anchor 'power-previous.json'
    try {
        if ($Record.Count -eq 1 -and $Record.adapters.Count -eq 0) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
        else { [System.IO.File]::WriteAllText($file, ($Record | ConvertTo-Json -Depth 4)) }
    }
    catch { Write-InstallLog ('Ajustes de energia de antes nao guardados: ' + $_.Exception.Message) }
}

function Save-PowerRecord([string]$Anchor, [string[]]$Grants) {
    # Antes do pedido de administrador. Um valor que ja e o do instalador nao apaga o guardado por uma instalacao anterior.
    $record = Read-PowerRecord $Anchor
    if ($Grants -ccontains 'power-ac') {
        foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
            $now = Get-PowerNow $setting
            if ($now -and $now.seconds -ne 0) { $record[$setting] = $now }
        }
    }
    if ($Grants -ccontains 'network-card-power') {
        foreach ($adapter in @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue)) {
            $now = Get-AdapterValue ([string]$adapter.InterfaceGuid)
            if ($now -and $now.Value -ne 24) { $record.adapters[[string]$adapter.InterfaceGuid] = $now.Value }
        }
    }
    Write-PowerRecord $Anchor $record
}

function Limit-PowerRecord([string]$Anchor) {
    # Depois do pedido: o que nao ficou com o valor do instalador (recusa ou falha) nao tem o que devolver.
    $record = Read-PowerRecord $Anchor
    foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
        if (-not $record[$setting]) { continue }
        $now = Get-PowerNow $setting $record[$setting].scheme
        if ($now -and $now.seconds -ne 0) { $record.Remove($setting) }
    }
    foreach ($guid in @($record.adapters.Keys)) {
        $now = Get-AdapterValue $guid
        if ($now -and $now.Value -ne 24) { $record.adapters.Remove($guid) }
    }
    Write-PowerRecord $Anchor $record
}

function Get-AdministratorCommand([string]$AgentPython, [string[]]$Grants, [string]$Desktop, [string]$PresenceStep) {
    # O pedido de Set-SystemSettings: o programa, as opcoes dele e o comando codificado.
    # UMA elevacao (UAC), so para o que exige administrador e evita manutencao depois. A parte elevada roda num
    # PowerShell separado e oculto com -EncodedCommand (nada roda de uma pasta de usuario: Invoke-PinnedStep, o mesmo
    # texto de elevated_inputs.py, so roda copias conferidas numa pasta de administradores) e NAO mexe em nada do usuario: sem LOCALAPPDATA, sem tarefa, sem Cofre de
    # Credenciais, sem donos de pasta. O resto deste instalador segue sem elevacao, como o usuario original.
    # De $Grants so entram nomes, e a parte elevada os confere na lista fechada dela: nada do manifesto vira comando.
    # $PresenceStep (Get-PresencePlan) e $Desktop (Get-DesktopPlan) acrescentam os servicos: cada parte segue se a outra
    # falhar. A tela de bloqueio vai por ultimo: ela pode esperar alguem na janela da trava.
    # A primeira instrucao deixa so as pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1).
    # O texto elevado vai sem comentarios (a linha de comando tem limite). Na ordem dele:
    # Caminho absoluto: elevado, nada pode ser achado pelo PATH (uma pasta de usuario antes de System32 poria um
    # powercfg.exe qualquer rodando como administrador). A pasta vem do Windows, nao de uma variavel de ambiente.
    # Na tomada o PC nao suspende nem hiberna (o agente precisa dele acordado); a tela pode apagar.
    # O Windows desliga o adaptador de rede "para economizar energia" e derruba o Wi-Fi. Vale a partir do proximo
    # reinicio do adaptador (nao o reiniciamos aqui para nao derrubar a internet no meio da instalacao).
    # Regra de entrada da descoberta da TV (SSDP, UDP 1900), so em redes privadas ou de dominio e so da propria sub-rede.
    # Canal direto com o celular (WebRTC): UDP de entrada so para o Python do agente. A porta muda a cada conexao, por isso o
    # programa e obrigatorio. Uma regra por conta do Windows, recriada a cada instalacao com o caminho atual.
    # Fechar a pergunta do Windows cria um bloqueio, que vence a permissao. Sai so o que o proprio Windows criou (o nome
    # comeca assim) para este programa e que vale em rede privada ou de dominio (4 = so redes publicas).
    # Tela de bloqueio: 32 instalado, 64 arquivos mudaram, 128 sem o ajudante confirmar, 160 sem o acesso antes do logon; nenhum: falhou.
    # Presenca: 256 instalado, 512 arquivos mudaram; nenhum: falhou.
    $elevated = @'
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'
$ErrorActionPreference = 'Continue'
function Invoke-PinnedStep([string]$Data) {
    $ErrorActionPreference = 'Stop'
    $code = 1; $copies = @()
    $root = [Environment]::GetFolderPath('ProgramFiles')
    $parent = $root + '\UniOver'; $base = $parent + '\elevated'
    $stage = $base + '\' + [Guid]::NewGuid()
    try {
        $step = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Data)) | ConvertFrom-Json
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($id in 'S-1-5-18', 'S-1-5-32-544') {
            $sid = New-Object Security.Principal.SecurityIdentifier $id
            $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
        }
        $acl.SetOwner($sid)
        $above = @(); $kind = [Security.Principal.SecurityIdentifier]
        for ($up = $root; $up; $up = [IO.Path]::GetDirectoryName($up)) { $above += $up }
        foreach ($folder in $above + $parent + $base + $stage) {
            if ($folder -eq $parent) { [void][IO.Directory]::CreateDirectory($folder) }
            elseif ($above -notcontains $folder) { [void][IO.Directory]::CreateDirectory($folder, $acl) }
            if ([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
            $now = [IO.Directory]::GetAccessControl($folder, 'Access, Owner')
            $swap = if ([IO.Path]::GetDirectoryName($folder)) { 0x500D0040 } else { 0x500C0040 }
            $who = @($now.GetOwner($kind).Value)
            foreach ($rule in $now.GetAccessRules($true, $true, $kind)) {
                if ($rule.AccessControlType -ne 'Allow' -or ($rule.PropagationFlags -band 2)) { continue }
                if ([int]$rule.FileSystemRights -band $swap) { $who += $rule.IdentityReference.Value }
            }
            if (@($who | Where-Object { $_ -ne $sid.Value -and $_ -notmatch '^S-1-(3-4$|15-|5-(18|32-544|80-956008885-3418522649-1831038044-1853292631-2271478464)$)' })) { throw 'open' }
        }
        $entry = [IO.Path]::GetFileName($step.Script)
        $names = @($step.Hashes.PSObject.Properties | ForEach-Object { $_.Name })
        if ($names -cnotcontains $entry -or $names -cnotmatch '^[a-z-]+\.ps1$') { throw 'script' }
        $same = $true
        foreach ($name in $names) {
            $from = [IO.Path]::GetDirectoryName($step.Script) + '\' + $name
            $copy = $stage + '\' + $name
            $copies += $copy
            if ([IO.File]::Exists($from)) { [IO.File]::Copy($from, $copy) } else { $same = $false; break }
            $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($copy))
            if ([BitConverter]::ToString($hash).Replace('-', '') -ne $step.Hashes.$name) { $same = $false; break }
        }
        if ($same) {
            $values = @{}
            foreach ($item in $step.PSObject.Properties) {
                if ('Script', 'Hashes' -cnotcontains $item.Name) { $values[$item.Name] = $item.Value }
            }
            $global:LASTEXITCODE = 1
            & ($stage + '\' + $entry) @values | Out-Null
            $code = $LASTEXITCODE
        } else { $code = 3 }
    }
    catch { $code = 1 }
    foreach ($copy in $copies) {
        try { [IO.File]::SetAttributes($copy, 'Normal'); [IO.File]::Delete($copy) } catch { }
    }
    foreach ($folder in $stage, $base, $parent) { try { [IO.Directory]::Delete($folder) } catch { } }
    return $code
}
$failed = 0
$known = @('power-ac', 'network-card-power', 'tv-discovery-firewall', 'direct-channel-firewall')
$asked = @('__GRANTS__' -split ',' | Where-Object { $_ })
$grants = @($asked | Where-Object { $known -ccontains $_ })
if ($grants.Count -ne $asked.Count) { $failed = $failed -bor 16 }
$powercfg = [Environment]::SystemDirectory + '\powercfg.exe'
if ($grants -ccontains 'power-ac') {
    & $powercfg /change standby-timeout-ac 0
    if ($LASTEXITCODE -ne 0) { $failed = $failed -bor 1 }
    & $powercfg /change hibernate-timeout-ac 0
    if ($LASTEXITCODE -ne 0) { $failed = $failed -bor 1 }
}
if ($grants -ccontains 'network-card-power') {
    try {
        $class = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e972-e325-11ce-bfc1-08002be10318}'
        foreach ($adapter in @(Get-NetAdapter -Physical -ErrorAction Stop)) {
            foreach ($key in @(Get-ChildItem -LiteralPath $class -ErrorAction SilentlyContinue)) {
                $id = (Get-ItemProperty -LiteralPath $key.PSPath -Name NetCfgInstanceId -ErrorAction SilentlyContinue).NetCfgInstanceId
                if ($id -eq $adapter.InterfaceGuid) {
                    Set-ItemProperty -LiteralPath $key.PSPath -Name PnPCapabilities -Value 24 -Type DWord -ErrorAction Stop
                }
            }
        }
    }
    catch { $failed = $failed -bor 2 }
}
if ($grants -ccontains 'tv-discovery-firewall') {
    try {
        Get-NetFirewallRule -Name 'UniOver-SSDP-In' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction Stop
        New-NetFirewallRule -Name 'UniOver-SSDP-In' -DisplayName 'uniover descoberta da TV (SSDP)' -Direction Inbound -Protocol UDP -LocalPort 1900 -Action Allow -Profile Private,Domain -RemoteAddress LocalSubnet -ErrorAction Stop | Out-Null
    }
    catch { $failed = $failed -bor 4 }
}
$program = '__AGENT_PYTHON__'
$directRule = '__DIRECT_RULE__'
if ($program -and $grants -ccontains 'direct-channel-firewall') {
    try {
        Get-NetFirewallRule -Name $directRule -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction Stop
        New-NetFirewallRule -Name $directRule -DisplayName 'uniover canal direto com o celular' -Direction Inbound -Protocol UDP -Program $program -Action Allow -Profile Private,Domain -RemoteAddress LocalSubnet -ErrorAction Stop | Out-Null
        foreach ($rule in @(Get-NetFirewallRule -Direction Inbound -Action Block -ErrorAction SilentlyContinue)) {
            if ($rule.Name -notlike 'UDP Query User{*' -or [int]$rule.Profile -eq 4) { continue }
            $blocked = [string]($rule | Get-NetFirewallApplicationFilter -ErrorAction Stop).Program
            if ([Environment]::ExpandEnvironmentVariables($blocked) -ieq $program) { $rule | Remove-NetFirewallRule -ErrorAction Stop }
        }
    }
    catch { $failed = $failed -bor 8 }
}
$presence = '__PRESENCE__'
if ($presence) { switch (Invoke-PinnedStep $presence) { 0 { $failed += 256 } 3 { $failed += 512 } } }
$desktop = '__DESKTOP__'
if ($desktop) {
    switch (Invoke-PinnedStep $desktop) { 0 { $failed += 32 } 3 { $failed += 64 } 4 { $failed += 128 } 5 { $failed += 160 } }
}
exit $failed
'@
    # O caminho entra como texto entre aspas simples, escapado pelo proprio PowerShell (as aspas curvas tambem fecham texto).
    $directRule = 'UniOver-Direct-UDP-In-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $names = [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($Grants -join ',')
    $elevated = $elevated.Replace('__GRANTS__', $names).Replace('__DESKTOP__', $Desktop).Replace('__PRESENCE__', $PresenceStep).Replace('__DIRECT_RULE__', $directRule).Replace('__AGENT_PYTHON__', [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($AgentPython))
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($elevated))
    # Tambem o PowerShell que sobe elevado vem de um caminho absoluto, nunca do PATH.
    $systemShell = [Environment]::SystemDirectory + '\WindowsPowerShell\v1.0\powershell.exe'
    return $systemShell, @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'), $encoded
}

function Limit-AdministratorSteps([string]$AgentPython, [string[]]$Grants, [string]$Desktop, [string]$PresenceStep) {
    # O Windows aceita 32.767 caracteres na linha inteira; acima disso nem os ajustes do sistema comecariam. Enquanto ela nao
    # couber, sai um servico opcional por vez: o acesso antes do logon, a presenca (os dois levam o endereco da API, que pode
    # ser longo) e a tela de bloqueio. Devolve os dois passos que ficam; os ajustes do sistema nunca saem.
    foreach ($service in @('prelogon-access', 'presence-service', 'secure-desktop-service')) {
        $systemShell, $options, $encoded = Get-AdministratorCommand $AgentPython $Grants $Desktop $PresenceStep
        $length = ('"' + $systemShell + '" ' + (($options + '-EncodedCommand', $encoded) -join ' ')).Length
        if ($length -le 32700) { break }
        if ($service -ceq 'prelogon-access') {
            if (-not $script:prelogonReady) { continue }
            $step = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Desktop)) | ConvertFrom-Json
            foreach ($name in @('PrelogonHandoff', 'PrelogonApi', 'PrelogonAgent')) { $step.PSObject.Properties.Remove($name) }
            $Desktop = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $step -Compress)))
            $script:prelogonReady = $false
        }
        elseif ($service -ceq 'presence-service') {
            if (-not $PresenceStep) { continue }
            $PresenceStep = ''
            $script:presenceLine = 'O servico de presenca nao foi instalado agora e ficou como estava (veja instalacao.log).'
        }
        else {
            if (-not $Desktop) { continue }
            $Desktop = ''
            $script:desktopLine = 'O controle na tela de bloqueio nao foi instalado agora e ficou como estava (veja instalacao.log).'
        }
        Remove-PresenceHandoff $service
        Write-InstallLog "$service fora do pedido de administrador: a linha de comando teria $length caracteres e o Windows aceita 32767."
    }
    return $Desktop, $PresenceStep
}

function Set-SystemSettings([string]$AgentPython, [string[]]$Grants = @('power-ac', 'network-card-power', 'tv-discovery-firewall', 'direct-channel-firewall'), [string]$Desktop = '', [string]$PresenceStep = '') {
    # Devolve uma linha sobre os ajustes; as dos servicos ficam em $script:presenceLine e $script:desktopLine.
    $nothing = 'Nenhum ajuste do Windows foi pedido.'
    if (-not $Grants -and -not $Desktop -and -not $PresenceStep) { return $nothing }
    $systemShell, $options, $encoded = Get-AdministratorCommand $AgentPython $Grants $Desktop $PresenceStep
    # Os passos ja estao no texto. Daqui em diante $Desktop so diz se ha algum servico no pedido: com um, a espera tem prazo.
    $withDesktop = [bool]$Desktop
    $Desktop += $PresenceStep
    try {
        $process = Start-Process -FilePath $systemShell -Verb RunAs -WindowStyle Hidden -Wait:(-not $Desktop) -PassThru -ArgumentList ($options + '-EncodedCommand', $encoded)
    }
    catch {
        $script:adminDeclined = $true
        Write-InstallLog ('Passo de administrador recusado ou nao aberto; nada dele foi aplicado: ' + $_.Exception.Message)
        if ($PresenceStep) { $script:presenceLine = 'Sem a permissao de administrador, o servico de presenca ficou como estava.' }
        if ($withDesktop) { $script:desktopLine = 'Sem a permissao de administrador, o controle na tela de bloqueio ficou como estava.' }
        if (-not $Grants) { return $nothing }
        return 'Sem a permissao de administrador, o PC pode suspender e perder o Wi-Fi; rode de novo e aceite o aviso do Windows.'
    }
    $ended = $true
    if ($Desktop) {
        try {
            $left = $AdministratorWaitSeconds * 1000
            while ($left -gt 0 -and -not (Send-PresenceHandoff) -and -not $process.WaitForExit(250)) { $left -= 250 }
            $ended = $process.WaitForExit($left)
        } catch { $ended = $false }
    }
    if (-not $ended) {
        $script:adminPending = $true
        Write-InstallLog "O passo de administrador nao terminou em $AdministratorWaitSeconds s e segue sozinho; o resultado dele nao foi visto."
        if ($PresenceStep) { $script:presenceLine = 'O servico de presenca ainda nao terminou de ser instalado; se ele nao aparecer no app, rode o instalador de novo.' }
        if ($withDesktop) { $script:desktopLine = 'O controle na tela de bloqueio ainda nao terminou de ser instalado (pode haver uma janela aberta esperando voce).' }
        if (-not $Grants) { return $nothing }
        return 'O passo de administrador ainda nao terminou: nao foi possivel confirmar os ajustes de energia, rede e firewall.'
    }
    # Um codigo fora da soma das partes (processo encerrado a forca) nao prova nada: conta como falha de todas.
    $code = if ($null -eq $process.ExitCode) { -1 } else { [int]$process.ExitCode }
    $part = $code -band 224
    if ($code -lt 0 -or $code -gt 1023 -or @(32, 64, 128, 160) -notcontains $part) { $part = 0 }
    $presencePart = if ($code -lt 0 -or $code -gt 1023) { 0 } else { $code -band 768 }
    $code -= $part + $presencePart
    if ($PresenceStep) {
        $script:presenceLine = switch ($presencePart) {
            256 { 'O app mostra este PC ligado mesmo antes de alguem entrar no Windows.' }
            512 { 'Os arquivos do servico de presenca mudaram durante o pedido e nada dele foi instalado; rode o instalador de novo.' }
            default { 'O servico de presenca nao foi instalado agora e ficou como estava (veja instalacao.log).' }
        }
        Write-InstallLog $(if ($presencePart -eq 256) { 'Servico de presenca instalado.' } elseif ($presencePart) { $script:presenceLine } else { 'Servico de presenca com falha; o motivo fica em ' + (Join-Path $env:ProgramData 'UniOver\presence-install.log') + '.' })
    }
    if ($withDesktop) {
        $script:desktopLine = switch ($part) {
            32 { 'O controle funciona tambem na tela de bloqueio.' }
            64 { 'Os arquivos do controle na tela de bloqueio mudaram durante o pedido e nada dele foi instalado; rode o instalador de novo.' }
            128 { 'O controle na tela de bloqueio foi instalado, mas ainda nao confirmou que esta pronto; se ele nao funcionar, reinicie o PC.' }
            160 { 'O controle funciona tambem na tela de bloqueio. O acesso antes de entrar no Windows nao foi instalado agora e segue desligado (veja ProgramData\UniOver\prelogon-install.log).' }
            default { 'O controle na tela de bloqueio nao foi instalado agora e ficou como estava (veja instalacao.log).' }
        }
        Write-InstallLog $(if ($part -eq 32) { 'Servico da tela de bloqueio instalado.' } elseif ($part) { $script:desktopLine } else { 'Servico da tela de bloqueio com falha; o motivo fica em ' + (Join-Path $env:ProgramData 'UniOver\desktop-install.log') + '.' })
    }
    if (-not $Grants) { return $nothing }
    if ($code -ne 0) { Write-InstallLog ('Ajustes do sistema com falha (codigo ' + $code + ': 1 energia, 2 placa de rede, 4 regra da TV, 8 regra do canal direto, 16 permissao desconhecida recusada).') }
    if ($code -eq 8 -or ($code -eq 0 -and -not $AgentPython -and $Grants -ccontains 'direct-channel-firewall')) {
        return 'Ajustes do Windows aplicados; a regra do Firewall para o canal direto com o celular ficou de fora (veja instalacao.log).'
    }
    if ($code -eq 0) {
        if ($Grants.Count -lt 4) { return 'Ajustes do Windows da lista aplicados.' }
        return 'Energia, rede e firewall ajustados para o agente.'
    }
    return 'Alguns ajustes do sistema nao puderam ser aplicados; o agente funciona, mas o PC pode suspender ou perder o Wi-Fi.'
}

function Get-DesktopPlan([string]$Uv, [bool]$Prelogon) {
    # O que o passo de administrador precisa para o servico da tela de bloqueio, em base64. O agente confere antes quem pode
    # alterar o script e as pastas dele; recusado, o pedido sai so com os ajustes do sistema. Vazio: sem o servico.
    # Do que ele responde so entram os valores desta lista. O script, os hashes e o resumo do codigo saem do pacote
    # (Get-ReleaseInputs): um arquivo instalado que mudou nao passa, mesmo com um hash que combine com ele.
    # Com $Prelogon, a credencial do acesso antes do logon vai junto, como em Get-PresencePlan; sem ele, o agente nem a pede.
    $choice = @(if ($Prelogon) { '--prelogon' })
    $result = Invoke-Native { & $Uv run --no-sync --project $source --no-dev python -m uniover_agent.composition.secure_desktop @choice }
    if ($result.Code -eq 0 -and $result.Output -match '(?m)^UNIOVER-DESKTOP=([A-Za-z0-9+/]+={0,2})\r?$') {
        try {
            $plan = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) | ConvertFrom-Json
            $step = $script:releaseInputs + @{ Action = 'install'; Script = (Join-Path $source 'tools\install-desktop.ps1') }
            foreach ($name in @('Source', 'Uv', 'RequesterSid', 'UnlockDevice', 'UnlockKeys')) {
                if ($plan.PSObject.Properties[$name]) { $step[$name] = [string]$plan.$name }
            }
            $handoff = if ($plan.PSObject.Properties['PrelogonHandoff']) { [string]$plan.PrelogonHandoff }
            if ($handoff) { $script:presenceHandoff = @($script:presenceHandoff) + @{ Service = 'prelogon-access'; File = $handoff } }
            if ($Prelogon) {
                try {
                    if (-not $handoff) { throw ($result.Output -replace 'UNIOVER-DESKTOP=\S*', '').Trim() }
                    $step.PrelogonHandoff = Open-PresencePipe ([System.IO.File]::ReadAllBytes($handoff)) 'prelogon-access'
                    $step.PrelogonApi = [string]$plan.PrelogonApi
                    $step.PrelogonAgent = [string]$plan.PrelogonAgent
                    $script:prelogonReady = $true
                }
                catch { Write-InstallLog ('Acesso pela tela de entrada fora do pedido de administrador: ' + $_.Exception.Message) }
            }
            return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $step -Compress)))
        }
        catch { Write-InstallLog ('Resposta do agente sobre o servico fora do formato: ' + $_.Exception.Message) }
    }
    Write-InstallLog ('Servico da tela de bloqueio fora do pedido de administrador (codigo ' + $result.Code + '): ' + ($result.Output -replace 'UNIOVER-DESKTOP=\S*', ''))
    $script:desktopLine = 'O controle na tela de bloqueio nao foi instalado agora e ficou como estava (veja instalacao.log).'
    return ''
}

function Open-PresencePipe([byte[]]$Blob, [string]$Service) {
    # O token cifrado chega ao passo de administrador por um pipe so desta conta, dos administradores e do SYSTEM. Um caminho
    # deixaria aquele passo abrir um arquivo que esta conta nao alcanca; na linha de comando, o conteudo poderia ficar num
    # registro do Windows que outras contas leem. (O mesmo de presence_pipe.py.)
    $name = 'uniover-presence-' + [Guid]::NewGuid().ToString('N')
    $security = New-Object System.IO.Pipes.PipeSecurity
    foreach ($account in Get-FolderAccounts) {
        $sid = New-Object System.Security.Principal.SecurityIdentifier($account)
        $security.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($sid, 'FullControl', 'Allow')))
    }
    # No PowerShell 7 a ACL so entra por esta outra classe.
    # With one instance at most, both classes refuse a name that already exists. PipeOptions.FirstPipeInstance only
    # exists from .NET 8 on, so naming it fails on Windows PowerShell 5.1 and on PowerShell 7.2 and 7.3.
    $server = if ('System.IO.Pipes.NamedPipeServerStreamAcl' -as [type]) {
        [System.IO.Pipes.NamedPipeServerStreamAcl]::Create($name, 'Out', 1, 'Byte', 'Asynchronous', 0, $Blob.Length, $security)
    } else {
        New-Object System.IO.Pipes.NamedPipeServerStream($name, 'Out', 1, 'Byte', 'Asynchronous', 0, $Blob.Length, $security)
    }
    $script:presencePipe = @($script:presencePipe | Where-Object { $_ }) + @{ Service = $Service; Server = $server; Blob = $Blob; Sent = $false; Wait = $server.BeginWaitForConnection($null, $null) }
    return '\\.\pipe\' + $name
}

function Send-PresenceHandoff {
    # Entrega o token assim que o passo de administrador se conecta. Verdadeiro quando nao ha mais nada a entregar.
    $waiting = @($script:presencePipe | Where-Object { $_ -and -not $_.Sent })
    if (-not $waiting) { return $true }
    $pipe = $waiting | Where-Object { $_.Wait.IsCompleted } | Select-Object -First 1
    if (-not $pipe) { return $false }
    $pipe.Sent = $true
    try {
        $pipe.Server.EndWaitForConnection($pipe.Wait)
        $pipe.Server.Write($pipe.Blob, 0, $pipe.Blob.Length)
    }
    catch { Write-InstallLog ('A passagem do token de presenca falhou: ' + $_.Exception.GetBaseException().GetType().Name) }
    return $waiting.Count -eq 1
}

function Get-PresencePlan([string]$Uv) {
    # O mesmo de Get-DesktopPlan para o servico de presenca. O token dele nao vem na resposta: o agente o deixa ja cifrado
    # num arquivo que so esta conta, os administradores e o SYSTEM leem, e so o caminho chega aqui. Lido com os direitos desta
    # conta, ele segue pelo pipe; quem chama apaga o arquivo.
    $result = Invoke-Native { & $Uv run --no-sync --project $source --no-dev uniover-agent presence plan }
    if ($result.Code -eq 0 -and $result.Output -match '(?m)^UNIOVER-PRESENCE=([A-Za-z0-9+/]+={0,2})\r?$') {
        try {
            $plan = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) | ConvertFrom-Json
            $script:presenceHandoff = @($script:presenceHandoff) + @{ Service = 'presence-service'; File = [string]$plan.Handoff }
            $step = $script:releaseInputs + @{ Action = 'install'; Script = (Join-Path $source 'tools\install-presence.ps1') }
            foreach ($name in @('Source', 'Uv', 'ApiUrl', 'AgentId')) { $step[$name] = [string]$plan.$name }
            $step.Handoff = Open-PresencePipe ([System.IO.File]::ReadAllBytes([string]$plan.Handoff)) 'presence-service'
            if ($plan.PSObject.Properties['AllowInsecure']) { $step.AllowInsecure = $true }
            return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $step -Compress)))
        }
        catch { Write-InstallLog ('Resposta do agente sobre a presenca fora do formato: ' + $_.Exception.Message) }
    }
    Write-InstallLog ('Servico de presenca fora do pedido de administrador (codigo ' + $result.Code + '): ' + ($result.Output -replace 'UNIOVER-PRESENCE=\S*', ''))
    $script:presenceLine = 'O servico de presenca nao foi instalado agora e ficou como estava (veja instalacao.log).'
    return ''
}

function Remove-PresenceHandoff([string]$Service = '') {
    # O token cifrado nunca passa do pedido: aceito, recusado ou fora do prazo, o pipe, o arquivo e a pasta dele saem aqui.
    # Com $Service, so os daquele servico, que ficou fora do pedido.
    $leaving = { $_ -and (-not $Service -or $_.Service -ceq $Service) }
    $staying = { $_ -and $Service -and $_.Service -cne $Service }
    foreach ($pipe in @($script:presencePipe | Where-Object $leaving)) { $pipe.Server.Dispose() }
    $script:presencePipe = @($script:presencePipe | Where-Object $staying)
    $handoffs = @($script:presenceHandoff | Where-Object $leaving)
    $script:presenceHandoff = @($script:presenceHandoff | Where-Object $staying)
    foreach ($handoff in $handoffs) {
        try {
            $file = Assert-InsideRoot $handoff.File ([System.IO.Path]::GetTempPath())
            [System.IO.File]::Delete($file)
            [System.IO.Directory]::Delete([System.IO.Path]::GetDirectoryName($file))
        }
        catch { Write-InstallLog ('A passagem do token de presenca nao saiu: ' + $_.Exception.GetBaseException().GetType().Name) }
    }
}

function Write-InstallLog([string]$Message) {
    # Os detalhes tecnicos (para quem for ajudar) ficam em logs\instalacao.log; a pessoa so ve frases simples.
    try {
        $logs = Join-Path $base 'logs'
        New-Item -ItemType Directory -Path $logs -Force | Out-Null
        $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture)
        [System.IO.File]::AppendAllText((Join-Path $logs 'instalacao.log'), ($stamp + ' ' + $Message + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    }
    catch { }
}

function Test-InstallFolder([string]$Full) {
    # Recusa, com uma frase que a pessoa entende, a pasta em que o UniOver nao funcionaria bem: de rede, de disco removivel,
    # protegida pelo Windows (exigiria administrador a cada atualizacao), longa demais (o Windows limita o caminho a 260
    # caracteres e as dependencias do programa sao fundas), sem espaco ou sem permissao de escrita.
    $root = [System.IO.Path]::GetPathRoot($Full)
    if (-not $root -or $root.StartsWith('\\')) {
        throw 'Escolha uma pasta num disco do proprio computador (nao uma pasta de rede).'
    }
    $drive = New-Object System.IO.DriveInfo($root)
    if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) {
        throw 'Escolha uma pasta num disco do computador: um pen drive ou disco removivel pode ser desconectado e o UniOver pararia.'
    }
    foreach ($protected in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:SystemRoot)) {
        if ($protected -and $Full.StartsWith($protected, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'O Windows protege essa pasta. Escolha outra, por exemplo uma pasta dentro do seu usuario ou em outro disco.'
        }
    }
    if ($Full.Length -gt 80) {
        throw 'O caminho dessa pasta e longo demais. Escolha uma pasta mais curta.'
    }
    if ($drive.AvailableFreeSpace -lt 1GB) {
        throw 'Nao ha espaco livre suficiente nesse disco (o UniOver precisa de cerca de 1 GB).'
    }
    # A pasta nasce com a ACL final, e as de cima que faltarem tambem. Uma que ja existia (ou que outra conta criou agora) e
    # fechada e so vale vazia; tudo e conferido de novo depois.
    Assert-ClosedPath $Full
    Assert-FreeFolder $Full
    try { [void][System.IO.Directory]::CreateDirectory($Full, (New-InstallAcl)) }
    catch { throw 'Nao consigo gravar nessa pasta. Escolha outra.' }
    Protect-InstallFolder $Full
    # `x` so da a conferencia uma pasta abaixo: assim a propria pasta entra nela.
    Assert-ClosedPath (Join-Path $Full 'x')
    Assert-FreeFolder $Full
    try {
        $probe = Join-Path $Full '.escrita'
        [System.IO.File]::WriteAllText($probe, 'ok')
        Remove-Item -LiteralPath $probe -Force
    }
    catch {
        throw 'Nao consigo gravar nessa pasta. Escolha outra.'
    }
}

function Resolve-InstallFolder([string]$Path) {
    # O UniOver sempre fica numa pasta propria chamada UniOver: se a pessoa escolheu "D:\Programas", fica em
    # "D:\Programas\UniOver" (nunca espalha arquivos soltos numa pasta que ela usa para outras coisas).
    $full = [System.IO.Path]::GetFullPath($Path.Trim().Trim('"'))
    if ((Split-Path $full -Leaf) -ne 'UniOver') { $full = Join-Path $full 'UniOver' }
    if ($full -ieq $anchor) { return $anchor }
    # Uma pasta de rede fica para a recusa de Test-InstallFolder.
    if (-not $full.StartsWith('\\') -and (Test-SyncedFolder $full)) {
        Write-SyncedFolder
        return $anchor
    }
    Test-InstallFolder $full
    return $full
}

function Assert-FreeFolder([string]$Path) {
    # Uma pasta que ja existe so serve se for desta conta e estiver vazia.
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return }
    if (-not (Test-OwnFolder $Path)) { throw 'Essa pasta pertence a outra conta deste computador. Escolha outra.' }
    if (@(Get-ChildItem -LiteralPath $Path -Force).Count -gt 0) { throw 'Essa pasta ja tem arquivos. Escolha uma pasta nova ou vazia.' }
}

function Write-SyncedFolder {
    $said = "A pasta escolhida esta sincronizada com a nuvem, e o UniOver nao pode funcionar nela. Ele vai ficar em $anchor."
    Write-Host $said
    Write-InstallLog $said
}

function Exit-SyncedFolder {
    # A instalacao atual esta numa pasta sincronizada: o agente dela para e nada de la volta a abrir. A pasta fica como esta, e
    # nada dela e copiado: a configuracao tambem pode ter sido trocada. O PC pede para ser ligado a conta de novo.
    Set-Layout $anchor
    Write-SyncedFolder
    Stop-Agent
    Remove-Item -LiteralPath $pointerFile -Force
    Remove-FolderShortcuts $existingBase
    $script:existingBase = Get-ExistingBase
}

function Initialize-InstallFolder {
    # Primeira instalacao: usa -InstallDir ou a pasta padrao. Reinstalacao: mantem a pasta que ja existe (mudar de
    # pasta exige remover antes; mover um programa em uso e pareamento no meio de uma atualizacao nao vale o risco).
    New-Item -ItemType Directory -Path $anchor -Force | Out-Null
    if (Test-SyncedFolder $anchor) {
        $script:folderRefused = $true
        Set-Layout $anchor
        throw "A pasta $anchor esta sincronizada com a nuvem, e o UniOver nao pode funcionar nela. Desligue a sincronizacao dela e tente de novo."
    }
    if ($existingBase -and $existingBase -ne $anchor -and (Test-SyncedFolder $existingBase)) { Exit-SyncedFolder }
    if ($existingBase) {
        # Uma pasta escolhida por uma versao antiga pode ter ficado aberta a outros usuarios: a reinstalacao a fecha.
        if ($existingBase -ne $anchor) {
            try { Protect-InstallFolder $existingBase }
            catch {
                # Para aqui: nada dessa pasta e lido, gravado ou iniciado, nem pela tarefa que uma falha religa. O registro e a
                # pagina ficam na pasta fixa; sem a pagina na pasta do ponteiro, a janela do instalador manda ler o registro.
                $script:folderRefused = $true
                Set-Layout $anchor
                Write-InstallLog ('Nao consegui restringir a pasta de instalacao: ' + $_.Exception.Message)
                throw 'Essa pasta pertence a outra conta deste computador. Escolha outra.'
            }
            # Recusar aqui deixaria o PC na versao antiga, na mesma pasta: a reinstalacao segue e isto fica no registro.
            try { Assert-ClosedPath $existingBase }
            catch { Write-InstallLog 'A pasta atual foi mantida, mas uma pasta acima dela esta aberta a outras contas deste computador.' }
        }
        if ($InstallDir) { Write-InstallLog 'Ja existe uma instalacao: a pasta pedida foi ignorada e a atual foi mantida.' }
        Set-InstalledNames
        return
    }
    # Sem -InstallDir fica na pasta padrao, sem perguntar: cada janela a mais e um passo que a pessoa nao precisava dar.
    # Escolher outra pasta e a opcao avancada (-InstallDir), como no ADR da instalacao por usuario.
    $wanted = $InstallDir
    if (-not $wanted) { return }
    $final = Resolve-InstallFolder $wanted
    if ($final -ne $anchor) {
        [System.IO.File]::WriteAllText($pointerFile, $final, [System.Text.UTF8Encoding]::new($false))
        Set-Layout $final
    }
}

function Get-BaseConfig {
    # O que o instalador grava no agent.toml: o endereco da API e o ramo de que o UniOver se atualiza (so main ou develop;
    # outro valor deixa o padrao do programa).
    $values = @{ api_url = $ApiUrl }
    if ($Ref -in @('main', 'develop', 'homolog')) { $values['update_channel'] = $Ref }
    return $values
}

function Invoke-Prepare([string]$Uv) {
    # --frozen: instala exatamente o que o uv.lock diz, sem reescreve-lo nem reclamar se uma versao nova do uv o veria
    # diferente (o --locked faria o PC falhar por isso). A saida vai para o registro.
    Invoke-UvSync 'uv sync' 'Nao consegui preparar o UniOver neste computador.' { & $Uv sync --frozen --project $source --no-dev }
}

function Test-Candidate([string]$Uv, [string]$Candidate) {
    # Ensaio da versao nova ANTES da troca: o ambiente dela fica ao lado (app.new.venv, descartavel) e o programa que ja
    # funciona nao e tocado. Falhou: a instalacao atual segue como estava.
    $candidateEnvironment = $Candidate + '.venv'
    $saved = $env:UV_PROJECT_ENVIRONMENT
    try {
        Remove-InstallFolder $candidateEnvironment
        $env:UV_PROJECT_ENVIRONMENT = $candidateEnvironment
        Invoke-UvSync 'uv sync da candidata' 'Nao consegui preparar a versao nova do UniOver.' { & $Uv sync --frozen --project $Candidate --no-dev }
        $result = Invoke-Native { & $Uv run --no-sync --project $Candidate --no-dev python -m uniover_agent.selfcheck }
        if ($result.Code -ne 0) {
            Write-InstallLog ('auto-diagnostico da candidata falhou (codigo ' + $result.Code + '): ' + $result.Output)
            throw 'A versao baixada nao funciona neste computador. A instalacao atual ficou como estava; tente de novo mais tarde.'
        }
    }
    finally {
        $env:UV_PROJECT_ENVIRONMENT = $saved
        Remove-InstallFolder $candidateEnvironment
    }
}

function Invoke-SelfCheck([string]$Uv) {
    $result = Invoke-Native { & $Uv run --no-sync --project $source --no-dev python -m uniover_agent.selfcheck }
    if ($result.Code -ne 0) {
        Write-InstallLog ('auto-diagnostico da versao falhou (codigo ' + $result.Code + '): ' + $result.Output)
        throw 'A versao baixada nao funciona neste computador. A instalacao anterior, se havia, volta a funcionar; tente de novo mais tarde.'
    }
}

function Write-InstallDiagnosis([string]$Uv) {
    try {
        $result = Invoke-Native { & $Uv run --no-sync --project $source --no-dev uniover-agent diagnose }
        Write-InstallLog ('Exame final da instalacao (codigo ' + $result.Code + '):' + [Environment]::NewLine + $result.Output)
    }
    catch { }
}

function Grant-PhoneFiles([string]$Uv, [object[]]$Shown) {
    # Os arquivos pelo celular, que a lista da pagina mostrou: valem daqui em diante para a conta que ligou este PC. Com o
    # aviso do Windows recusado, nada e dado e cada aparelho segue perguntado neste PC. O agente nunca passa por cima de quem
    # ja os desligou.
    if ($script:adminDeclined -or $Shown.Id -cnotcontains 'phone-files') { return }
    Invoke-NativeLive { & $Uv run --no-sync --project $source --no-dev uniover-agent pc-files grant }
    if ($LASTEXITCODE -ne 0) { Write-InstallLog 'A permissao dos arquivos pelo celular nao foi gravada; cada aparelho sera perguntado neste PC.' }
}

function Invoke-AutomaticInstall {
    # Um link, um QR: depois da aprovacao no celular e do aviso do Windows, o resto termina sozinho. A pagina de andamento
    # mora na pasta de instalacao: ela e decidida antes de a pagina abrir (sem pergunta: a padrao ou -InstallDir).
    Initialize-InstallFolder
    $script:currentStep = 'prepare'
    Show-Step 'prepare' 'Preparando a lista do que o Windows vai pedir. Ela aparece aqui antes do aviso.'
    Open-Page
    $off = @($(if ($Presence -ne 'on') { 'presence-service' }), $(if ($SecureDesktop -ne 'on') { 'secure-desktop-service' }))
    $grants = @(Read-WindowsGrants | Where-Object { $off -cnotcontains $_.Id })
    if ($grants.Id -cnotcontains 'secure-desktop-service') { $grants = @($grants | Where-Object { $_.Id -cne 'prelogon-access' }) }
    $consent = Get-ConsentText $grants $true
    if ($consent) { $consent += '&Eacute; um aviso s&oacute;, depois que o seu celular aprovar este PC. ' }
    Show-Step 'prepare' ($consent + (Get-ConsentText $grants $false) + 'Preparando este computador. Na primeira vez leva alguns minutos; em seguida aparece aqui um QR para o seu celular.')

    # O unico pedido de administrador vem depois do QR (os valores da trava vem da API) e antes da busca da TV (que precisa
    # da regra do Firewall). Nenhuma atualizacao pede de novo.
    New-Item -ItemType Directory -Path $base -Force | Out-Null
    $uv = Find-Uv
    $agentPython = if ($grants.Id -ccontains 'direct-channel-firewall') { Find-AgentPython $uv }

    # O instalador e um caminho manual de recuperacao: pare o supervisor antigo antes de mover
    # qualquer pasta que ele possa estar usando. A auto-atualizacao usa o lancador estavel acima.
    Stop-Agent
    Move-LegacyLayout
    Write-Readme
    $env:UNIOVER_CONFIG_FILE = $config
    $env:UNIOVER_HOME = $base
    # O ambiente Python fica FORA da pasta do agente e o uv roda com --project: assim a
    # auto-atualizacao consegue trocar a pasta do agente por renomeacao (pasta em uso nao troca).
    $env:UV_PROJECT_ENVIRONMENT = Join-Path $base 'runtime\venv'

    # A instalacao que existia, se havia, fica em app.previous (a troca e feita dentro de Get-AgentSource, so depois de o
    # pacote novo estar inteiro): se este processo cair, ainda ha para onde voltar.
    Backup-Environment
    Get-AgentSource $source { param($Candidate) Test-Candidate $uv $Candidate }
    Set-StartupNames
    Write-StartMenuShortcut
    Remove-Item -LiteralPath (Join-Path $base 'update-trial.txt') -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $base 'runtime\update-trial.txt') -Force -ErrorAction SilentlyContinue
    # Uma instalacao nova volta ao layout de sempre (`app`): o ponteiro de uma versao preparada de antes nao vale mais.
    foreach ($stale in @('current.json', 'prepared.json')) { Remove-Item -LiteralPath (Join-Path $base ('runtime\' + $stale)) -Force -ErrorAction SilentlyContinue }
    Set-ConfigValues $config (Get-BaseConfig)

    Invoke-Prepare $uv
    Confirm-AgentPython $agentPython

    # A versao instalada se examina antes de seguir: se ela nao carrega neste computador, para aqui com uma frase simples.
    Invoke-SelfCheck $uv

    # O adb (lista de apps da TV, abrir app, digitar) entra sozinho. Sem ele o controle funciona e o app explica o que falta.
    $adb = Install-Adb
    if (-not $adb) { Write-InstallLog 'Seguindo sem o adb: a lista de apps da TV fica para depois.' }

    # 1. Liga este PC a conta: a pagina mostra o QR, o celular (ja com a conta aberta) aprova. Ja pareado: nao pede de novo.
    # A pagina ja esta aberta: o agente so a reescreve (--no-browser evita uma segunda aba).
    $script:currentStep = 'phone'
    Show-Step 'phone' 'Quase l&aacute;: o QR para o seu celular aparece aqui em instantes.'
    Invoke-NativeLive { & $uv run --no-sync --project $source --no-dev uniover-agent pair --if-needed --no-browser --installing }
    if ($LASTEXITCODE -ne 0) {
        Write-InstallLog "pair terminou com codigo $LASTEXITCODE"
        throw 'Este computador nao foi ligado a sua conta: o codigo venceu ou foi recusado. Abra o conector de novo para ganhar um codigo novo.'
    }

    # 1b. O unico pedido de administrador (UAC): os ajustes do Windows e os servicos. A pagina mostra antes
    # exatamente o que vai nele. Recusado ou com erro, a instalacao segue e nao pergunta de novo.
    $script:desktopLine = $script:presenceLine = $desktop = $presenceStep = ''
    $script:presenceHandoff = @(); $script:presencePipe = @(); $script:prelogonReady = $false
    try {
        if (@($grants | Where-Object { $serviceGrants -ccontains $_.Id })) { Show-Step 'phone' 'Celular ligado. Preparando o pedido de permiss&atilde;o do Windows.' }
        if ($grants.Id -ccontains 'secure-desktop-service') { $desktop = Get-DesktopPlan $uv ($grants.Id -ccontains 'prelogon-access') }
        if ($grants.Id -ccontains 'presence-service') { $presenceStep = Get-PresencePlan $uv }
        $settings = @($grants | Where-Object { $_.Administrator -and $serviceGrants -cnotcontains $_.Id } | ForEach-Object { $_.Id })
        # Antes de a pagina mostrar a lista: o que nao cabe no pedido tambem sai dela.
        $desktop, $presenceStep = Limit-AdministratorSteps $agentPython $settings $desktop $presenceStep
        $grants = @($grants | Where-Object { ($desktop -or $_.Id -cne 'secure-desktop-service') -and ($presenceStep -or $_.Id -cne 'presence-service') -and ($script:prelogonReady -or $_.Id -cne 'prelogon-access') })
        $consent = Get-ConsentText $grants $true
        if ($consent) { Show-Step 'phone' ($consent + 'Aceite o aviso que vai aparecer agora; depois dele, este passo pode levar alguns minutos.') }
        # O que o passo muda fica guardado antes, para a remocao devolver. Se ele ainda nao terminou, o guardado fica inteiro.
        Save-PowerRecord $anchor @($settings)
        $script:adminPending = $script:adminDeclined = $false
        $system = Set-SystemSettings $agentPython $settings $desktop $presenceStep
    }
    finally { Remove-PresenceHandoff }
    if (-not $script:adminPending) { Limit-PowerRecord $anchor }
    Grant-PhoneFiles $uv $grants

    # 2. Acha a TV na rede (o agente grava tipo, endereco e identificador no agent.toml) e, na Samsung, pede o "Permitir"
    # na tela da TV. Na Android TV o codigo que a TV mostra e digitado no app do celular: nenhuma janela no PC.
    $script:currentStep = 'tv'
    Show-Step 'tv' 'Procurando a TV na rede. Deixe a TV ligada.'
    $findArguments = @('run', '--no-sync', '--project', $source, '--no-dev', 'uniover-agent', 'tv-find')
    if ($tvKindGiven) {
        $findArguments += @('--kind', $TvKind)
    }
    Invoke-NativeLive { & $uv @findArguments }
    $tvFound = ($LASTEXITCODE -eq 0)
    $tvState = Get-TvState $false 0 ''
    if ($tvFound) {
        $kind = Get-ConfigValue $config 'tv_kind'
        if ($kind -eq 'samsung') {
            Show-Step 'tv' 'TV encontrada. Na tela da TV, escolha Permitir.'
        }
        Invoke-NativeLive { & $uv run --no-sync --project $source --no-dev uniover-agent tv-pair --if-needed --installing --code-on-phone }
        $tvState = Get-TvState $true $LASTEXITCODE $kind
    }

    # 3. O agente passa a iniciar com o Windows, sem janela, sem perguntar, e ja comeca agora.
    $script:currentStep = 'ready'
    Show-Step 'ready' 'Deixando tudo pronto para iniciar sozinho com o Windows.'
    Write-AgentLauncher
    Register-AgentTask
    Cleanup-OldStartupShortcuts
    Start-AgentTask

    # Chegou aqui: versao nova instalada, ambiente preparado, pareamento feito. O ambiente guardado pode sair.
    Remove-EnvironmentBackup
    # Um exame final da instalacao fica no registro, para quem for ajudar saber como ela ficou.
    Write-InstallDiagnosis $uv

    $tvLine = switch ($tvState) {
        'paired' { '  - A TV foi encontrada e ligada ao UniOver.' }
        'phone' { '  - A TV foi encontrada; o codigo dela e digitado no app do celular.' }
        'permission' { '  - A TV foi encontrada, mas falta escolher Permitir na tela dela (no celular, abra a TV e toque em Pedir Agora).' }
        default { '  - A TV ainda nao esta ligada (abra o conector de novo com a TV ligada).' }
    }
    $summary = @(
        'Pronto. O que foi feito:',
        "  - O UniOver foi instalado em $base e se atualiza sozinho.",
        "  - $system",
        $(if ($script:presenceLine) { '  - ' + $script:presenceLine }),
        $(if ($script:desktopLine) { '  - ' + $script:desktopLine }),
        $tvLine,
        $(if ($adb) { '  - A lista de apps da TV esta disponivel.' } else { '  - A lista de apps da TV fica para depois (abra o conector de novo com internet).' }),
        '  - Ele inicia sozinho quando voce entra no Windows, sem nenhuma janela.',
        ('  - O que ele faz e o que da errado fica anotado em ' + (Join-Path $base 'logs')),
        'Para desligar o UniOver, rode o comando abaixo (suas configuracoes ficam guardadas):',
        ('  powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm ' + $installerUrl + '))) -Uninstall"')
    )
    foreach ($line in @($summary | Where-Object { $_ })) { Write-Host $line; Write-InstallLog $line }

    Show-TvOutcome $tvState
}

# A lista fechada das permissoes, com os mesmos nomes e textos de tools\windows-permissions.json (um teste confere). Vale
# inteira quando o manifesto falta ou esta quebrado; um nome fora dela nunca chega ao passo elevado.
$windowsGrants = [ordered]@{
    'power-ac' = 'n&atilde;o suspender o PC na tomada, para ele responder ao celular a qualquer hora'
    'network-card-power' = 'manter a placa de rede ligada, para o Wi-Fi n&atilde;o cair'
    'tv-discovery-firewall' = 'achar a TV na rede (uma regra no Firewall para a resposta da TV, s&oacute; na sua rede local, privada ou de dom&iacute;nio)'
    'direct-channel-firewall' = 'deixar o celular falar direto com este PC, para o controle responder mais r&aacute;pido (uma regra no Firewall para o Python que o UniOver usa, s&oacute; na sua rede local, privada ou de dom&iacute;nio)'
    'presence-service' = 'informar ao app que o PC est&aacute; ligado, mesmo sem ningu&eacute;m conectado ao Windows (n&atilde;o v&ecirc; tela nem arquivos)'
    'secure-desktop-service' = 'mostrar e controlar este PC pelo celular tamb&eacute;m na tela de bloqueio e nos avisos de administrador (um servi&ccedil;o do UniOver no Windows)'
    'prelogon-access' = 'deixar pronto, mas desligado, o acesso pelo celular antes de algu&eacute;m entrar no Windows (um servi&ccedil;o do UniOver e uma regra no Firewall, que s&oacute; funcionam depois de ligados)'
    'phone-files' = 'deixar os celulares da conta que ligar este PC usarem os arquivos dele, sem perguntar de novo aqui: ver, trazer e enviar os da pasta uniover (em Downloads) e ver, trazer, enviar, organizar, renomear, copiar, mover e mandar para a Lixeira os da &Aacute;rea de trabalho, Documentos, Downloads, Imagens, M&uacute;sicas e V&iacute;deos (d&aacute; para desligar no &iacute;cone do UniOver)'
    'start-at-sign-in' = 'iniciar sozinho quando voc&ecirc; entra no Windows'
    'start-menu-entry' = 'criar o atalho do UniOver no menu Iniciar'
    'tray-notices' = 'mostrar os avisos no &iacute;cone do UniOver, perto do rel&oacute;gio'
}
# Os servicos vao no pedido como passos conferidos. Os itens da conta sao sempre criados, sem administrador.
$serviceGrants = @('presence-service', 'secure-desktop-service', 'prelogon-access')
$accountGrants = @('phone-files', 'start-at-sign-in', 'start-menu-entry', 'tray-notices')

function Get-GrantManifest {
    # O texto do manifesto da versao que vai ser instalada: do pacote que veio com o instalador ou, sem ele, do mesmo ramo
    # deste script. Nao usa a copia ja instalada: ela pode ser de outra versao.
    $path = 'apps/agent/tools/windows-permissions.json'
    if (-not $Package) {
        return Invoke-NetworkStep 'lista de permissoes' 'Nao consegui buscar a lista de permissoes.' {
            $reply = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Uri "https://raw.githubusercontent.com/n33miaz/uniover/$Ref/$path"
            return [System.Text.Encoding]::UTF8.GetString($reply.RawContentStream.ToArray())
        }
    }
    Add-Type -AssemblyName System.IO.Compression
    $bundle = New-Object System.IO.Compression.ZipArchive((New-Object System.IO.MemoryStream(, (Get-PackageBytes))))
    try {
        $entry = @($bundle.Entries | Where-Object { ($_.FullName -split '/', 2)[1] -ceq $path })[0]
        if (-not $entry) { throw 'o pacote nao traz a lista.' }
        $reader = New-Object System.IO.StreamReader($entry.Open(), [System.Text.Encoding]::UTF8)
        try { return $reader.ReadToEnd() } finally { $reader.Dispose() }
    }
    finally { $bundle.Dispose() }
}

function Read-WindowsGrants {
    # As permissoes que a pessoa ve e que o passo elevado aplica: a mesma lista, para as duas nunca divergirem.
    try {
        $entries = @((Get-GrantManifest | ConvertFrom-Json).grants)
        if ($entries.Count -eq 0) { throw 'lista vazia.' }
        $seen = @()
        $chosen = @()
        foreach ($entry in $entries) {
            if ($entry.id -isnot [string]) { throw 'entrada sem nome.' }
            if (@($windowsGrants.Keys) -cnotcontains $entry.id) {
                $shown = $entry.id -replace '[^A-Za-z0-9._-]', '?'
                Write-InstallLog ('Permissao desconhecida recusada: ' + $shown.Substring(0, [Math]::Min(60, $shown.Length)))
                continue
            }
            $enabled = if ($entry.PSObject.Properties['enabled']) { $entry.enabled } else { $true }
            $account = $accountGrants -ccontains $entry.id
            $valid = $entry.text -is [string] -and $entry.text.Trim() -and $enabled -is [bool] -and ($enabled -or -not $account) -and $entry.administrator -is [bool] -and $entry.administrator -ne $account
            if (-not $valid -or $seen -ccontains $entry.id) { throw ('entrada invalida ou repetida: ' + $entry.id) }
            $seen += $entry.id
            if ($enabled) { $chosen += [pscustomobject]@{ Id = $entry.id; Administrator = -not $account; Text = [System.Net.WebUtility]::HtmlEncode($entry.text.Trim()) } }
        }
        return $chosen
    }
    catch {
        Write-InstallLog ('Lista de permissoes ausente ou quebrada; usando a lista padrao: ' + $_.Exception.Message)
        return @($windowsGrants.Keys | ForEach-Object { [pscustomobject]@{ Id = $_; Administrator = $accountGrants -cnotcontains $_; Text = $windowsGrants[$_] } })
    }
}

function Get-ConsentText($Grants, [bool]$Administrator) {
    $texts = @($Grants | Where-Object { $_.Administrator -eq $Administrator } | ForEach-Object { $_.Text })
    if ($texts.Count -eq 0) { return '' }
    $list = if ($texts.Count -eq 1) { $texts[0] } else { ($texts[0..($texts.Count - 2)] -join '; ') + '; e ' + $texts[-1] }
    $lead = if ($Administrator) { 'O Windows vai pedir sua permiss&atilde;o para: ' } else { 'Na sua conta, sem pedir permiss&atilde;o, o UniOver tamb&eacute;m vai: ' }
    return $lead + $list + '. '
}

if ($automatic) {
    try {
        Invoke-AutomaticInstall
        exit 0
    }
    catch {
        # A frase para a pessoa e a da propria falha (todas as daqui sao simples); o detalhe tecnico vai para o registro.
        $reason = [System.Net.WebUtility]::HtmlEncode($_.Exception.Message)
        Write-Host ('Falha: ' + $_.Exception.Message)
        Write-InstallLog ('Falha: ' + $_.Exception.ToString())
        Restore-PreviousVersion
        Restore-RunningAgent
        $failedStep = if ($script:currentStep) { $script:currentStep } else { 'prepare' }
        Write-Page 'A conex&atilde;o n&atilde;o terminou' ($reason + ' Se n&atilde;o resolver, os detalhes ficaram no arquivo instalacao.log, na pasta do UniOver.') $failedStep 'bad' $false $true
        exit 1
    }
}

# --- Modo manual (-TvHost informado), pensado para um terminal visivel ------------------------------
# Qualquer falha daqui para baixo religa antes o agente que ja estava instalado e so entao encerra com o erro.
trap { Restore-PreviousVersion; Restore-RunningAgent; break }
Initialize-InstallFolder
$uv = Find-Uv
New-Item -ItemType Directory -Path $base -Force | Out-Null
Stop-Agent
Move-LegacyLayout
Write-Readme
$env:UNIOVER_CONFIG_FILE = $config
$env:UNIOVER_HOME = $base
$env:UV_PROJECT_ENVIRONMENT = Join-Path $base 'runtime\venv'

Backup-Environment
Get-AgentSource $source { param($Candidate) Test-Candidate $uv $Candidate }
Set-StartupNames
Write-StartMenuShortcut
Remove-Item -LiteralPath (Join-Path $base 'update-trial.txt') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $base 'runtime\update-trial.txt') -Force -ErrorAction SilentlyContinue
# Uma instalacao nova volta ao layout de sempre (`app`): o ponteiro de uma versao preparada de antes nao vale mais.
foreach ($stale in @('current.json', 'prepared.json')) { Remove-Item -LiteralPath (Join-Path $base ('runtime\' + $stale)) -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Path (Split-Path $config -Parent) -Force | Out-Null
$configLines = @()
foreach ($entry in (Get-BaseConfig).GetEnumerator()) { $configLines += ($entry.Key + ' = ' + ($entry.Value | ConvertTo-Json -Compress)) }
Write-Config $config $configLines

Write-Host 'Preparando o UniOver...'
Invoke-Prepare $uv
Invoke-SelfCheck $uv

Write-Host 'Ligando este computador a sua conta'
Write-Host 'O proximo comando mostrara um codigo e um desenho (QR). Abra o app UniOver e aprove.'
Invoke-NativeLive { & $uv --directory $source run --no-sync --no-dev uniover-agent pair }
if ($LASTEXITCODE -ne 0) {
    throw 'Este computador nao foi ligado a sua conta.'
}

# O pareamento preserva chaves locais; trocamos so os campos da TV para nunca guardar token aqui.
Set-ConfigValues $config @{ tv_kind = $TvKind; tv_host = $TvHost }

if ($TvKind -eq 'samsung') {
    Write-Host 'Aceite o aviso Permitir na TV Samsung quando ele aparecer.'
}
Invoke-NativeLive { & $uv --directory $source run --no-sync --no-dev uniover-agent tv-pair --kind $TvKind --host $TvHost }
if ($LASTEXITCODE -ne 0) {
    throw 'A TV nao foi ligada ao UniOver.'
}

$answer = Read-Host 'Fazer o UniOver iniciar sozinho quando voce entrar no Windows? (s/N)'
if ($answer -match '^[sS]') {
    Write-AgentLauncher
    Register-AgentTask
    Cleanup-OldStartupShortcuts
    Start-AgentTask
    Remove-EnvironmentBackup
    Write-InstallDiagnosis $uv
    Write-Host 'Pronto: o UniOver ja esta funcionando e vai iniciar sozinho.'
}
else {
    Remove-EnvironmentBackup
    Write-Host 'Ele nao vai iniciar sozinho. Para iniciar agora: uv run --no-dev uniover-agent run'
}
