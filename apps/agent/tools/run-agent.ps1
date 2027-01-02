# Supervisor atualizado junto com app. Somente ASCII: Windows PowerShell 5.1 le sem BOM como ANSI.
[CmdletBinding()]
param(
    # Pagina mostrada em Aplicativos instalados; a mesma do instalador (install-windows.ps1 -ApiUrl).
    [string]$AboutUrl = 'https://uniover.onrender.com',
    [string]$UninstallKeyName = 'UniOver',
    [string]$ProductName = 'uniover'
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
# A pasta fixa guarda o lancador e o ponteiro (location.txt) da pasta que a pessoa escolheu na instalacao; sem
# ponteiro valido, tudo fica na pasta fixa mesmo. O ponteiro e lido como UTF-8: o caminho pode ter acento.
$anchor = Join-Path $env:LOCALAPPDATA 'UniOver'
$base = $anchor
try {
    $chosen = ([System.IO.File]::ReadAllText((Join-Path $anchor 'location.txt'), [System.Text.Encoding]::UTF8) -split "`n")[0].Trim()
    if ($chosen -and [System.IO.Path]::IsPathRooted($chosen) -and (Test-Path -LiteralPath $chosen -PathType Container)) { $base = $chosen }
} catch { }
$source = Join-Path $base 'app'
$previous = Join-Path $base 'app.previous'
$runtime = Join-Path $base 'runtime'
$blocked = Join-Path $runtime '.blocked-versions'
$trial = Join-Path $runtime 'update-trial.txt'
$env:UNIOVER_HOME = $base
$env:UNIOVER_CONFIG_FILE = Join-Path $base 'config\agent.toml'
$env:UNIOVER_LOG_FILE = Join-Path $base 'logs\agent.log'
$env:UV_PROJECT_ENVIRONMENT = Join-Path $runtime 'venv'
$env:PYTHONUTF8 = '1'
# O agente sabe que tem um supervisor (o auto-reparo so pede reinicio a quem o atende).
$env:UNIOVER_SUPERVISED = '1'
# "<pid>:<hora de criacao>": o agente so devolve a prioridade normal ao supervisor que se declarou e nasceu nessa hora.
try { $env:UNIOVER_SUPERVISOR_PROCESS = ([string]$PID) + ':' + [System.Diagnostics.Process]::GetCurrentProcess().StartTime.ToFileTimeUtc() } catch { }
# O uv.lock manda em todo comando do uv deste supervisor: um `uv run` sem isto refaria a resolucao se achasse o lock
# "desatualizado" (um uv anterior a 0.9.8 nao entende o `exclude-dependencies` do pyproject e traria de volta o pacote
# `av`, uns 70 MB com bibliotecas GPL). O `uv sync --frozen` ja era assim; isto estende o mesmo a `uv run`.
$env:UV_FROZEN = '1'
# O grupo `dev` do pyproject (pytest, mypy, ruff...) e so do repositorio: no PC nunca entra. Cada `uv sync` e `uv run`
# deste supervisor leva `--no-dev` (aceito desde o uv 0.4; o sync e exato e ainda remove o que um ambiente antigo tenha
# do grupo). A variavel e so reforco: uv antigos a ignoram, por isso a flag vai em todo comando.
$env:UV_NO_DEV = '1'
# Bytecode compilado no preparo (`uv sync`): sem ele, a primeira partida depois de uma atualizacao ou de uma paginacao
# compila uns 800 modulos (medido: 4,4 s contra 1,1 s; ate 12 s no PC do dono). Custa +1,2 s no sync novo e +0,4 s no que
# nao muda nada; o codigo do proprio agente e compilado pelo auto-diagnostico da candidata, que importa tudo.
$env:UV_COMPILE_BYTECODE = '1'

# Partida pelo lancador (e nao um reinicio por atualizacao ou queda): CPU em classe alta ate o agente conectar.
$script:startTrigger = [string]$env:UNIOVER_START_TRIGGER
Remove-Item -LiteralPath 'Env:UNIOVER_START_TRIGGER' -ErrorAction SilentlyContinue
$script:startOpen = [bool]$script:startTrigger
$script:supervisorStart = Get-Date
if ($script:startOpen) {
    try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'High' } catch { }
    $env:UNIOVER_START_BOOST = '1'
}

function Get-WindowsStartupNames {
    # Os dois rotulos vivem no mesmo arquivo que o instalador e o agente Python leem.
    $names = @{ startup_app_name = 'uniover'; scheduled_task_name = 'uniover' }
    try {
        $file = Join-Path $source 'tools\windows-startup.json'
        $chosen = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        foreach ($key in @('startup_app_name', 'scheduled_task_name')) {
            $value = [string]$chosen.$key
            if ($value -and $value.Length -le 80 -and $value -notmatch '[\\/:*?"<>|\[\]''\x00-\x1F]' -and $value.Trim() -eq $value) {
                $names[$key] = $value
            }
        }
    } catch { }
    return $names
}

function Find-Uv {
    # O winget instala o uv em WinGet\Packages e so cria o atalho (Links) e o PATH para as sessoes novas; o perfil refeito
    # pode nem ter o atalho. Por isso, alem do PATH, vale o caminho que o instalador anotou (runtime\uv-path.txt) e os
    # lugares conhecidos de cada forma de instalar o uv.
    $found = Get-Command uv -ErrorAction SilentlyContinue
    if ($found) { return $found.Source }
    $candidates = @()
    try {
        $noted = [System.IO.File]::ReadAllText((Join-Path $runtime 'uv-path.txt'), [System.Text.Encoding]::UTF8).Trim()
        if ($noted -and [System.IO.Path]::IsPathRooted($noted)) { $candidates += $noted }
    } catch { }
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

# A menor versao do uv que entende o `exclude-dependencies` do pyproject do agente (medido: a 0.9.7 recusa a chave, a 0.9.8 a
# entende). Mais antigo que isso AINDA sincroniza (`uv sync --frozen` so avisa da chave desconhecida, medido de 0.4.30 a 0.9.7),
# mas qualquer comando sem --frozen refaria a resolucao com o `av`. Por isso so avisamos e tentamos atualizar o uv.
$minimumUv = [version]'0.9.8'
$script:uvChecked = $false

function Get-UvVersion([string]$Uv) {
    try {
        $run = Invoke-Bounded $Uv '--version' 20
        if (-not $run.TimedOut -and $run.Output -match 'uv (\d+\.\d+\.\d+)') { return [version]$Matches[1] }
    } catch { }
    return $null
}

function Test-UvVersion([string]$Uv) {
    # Uma vez por execucao do supervisor, com o agente ja de pe: nunca atrasa a partida nem troca o uv no meio de um sync.
    # Nada aqui derruba nada: um uv antigo continua servindo o `sync --frozen`, e a atualizacao e so uma tentativa.
    if ($script:uvChecked) { return }
    $script:uvChecked = $true
    $installed = Get-UvVersion $Uv
    if ($null -eq $installed -or $installed -ge $minimumUv) { return }
    Write-SupLog 'WARNING' ('o uv deste PC (' + $installed + ') e anterior a ' + $minimumUv + ', a primeira versao que entende o pyproject do agente')
    Add-Diagnostic 'supervisor.old_uv' 'warn' ('o uv deste PC (' + $installed + ') e anterior a ' + $minimumUv + ', a primeira versao que entende o pyproject do agente; o sync segue pelo uv.lock, mas atualize o uv (winget upgrade astral-sh.uv)')
    # So se o uv veio do winget (o mesmo caminho do instalador). Dispara e nao espera: o novo uv vale na proxima volta.
    $stamp = Join-Path $runtime 'uv-upgrade.attempt'
    try {
        if ((Test-Path -LiteralPath $stamp) -and (((Get-Date) - (Get-Item -LiteralPath $stamp).LastWriteTime).TotalHours -lt 24)) { return }
        New-Item -ItemType Directory -Path $runtime -Force | Out-Null
        [System.IO.File]::WriteAllText($stamp, (Get-UtcStamp (Get-Date)))
        $listed = Invoke-Bounded 'winget' 'list --id astral-sh.uv -e --accept-source-agreements' 60
        if ($listed.TimedOut -or $listed.ExitCode -ne 0 -or $listed.Output -notmatch 'astral-sh\.uv') {
            Write-SupLog 'INFO' 'o uv nao veio do winget; nao tento atualiza-lo sozinho'
            return
        }
        $line = '/d /s /c ""winget" upgrade --id astral-sh.uv -e --silent --accept-package-agreements --accept-source-agreements > nul 2>&1"'
        $null = Start-Hidden ($env:ComSpec) $line
        Write-SupLog 'INFO' 'pedi ao winget para atualizar o uv (a proxima volta ja usa o novo)'
    } catch { }
}

$script:atomicMove = $null
function Initialize-AtomicMove {
    # Prepara a troca atomica (MoveFileEx, compilado com Add-Type) uma vez por processo e devolve se ela esta disponivel.
    # As funcoes do job dos filhos (New-ChildJob) vao na mesma compilacao: uma segunda atrasaria a partida.
    # Se a compilacao falhar (compilador bloqueado, politica da maquina), fica registrado e o supervisor segue no modo
    # antigo (Move-Item), sem tentar compilar de novo a cada gravacao: gravar com uma janela curta e melhor que nao gravar
    # o ponteiro e travar a volta atras. UNIOVER_SUPERVISOR_TEST_NO_ATOMIC_MOVE=1 simula a falha nos testes.
    if ($null -ne $script:atomicMove) { return $script:atomicMove }
    $script:atomicMove = $false
    try {
        if ($env:UNIOVER_SUPERVISOR_TEST_NO_ATOMIC_MOVE -eq '1') { throw 'compilacao desligada pelo teste' }
        if (-not ('UniOver.NativeFile' -as [type])) {
            Add-Type -Namespace UniOver -Name NativeFile -ErrorAction Stop -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool MoveFileEx(string from, string to, int flags);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
[DllImport("kernel32.dll")] public static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int size);
[DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
[DllImport("kernel32.dll")] public static extern bool TerminateJobObject(IntPtr job, uint exitCode);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
'@
        }
        $script:atomicMove = [bool]('UniOver.NativeFile' -as [type])
    } catch { }
    if (-not $script:atomicMove) {
        try { Write-SupLog 'WARNING' 'a troca atomica de arquivos nao esta disponivel; gravo no modo antigo (Move-Item)' } catch { }
    }
    return $script:atomicMove
}

function Move-FileOver([string]$From, [string]$To) {
    # Poe o temporario $From no lugar de $To sem que $To falte nem por um instante. O `Move-Item -Force` do PowerShell 5.1
    # apaga o destino e so depois renomeia: quem lia no meio (o agente, o lancador, o proprio laco) nao achava o arquivo e
    # caia no layout de sempre, e com o destino aberto por um leitor a renomeacao falhava e o arquivo sumia de vez. O
    # `File.Replace` tambem deixa o nome vago por um instante. `MoveFileEx` com REPLACE_EXISTING troca numa operacao so (o
    # mesmo que o `os.replace` do agente); cria o arquivo se ainda nao existe. Sem ele (ver Initialize-AtomicMove), usa o
    # Move-Item de antes. Um leitor com o destino aberto faz a troca falhar sem estragar nada: tenta de novo por ate 2 s.
    # Em qualquer falha final apaga o temporario e levanta o erro para quem chamou.
    try {
        $atomic = Initialize-AtomicMove
        for ($try = 1; ; $try++) {
            if ($atomic) {
                if ([UniOver.NativeFile]::MoveFileEx([System.IO.Path]::GetFullPath($From), [System.IO.Path]::GetFullPath($To), 1)) { return }
                $failure = New-Object System.ComponentModel.Win32Exception([System.Runtime.InteropServices.Marshal]::GetLastWin32Error())
            }
            else {
                try { Move-Item -LiteralPath $From -Destination $To -Force -ErrorAction Stop; return }
                catch { $failure = $_.Exception }
            }
            if ($try -ge 10) { throw $failure }
            Start-Sleep -Milliseconds 200
        }
    } catch {
        Remove-Item -LiteralPath $From -Force -ErrorAction SilentlyContinue
        throw
    }
}

function Get-Version {
    try { return [System.IO.File]::ReadAllText((Join-Path $source '.version')).Trim() }
    catch { return $null }
}

function Write-SupLog([string]$Level, [string]$Message) {
    # O que o supervisor viu e fez, em logs\supervisor.log (antes a saida dele ia para o nada). Arquivo proprio: o
    # rodizio do agent.log e do Python, e tres processos disputando o mesmo arquivo perdem linhas.
    try {
        $logs = Join-Path $base 'logs'
        New-Item -ItemType Directory -Path $logs -Force | Out-Null
        $file = Join-Path $logs 'supervisor.log'
        if ((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file).Length -gt 524288)) {
            Move-Item -LiteralPath $file -Destination ($file + '.1') -Force
        }
        $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture)
        [System.IO.File]::AppendAllText($file, ($stamp + ' ' + $Level + ' supervisor: ' + $Message + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

$script:lastDiagnostic = @{}
function Add-Diagnostic([string]$Kind, [string]$Severity, [string]$Detail) {
    # Uma linha na fila de diagnostico (runtime\diagnostics.jsonl) que o agente envia a API quando conecta. O mesmo
    # aviso nao se repete em menos de 10 minutos: uma queda em laco nao enche a fila. So ASCII e sem caminhos.
    try {
        $key = $Kind + '|' + $Detail
        $now = Get-Date
        if ($script:lastDiagnostic.ContainsKey($key) -and (($now - $script:lastDiagnostic[$key]).TotalMinutes -lt 10)) { return }
        $script:lastDiagnostic[$key] = $now
        Add-Type -AssemblyName System.Web.Extensions
        $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $entry = @{ id = ([guid]::NewGuid().ToString()); at = (Get-UtcStamp $now); kind = $Kind; severity = $Severity; component = 'supervisor'; detail = $Detail.Substring(0, [Math]::Min($Detail.Length, 280)) }
        New-Item -ItemType Directory -Path $runtime -Force | Out-Null
        [System.IO.File]::AppendAllText((Join-Path $runtime 'diagnostics.jsonl'), ($serializer.Serialize($entry) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

# --- Baliza de partida (o mesmo bloco, igual, no lancador e no supervisor) ---------------------------------------------
# Um POST curto e anonimo para a API (`/api/v1/devices/agents/<slug>/beacon`) em cada marco da partida, para separar "o PC
# esta desligado" de "o agente nao sobe" e de "o PC nao alcanca o servidor" (a propria baliza falha). So estagio, codigo e
# versao: nenhum segredo, caminho ou nome. O endereco e o slug vem do config\agent.toml (api_url e agent_id); sem eles (ou com
# um endereco que nao seja https, salvo o do proprio PC) nada e enviado. Nunca atrasa nem derruba a partida: o POST roda num
# processo separado, oculto, que acaba sozinho (10 s de prazo), e qualquer falha aqui dentro e engolida. No maximo uma baliza
# por estagio+codigo a cada 10 minutos (arquivo `runtime\beacon.<estagio>.<codigo>` para valer entre processos; sem poder
# grava-lo vale a memoria deste processo). UNIOVER_BEACON_DISABLED=1 desliga.
$script:beaconSent = @{}

function Get-BeaconTarget {
    try {
        $file = Join-Path $base 'config\agent.toml'
        if (-not (Test-Path -LiteralPath $file)) { return $null }
        $text = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
        $api = $null
        $slug = $null
        if ($text -match '(?m)^\s*api_url\s*=\s*"([^"\r\n]+)"') { $api = $Matches[1] }
        if ($text -match '(?m)^\s*agent_id\s*=\s*"([^"\r\n]+)"') { $slug = $Matches[1] }
        if (-not $api -or -not $slug) { return $null }
        if ($slug -notmatch '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$') { return $null }
        # So ASCII imprimivel (sem espaco nem aspas, inclusive as tipograficas): o endereco vai ao filho por variavel de ambiente,
        # nunca dentro do codigo dele, mas um endereco com caractere estranho nao e um endereco que a API usaria.
        if ($api -cmatch '[^!-~]' -or $api -match '[''"`]') { return $null }
        $uri = $null
        if (-not [System.Uri]::TryCreate($api, [System.UriKind]::Absolute, [ref]$uri)) { return $null }
        if ($uri.UserInfo -or $uri.Query -or $uri.Fragment) { return $null }
        $local = ($uri.Host -eq '127.0.0.1' -or $uri.Host -eq 'localhost')
        if (-not ($uri.Scheme -eq 'https' -or ($uri.Scheme -eq 'http' -and $local))) { return $null }
        return ($api.TrimEnd('/') + '/api/v1/devices/agents/' + $slug + '/beacon')
    } catch { return $null }
}

function Get-BeaconExitCode($Code) {
    # O codigo da baliza e [a-z][a-z0-9_]{1,31}: o numero de saida vira `exit_7` (e `exit_neg...` para os negativos do Windows).
    $number = 0
    if ($null -eq $Code -or -not [int]::TryParse([string]$Code, [ref]$number)) { return 'exit_unknown' }
    if ($number -lt 0) { return ('exit_neg' + [string][Math]::Abs([long]$number)) }
    return ('exit_' + $number)
}

# Devolve $true so quando o processo do POST foi iniciado ($false: desligada, sem destino, dentro da janela ou falha ao iniciar).
function Send-Beacon([string]$Stage, [string]$Code, [string]$Version = '', [bool]$IgnoreSpacing = $false) {
    try {
        if ([Environment]::GetEnvironmentVariable('UNIOVER_BEACON_DISABLED') -eq '1') { return $false }
        if ($Stage -notmatch '^[a-z][a-z0-9_]{1,31}$' -or $Code -notmatch '^[a-z][a-z0-9_]{1,31}$') { return $false }
        $spacing = 600.0
        $forced = 0.0
        if ([double]::TryParse([string][Environment]::GetEnvironmentVariable('UNIOVER_BEACON_MIN_INTERVAL_SECONDS'), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$forced) -and $forced -gt 0) { $spacing = $forced }
        $key = $Stage + '.' + $Code
        $now = [DateTime]::UtcNow
        if (-not $IgnoreSpacing -and $script:beaconSent.ContainsKey($key) -and ($now - $script:beaconSent[$key]).TotalSeconds -lt $spacing) { return $false }
        $stamp = Join-Path (Join-Path $base 'runtime') ('beacon.' + $key)
        if (-not $IgnoreSpacing) {
            try {
                $age = ($now - (Get-Item -LiteralPath $stamp -ErrorAction Stop).LastWriteTimeUtc).TotalSeconds
                if ($age -lt $spacing -and $age -gt (0 - $spacing)) { $script:beaconSent[$key] = $now; return $false }
            } catch { }
        }
        $target = Get-BeaconTarget
        if (-not $target) { return $false }
        $body = '{"v":1,"stage":"' + $Stage + '","code":"' + $Code + '"'
        if ($Version -match '^[A-Za-z0-9][A-Za-z0-9.+_-]{0,39}$') { $body += ',"ver":"' + $Version + '"' }
        $body += ',"os":"windows"}'
        # O codigo do filho e constante: endereco e corpo vao por variavel de ambiente (nada do config entra no codigo).
        $post = '$ProgressPreference = ''SilentlyContinue''; ' +
            'try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }; ' +
            'try { Invoke-WebRequest -UseBasicParsing -Method Post -Uri $env:UNIOVER_BEACON_URI -ContentType ''application/json'' -Body $env:UNIOVER_BEACON_BODY -TimeoutSec 10 | Out-Null } catch { }'
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = 'powershell.exe'
        $info.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ' + [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($post))
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.EnvironmentVariables['UNIOVER_BEACON_URI'] = $target
        $info.EnvironmentVariables['UNIOVER_BEACON_BODY'] = $body
        $child = [System.Diagnostics.Process]::Start($info)
        if ($null -eq $child) { return $false }
        $child.Dispose()
        # So agora (o processo existe) a baliza conta como enviada: memoria e arquivo de estado.
        $script:beaconSent[$key] = $now
        try { [System.IO.File]::WriteAllText($stamp, 'x', [System.Text.Encoding]::ASCII) } catch { }
        return $true
    } catch { return $false }
}
# --- Fim da baliza de partida -------------------------------------------------------------------------------------------

function Set-BeaconNeedsOk {
    # Um aviso de falha foi dado: o proximo "abriu" tem de chegar mesmo dentro da janela de 10 minutos para apagar a falha no servidor.
    # Fica em arquivo (um supervisor novo, depois de uma queda, tambem o sabe); sem poder grava-lo vale a memoria.
    $script:beaconNeedsOk = $true
    try { [System.IO.File]::WriteAllText((Join-Path $runtime 'beacon-needs-ok'), 'x', [System.Text.Encoding]::ASCII) } catch { }
}

function Test-BeaconNeedsOk {
    # Ha uma falha avisada que o "abriu" ainda nao apagou? Vale o aviso deste supervisor (memoria e arquivo) e tambem qualquer
    # arquivo de estado de baliza de falha (`beacon.<estagio>.<codigo>`, codigo diferente de `ok`) mais novo que o do
    # `child_spawn.ok`: cobre o que o lancador avisou (stale, saida do supervisor, sem app), mesmo um lancador mais antigo.
    if ($script:beaconNeedsOk -or (Test-Path -LiteralPath (Join-Path $runtime 'beacon-needs-ok'))) { return $true }
    try {
        $okAt = [DateTime]::MinValue
        $okStamp = Join-Path $runtime 'beacon.child_spawn.ok'
        if (Test-Path -LiteralPath $okStamp) { $okAt = (Get-Item -LiteralPath $okStamp).LastWriteTimeUtc }
        foreach ($item in @(Get-ChildItem -LiteralPath $runtime -Filter 'beacon.*' -File -ErrorAction Stop)) {
            if ($item.Name -notmatch '^beacon\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$' -or $item.Name -match '\.ok$') { continue }
            if ($item.LastWriteTimeUtc -gt $okAt) { return $true }
        }
    } catch { }
    return $false
}

function Clear-BeaconNeedsOk {
    $script:beaconNeedsOk = $false
    Remove-Item -LiteralPath (Join-Path $runtime 'beacon-needs-ok') -Force -ErrorAction SilentlyContinue
}

function Set-StopReason([string]$Reason) {
    # Diz ao agente, na proxima subida, que a parada foi de proposito (e nao uma queda).
    try { [System.IO.File]::WriteAllText((Join-Path $runtime 'stop-reason.txt'), $Reason, [System.Text.Encoding]::ASCII) } catch { }
}

function Touch-Alive {
    # Sinal de vida do supervisor: o lancador e o auto-diagnostico do agente o conferem (se o supervisor travar, ninguem
    # reinicia o agente). Com o arquivo ja existente so a data muda: nao aloca bloco nenhum, entao vale mesmo com o disco
    # cheio (regravar o texto falharia justo quando o sinal mais importa).
    $path = Join-Path $runtime 'supervisor-alive'
    try {
        if (Test-Path -LiteralPath $path) { [System.IO.File]::SetLastWriteTimeUtc($path, [DateTime]::UtcNow); return }
    } catch { }
    try { [System.IO.File]::WriteAllText($path, (Get-Date).ToString('o'), [System.Text.Encoding]::ASCII) } catch { }
}

function Ensure-AgentPulse {
    # O agente so consegue manter o `last-alive` com disco cheio se o arquivo JA existe (so a data muda, sem alocar bloco). Por
    # isso ele nasce aqui, antes de o agente subir: criado (com a hora atual) so quando falta; um que ja existe fica como esta.
    # Gancho de teste: UNIOVER_SUPERVISOR_TEST_NO_PULSE_FILE=1 finge que o arquivo nao pode ser criado.
    if ([Environment]::GetEnvironmentVariable('UNIOVER_SUPERVISOR_TEST_NO_PULSE_FILE') -eq '1') { return }
    $path = Join-Path $runtime 'last-alive'
    try {
        if (-not (Test-Path -LiteralPath $path)) {
            [System.IO.File]::WriteAllText($path, [string][DateTimeOffset]::UtcNow.ToUnixTimeSeconds(), [System.Text.Encoding]::ASCII)
        }
    } catch { }
}

function Ensure-TvUseMarker {
    # A marca de "a TV foi usada" (a DATA de `runtime\tv-last-use`, que o agente atualiza): ela nasce aqui, com data antiga
    # (nunca usada), pela mesma razao do `last-alive`: com o disco cheio o agente so consegue mudar a data de um arquivo que
    # ja existe. Um arquivo que ja existe fica como esta (o agente pode ter gravado um uso).
    # O controle do PC tem a sua (`pc-last-use`), pela mesma razao: sem ela, o disco cheio desligaria o adiamento da atualizacao.
    foreach ($name in @('tv-last-use', 'pc-last-use')) {
        $path = Join-Path $runtime $name
        try {
            if (-not (Test-Path -LiteralPath $path)) {
                $stream = New-Object System.IO.FileStream($path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write)
                $stream.Dispose()
                [System.IO.File]::SetLastWriteTimeUtc($path, (New-Object DateTime(2000, 1, 1, 0, 0, 0, [System.DateTimeKind]::Utc)))
            }
        } catch { }
    }
}

function Sleep-Beating([double]$Seconds) {
    # Nenhuma espera do supervisor passa de poucos segundos sem dar sinal de vida: quem o vigia (lancador e agente) nao
    # distingue "dormindo 5 minutos" de "travado". O icone tambem e vigiado a cada segundo da espera (recuo depois de
    # uma queda do agente, outro dono da instalacao): ele nao fica de fora por minutos so porque o supervisor espera.
    # So com o ambiente pronto ($script:trayWatch): antes do sync o icone prenderia o executavel que o sync troca.
    $end = (Get-Date).AddSeconds($Seconds)
    $touched = [DateTime]::MinValue
    while ((Get-Date) -lt $end) {
        if (((Get-Date) - $touched).TotalSeconds -ge 5) { Touch-Alive; $touched = Get-Date }
        $left = ($end - (Get-Date)).TotalMilliseconds
        Start-Sleep -Milliseconds ([int][Math]::Min(1000, [Math]::Max(50, $left)))
        # An agent that keeps exiting leaves most of the time to these waits: the deadlines of the start end here too.
        Complete-Start
        Complete-Session
        if ($script:trayWatch -and ($null -eq $script:tray -or $script:tray.HasExited)) { Update-Tray $script:trayWatch }
    }
}

function Get-FreeMegabytes {
    # Espaco livre do disco da instalacao em MB; nulo se nao der para saber (o chamador segue como se houvesse espaco).
    # Gancho de teste: UNIOVER_SUPERVISOR_TEST_FREE_MB_FILE aponta para um arquivo com o numero de MB livres, lido a cada
    # chamada (o limite fixo por variavel nao deixa simular o espaco que volta).
    $override = [Environment]::GetEnvironmentVariable('UNIOVER_SUPERVISOR_TEST_FREE_MB_FILE')
    if ($override) {
        # Outro processo (antivirus, o proprio teste regravando) pode segurar o arquivo por um instante, ou ele pode estar vazio:
        # vale o ultimo numero lido, nunca o disco de verdade, que diria que ha espaco no meio de um disco cheio simulado.
        for ($try = 0; $try -lt 10; $try++) {
            $text = (Read-Shared $override).Trim()
            if ($text -match '^\d+$') { $script:testFreeMb = [int64]$text; break }
            Start-Sleep -Milliseconds 50
        }
        if ($null -ne $script:testFreeMb) { return $script:testFreeMb }
    }
    try {
        $root = [System.IO.Path]::GetPathRoot($base)
        if (-not $root) { return $null }
        return [int64]((New-Object System.IO.DriveInfo($root)).AvailableFreeSpace / 1MB)
    } catch { return $null }
}

function Test-LowDisk {
    $free = Get-FreeMegabytes
    return ($null -ne $free -and $free -lt $minFreeMb)
}

function Read-Shared([string]$Path) {
    # Le um arquivo que um processo filho ainda pode ter aberto para escrita (nunca falha por isso).
    try {
        $stream = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, ([System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete))
        try { return (New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)).ReadToEnd() } finally { $stream.Dispose() }
    } catch { return '' }
}

function Set-ChildJobLimit([IntPtr]$Job, [int]$Flags) {
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION (classe 9) zerada, so com LimitFlags, que fica no byte 16 em 32 e em 64 bits.
    $size = 112
    if ([IntPtr]::Size -eq 8) { $size = 144 }
    $info = New-Object byte[] $size
    [BitConverter]::GetBytes($Flags).CopyTo($info, 16)
    return [UniOver.NativeFile]::SetInformationJobObject($Job, 9, $info, $size)
}

function New-ChildJob {
    # Um job que encerra tudo que estiver nele quando este supervisor fecha o handle ou morre (KILL_ON_JOB_CLOSE, 0x2000).
    # O `taskkill /T` mata a arvore que fotografou: um processo criado logo depois da foto, ou cujo pai ja saiu, ficava
    # vivo. Sem as funcoes do Windows devolve zero, e o prazo conta so com o `taskkill`, como antes.
    if (-not (Initialize-AtomicMove)) { return [IntPtr]::Zero }
    $job = [UniOver.NativeFile]::CreateJobObject([IntPtr]::Zero, [IntPtr]::Zero)
    if ($job -ne [IntPtr]::Zero -and -not (Set-ChildJobLimit $job 0x2000)) {
        [void][UniOver.NativeFile]::CloseHandle($job)
        return [IntPtr]::Zero
    }
    return $job
}

function Invoke-Bounded([string]$File, [string]$Arguments, [double]$TimeoutSeconds) {
    # Roda um filho e espera NO MAXIMO $TimeoutSeconds, dando sinal de vida enquanto espera. Passado o prazo o filho e
    # toda a arvore dele morrem. A saida vai para arquivos (nunca pipe: um neto que herdasse a ponta do pipe prenderia a
    # espera). Devolve TimedOut, ExitCode (nulo se estourou o prazo) e o fim da saida.
    $stamp = [guid]::NewGuid().ToString('N')
    $outFile = Join-Path $runtime ('child-' + $stamp + '.out')
    $errFile = Join-Path $runtime ('child-' + $stamp + '.err')
    $result = @{ TimedOut = $false; ExitCode = $null; Output = '' }
    $child = $null
    # Criado antes do filho: entre a partida dele e a entrada no job so resta uma chamada.
    $job = New-ChildJob
    try {
        # O cmd.exe faz o redirecionamento para os arquivos (ProcessStartInfo so redireciona para pipe) e devolve o codigo
        # do filho; a arvore inteira (cmd e filho) morre junto no prazo.
        $line = '/d /s /c ""' + $File + '" ' + $Arguments + ' > "' + $outFile + '" 2> "' + $errFile + '""'
        $child = Start-Hidden ($env:ComSpec) $line
        # Sem tocar no Handle logo apos iniciar, o Windows PowerShell 5.1 devolve ExitCode nulo.
        $handle = $child.Handle
        if ($job -ne [IntPtr]::Zero) { [void][UniOver.NativeFile]::AssignProcessToJobObject($job, $handle) }
        # O prazo conta pelo relogio, que salta numa suspensao do PC: o filho (e o supervisor) dormiram junto e ao acordar o
        # prazo ja pareceria vencido. Como no lancador, um salto entre duas voltas (de 2 s) alonga o prazo pelo que passou.
        # Gancho de teste: UNIOVER_SUPERVISOR_TEST_CLOCK_JUMP="<apos s>:<salto s>" faz o relogio saltar uma vez;
        # UNIOVER_SUPERVISOR_TEST_CLOCK_SKEW_FILE aponta para um arquivo com segundos somados ao relogio a cada volta.
        $skew = 0.0
        $jumpAfter = -1.0
        $jumpBy = 0.0
        $spec = [Environment]::GetEnvironmentVariable('UNIOVER_SUPERVISOR_TEST_CLOCK_JUMP')
        if ($spec -and $spec -match '^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$') {
            $jumpAfter = [double]::Parse($Matches[1], [System.Globalization.CultureInfo]::InvariantCulture)
            $jumpBy = [double]::Parse($Matches[2], [System.Globalization.CultureInfo]::InvariantCulture)
        }
        $skewFile = [Environment]::GetEnvironmentVariable('UNIOVER_SUPERVISOR_TEST_CLOCK_SKEW_FILE')
        $fileSkew = 0.0
        if ($skewFile) {
            try { [void][double]::TryParse([System.IO.File]::ReadAllText($skewFile).Trim(), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$fileSkew) } catch { }
        }
        $began = [DateTime]::UtcNow.AddSeconds($fileSkew)
        $previousTick = $began
        $deadline = $began.AddSeconds($TimeoutSeconds)
        while (-not $child.WaitForExit(2000)) {
            Touch-Alive
            # A first sync that hangs holds this wait for minutes; after the first launch the other waits end the start.
            if ($script:startOpen -and $null -eq $script:firstLaunch) { Complete-Start }
            if ($skewFile) {
                try { [void][double]::TryParse([System.IO.File]::ReadAllText($skewFile).Trim(), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$fileSkew) } catch { }
            }
            $tick = [DateTime]::UtcNow.AddSeconds($skew + $fileSkew)
            if ($jumpAfter -ge 0 -and ($tick - $began).TotalSeconds -ge $jumpAfter) {
                $skew += $jumpBy
                $jumpAfter = -1.0
                $tick = [DateTime]::UtcNow.AddSeconds($skew + $fileSkew)
            }
            $gap = ($tick - $previousTick).TotalSeconds
            if ($gap -gt 60) { $deadline = $deadline.AddSeconds($gap - 2) }
            $previousTick = $tick
            if ($tick -ge $deadline) {
                $result.TimedOut = $true
                & taskkill.exe /PID $child.Id /T /F *> $null
                if ($job -ne [IntPtr]::Zero) { [void][UniOver.NativeFile]::TerminateJobObject($job, 1) }
                [void]$child.WaitForExit(10000)
                break
            }
        }
        if (-not $result.TimedOut) { $result.ExitCode = $child.ExitCode }
    } catch {
        $result.ExitCode = -1
        $result.Output = 'nao consegui iniciar o processo'
    } finally {
        if ($job -ne [IntPtr]::Zero) {
            # O filho que acabou sozinho pode ter deixado algo rodando de proposito: so o prazo e a morte do supervisor encerram.
            if (-not $result.TimedOut -and $null -ne $child -and $child.HasExited) { [void](Set-ChildJobLimit $job 0) }
            [void][UniOver.NativeFile]::CloseHandle($job)
        }
        $text = (Read-Shared $outFile) + "`n" + (Read-Shared $errFile)
        if ($text.Trim()) { $result.Output = $text }
        Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
    }
    return $result
}

function Remove-StaleChildOutputs {
    # Sobras de um filho que nao deu para apagar na hora (ou de um supervisor morto no meio): saem depois de uma hora.
    try {
        foreach ($filter in @('child-*', 'update-output-*')) {
            Get-ChildItem -LiteralPath $runtime -Filter $filter -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddHours(-1) } | Remove-Item -Force -ErrorAction SilentlyContinue
        }
    } catch { }
}

function Update-AnchorLauncher {
    # O lancador (pasta fixa) so era copiado na instalacao, entao uma correcao nele nunca chegava a quem ja tinha o UniOver.
    # Agora cada supervisor que sobe confere se a copia da pasta fixa e a do app e a troca por renomeacao se diferir. O
    # lancador em execucao nao e afetado (ja leu o arquivo); a copia nova vale na proxima vez que ele subir.
    $installed = Join-Path $anchor 'launcher.ps1'
    $temp = $installed + '.new'
    try {
        $fresh = Join-Path $source 'tools\launcher.ps1'
        if (-not (Test-Path -LiteralPath $fresh) -or -not (Test-Path -LiteralPath $installed)) { return }
        $wanted = [System.IO.File]::ReadAllBytes($fresh)
        $current = [System.IO.File]::ReadAllBytes($installed)
        if ([Convert]::ToBase64String($wanted) -eq [Convert]::ToBase64String($current)) { return }
        [System.IO.File]::WriteAllBytes($temp, $wanted)
        Move-FileOver $temp $installed
        Write-SupLog 'INFO' 'o lancador da pasta fixa foi atualizado para o do app'
    } catch { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
}

function Get-Tail([string]$Text) {
    # O fim de uma saida de erro, numa linha e sem quebras: o que vai para o registro do supervisor.
    if (-not $Text) { return '' }
    $line = (($Text -split "`r?`n") | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' | '
    return $line.Substring(0, [Math]::Min($line.Length, 300))
}

function Get-OwnedItemPattern {
    # What the supervisor may stop: the same names as launcher.ps1, never the launcher that started it.
    return '^(app(\.(previous|staging|new))?|runtime|agent-src|venv|run-agent(\.fallback)?\.ps1)$'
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

function Test-RunsFrom($Process, [string]$Folder, [string]$Project) {
    # A process of this install (Test-OwnProcess), and only of one environment or version of it.
    if (-not (Test-OwnProcess $Process $base)) { return $false }
    if (Test-InsideRoot $Process.ExecutablePath $Folder) { return $true }
    $words = @(Get-CommandWords $Process.CommandLine)
    if ($words.Count -eq 0) { return $false }
    # The Python of a venv shows the image of the base Python, and the path of the venv only as its first word.
    if (Test-InsideRoot $words[0] $Folder) { return $true }
    # The uv the supervisor starts for one version of the app.
    $image = if ($Process.ExecutablePath) { [string]$Process.ExecutablePath } else { $words[0] }
    if (($image -split '[\\/]')[-1] -notmatch '^uv(\.exe)?$') { return $false }
    $at = [array]::IndexOf($words, '--project')
    return ($at -ge 0 -and $at + 1 -lt $words.Count -and $words[$at + 1].TrimEnd('\') -eq $Project.TrimEnd('\'))
}

function Stop-VenvUsers {
    # Qualquer processo rodando do ambiente (icone da bandeja, agente que sobrou) prende o
    # uniover-agent.exe e faz o sync falhar para sempre. Antes de sincronizar, todos saem.
    $venvPath = $script:agentVenv
    if (-not $venvPath) { $venvPath = Join-Path $runtime 'venv' }
    Get-CimInstance Win32_Process -OperationTimeoutSec 30 -ErrorAction SilentlyContinue |
        Where-Object { ($_.ProcessId -ne $PID) -and (Test-RunsFrom $_ $venvPath $source) } |
        ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F *> $null }
    # O icone tambem saiu, de proposito: nao e queda dele (o proximo Update-Tray o abre de novo). Ate o ambiente ficar
    # pronto de novo, a espera nao o reabre.
    $script:tray = $null
    $script:trayWatch = $null
}

function Get-ProcessTreeItems([hashtable]$Roots, $ExitedParent) {
    # Registra a raiz e os descendentes antes de encerra-los, enquanto o inventario mostra a cadeia de pais.
    $items = New-Object System.Collections.ArrayList
    $all = @(Get-CimInstance Win32_Process -OperationTimeoutSec 30 -ErrorAction Stop)
    $seen = @{}
    if ($null -ne $ExitedParent) {
        $start = Get-CimStartTime $ExitedParent
        $end = $ExitedParent.ExitTime
    }
    foreach ($entry in $all) {
        $id = [int]$entry.ProcessId
        # Se o CIM voltou depois da parada pelo handle, o pai ja saiu do inventario. So um filho
        # criado durante a vida desse pai pode pertencer a ele, mesmo se o PID foi reutilizado.
        if ($null -ne $ExitedParent -and [int]$entry.ParentProcessId -eq $ExitedParent.Id -and $id -ne $PID) {
            if ($null -eq $entry.CreationDate) { throw 'descendente sem hora de criacao' }
            if ($entry.CreationDate -ge $start -and $entry.CreationDate -le $end) { $Roots[$id] = $entry.CreationDate }
        }
        if (-not $Roots.ContainsKey($id)) { continue }
        if ($null -eq $entry.CreationDate -or $null -eq $Roots[$id]) { throw 'processo sem hora de criacao' }
        if ($entry.CreationDate -eq $Roots[$id]) {
            $seen[$id] = $true
            $null = $items.Add($entry)
        }
    }
    for ($index = 0; $index -lt $items.Count; $index++) {
        $parent = $items[$index]
        foreach ($entry in $all) {
            $id = [int]$entry.ProcessId
            if ([int]$entry.ParentProcessId -ne [int]$parent.ProcessId -or $seen.ContainsKey($id) -or $id -eq $PID) { continue }
            if ($null -eq $entry.CreationDate) { throw 'descendente sem hora de criacao' }
            if ($entry.CreationDate -lt $parent.CreationDate) { continue }
            $seen[$id] = $true
            $null = $items.Add($entry)
        }
    }
    return $items.ToArray()
}

function Get-CimStartTime($Process) {
    # O CIM guarda microssegundos; StartTime tambem traz a fracao de microssegundo.
    $start = $Process.StartTime
    return $start.AddTicks(-($start.Ticks % 10))
}

function Wait-ProcessesGone($Items, [double]$Seconds) {
    # Espera, no maximo `Seconds`, todos sairem; devolve os que continuam vivos.
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ($true) {
        $alive = @($Items | Where-Object { -not $_.HasExited })
        if ($alive.Count -eq 0 -or (Get-Date) -ge $deadline) { return $alive }
        Start-Sleep -Milliseconds 200
    }
}

function Stop-ProcessTrees([hashtable]$Roots, [string]$What, $ExitedParent) {
    # Encerra individualmente os processos identificados no inventario e repete a parada de quem resistir ao prazo.
    $opened = @{}
    try {
        $trees = @(Get-ProcessTreeItems $Roots $ExitedParent)
        foreach ($entry in $trees) {
            $id = [int]$entry.ProcessId
            # Guarda tambem o filho para a proxima tentativa, mesmo que o pai ja tenha saido.
            $Roots[$id] = $entry.CreationDate
            try { $proc = [Diagnostics.Process]::GetProcessById($id) }
            catch [ArgumentException] { continue }
            $opened[$id] = $proc
            # Mantem o handle aberto da verificacao ate o fim das duas paradas. Um PID reutilizado
            # entre a consulta CIM e a abertura deste handle nao autoriza encerrar o processo novo.
            $null = $proc.Handle
            if ((Get-CimStartTime $proc) -ne $entry.CreationDate) {
                $opened.Remove($id)
                $proc.Dispose()
            }
        }
        foreach ($proc in $opened.Values) {
            if (-not $proc.HasExited) { & taskkill.exe /PID $proc.Id /F *> $null }
        }
        $left = @(Wait-ProcessesGone $opened.Values $stopWaitSeconds)
        if ($left.Count -gt 0) {
            Write-SupLog 'WARNING' ($What + ' continua vivo depois de ' + $stopWaitSeconds + ' s; forco o encerramento (pid ' + ($left.Id -join ', ') + ')')
            foreach ($proc in $left) { if (-not $proc.HasExited) { & taskkill.exe /PID $proc.Id /F *> $null } }
            $left = @(Wait-ProcessesGone $left $stopWaitSeconds)
        }
        return ($left.Count -eq 0)
    } catch {
        Write-SupLog 'WARNING' ('nao consegui conferir a arvore de ' + $What + ': ' + $_.Exception.Message)
        return $false
    } finally {
        foreach ($proc in $opened.Values) { $proc.Dispose() }
    }
}

function Get-AgentRunLeftovers([string[]]$ProcessPaths) {
    # Agentes `run` desta instalacao vivos agora: um que escapou da arvore do processo acompanhado ou sobrou de uma volta
    # anterior. So o `run` (o icone da bandeja, `tray`, e o lancador ficam) e so os que rodam da pasta ou do ambiente desta
    # versao (Test-RunsFrom): o caminho e o comando citados em outro argumento nao fazem de um programa o agente.
    $places = @($ProcessPaths | Where-Object { $_ })
    Get-CimInstance Win32_Process -OperationTimeoutSec 30 -ErrorAction Stop | Where-Object {
            $entry = $_
            ($entry.ProcessId -ne $PID) -and ([string]$entry.CommandLine -match '(?i)uniover-agent(\.exe)?"?\s+run(\s|"|$)') -and
                (@($places | Where-Object { Test-RunsFrom $entry $_ $_ }).Count -gt 0)
    }
}

function Get-InstallationAgentPaths([string[]]$ProcessPaths) {
    # De onde um `run` desta instalacao pode estar rodando: os caminhos da partida acompanhada e os de cada versao valida do
    # ponteiro (a em uso e a anterior, como o laco as resolveu e como o ponteiro diz agora). Depois de uma passagem de versao o
    # processo acompanhado roda da versao nova, que nao estava nos caminhos da partida. ConvertTo-Slot so aceita caminhos
    # dentro da pasta da instalacao; a comparacao por componente de caminho fica em Get-AgentRunLeftovers.
    $slots = @($script:currentSlot, $script:previousSlot)
    $pointer = Read-JsonFile (Join-Path $runtime 'current.json')
    if ($pointer -is [System.Collections.IDictionary]) { $slots += @((ConvertTo-Slot $pointer['current']), (ConvertTo-Slot $pointer['previous'])) }
    $places = @($ProcessPaths | Where-Object { $_ })
    foreach ($slot in $slots) {
        if ($null -ne $slot) { $places += @($slot.app, $slot.venv) }
    }
    return @($places | Where-Object { $_ } | Sort-Object -Unique)
}

function Stop-AgentLeftovers([hashtable]$Roots, $ExitedParent, [string[]]$ProcessPaths) {
    try {
        $places = @(Get-InstallationAgentPaths $ProcessPaths)
        $current = @(Get-AgentRunLeftovers $places)
        foreach ($entry in $current) { $Roots[[int]$entry.ProcessId] = $entry.CreationDate }
    } catch {
        Write-SupLog 'WARNING' 'nao consegui consultar os agentes antigos desta instalacao'
        return $false
    }
    if ($current.Count -gt 0) {
        Write-SupLog 'WARNING' ('um agente antigo desta instalacao ainda estava vivo (pid ' + ($current.ProcessId -join ', ') + '); encerro antes de subir o novo')
    }
    if (-not (Stop-ProcessTrees $Roots 'o agente antigo' $ExitedParent)) { return $false }
    # A arvore parou, mas um `run` desta instalacao pode ter escapado dela ou subido durante a parada: o novo so sobe sem nenhum.
    try { $survivors = @(Get-AgentRunLeftovers $places) }
    catch {
        Write-SupLog 'WARNING' ('nao consegui conferir os agentes desta instalacao depois da parada: ' + $_.Exception.Message)
        return $false
    }
    if ($survivors.Count -gt 0) {
        foreach ($entry in $survivors) { $Roots[[int]$entry.ProcessId] = $entry.CreationDate }
        Write-SupLog 'WARNING' ('um agente desta instalacao seguiu de pe depois da parada (pid ' + ($survivors.ProcessId -join ', ') + '); o novo espera')
        return $false
    }
    return $true
}

function Stop-TrackedAgent($Process, [hashtable]$Roots) {
    if ($Process.HasExited) { return }
    $Roots[[int]$Process.Id] = Get-CimStartTime $Process
    $null = Stop-ProcessTrees $Roots 'o agente'
    # O handle veio de Start-Hidden. Mesmo sem CIM ele identifica este processo ate a saida.
    # Os descendentes conhecidos ficam em Roots para a conferencia antes da proxima partida.
    while (-not $Process.HasExited) {
        try { $Process.Kill() }
        catch {
            if (-not $Process.HasExited) { Write-SupLog 'WARNING' ('nao consegui encerrar o agente acompanhado: ' + $_.Exception.Message) }
        }
        if (-not $Process.HasExited) { Sleep-Beating ([Math]::Max(1, $stopWaitSeconds)) }
    }
}

function Get-RunDescription($Run, [double]$Seconds) {
    if ($Run.TimedOut) { return ('passou de ' + [int]$Seconds + ' s e foi interrompido') }
    return ('codigo ' + $Run.ExitCode)
}

function Sync-Agent([string]$Uv, [bool]$KeepEnvironment = $false) {
    Stop-VenvUsers
    # A causa da ultima falha (error, timeout, lowdisk): so `error` e defeito da versao; a volta atras por qualquer das
    # outras nao a bloqueia (a falha foi do PC).
    $script:lastSyncCause = 'error'
    # `syncReal`: o sync passou de fato (e nao so o ambiente existente foi mantido): so ele autoriza o UV_NO_SYNC do update.
    $script:syncReal = $false
    # `keptForDisk`: o ambiente foi apenas mantido POR FALTA DE ESPACO (nao por demora). Quando o espaco volta, a atualizacao nao
    # precisa esperar um reinicio para um sync completo (ver Test-KeptForDiskRecovered).
    $script:keptForDisk = $false
    # --frozen: o uv.lock manda (dependencia nova ou diferente da que a atualizacao ensaiou nunca entra sozinha), sem que
    # uma versao nova do uv que reescreveria o lock faca o sync falhar no PC. Com prazo: um uv preso nao prende o supervisor.
    # --no-dev: so as dependencias do agente; o sync exato tira do ambiente o que houver do grupo `dev`.
    $arguments = 'sync --frozen --project "' + $source + '" --quiet --no-dev'
    $run = Invoke-Bounded $Uv $arguments $syncTimeoutSeconds
    if (-not $run.TimedOut -and $run.ExitCode -eq 0) { $script:syncReal = $true; return $true }
    Write-SupLog 'WARNING' ('uv sync falhou (' + (Get-RunDescription $run $syncTimeoutSeconds) + '): ' + (Get-Tail $run.Output))
    # Um sync que so passou do prazo (rede lenta, antivirus) nao e um ambiente estragado: apagar o venv jogaria fora o
    # que o cache do uv ja andou e pioraria a proxima tentativa. O ambiente fica e a proxima volta continua dele.
    $lowDisk = Test-LowDisk
    if ($run.TimedOut) {
        $script:lastSyncCause = 'timeout'
        if ($lowDisk) { $script:lastSyncCause = 'lowdisk' }
        Write-SupLog 'WARNING' 'o sync passou do prazo; o ambiente foi mantido e a proxima volta continua de onde parou'
        # Versao estavel (sem prova) com um ambiente que ja rodou: sobe com ele, como no ramo de pouco espaco. O sync que
        # estoura o prazo (disco cheio, rede lenta) nao pode manter o agente fora do ar enquanto ha um ambiente bom no lugar.
        # Em prova a versao precisa do ambiente novo: continua contando como falha (e volta para a anterior).
        if (-not $KeepEnvironment -and (Test-Path -LiteralPath (Join-Path (Get-VenvDir) 'Scripts\python.exe'))) {
            if ($lowDisk) { Note-LowDiskDiagnostic 'error' 'pouco espaco em disco: o sync estourou o prazo e o agente subiu com o ambiente atual' }
            $script:keptForDisk = $lowDisk
            Write-SupLog 'WARNING' 'subo o agente com o ambiente Python que ja existe'
            return $true
        }
        return $false
    }
    # A causa conta mesmo em prova: a volta atras so bloqueia a versao se TODAS as falhas foram defeito dela.
    if ($lowDisk) { $script:lastSyncCause = 'lowdisk' }
    # Com uma versao em prova e a anterior guardada para onde voltar, o ambiente nao e apagado: se a segunda tentativa
    # tambem falhasse, nenhuma das duas versoes teria como rodar. Quem chama conta a falha e reverte ao chegar a tres.
    if ($KeepEnvironment) {
        Add-Diagnostic 'update.sync_failed' 'error' 'nao consegui preparar o ambiente Python da versao em prova'
        return $false
    }
    $venv = Get-VenvDir
    # Disco quase cheio: refazer o ambiente (centenas de MB) so pioraria. O ambiente que existe e mantido e o agente sobe
    # com ele; sem ambiente nenhum nao ha o que subir e a volta seguinte tenta de novo quando houver espaco.
    if ($lowDisk) {
        Note-LowDiskDiagnostic 'error' 'pouco espaco em disco: o ambiente Python nao foi refeito'
        if (Test-Path -LiteralPath (Join-Path $venv 'Scripts\python.exe')) {
            $script:keptForDisk = $true
            Write-SupLog 'WARNING' 'pouco espaco em disco; mantenho o ambiente Python e subo o agente com ele'
            return $true
        }
        Write-SupLog 'WARNING' 'pouco espaco em disco e sem ambiente Python; espero haver espaco'
        return $false
    }
    if (Test-Path -LiteralPath $venv) { Remove-InstallFolder $venv }
    $run = Invoke-Bounded $Uv $arguments $syncTimeoutSeconds
    if ($run.TimedOut -or $run.ExitCode -ne 0) {
        Write-SupLog 'WARNING' ('uv sync falhou de novo depois de refazer o ambiente (' + (Get-RunDescription $run $syncTimeoutSeconds) + '): ' + (Get-Tail $run.Output))
        Add-Diagnostic 'update.sync_failed' 'error' 'nao consegui preparar o ambiente Python da versao instalada (a segunda tentativa tambem falhou)'
        return $false
    }
    Write-SupLog 'INFO' 'o ambiente Python foi refeito'
    $script:syncReal = $true
    return $true
}

function Get-UpdateHandoverEnabled {
    # `update_handover` (padrao DESLIGADO): a variavel UNIOVER_UPDATE_HANDOVER manda; sem ela vale a chave do config\agent.toml. Lida
    # a cada tentativa de troca (ligar ou desligar vale na proxima). Desligada, o supervisor nunca sobe `run --handover`: a troca e a
    # de reserva (versao preparada em segundo plano, ponteiro e reinicio).
    try {
        $value = [string][Environment]::GetEnvironmentVariable('UNIOVER_UPDATE_HANDOVER')
        if ($value) { return ($value.Trim() -match '^(1|true|yes|on)$') }
        $file = Join-Path $base 'config\agent.toml'
        if (Test-Path -LiteralPath $file) {
            $text = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
            if ($text -match '(?mi)^\s*update_handover\s*=\s*(true|false)\b') { return ($Matches[1].ToLowerInvariant() -eq 'true') }
        }
    } catch { }
    return $false
}

function Schedule-NextUpdate([int]$Failures = 0) {
    # Normal: 10 a 12 minutos. O agente encontra novas versoes sozinho, sem depender do botao da bandeja.
    # Apos falhas, tenta em 3, 6, 12, 24 e no maximo 30 minutos; evita uma consulta em laco sem atrasar horas.
    if ($Failures -gt 0) {
        $minutes = [Math]::Min(3 * [Math]::Pow(2, [Math]::Min($Failures - 1, 4)), 30)
        $when = (Get-Date).AddMinutes($minutes).AddSeconds((Get-Random -Minimum 0 -Maximum 120))
    }
    elseif (Test-Path -LiteralPath (Join-Path $runtime 'prepared.json')) {
        # Uma versao ficou preparada e a troca esperou a TV ou o PC ficarem parados (ou outra coisa a segurou): volta a tentar em 1
        # minuto, e nao em 10, para aplicar assim que houver 60 s de folga (o teto da espera e de 10 minutos).
        $when = (Get-Date).AddSeconds(60 + (Get-Random -Minimum 0 -Maximum 15))
    }
    else {
        $when = (Get-Date).AddMinutes(10).AddSeconds((Get-Random -Minimum 0 -Maximum 120))
    }
    Set-UpdateState @{ nextCheckAt = (Get-UtcStamp $when) } | Out-Null
    return $when
}

function Get-UpdateOutcome {
    $state = Read-JsonFile (Join-Path $runtime 'update-status.json') 5
    if ($state -is [System.Collections.IDictionary]) { return [string]$state['outcome'] }
    return ''
}

$script:lowDiskNotedAt = [DateTime]::MinValue
$script:lowDiskDiagAt = @{}
function Test-EnvironmentSynced {
    # O ambiente passou num `uv sync --frozen` completo para a versao instalada agora (so o sync real o afirma).
    return [bool]($script:syncedVersion -and $script:syncedVersion -eq (Get-Version))
}

function Test-KeptForDiskRecovered([bool]$AgentHealthy) {
    # O ambiente foi so mantido por falta de espaco e o espaco voltou. O agente que roda nele esta provado (pulso em dia) e o
    # `self-update` roda com UV_NO_SYNC (sem sync implicito sobre o ambiente em uso: ele monta a candidata em outro ambiente),
    # entao a atualizacao vem na checagem normal, sem reiniciar o agente so para um sync e sem tocar no ambiente atual. Se a
    # candidata nao couber, ela falha e tudo fica como esta; o sync completo da versao nova roda na subida seguinte.
    return ($script:keptForDisk -and $AgentHealthy -and -not (Test-LowDisk))
}

function Note-LowDiskDiagnostic([string]$Severity, [string]$Detail) {
    # No maximo um diagnostico de pouco espaco a cada 30 min POR SEVERIDADE (como o aviso no registro): com o disco cheio o
    # supervisor voltaria a ele a cada volta e encheria a fila; e o aviso de "atualizacao adiada" nao pode calar o erro mais
    # grave de "o sync estourou e o agente subiu com o ambiente atual".
    $last = $script:lowDiskDiagAt[$Severity]
    if ($null -ne $last -and ((Get-Date) - $last).TotalMinutes -lt 30) { return }
    $script:lowDiskDiagAt[$Severity] = Get-Date
    Add-Diagnostic 'update.low_disk' $Severity $Detail
}

function Invoke-Update([string]$Uv, [bool]$Forced = $false) {
    $before = Get-Version
    # O supervisor reabre logo apos a troca; uma versao em prova ainda nao deve iniciar outra checagem.
    if (Test-Path -LiteralPath $trial) {
        $trialParts = (Get-Content -LiteralPath $trial -ErrorAction SilentlyContinue) -split '\|', 2
        if ($trialParts.Count -eq 2 -and $trialParts[0] -eq $before) { return $false }
    }
    # Disco quase cheio: baixar e montar uma versao nova so piora (e nao ha espaco para o ambiente dela). Fica registrado
    # como falha com o motivo; a checagem volta pelo recuo normal e atualiza sozinha quando houver espaco.
    $free = Get-FreeMegabytes
    if ($null -ne $free -and $free -lt $minFreeMb) {
        Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = ('pouco espaco em disco (' + $free + ' MB livres); a atualizacao espera ter espaco') } | Out-Null
        if ($null -eq $script:lowDiskNotedAt -or ((Get-Date) - $script:lowDiskNotedAt).TotalMinutes -ge 30) {
            $script:lowDiskNotedAt = Get-Date
            Write-SupLog 'WARNING' ('pouco espaco em disco (' + $free + ' MB livres); nao atualizo agora')
        }
        Note-LowDiskDiagnostic 'warn' ('pouco espaco em disco (' + $free + ' MB livres); a atualizacao foi adiada')
        return $false
    }
    $env:UV = $Uv
    Set-UpdateState @{ outcome = 'updating'; checkedAt = (Get-UtcStamp (Get-Date)); reason = $null } | Out-Null
    # O filho roda com prazo e a saida vai para arquivos (Invoke-Bounded): nem um uv preso nem um agente novo que herdasse a
    # ponta de um pipe prendem o supervisor. UV_NO_SYNC: o `uv run` nao re-sincroniza o ambiente do agente em execucao
    # (o sync e passo proprio, com prazo, deste supervisor; foi ele, dentro do `uv run`, que ficou preso sem filhos).
    # So quando o ambiente existe e esta volta (ou uma anterior desta execucao) ja o sincronizou para ESTA versao: na primeira
    # volta o update roda antes do sync, e depois de uma volta atras o ambiente e o da versao rejeitada; ali o `uv run`
    # sincroniza sozinho, como sempre fez.
    $venvPython = Join-Path (Get-VenvDir) 'Scripts\python.exe'
    $keptOk = ($script:keptForDisk -and $script:noSyncLaunch)
    $usesKeptEnvironment = ($keptOk -and -not ($script:syncedVersion -and $script:syncedVersion -eq $before))
    if ((($script:syncedVersion -and $script:syncedVersion -eq $before) -or $keptOk) -and (Test-Path -LiteralPath $venvPython)) { $env:UV_NO_SYNC = '1' }
    # Um pedido explicito do dono (`update-now`) vale mais que o adiamento de 24 h de uma versao devolvida por culpa do PC.
    if ($Forced) { $env:UNIOVER_UPDATE_FORCE = '1' }
    try { $run = Invoke-Bounded $Uv ('run --project "' + $source + '" --no-dev uniover-agent self-update') $updateTimeoutSeconds }
    finally {
        Remove-Item -LiteralPath 'Env:UV_NO_SYNC' -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath 'Env:UNIOVER_UPDATE_FORCE' -ErrorAction SilentlyContinue
    }
    $exitCode = $run.ExitCode
    $output = $run.Output
    $after = Get-Version
    # Uma versao ficou PREPARADA (codigo, ambiente e auto-diagnostico prontos, com o agente atual servindo o tempo todo): ela
    # entra agora, sem esperar ociosidade. Com o agente de pe, a passagem sem queda (Invoke-Handover); sem ele, ou se a API ainda
    # nao sabe fazer a passagem, o caminho de reserva: `self-update --apply` grava o ponteiro (esperando a TV e o PC ficarem
    # parados) e quem chamou reinicia o agente.
    if (-not $run.TimedOut -and $exitCode -eq 0 -and (Get-Command Get-PreparedSlot -ErrorAction SilentlyContinue)) {
        $slot = Get-PreparedSlot
        if ($null -ne $slot) {
            $handover = 'skip'
            if ($null -ne $process -and -not $process.HasExited -and (Get-Date) -ge $script:handoverRetryAt -and (Get-UpdateHandoverEnabled)) { $handover = Invoke-Handover $Uv $slot }
            if ($handover -eq 'done' -or $handover -eq 'failed') { return $false }
            if ($handover -eq 'unsupported') { $script:handoverRetryAt = (Get-Date).AddMinutes(30) }
            if ($Forced) { $env:UNIOVER_UPDATE_FORCE = '1' }
            try { $run = Invoke-Bounded $Uv ('run --project "' + $source + '" --no-dev uniover-agent self-update --apply') $updateTimeoutSeconds }
            finally { Remove-Item -LiteralPath 'Env:UNIOVER_UPDATE_FORCE' -ErrorAction SilentlyContinue }
            Update-Layout
            $exitCode = $run.ExitCode
            $output = $run.Output
            $after = Get-Version
        }
    }
    # O codigo de manutencao nao importou no ambiente apenas mantido (faltam pacotes dele): repetir a cada checagem so geraria o mesmo
    # erro. Registra uma vez e volta ao caminho normal (o update espera o sync completo da proxima subida).
    if ($usesKeptEnvironment -and -not $run.TimedOut -and $exitCode -ne 0 -and $before -eq $after -and $output -match 'ModuleNotFoundError|ImportError|No module named|Failed to spawn') {
        $script:keptForDisk = $false
        if (-not $script:keptImportNoted) {
            $script:keptImportNoted = $true
            Write-SupLog 'WARNING' ('o update nao rodou no ambiente mantido por falta de espaco (importacao falhou): ' + (Get-Tail $output))
            Add-Diagnostic 'update.kept_env_unusable' 'warn' 'a atualizacao nao rodou no ambiente Python mantido por falta de espaco; espera o proximo sync completo'
        }
    }
    if ($run.TimedOut) {
        Write-SupLog 'ERROR' ('self-update passou de ' + [int]$updateTimeoutSeconds + ' s e foi interrompido: ' + (Get-Tail $output))
        Add-Diagnostic 'update.timed_out' 'error' ('o processo de atualizacao passou do prazo e foi interrompido')
        # O reinicio que o lancador fizer depois nao volta logo ao mesmo update antes de subir o agente (ver a partida).
        try { [System.IO.File]::WriteAllText((Join-Path $runtime 'update-timed-out'), (Get-UtcStamp (Get-Date)), [System.Text.Encoding]::ASCII) } catch { }
        # Morto no meio da troca de pastas (app -> app.previous, app.new -> app), pode ter ficado sem `app`: sair faz o
        # lancador restaurar (aqui nao ha o que supervisionar).
        if (-not (Test-Path -LiteralPath $source)) {
            Write-SupLog 'ERROR' 'a pasta app sumiu no meio da troca; peco ao lancador que a restaure'
            Set-StopReason 'update'
            # Como os outros caminhos do `exit 42`: o agente e o icone (quando o update rodou dentro do laco do agente) nao
            # podem ficar orfaos ate a volta seguinte, com o motivo de parada ja gravado.
            Stop-Tree $process
            Stop-Tree $tray
            exit 42
        }
        if ($before -eq $after) {
            Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'a atualizacao passou do prazo e foi interrompida' } | Out-Null
        }
    }
    elseif ($exitCode -ne 0 -and $before -eq $after) {
        Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = ('o processo de atualizacao terminou com erro (codigo ' + $exitCode + ')') } | Out-Null
        Write-SupLog 'WARNING' ('self-update terminou com erro (codigo ' + $exitCode + '): ' + (Get-Tail $output))
        Add-Diagnostic 'update.failed' 'error' ('o processo de atualizacao terminou com erro (codigo ' + $exitCode + ')')
    }
    elseif ($before -and $after -and $before -ne $after) {
        Write-SupLog 'INFO' ('versao nova instalada, em prova: ' + $after.Substring(0, [Math]::Min(12, $after.Length)))
    }
    # O estado nunca fica em "atualizando" depois que o filho acabou: o Python nao conseguiu gravar o resultado (disco
    # cheio, morte no meio) e quem sabe o desfecho e este supervisor.
    if ((Get-UpdateOutcome) -eq 'updating') {
        if ($before -and $after -and $before -ne $after) {
            Set-UpdateState @{ outcome = 'updated'; checkedAt = (Get-UtcStamp (Get-Date)); latestSha = $after; reason = $null } | Out-Null
        }
        else {
            Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'o processo de atualizacao terminou sem registrar o resultado' } | Out-Null
        }
    }
    if ($before -and $after -and $before -ne $after) {
        # A prova (e a volta atras que vem com ela) vale para a versao nova desde o primeiro segundo: a versao recem-instalada
        # do Python ja a gravou ANTES da troca; aqui ela so e gravada se faltar. Sem conseguir grava-la (disco cheio), a versao
        # nova nunca ficaria no ar sem prova: volta para a anterior agora.
        $existing = (Get-Content -LiteralPath $trial -ErrorAction SilentlyContinue) -split '\|', 2
        if (-not ($existing.Count -eq 2 -and $existing[0] -eq $after)) {
            # Antivirus ou arquivo em uso soltam em instantes: 3 tentativas antes de desistir da versao.
            $wrote = $false
            for ($try = 1; $try -le 3 -and -not $wrote; $try++) {
                try { [System.IO.File]::WriteAllText($trial, ($after + '|0'), [System.Text.Encoding]::ASCII); $wrote = $true }
                catch { if ($try -lt 3) { Start-Sleep -Seconds 1 } }
            }
            if (-not $wrote) {
                Write-SupLog 'ERROR' 'nao consegui gravar a prova da versao nova (disco cheio?); volto para a anterior'
                Add-Diagnostic 'update.trial_unwritable' 'error' 'nao consegui gravar a prova da versao nova; voltou para a anterior'
                # Sem bloquear: a falha foi do PC (disco, antivirus), nao da versao; ela volta a ser tentada na proxima checagem.
                # Marcada como falta de espaco so se o disco esta mesmo baixo: sem espaco faltando o motivo e outro (antivirus, arquivo
                # preso) e o adiamento normal, que cresce, vale.
                $trialCause = ''
                if (Test-LowDisk) { $trialCause = 'lowdisk' }
                [void](Invoke-Rollback 'nao consegui gravar a prova da versao nova; voltei para a anterior' $false $trialCause)
            }
        }
        return $true
    }
    return $false
}

function Remove-InstallFolder([string]$Path) {
    # Removes a folder of the installation, never through a link (Remove-OwnedTree).
    try { Remove-OwnedTree (Assert-InsideRoot $Path $base) $base }
    catch { Write-SupLog 'WARNING' ('nao apaguei ' + $Path + ': ' + $_.Exception.Message) }
}

function Move-Folder([string]$From, [string]$To) {
    # Renomeacao de verdade (Directory.Move): ou troca o nome inteiro ou falha sem tocar em nada. O Move-Item, quando ha um
    # arquivo aberto dentro da pasta, cai para copiar-e-apagar e deixa metade dos arquivos em cada lugar.
    # Uma renomeacao nao toca no que esta atras de um link, entao aqui basta os dois lados serem da instalacao.
    foreach ($path in @($From, $To)) { if (-not (Test-InsideRoot $path $base)) { throw "fora da pasta da instalacao: $path" } }
    [System.IO.Directory]::Move([System.IO.Path]::GetFullPath($From), [System.IO.Path]::GetFullPath($To))
}

function Note-Run([double]$Seconds) {
    if (-not (Test-Path -LiteralPath $trial)) { return }
    $parts = (Get-Content -LiteralPath $trial -ErrorAction SilentlyContinue) -split '\|', 2
    if ($parts.Count -ne 2 -or $parts[0] -ne (Get-Version)) { return }
    if ($Seconds -ge 600) { Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue; return }
    $falls = 0
    [void][int]::TryParse($parts[1], [ref]$falls)
    $falls++
    Write-SupLog 'WARNING' ('a versao em prova caiu (' + $falls + ' de 3) depois de ' + [int]$Seconds + ' s')
    if ($falls -lt 3 -or -not (Test-Path -LiteralPath $previous)) {
        [System.IO.File]::WriteAllText($trial, ($parts[0] + '|' + $falls), [System.Text.Encoding]::ASCII)
        return
    }
    if ($script:pointerActive) {
        # So grava o ponteiro de novo: a anterior esta inteira, com o ambiente dela.
        if (Invoke-PointerRollback 'a versao nova caiu repetidamente; voltei para a anterior' $true) { $script:wentBack = $true }
        return
    }
    $bad = Join-Path $runtime ('app.rejected-' + $parts[0].Substring(0, 12))
    Remove-InstallFolder $bad
    try {
        Move-Folder $source $bad
        Move-Folder $previous $source
        $script:wentBack = $true
        if (-not (Select-String -LiteralPath $blocked -SimpleMatch $parts[0] -Quiet -ErrorAction SilentlyContinue)) {
            Add-Content -LiteralPath $blocked -Value $parts[0] -Encoding ASCII
        }
        Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue
        Set-UpdateState @{ outcome = 'rolled_back'; rolledBack = $true; blockedSha = $parts[0]; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'a versao nova caiu repetidamente; voltei para a anterior' } | Out-Null
        Write-SupLog 'ERROR' 'a versao nova caiu tres vezes seguidas; voltei para a anterior e bloqueei a nova'
        Add-Diagnostic 'update.rolled_back' 'error' 'a versao nova caiu tres vezes seguidas; voltou para a anterior'
    } catch { }
}

# Nenhum processo novo pode abrir (nem piscar) uma janela. Este script ja roda num console oculto, e os filhos
# chamados direto (`& $Uv ...`, `& taskkill.exe ...`) herdam esse console. Para o que precisa ficar vivo em paralelo
# usamos a classe Process com CreateNoWindow: o Start-Process cria um console novo e so depois o esconde (pisca).
function Start-Hidden([string]$File, [string]$Arguments, [bool]$NoSync = $false, [hashtable]$Environment = $null) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $File
    $info.Arguments = $Arguments
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    # So no filho (o ambiente do supervisor nao muda): o `uv run` do agente e do icone nao faz sync implicito, sem prazo e sem
    # --frozen, num ambiente que este supervisor acabou de preparar (ou de manter) com prazo.
    if ($NoSync) { $info.EnvironmentVariables['UV_NO_SYNC'] = '1' }
    # So no filho: a passagem sem queda sobe a versao nova com o ambiente e a pasta dela, sem mexer no deste supervisor.
    if ($null -ne $Environment) { foreach ($name in $Environment.Keys) { $info.EnvironmentVariables[[string]$name] = [string]$Environment[$name] } }
    return [System.Diagnostics.Process]::Start($info)
}

function Start-ReadyAgent([string]$Uv) {
    # Ambiente ja conferido: o programa dele abre direto, sem o `uv run` antes (que so o conferiria de novo), com as variaveis
    # que o `uv` daria ao filho. Nulo se nao abrir (bloqueado, incompleto): quem chama usa o `uv`.
    $scripts = Join-Path $script:agentVenv 'Scripts'
    $environment = @{ VIRTUAL_ENV = $script:agentVenv; PATH = ($scripts + ';' + $env:PATH); UV = $Uv; UNIOVER_START_FILES = $startFiles }
    try { return Start-Hidden (Join-Path $scripts 'uniover-agent.exe') 'run' $true $environment } catch { return $null }
}

function Start-Tray([string]$Uv) {
    $arguments = 'run --project "' + $source + '" --no-dev uniover-agent tray'
    return Start-Hidden $Uv $arguments ([bool]$script:noSyncLaunch)
}

function Get-LogonTime {
    # Quando esta sessao do Windows comecou (o explorer.exe mais antigo dela). O teste pode fixar o instante por
    # UNIOVER_SUPERVISOR_LOGON_AT (UTC, ISO 8601); sem explorer (sessao sem area de trabalho) devolve nulo.
    try {
        $forced = [Environment]::GetEnvironmentVariable('UNIOVER_SUPERVISOR_LOGON_AT')
        if ($forced) { return [DateTime]::Parse($forced, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind).ToLocalTime() }
        $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
        # O sihost.exe nasce no logon e nao reinicia com a Area de Trabalho; o explorer.exe reinicia quando trava ou e
        # fechado, e so por ele um explorer novo faria o pedido do icone desta sessao parecer velho (o icone sumia).
        $first = Get-Process -Name sihost, explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session } | Sort-Object StartTime | Select-Object -First 1
        if ($first) { return $first.StartTime }
    } catch { }
    return $null
}

function Test-TrayClosed {
    # O "Sair" do icone deixa runtime\tray-closed e o icone nao deve voltar sozinho. O sinal vale ate o proximo logon:
    # se foi deixado antes de a sessao atual do Windows comecar, esta velho e e apagado. Uma atualizacao (que reinicia
    # este supervisor) nao apaga nada, entao quem fechou o icone nao o ve reaparecer a cada versao nova.
    $flag = Join-Path $runtime 'tray-closed'
    if (-not (Test-Path -LiteralPath $flag)) { return $false }
    try {
        $logon = Get-LogonTime
        if ($null -ne $logon -and (Get-Item -LiteralPath $flag).LastWriteTime -lt $logon) {
            Remove-Item -LiteralPath $flag -Force -ErrorAction SilentlyContinue
            return $false
        }
    } catch { }
    return $true
}

function Test-TrayRequested {
    # A entrada de Aplicativos de inicializacao pede somente o icone. Se a pessoa a desabilitou,
    # a tarefa ainda protege o agente, mas nao abre o icone no proximo logon.
    $request = Join-Path $runtime 'tray-start-request'
    if (-not (Test-Path -LiteralPath $request)) { return $false }
    try {
        $logon = Get-LogonTime
        if ($null -eq $logon -or (Get-Item -LiteralPath $request).LastWriteTime -lt $logon) { return $false }
    } catch { return $false }
    return $true
}

$script:sessionWaits = $false
$script:trayStarted = $null
$script:trayWatch = $null
$script:restartOnly = $false
$script:restartPending = $false
$script:trayFalls = 0
$script:trayRetryAt = [DateTime]::MinValue
function Update-Tray([string]$Uv) {
    # Mantem o icone de pe, menos quando a pessoa o fechou pelo "Sair". Um icone que cai logo ao abrir nao entra em laco:
    # a espera dobra (de 15 s ate 30 min) e a queda vira diagnostico para o dono.
    if ($script:sessionWaits) { return }
    $current = $script:tray
    if ($null -ne $current -and -not $current.HasExited) { return }
    $now = Get-Date
    if ($null -ne $current) {
        $script:tray = $null
        $code = $null
        try { $code = $current.ExitCode } catch { }
        $lived = 9999
        if ($null -ne $script:trayStarted) { $lived = ($now - $script:trayStarted).TotalSeconds }
        if ($lived -ge 120) { $script:trayFalls = 0 }
        elseif (-not (Test-Path -LiteralPath (Join-Path $runtime 'tray-closed'))) {
            $script:trayFalls++
            # A primeira volta e em segundos (5 s); so quedas seguidas alongam a espera (10, 20, 40 s... ate 30 min).
            $seconds = [Math]::Min(5 * [Math]::Pow(2, [Math]::Min($script:trayFalls - 1, 9)), 1800)
            $script:trayRetryAt = $now.AddSeconds($seconds)
            if ($null -ne $code -and $code -ne 0) {
                Write-SupLog 'WARNING' ('o icone da bandeja caiu logo ao abrir (codigo ' + $code + ')')
                Add-Diagnostic 'tray.exited' 'error' ('o icone da bandeja caiu logo ao abrir (codigo ' + $code + ')')
            }
        }
    }
    if ((Test-TrayClosed) -or -not (Test-TrayRequested)) { return }
    if ($now -lt $script:trayRetryAt) { return }
    $script:trayStarted = $now
    $script:tray = Start-Tray $Uv
    # O icone aberto vale como pedido desta sessao: um supervisor que reinicia (atualizacao, processo morto por fora) o
    # abre de novo em segundos em vez de esperar um pedido novo do atalho.
    if ($null -ne $script:tray) {
        try { [System.IO.File]::WriteAllText((Join-Path $runtime 'tray-start-request'), '', [System.Text.Encoding]::ASCII) } catch { }
    }
}

function Test-OwnerStalled {
    # O pulso (`last-alive`) do dono desta instalacao esta parado alem do limite da deteccao de travamento? Sem o arquivo
    # nada prova (um dono que nunca gravou pulso nao e julgado por ele). So vale na segunda vez que o mesmo carimbo
    # velho e visto: um PC que acordou agora ainda tem o carimbo antigo, mas o dono o regrava no minuto seguinte.
    try {
        $write = (Get-Item -LiteralPath (Join-Path $runtime 'last-alive') -ErrorAction Stop).LastWriteTimeUtc
    } catch { $script:ownerSeenStamp = $null; return $false }
    if (([DateTime]::UtcNow - $write).TotalSeconds -lt ($hangLaps * $lapSeconds)) { $script:ownerSeenStamp = $null; return $false }
    if ($script:ownerSeenStamp -eq $write) { return $true }
    $script:ownerSeenStamp = $write
    return $false
}

function Get-ConnectedTime {
    # Quando o agente desta volta conectou (runtime\connected.json); nulo enquanto nao conectou.
    try {
        $text = [System.IO.File]::ReadAllText((Join-Path $runtime 'connected.json'))
        if ($text -notmatch '"connectedAt"\s*:\s*"([^"]+)"') { return $null }
        $at = ConvertTo-UtcTime $Matches[1]
        if ($null -ne $at -and $at -ge $script:started.ToUniversalTime()) { return $at }
    } catch { }
    return $null
}

function Get-StartSteps {
    # Os passos de dentro do agente (connected.json, segundos Unix) e a hora do lancador; o que faltar fica nulo.
    $steps = @{}
    try { if ($env:UNIOVER_LAUNCHER_PROCESS -match '^\d+:(\d+)$') { $steps['launcher'] = [DateTime]::FromFileTimeUtc([long]$Matches[1]) } } catch { }
    try {
        $text = [System.IO.File]::ReadAllText((Join-Path $runtime 'connected.json'))
        foreach ($name in @('python', 'code', 'main', 'imports', 'ask')) {
            if ($text -match ('"' + $name + '"\s*:\s*(\d+)(?:\.(\d{1,3}))?')) {
                $ms = [long]$Matches[1] * 1000 + [long]([string]$Matches[2]).PadRight(3, '0')
                $steps[$name] = [DateTimeOffset]::FromUnixTimeMilliseconds($ms).UtcDateTime
            }
        }
    } catch { }
    return $steps
}

$script:firstLaunch = $null
# Como o primeiro agente abriu: `direct` (o programa do ambiente) ou `uv`.
$script:startVia = '-'
# Os arquivos que a ultima partida leu (o agente grava depois de conectar); so o primeiro agente os le adiantado.
$startFiles = Join-Path $runtime 'start-files.txt'
function Test-LaunchDeadline([double]$Seconds) {
    # Counted once, from the first agent this supervisor launched: $script:started moves with every new attempt. Without
    # any launch yet (the sync keeps failing, no uv, no app folder), from the start of the supervisor.
    $from = $(if ($null -ne $script:firstLaunch) { $script:firstLaunch } else { $script:supervisorStart })
    return (((Get-Date) - $from).TotalSeconds -ge $Seconds)
}

function Complete-Start {
    # Fecha a partida uma vez, quando o agente conecta (ou depois de $startLimitSeconds): devolve as prioridades ao normal e
    # grava a linha com os segundos desde a entrada no Windows, o numero que acompanha a partida.
    if (-not $script:startOpen) { return }
    $connected = Get-ConnectedTime
    if ($null -eq $connected -and -not (Test-LaunchDeadline $startLimitSeconds)) { return }
    $script:startOpen = $false
    Remove-Item -LiteralPath 'Env:UNIOVER_START_BOOST' -ErrorAction SilentlyContinue
    $own = [System.Diagnostics.Process]::GetCurrentProcess()
    try { $own.PriorityClass = 'Normal' } catch { }
    try {
        if ($env:UNIOVER_LAUNCHER_PROCESS -match '^(\d+):(\d+)$') {
            $launcher = [System.Diagnostics.Process]::GetProcessById([int]$Matches[1])
            if ($launcher.StartTime.ToFileTimeUtc() -eq [long]$Matches[2]) { $launcher.PriorityClass = 'Normal' }
        }
    } catch { }
    try {
        $logon = Get-LogonTime
        if ($null -eq $logon) { return }
        $culture = [System.Globalization.CultureInfo]::InvariantCulture
        $since = { param($at) if ($null -eq $at) { '-' } else { [Math]::Round(($at.ToUniversalTime() - $logon.ToUniversalTime()).TotalSeconds, 1).ToString($culture) } }
        $trigger = $script:startTrigger
        # A repeticao da tarefa (10 min) so sobe alguem longe da entrada no Windows; perto dela, e o gatilho de entrada.
        if ($trigger -eq 'task') { $trigger = $(if (($own.StartTime - $logon).TotalSeconds -le 300) { 'task_sign_in' } else { 'task_repeat' }) }
        $inner = ''
        $steps = $(if ($null -ne $connected) { Get-StartSteps } else { @{} })
        foreach ($name in @('launcher', 'python', 'code', 'main', 'imports', 'ask')) { $inner += ' ' + $name + '_s=' + (& $since $steps[$name]) }
        $mode = $(if ($script:fastStart) { 'agent_first' } else { 'sync_first' })
        Write-SupLog 'INFO' ('partida: trigger=' + $trigger + ' mode=' + $mode + ' via=' + $script:startVia + ' supervisor_s=' + (& $since $own.StartTime) + ' agent_s=' + (& $since $script:started) + ' connected_s=' + (& $since $connected) + $inner)
    } catch { }
}

# --- Ambiente pronto: runtime\env-ready.txt ------------------------------------------------------------------------------
# Gravado depois de um `uv sync` completo e apagado antes do proximo, ou se o agente cair logo: enquanto ele confere com a versao,
# o uv.lock e os executaveis do ambiente, a partida sobe o agente primeiro e o sync e a atualizacao vem depois de ele conectar.
$envReadyFile = Join-Path $runtime 'env-ready.txt'
function Get-EnvironmentMark {
    try {
        $venv = Get-VenvDir
        $sha = Get-Version
        if (-not $sha) { return '' }
        foreach ($needed in @('pyvenv.cfg', 'Scripts\python.exe', 'Scripts\uniover-agent.exe')) {
            if (-not (Test-Path -LiteralPath (Join-Path $venv $needed) -PathType Leaf)) { return '' }
        }
        $lock = [System.IO.File]::ReadAllBytes((Join-Path $source 'uv.lock'))
        $hash = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($lock)) -replace '-', ''
        return ($sha + '|' + $venv + '|' + $hash)
    } catch { return '' }
}

function Clear-EnvironmentReady { Remove-Item -LiteralPath $envReadyFile -Force -ErrorAction SilentlyContinue }

function Save-EnvironmentReady {
    $mark = Get-EnvironmentMark
    if ($mark) { try { [System.IO.File]::WriteAllText($envReadyFile, $mark, [System.Text.Encoding]::UTF8) } catch { Clear-EnvironmentReady } }
}

function Set-AgentProgramName {
    # O uv grava o uniover-agent.exe sem descricao e o Windows mostra o nome do arquivo. Sem o nome o agente sobe igual.
    $python = Join-Path (Get-VenvDir) 'Scripts\python.exe'
    # Direto, sem o cmd.exe do Invoke-Bounded: ele abre um aviso na tela quando o programa nao e valido, e espera por ele.
    $naming = $null
    try {
        $naming = Start-Hidden $python ('-I -m uniover_agent.adapters.program_name "' + $source + '"')
        # Passado o prazo o agente sobe: o ajuste tem o prazo dele e nao troca um programa que ja esta aberto.
        [void]$naming.WaitForExit(30000)
    } catch { } finally { if ($naming) { $naming.Dispose() } }
}

function Test-EnvironmentReady {
    # Uma versao em prova (ou o que sobrou dela) sempre passa pelo sync primeiro.
    if (Test-Path -LiteralPath $trial) { return $false }
    $mark = Get-EnvironmentMark
    if (-not $mark) { return $false }
    try { return ([System.IO.File]::ReadAllText($envReadyFile, [System.Text.Encoding]::UTF8) -ceq $mark) } catch { return $false }
}

function Test-EnvironmentDrift([string]$Uv) {
    # O sync que a partida adiou, so como conferencia: o agente esta usando o ambiente. So o codigo 1 ("precisa mudar") conta; um
    # uv que nao conhece --check (2) ou um prazo estourado nao derruba um agente que conectou.
    $run = Invoke-Bounded $Uv ('sync --frozen --check --project "' + $source + '" --quiet --no-dev') 120
    return (-not $run.TimedOut -and $run.ExitCode -eq 1)
}

function Initialize-Session {
    # O que a partida nao precisa esperar: com o ambiente pronto roda depois de o agente subir.
    if ($script:sessionReady) { return }
    $script:sessionReady = $true
    # A troca atomica: o custo da compilacao fica aqui e, se ela faltar, o log diz desde o inicio.
    $null = Initialize-AtomicMove
    Remove-StaleChildOutputs
    Update-AnchorLauncher
    Ensure-TrayShortcut
    Ensure-UninstallEntry
    Touch-Alive
}

function Complete-Session {
    # O icone (outro Python inteiro) e os atalhos disputavam disco e processador com o agente: esperam ele conectar, ou o prazo.
    if (-not $script:sessionWaits) { return }
    if ($null -eq (Get-ConnectedTime) -and -not (Test-LaunchDeadline $sessionWaitSeconds)) { return }
    $script:sessionWaits = $false
    Initialize-Session
}

function Wait-Lap([double]$Seconds, [string]$Uv) {
    # A espera de uma volta, em fatias curtas: quem pede o icone de volta pelo atalho do menu Iniciar (que apaga o
    # tray-closed) nao espera os 15 s da volta.
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) {
        $left = ($end - (Get-Date)).TotalMilliseconds
        Start-Sleep -Milliseconds ([int][Math]::Min(1000, [Math]::Max(50, $left)))
        Complete-Start
        Complete-Session
        if ($null -eq $script:tray -or $script:tray.HasExited) { Update-Tray $Uv }
    }
}

function Test-OwnShortcut($Link, [string[]]$Roots) {
    # Ours: it opens the tray from inside one of these folders of the installation. Its name and description prove nothing.
    $file = Get-TrayShortcutFile $Link
    foreach ($root in $Roots) { if (Test-InsideRoot $file $root) { return $true } }
    return $false
}

function Move-StartupApproval([string]$OldFile, [string]$NewFile) {
    # O Windows guarda a escolha de desabilitar a inicializacao pelo nome do .lnk. Renomear
    # sem levar esse valor junto religaria o icone contra a escolha da pessoa.
    $key = $null
    try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey(
            'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder', $true)
        if ($null -eq $key) { return $true }
        $old = $key.GetValue($OldFile, $null)
        if ($old -is [byte[]]) {
            $current = $key.GetValue($NewFile, $null)
            if ($current -isnot [byte[]] -or ($old.Length -gt 0 -and $old[0] -eq 3)) {
                $key.SetValue($NewFile, $old, [Microsoft.Win32.RegistryValueKind]::Binary)
            }
            $key.DeleteValue($OldFile, $false)
        }
        return $true
    } catch {
        Write-SupLog 'WARNING' 'nao consegui preservar a escolha de inicializacao ao renomear o atalho'
        return $false
    } finally { if ($null -ne $key) { $key.Dispose() } }
}

function Test-TrayProgram([string]$Program) {
    $stream = $null; $hash = $null; $process = $null
    try {
        # The digest travels in the verified package. Hold the file read-only through the probe.
        $expected = [IO.File]::ReadAllText("$Program.sha256").Trim()
        $stream = [IO.File]::Open($Program, 'Open', 'Read', 'Read')
        $hash = [Security.Cryptography.SHA256]::Create()
        if ([BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') -ine $expected) { return $false }
        $process = Start-Hidden $Program '--check-tray'
        if (-not $process.WaitForExit(5000)) { $process.Kill(); return $false }
        return $process.ExitCode -eq 42
    } catch { return $false }
    finally {
        if ($process) { $process.Dispose() }
        if ($hash) { $hash.Dispose() }
        if ($stream) { $stream.Dispose() }
    }
}

function Ensure-TrayShortcut {
    # O menu Iniciar traz o icone de volta depois do "Sair". A pasta Inicializar torna o mesmo
    # icone visivel em Aplicativos de inicializacao; a tarefa continua vigiando o agente. Os dois
    # caminhos passam pelo mutex do lancador. A atualizacao refaz os atalhos sem instalador/UAC.
    try {
        $script = Join-Path $source 'tools\tray-open.vbs'
        if (-not (Test-Path -LiteralPath $script)) { return }
        $name = [string]$startupNames.startup_app_name
        $taskName = [string]$startupNames.scheduled_task_name
        $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
        $startup = Join-Path $programs 'Startup'
        $target = Join-Path $source 'tools\uniover.exe'
        $wanted = '--tray'
        if (-not (Test-TrayProgram $target)) {
            Add-Diagnostic 'tray.program_unavailable' 'warn' 'programa da bandeja indisponivel; usando o atalho de script ate a proxima partida'
            $target = Join-Path $env:SystemRoot 'System32\wscript.exe'
            $wanted = '"' + $script + '"'
        }
        $shell = New-Object -ComObject WScript.Shell
        $icon = Join-Path $source 'assets\tray\connected.ico'
        $startupReady = $false
        $startupCreated = $false
        foreach ($folder in @($programs, $startup)) {
            # Sem tarefa nao houve opcao de inicio automatico na instalacao manual.
            if ($folder -eq $startup -and -not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) -and
                -not (Get-ScheduledTask -TaskName 'UniOver agente' -ErrorAction SilentlyContinue)) { continue }
            New-Item -ItemType Directory -Path $folder -Force | Out-Null
            $path = Join-Path $folder ($name + '.lnk')
            $present = Test-Path -LiteralPath $path
            $working = if ($folder -eq $startup) { $runtime } else { $base }
            if ($present) {
                $existing = $shell.CreateShortcut($path)
                # O instalador deixa no menu Iniciar um atalho para o site; o alvo dele e um endereco, que volta vazio na leitura.
                $webLink = $folder -eq $programs -and -not $existing.TargetPath -and $existing.Description -ceq 'Abrir o UniOver'
                # A pasta fixa continua nossa quando a instalacao mudou para outra: um atalho para la tambem e refeito.
                if (-not (Test-OwnShortcut $existing @($base, $anchor)) -and -not $webLink) {
                    Add-Diagnostic 'tray.shortcut_conflict' 'warn' 'outro programa usa o nome do atalho da bandeja'
                    continue
                }
            }
            # Para o Windows, UniOver.lnk e uniover.lnk sao o mesmo arquivo, e gravar por cima mantem as letras antigas.
            try {
                Get-ChildItem -LiteralPath $folder -Filter ($name + '.lnk') | Where-Object { $_.Name -cne ($name + '.lnk') } |
                    ForEach-Object { [System.IO.File]::Move($_.FullName, $path) }
            } catch { }
            if ($present) {
                if ($existing.Arguments -ceq $wanted -and $existing.TargetPath -eq $target -and
                    $existing.WorkingDirectory -eq $working -and
                    (-not (Test-Path -LiteralPath $icon) -or $existing.IconLocation -eq ($icon + ',0'))) {
                    if ($folder -eq $startup) { $startupReady = $true }
                    continue
                }
            }
            $link = $shell.CreateShortcut($path)
            $link.TargetPath = $target
            $link.Arguments = $wanted
            # O tray-open.vbs distingue por esta pasta a entrada de inicializacao de um clique no menu Iniciar.
            $link.WorkingDirectory = $working
            $link.Description = 'Mostrar o icone do UniOver na bandeja'
            if (Test-Path -LiteralPath $icon) { $link.IconLocation = $icon + ',0' }
            $link.Save()
            if ($folder -eq $startup) { $startupReady = $true; $startupCreated = $true }
        }
        $marker = Join-Path $runtime 'startup-label.txt'
        if (-not $startupReady) {
            Add-Diagnostic 'tray.startup_entry_missing' 'warn' 'nao consegui confirmar a entrada da bandeja em Aplicativos de inicializacao'
            # A bandeja continua nesta sessao e a proxima partida tenta criar o atalho de novo.
            [System.IO.File]::WriteAllText((Join-Path $runtime 'tray-start-request'), '', [System.Text.Encoding]::ASCII)
            return
        }
        $oldName = ''
        try { $oldName = [System.IO.File]::ReadAllText($marker, [System.Text.Encoding]::UTF8).Trim() } catch { }
        if (-not $oldName) { $oldName = 'UniOver Agente' }
        # Limpa todos os nomes anteriores conhecidos, inclusive uma primeira atualizacao sem marcador.
        # So um atalho NOSSO (Test-OwnShortcut) pode ser removido. No Startup, a preferencia
        # habilitado/desabilitado acompanha o nome novo antes de apagar o antigo.
        $oldNames = @($oldName, 'UniOver Agente', 'UniOver agente', 'UniOver Agent', 'UniOver') | Select-Object -Unique
        foreach ($old in $oldNames) {
            if (-not $old -or $old -ieq $name -or $old -match '[\\/:*?"<>|]') { continue }
            foreach ($folder in @($programs, $startup)) {
                $oldPath = Join-Path $folder ($old + '.lnk')
                if (-not (Test-Path -LiteralPath $oldPath -PathType Leaf)) {
                    # Uma entrada antiga pode sobreviver no registro mesmo depois de o .lnk sumir.
                    if ($folder -eq $startup) { [void](Move-StartupApproval ($old + '.lnk') ($name + '.lnk')) }
                    continue
                }
                $oldLink = $shell.CreateShortcut($oldPath)
                if (Test-OwnShortcut $oldLink @($base, $anchor)) {
                    if ($folder -eq $startup -and -not (Move-StartupApproval ($old + '.lnk') ($name + '.lnk'))) { continue }
                    Remove-Item -LiteralPath $oldPath -Force
                }
            }
        }
        if ($startupCreated -or -not (Test-Path -LiteralPath $marker)) {
            # Primeiro upgrade: o agente instalado ja tinha bandeja sem entrada Startup. Mostra o
            # icone agora; no proximo logon so o atalho habilitado fara o pedido da sessao.
            [System.IO.File]::WriteAllText((Join-Path $runtime 'tray-start-request'), '', [System.Text.Encoding]::ASCII)
        }
        [System.IO.File]::WriteAllText($marker, $name, [System.Text.Encoding]::UTF8)
        Write-SupLog 'INFO' 'atalhos da bandeja conferidos no menu Iniciar e em Aplicativos de inicializacao'
    } catch {
        Write-SupLog 'WARNING' 'nao consegui criar o atalho do icone da bandeja'
        Add-Diagnostic 'tray.shortcut_failed' 'warn' 'nao consegui criar o atalho do icone da bandeja no menu Iniciar'
    }
}

function Get-DisplayVersion {
    # Versao do pacote instalado (pyproject.toml da pasta app); sem ele, o inicio do commit de .version. Nunca um valor fixo.
    try {
        $text = [System.IO.File]::ReadAllText((Join-Path $source 'pyproject.toml'), [System.Text.Encoding]::UTF8)
        $m = [regex]::Match($text, '(?m)^version\s*=\s*"([0-9][0-9A-Za-z.+-]{0,40})"')
        if ($m.Success) { return $m.Groups[1].Value }
    } catch { }
    $sha = Get-Version
    if ($sha -and $sha.Length -ge 7) { return $sha.Substring(0, 7) }
    return $null
}

function Ensure-UninstallEntry {
    # Entrada por usuario (HKCU, sem UAC) em Aplicativos instalados. O desinstalador vive em app\tools e a atualizacao o renova.
    $key = $null
    try {
        $script = Join-Path $source 'tools\uninstall-windows.ps1'
        if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { return }
        $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $command = '"' + $powershell + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $script + '"'
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $UninstallKeyName)
        $values = [ordered]@{
            DisplayName = $ProductName; Publisher = 'UniOver'; InstallLocation = $base
            UninstallString = $command; URLInfoAbout = $AboutUrl
        }
        $version = Get-DisplayVersion
        if ($version) { $values['DisplayVersion'] = $version }
        $icon = Join-Path $source 'assets\tray\connected.ico'
        if (Test-Path -LiteralPath $icon -PathType Leaf) { $values['DisplayIcon'] = $icon }
        foreach ($name in $values.Keys) { $key.SetValue($name, [string]$values[$name], [Microsoft.Win32.RegistryValueKind]::String) }
        $key.SetValue('NoModify', 1, [Microsoft.Win32.RegistryValueKind]::DWord)
        $key.SetValue('NoRepair', 1, [Microsoft.Win32.RegistryValueKind]::DWord)
    } catch {
        Write-SupLog 'WARNING' 'nao consegui registrar o UniOver em Aplicativos instalados'
    } finally { if ($null -ne $key) { $key.Dispose() } }
}

# Estado da atualizacao (runtime/update-status.json) e volta a versao anterior. Tudo isto e
# informativo ou pedido pelo dono: nada aqui pode derrubar o supervisor, entao nada levanta erro.
function Get-UtcStamp([DateTime]$Moment) {
    return $Moment.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
}

function Set-UpdateState([hashtable]$Changes) {
    try {
        $path = Join-Path $runtime 'update-status.json'
        Add-Type -AssemblyName System.Web.Extensions
        $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $state = @{}
        $raw = $null
        for ($try = 1; ; $try++) {
            if (-not (Test-Path -LiteralPath $path)) { break }
            try {
                $raw = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
                break
            } catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException] {
                break
            } catch {
                if ($try -ge 10) { throw }
                Start-Sleep -Milliseconds 200
            }
        }
        if ($null -ne $raw) {
            try {
                $old = $serializer.DeserializeObject($raw)
                if ($old -is [System.Collections.IDictionary]) {
                    foreach ($name in $old.Keys) { $state[$name] = $old[$name] }
                }
            } catch { $state = @{} }
        }
        foreach ($key in @($Changes.Keys)) {
            if ($null -eq $Changes[$key]) { [void]$state.Remove($key) } else { $state[$key] = $Changes[$key] }
        }
        $temp = $path + '.tmp'
        [System.IO.File]::WriteAllText($temp, $serializer.Serialize($state), (New-Object System.Text.UTF8Encoding($false)))
        Move-FileOver $temp $path
    } catch { Write-SupLog 'WARNING' ('nao consegui gravar update-status.json: ' + $_.Exception.Message) }
}

function Test-FreshFlag([string]$Path) {
    # Um pedido esquecido (agente rodando sem supervisor) nao vale depois de 10 minutos.
    try { return ((Get-Item -LiteralPath $Path).LastWriteTimeUtc -gt [DateTime]::UtcNow.AddMinutes(-10)) }
    catch { return $false }
}

function Test-RollbackReady {
    # Ha uma versao em prova (update-trial.txt e da versao atual) E uma anterior inteira para onde voltar. So nesse caso
    # uma falha do sync leva a volta atras; versao estavel (sem prova) com ambiente estragado se conserta apagando o ambiente.
    try {
        if (-not (Test-Path -LiteralPath $trial)) { return $false }
        $parts = (Get-Content -LiteralPath $trial -ErrorAction SilentlyContinue) -split '\|', 2
        if ($parts.Count -ne 2 -or $parts[0] -ne (Get-Version)) { return $false }
        if ($script:pointerActive -and -not (Test-SlotReady $script:previousSlot)) { return $false }
        return ((Test-Path -LiteralPath (Join-Path $previous 'pyproject.toml')) -and (Test-Path -LiteralPath (Join-Path $previous 'tools\run-agent.ps1')))
    } catch { return $false }
}

function Confirm-Trial {
    # A versao em prova rodou 10 minutos seguidos com o pulso em dia: esta confirmada. Sem isto a prova so acabava
    # quando o agente parava, e uma versao que nunca cai ficava "em prova" para sempre (e a atualizacao seguinte
    # esperava, para nao apagar a ultima versao boa).
    try {
        if (-not (Test-Path -LiteralPath $trial)) { return }
        $parts = (Get-Content -LiteralPath $trial -ErrorAction SilentlyContinue) -split '\|', 2
        if ($parts.Count -ne 2 -or $parts[0] -ne (Get-Version)) { return }
        Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue
        Set-UpdateState @{ outcome = 'updated'; checkedAt = (Get-UtcStamp (Get-Date)); reason = $null; rolledBack = $null; blockedSha = $null } | Out-Null
        Write-SupLog 'INFO' ('a versao nova se confirmou: 10 minutos estavel (' + $parts[0].Substring(0, [Math]::Min(12, $parts[0].Length)) + ')')
        Add-Diagnostic 'update.confirmed' 'info' 'a versao nova se confirmou depois de 10 minutos estavel'
    } catch { }
}

function Invoke-Rollback([string]$Reason = 'voltei para a versao anterior a pedido do administrador', [bool]$Block = $true, [string]$Cause = '') {
    # Volta para `app.previous` (a versao que a ultima atualizacao guardou) e bloqueia a que sai (salvo `$Block` falso: a
    # versao que sai nao tem defeito, o problema foi do PC). `$Cause` 'lowdisk': a devolucao foi por falta de espaco; ela fica
    # em `.deferred-lowdisk` (`sha|epoch`, o mesmo epoch da linha de `.deferred-versions`) e, se for a unica devolucao desse commit,
    # o primeiro adiamento dele expira quando o disco volta com folga (o `self-update` le).
    try {
        if ($script:pointerActive) { return (Invoke-PointerRollback $Reason $Block $Cause) }
        if (-not (Test-Path -LiteralPath $previous)) { return $false }
        $bad = Get-Version
        $tag = 'manual'
        if ($bad -and $bad.Length -ge 12) { $tag = $bad.Substring(0, 12) }
        $rejected = Join-Path $runtime ('app.rejected-' + $tag)
        Remove-InstallFolder $rejected
        Move-Folder $source $rejected
        try { Move-Folder $previous $source }
        catch {
            try { Move-Folder $rejected $source } catch { }
            throw
        }
        if ($Block -and $bad -and -not (Select-String -LiteralPath $blocked -SimpleMatch $bad -Quiet -ErrorAction SilentlyContinue)) {
            Add-Content -LiteralPath $blocked -Value $bad -Encoding ASCII
        }
        Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue
        $blockedValue = $null
        if ($Block) { $blockedValue = $bad }
        elseif ($bad) {
            # Devolvida por culpa do PC (demora, disco) e nao por defeito dela: nao e bloqueada, mas o self-update a adia por
            # 24 h (`.deferred-versions`, "sha|epoch"), senao atualizaria e voltaria em laco a cada checagem.
            $returnedAt = [int64][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            try { Add-Content -LiteralPath (Join-Path $runtime '.deferred-versions') -Value ($bad + '|' + $returnedAt) -Encoding ASCII } catch { }
            # A causa fica em arquivo a parte: o formato de `.deferred-versions` e lido pela versao anterior (a que acabou de
            # voltar), que ignoraria uma linha com campo a mais e reinstalaria a versao devolvida na hora.
            if ($Cause -eq 'lowdisk') {
                try { Add-Content -LiteralPath (Join-Path $runtime '.deferred-lowdisk') -Value ($bad + '|' + $returnedAt) -Encoding ASCII } catch { }
            }
        }
        Set-UpdateState @{ outcome = 'rolled_back'; rolledBack = $true; blockedSha = $blockedValue; checkedAt = (Get-UtcStamp (Get-Date)); reason = $Reason } | Out-Null
        Write-SupLog 'WARNING' ('voltei para a versao anterior: ' + $Reason)
        Add-Diagnostic 'update.rolled_back' 'warn' $Reason
        return $true
    } catch {
        Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'nao consegui voltar para a versao anterior' } | Out-Null
        Write-SupLog 'ERROR' 'nao consegui voltar para a versao anterior'
        Add-Diagnostic 'update.rollback_failed' 'error' 'nao consegui voltar para a versao anterior'
        return $false
    }
}

function Get-VenvDir {
    # O ambiente Python da versao em uso (o do ponteiro, ou runtime\venv no layout de sempre).
    if ($script:agentVenv) { return $script:agentVenv }
    return (Join-Path $runtime 'venv')
}

# --- Versao em uso: o ponteiro runtime\current.json ---------------------------------------------------------------------
# Cada versao preparada mora em `app.staging\<sha>` com o proprio ambiente Python em `runtime\venv-<sha>`; nada e renomeado
# (o ambiente instala o projeto em modo editavel, apontando para a pasta onde foi sincronizado). Trocar de versao e gravar
# este arquivo, e a volta atras e grava-lo de novo com a anterior. Sem o arquivo (ou com ele ilegivel/incompleto) vale o
# layout de sempre: `app` + `runtime\venv`, que nunca e apagado. O mesmo formato e lido pelo agente Python e pelo lancador.
$script:pointerActive = $false
$script:agentVenv = Join-Path $runtime 'venv'
$script:currentSlot = $null
$script:previousSlot = $null

function Read-JsonFile([string]$Path, [int]$Attempts = 1) {
    # Um JSON pequeno como hashtable; nulo se faltar, estiver ilegivel ou for grande demais (nao e nosso).
    # Na leitura do ponteiro, uma falha de acesso durante a troca nao deve mandar o agente para outra versao.
    for ($attempt = 1; ; $attempt++) {
        try {
            if ((Get-Item -LiteralPath $Path -ErrorAction Stop).Length -gt 4096) { return $null }
            $text = [System.IO.File]::ReadAllText($Path)
            break
        } catch {
            if ($attempt -ge $Attempts) { return $null }
            Start-Sleep -Milliseconds 100
        }
    }
    try {
        Add-Type -AssemblyName System.Web.Extensions
        $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        return $serializer.DeserializeObject($text)
    } catch { return $null }
}

function Resolve-InBase([string]$Relative) {
    # Caminho relativo da instalacao para o completo. Nulo se for absoluto, tiver `..` ou sair da pasta da instalacao.
    return (Resolve-InsideRoot $Relative $base)
}

function Get-RelativeToBase([string]$Full) {
    $root = [System.IO.Path]::GetFullPath($base).TrimEnd('\') + '\'
    return [System.IO.Path]::GetFullPath($Full).Substring($root.Length)
}

function ConvertTo-Slot($Raw) {
    # {sha, app, venv} do arquivo (caminhos relativos) para um hashtable de caminhos completos; nulo se invalido.
    if ($null -eq $Raw -or $Raw -isnot [System.Collections.IDictionary]) { return $null }
    $app = Resolve-InBase ([string]$Raw['app'])
    $venv = Resolve-InBase ([string]$Raw['venv'])
    if (-not $app -or -not $venv) { return $null }
    $sha = [string]$Raw['sha']
    if ($sha -notmatch '^[0-9a-f]{40}$') { $sha = $null }
    return @{ sha = $sha; app = $app; venv = $venv }
}

function Test-SlotReady($Slot, [bool]$NeedEnvironment = $true) {
    # A versao esta inteira: codigo, o supervisor dela e (para as preparadas) o ambiente Python.
    if ($null -eq $Slot) { return $false }
    if (-not (Test-Path -LiteralPath (Join-Path $Slot.app 'pyproject.toml')) -or -not (Test-Path -LiteralPath (Join-Path $Slot.app 'tools\run-agent.ps1'))) { return $false }
    if ($NeedEnvironment -and -not (Test-Path -LiteralPath (Join-Path $Slot.venv 'Scripts\python.exe'))) { return $false }
    return $true
}

function Update-Layout {
    # Resolve de novo qual versao esta em uso: o ponteiro (se a versao dele esta inteira, senao a anterior dele) ou o layout
    # de sempre. Define `$source`, `$previous`, o ambiente Python e `UNIOVER_APP_DIR` (que o agente e o icone leem).
    $legacySource = Join-Path $base 'app'
    $legacy = @{ sha = $null; app = $legacySource; venv = (Join-Path $runtime 'venv') }
    $script:pointerActive = $false
    $script:currentSlot = $legacy
    $script:previousSlot = $null
    $script:source = $legacySource
    $script:previous = Join-Path $base 'app.previous'
    $script:agentVenv = $legacy.venv
    # Sem `app.staging` nunca houve uma versao preparada nem troca de ponteiro: o arquivo que falta nao vai aparecer.
    $attempts = $(if (Test-Path -LiteralPath (Join-Path $base 'app.staging')) { 5 } else { 1 })
    $pointer = Read-JsonFile (Join-Path $runtime 'current.json') $attempts
    if ($null -ne $pointer -and $pointer -is [System.Collections.IDictionary]) {
        $current = ConvertTo-Slot $pointer['current']
        $before = ConvertTo-Slot $pointer['previous']
        if (Test-SlotReady $current) {
            $script:pointerActive = $true
            $script:currentSlot = $current
            $script:previousSlot = $before
        }
        elseif (Test-SlotReady $before) {
            # A versao do ponteiro nao esta inteira (apagada, ambiente perdido): sobe a anterior, e o aviso diz.
            Write-SupLog 'WARNING' 'a versao do ponteiro nao esta inteira; uso a anterior'
            Add-Diagnostic 'update.pointer_unusable' 'warn' 'a versao em uso nao estava inteira; o agente subiu com a anterior'
            $script:pointerActive = $true
            $script:currentSlot = $before
            $script:previousSlot = $null
        }
        elseif ($null -ne $current) {
            Write-SupLog 'WARNING' 'o ponteiro aponta para uma versao incompleta e nao ha anterior; volto ao layout de sempre'
        }
    }
    $script:source = $script:currentSlot.app
    $script:agentVenv = $script:currentSlot.venv
    if ($script:pointerActive -and $null -ne $script:previousSlot) { $script:previous = $script:previousSlot.app }
    $env:UV_PROJECT_ENVIRONMENT = $script:agentVenv
    $env:UNIOVER_APP_DIR = $script:source
}

function Write-Pointer($Current, $Previous) {
    # Grava `runtime\current.json` de uma vez (temporario + troca, sem o arquivo faltar). Nao levanta erro: devolve se gravou.
    try {
        $body = @{ v = 1; current = @{ sha = $Current.sha; app = (Get-RelativeToBase $Current.app); venv = (Get-RelativeToBase $Current.venv) } }
        if ($null -ne $Previous) { $body['previous'] = @{ sha = $Previous.sha; app = (Get-RelativeToBase $Previous.app); venv = (Get-RelativeToBase $Previous.venv) } }
        Add-Type -AssemblyName System.Web.Extensions
        $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $path = Join-Path $runtime 'current.json'
        $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($serializer.Serialize($body))
        # Nome novo a cada vez e `CreateNew`: um arquivo ou link que ja exista na pasta nunca e aberto nem alterado.
        $temp = $path + '.' + [System.Guid]::NewGuid().ToString('N') + '.tmp'
        $stream = New-Object System.IO.FileStream($temp, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write)
        try {
            try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
        } catch {
            Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
            throw
        }
        Move-FileOver $temp $path
        return $true
    } catch {
        Write-SupLog 'WARNING' ('nao consegui gravar current.json: ' + $_.Exception.Message)
        return $false
    }
}

function Get-PreparedSlot {
    # A versao que o `self-update` deixou pronta (runtime\prepared.json) e ainda esta inteira, ou nulo.
    $slot = ConvertTo-Slot (Read-JsonFile (Join-Path $runtime 'prepared.json'))
    if ($null -eq $slot -or -not $slot.sha) { return $null }
    if ($slot.app -ne (Resolve-InBase ('app.staging\' + $slot.sha))) { return $null }
    if (-not (Test-SlotReady $slot) -or -not (Test-Path -LiteralPath (Join-Path $slot.app '.version'))) { return $null }
    return $slot
}

function Add-BlockedVersion([string]$Sha) {
    if (-not $Sha) { return }
    try {
        if (-not (Select-String -LiteralPath $blocked -SimpleMatch $Sha -Quiet -ErrorAction SilentlyContinue)) {
            Add-Content -LiteralPath $blocked -Value $Sha -Encoding ASCII
        }
    } catch { }
}

function Invoke-PointerRollback([string]$Reason, [bool]$Block, [string]$Cause = '') {
    # Volta para a versao anterior do ponteiro: so grava o ponteiro de novo (nada e movido, o ambiente dela esta inteiro).
    # A versao que sai fica bloqueada (ou, se a culpa foi do PC, so adiada) e a prova dela acaba. Devolve se voltou.
    try {
        if (-not $script:pointerActive -or -not (Test-SlotReady $script:previousSlot)) { return $false }
        $bad = Get-Version
        # O bloqueio vai antes do ponteiro: se algo parar no meio, a versao ruim nao volta a ser instalada.
        if ($Block) { Add-BlockedVersion $bad }
        if (-not (Write-Pointer $script:previousSlot $null)) { return $false }
        Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue
        $blockedValue = $null
        if ($Block) { $blockedValue = $bad }
        elseif ($bad) {
            $returnedAt = [int64][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            try { Add-Content -LiteralPath (Join-Path $runtime '.deferred-versions') -Value ($bad + '|' + $returnedAt) -Encoding ASCII } catch { }
            if ($Cause -eq 'lowdisk') {
                try { Add-Content -LiteralPath (Join-Path $runtime '.deferred-lowdisk') -Value ($bad + '|' + $returnedAt) -Encoding ASCII } catch { }
            }
        }
        Update-Layout
        Set-UpdateState @{ outcome = 'rolled_back'; rolledBack = $true; blockedSha = $blockedValue; checkedAt = (Get-UtcStamp (Get-Date)); reason = $Reason } | Out-Null
        Write-SupLog 'WARNING' ('voltei para a versao anterior: ' + $Reason)
        Add-Diagnostic 'update.rolled_back' 'warn' $Reason
        return $true
    } catch {
        Write-SupLog 'ERROR' ('nao consegui voltar pelo ponteiro (' + $_.Exception.GetType().Name + '): ' + $_.Exception.Message)
        return $false
    }
}

# --- Janela de uma atualizacao: quanto tempo o agente ficou sem servir, medido (diagnostico `update.window`) -----------------
# O supervisor anota o instante da troca em runtime\update-window.json; o agente anota quando conectou (runtime\connected.json,
# `connectedAt`, e na passagem sem queda tambem `readyAt`, quando virou dono da TV e do PC, e o codigo `token` que o supervisor lhe passou). Quando as duas pontas existem, a
# janela e fechada em um diagnostico so (tempos em segundos, sem caminhos). Sobrevive a um reinicio do supervisor.
function ConvertTo-UtcTime($Text) {
    try { return [DateTime]::Parse([string]$Text, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() } catch { return $null }
}

function Set-UpdateWindow([string]$Mode, [string]$Sha, [string]$Token = '', $NewStartedAt = $null, $OldExitedAt = $null) {
    try {
        $window = @{ mode = $Mode; sha = $Sha; at = (Get-UtcStamp (Get-Date)) }
        if ($Token) { $window['token'] = $Token }
        if ($null -ne $NewStartedAt) { $window['newStartedAt'] = (Get-UtcStamp $NewStartedAt) }
        if ($null -ne $OldExitedAt) { $window['oldExitedAt'] = (Get-UtcStamp $OldExitedAt) }
        Add-Type -AssemblyName System.Web.Extensions
        $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $path = Join-Path $runtime 'update-window.json'
        [System.IO.File]::WriteAllText(($path + '.tmp'), $serializer.Serialize($window), (New-Object System.Text.UTF8Encoding($false)))
        Move-FileOver ($path + '.tmp') $path
    } catch { Write-SupLog 'WARNING' ('nao consegui gravar update-window.json: ' + $_.Exception.Message) }
}

function Complete-UpdateWindow {
    # Chamada a cada volta: sem janela aberta e so um Test-Path.
    $path = Join-Path $runtime 'update-window.json'
    if (-not (Test-Path -LiteralPath $path)) { return }
    $window = Read-JsonFile $path
    if ($null -eq $window) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue; return }
    $opened = ConvertTo-UtcTime $window['at']
    if ($null -eq $opened -or ([DateTime]::UtcNow - $opened).TotalMinutes -gt 30) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue; return }
    $marker = Read-JsonFile (Join-Path $runtime 'connected.json')
    if ($null -eq $marker) { return }
    $connected = ConvertTo-UtcTime $marker['connectedAt']
    if ($null -eq $connected) { return }
    $sha = [string]$window['sha']
    if ($sha.Length -gt 12) { $sha = $sha.Substring(0, 12) }
    if ([string]$window['mode'] -eq 'handover') {
        # So conta a marca do processo novo desta passagem (a do antigo e de antes nao tem o mesmo codigo, que o supervisor
        # passou so a ele por UNIOVER_WINDOW_TOKEN) e depois de ele virar o dono.
        if (-not $window['token'] -or [string]$marker['token'] -ne [string]$window['token']) { return }
        $ready = ConvertTo-UtcTime $marker['readyAt']
        $started = ConvertTo-UtcTime $window['newStartedAt']
        if ($null -eq $ready -or $null -eq $started) { return }
        $detail = 'mode=handover sha=' + $sha + ' new_start_to_connected_s=' + [Math]::Round(($connected - $started).TotalSeconds, 1) +
            ' connected_to_ready_s=' + [Math]::Round(($ready - $connected).TotalSeconds, 1) +
            ' total_s=' + [Math]::Round(($ready - $started).TotalSeconds, 1)
    }
    else {
        # Troca com reinicio (caminho de reserva): do instante em que o agente antigo foi encerrado ate a primeira conexao.
        if ($connected -lt $opened) { return }
        $detail = 'mode=restart sha=' + $sha + ' kill_to_connected_s=' + [Math]::Round(($connected - $opened).TotalSeconds, 1)
    }
    Add-Diagnostic 'update.window' 'info' $detail
    Write-SupLog 'INFO' ('janela da atualizacao: ' + $detail)
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
}

function Stop-Tree($Process) {
    # Um processo que este supervisor abriu: o handle guardado segura o PID, entao ele nao passa a ser de outro programa.
    if ($null -ne $Process -and -not $Process.HasExited) { & taskkill.exe /PID $Process.Id /T /F *> $null }
}

function Get-HandoverMark([string]$Token) {
    # A marca que o processo da passagem grava em `connected.json`: so vale a que traz o codigo desta passagem.
    $mark = Read-JsonFile (Join-Path $runtime 'connected.json')
    if ($null -ne $mark -and [string]$mark['token'] -eq $Token) { return $mark }
    return $null
}

function Request-OldExit([string]$Token) {
    # Pede a execucao em uso que saia de forma ordenada (como no 4410). O arquivo leva o codigo da passagem: a versao nova, que
    # tem o mesmo codigo, o ignora. Quem nao conhece o pedido (uma versao antiga) nao o le, e o supervisor derruba depois do prazo.
    # Formato `handover-exit:<codigo>` (o agente recusa vazio, parcial ou de outro formato) e gravacao atomica: temporario e renomeacao.
    # O destino pode estar aberto por um instante (antivirus, a leitura do agente): a troca tenta de novo por ate 2 s e registra se nao der.
    $path = Join-Path $runtime 'handover-exit'
    try {
        [System.IO.File]::WriteAllText(($path + '.tmp'), ('handover-exit:' + $Token), [System.Text.Encoding]::ASCII)
        Move-FileOver ($path + '.tmp') $path
        return
    } catch { }
    Remove-Item -LiteralPath ($path + '.tmp') -Force -ErrorAction SilentlyContinue
    Write-SupLog 'WARNING' 'nao consegui gravar o pedido de saida da versao em uso; ela sera derrubada no prazo'
}

function Clear-OldExitRequest {
    Remove-Item -LiteralPath (Join-Path $runtime 'handover-exit.tmp') -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $runtime 'handover-exit') -Force -ErrorAction SilentlyContinue
}

function Stop-WhenGone($Process, [double]$Seconds) {
    # Da a um processo que ja foi mandado sair o tempo de terminar o que tem em curso; passado o prazo, derruba a arvore dele.
    $until = (Get-Date).AddSeconds($Seconds)
    while (-not $Process.HasExited -and (Get-Date) -lt $until) { Touch-Alive; Start-Sleep -Milliseconds 200 }
    Stop-Tree $Process
}

function Clear-OwnTrial([string]$Sha) {
    # A prova gravada para a passagem que nao aconteceu nao vale: so se apaga a que e desta versao.
    try {
        $existing = (Get-Content -LiteralPath $trial -ErrorAction SilentlyContinue) -split '\|', 2
        if ($existing.Count -eq 2 -and $existing[0] -eq $Sha) { Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue }
    } catch { }
}

function Add-DeferredVersion([string]$Sha) {
    # Versao que nao deu certo por culpa possivel do PC (rede, API fora): nao e bloqueada, mas o self-update a adia (24 h, 72 h,
    # uma semana), como as devolvidas por demora ou disco.
    try { Add-Content -LiteralPath (Join-Path $runtime '.deferred-versions') -Value ($Sha + '|' + [int64][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) -Encoding ASCII } catch { }
}

function Get-UpdateMutexName {
    # O mesmo nome que o `self-update` (Python) calcula: caminho da instalacao sem barra final, em minusculas, SHA-256 (16 hex).
    $key = $base.TrimEnd('\', '/').ToLowerInvariant()
    $hash = [System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($key))
    return 'Local\UniOver-Update-' + (([System.BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant().Substring(0, 16))
}

function Invoke-Handover([string]$Uv, $Slot) {
    # A passagem inteira roda sob a trava de atualizacao que `self-update` (preparar e aplicar) tambem toma: um `self-update` manual
    # no meio dela apagaria candidatos e podaria a versao que esta subindo. Se a trava esta com outro, a passagem fica para a
    # proxima checagem (nada foi iniciado). A versao em passagem tambem fica marcada em `handover-sha.txt`, que a poda respeita.
    $mutex = $null
    $owned = $false
    try {
        $mutex = New-Object System.Threading.Mutex($false, (Get-UpdateMutexName))
        try { $owned = $mutex.WaitOne(0) }
        catch [System.Threading.AbandonedMutexException] { $owned = $true }
    } catch { $owned = $false }
    if (-not $owned) {
        if ($null -ne $mutex) { $mutex.Dispose() }
        Write-SupLog 'INFO' 'outra atualizacao esta em andamento (trava da instalacao); a passagem fica para a proxima checagem'
        return 'failed'
    }
    $marker = Join-Path $runtime 'handover-sha.txt'
    try {
        try { [System.IO.File]::WriteAllText($marker, [string]$Slot.sha, [System.Text.Encoding]::ASCII) } catch { }
        return (Invoke-HandoverLocked $Uv $Slot)
    }
    finally {
        Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
        Clear-OldExitRequest
        try { $mutex.ReleaseMutex() } catch { }
        $mutex.Dispose()
    }
}

function Invoke-HandoverLocked([string]$Uv, $Slot) {
    # Troca de versao SEM derrubar o uso: sobe o processo da versao nova (`run --handover`) enquanto o antigo ainda serve. O novo
    # conecta e diz `handover` no hello; a API o faz dono da conexao e fecha o antigo com 4410; o antigo termina o que estava em
    # curso, solta a TV e o PC e sai com 0; so entao o novo abre a TV e o canal direto. O ponteiro so muda depois de o antigo
    # sair com o novo de pe: ate la, falhar nao custa nada (o antigo segue servindo).
    # Devolve 'done', 'unsupported' (a API ainda nao sabe passar a conexao: o chamador usa o caminho de reserva) ou 'failed'.
    $sha = $Slot.sha
    $short = $sha.Substring(0, 12)
    $old = $process
    # A prova da versao nova vai ANTES de qualquer coisa: uma versao nunca fica no ar sem ela (e sem a volta atras que vem com
    # ela). Ela nao vale enquanto a versao em uso for outra (so se aplica a versao que esta instalada).
    try { [System.IO.File]::WriteAllText($trial, ($sha + '|0'), [System.Text.Encoding]::ASCII) }
    catch {
        Write-SupLog 'WARNING' 'nao consegui gravar a prova da versao nova (disco cheio?); nao faco a passagem agora'
        Add-Diagnostic 'update.trial_unwritable' 'error' 'nao consegui gravar a prova da versao nova; a passagem ficou para depois'
        return 'failed'
    }
    Remove-Item -LiteralPath (Join-Path $runtime 'connected.json') -Force -ErrorAction SilentlyContinue
    Clear-OldExitRequest
    $began = Get-Date
    $token = [guid]::NewGuid().ToString('N')
    # O prazo do agente conta do inicio do processo e nunca passa deste instante (o prazo do supervisor menos uma margem): ele
    # desiste sozinho (codigo 5, "adiada") antes de o supervisor encerrar a nova.
    $agentSeconds = [Math]::Max(1, $handoverSeconds - $handoverMarginSeconds)
    $deadlineEpoch = [string]([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + [int]$agentSeconds)
    $environment = @{ UV_PROJECT_ENVIRONMENT = $Slot.venv; UNIOVER_APP_DIR = $Slot.app; UNIOVER_WINDOW_TOKEN = $token; UNIOVER_HANDOVER_DEADLINE = $deadlineEpoch; UNIOVER_HANDOVER_TAKEOVER_SECONDS = [string]$handoverTakeoverSeconds }
    $new = $null
    try { $new = Start-Hidden $Uv ('run --project "' + $Slot.app + '" --no-dev uniover-agent run --handover') $true $environment } catch { }
    if ($null -eq $new) {
        Clear-OwnTrial $sha
        Write-SupLog 'WARNING' 'nao consegui iniciar o processo da versao nova; o agente atual segue servindo'
        return 'failed'
    }
    # Sem tocar no Handle logo apos iniciar, o Windows PowerShell 5.1 devolve ExitCode nulo.
    $null = $new.Handle
    Write-SupLog 'INFO' ('passagem sem queda: versao ' + $short + ' iniciada (pid ' + $new.Id + '); a atual segue servindo')
    $deadline = $began.AddSeconds($handoverSeconds)
    $oldExitedAt = $null
    $confirmedAt = $null
    $asked = $false
    $exitBy = $null
    while ($true) {
        Touch-Alive
        if ($new.HasExited) { break }
        if ($old.HasExited) { $oldExitedAt = Get-Date; break }
        # Uma antiga que ignora tanto o 4410 quanto o pedido ordenado nao pode fazer a candidata
        # vencer o prazo dela. A derrubada e contada do pedido, nao do prazo geral da passagem.
        if ($asked -and $null -ne $exitBy -and (Get-Date) -ge $exitBy) {
            Write-SupLog 'ERROR' ('a antiga nao saiu em ' + [int]$handoverExitSeconds + ' s depois do pedido; a antiga foi derrubada para a nova assumir')
            Add-Diagnostic 'update.handover_forced' 'warn' ('a versao nova conectou mas a antiga nao saiu em ' + [int]$handoverExitSeconds + ' segundos depois do pedido; a antiga foi derrubada para a nova assumir')
            Stop-Tree $old
            $oldExitedAt = Get-Date
            break
        }
        if ((Get-Date) -ge $deadline) { break }
        if (-not $asked) {
            if ($null -eq $confirmedAt) {
                $seen = Get-HandoverMark $token
                if ($null -ne $seen -and [bool]$seen['connectedAt']) { $confirmedAt = Get-Date }
            }
            elseif (((Get-Date) - $confirmedAt).TotalSeconds -ge $handoverAskSeconds) {
                # A API ja promoveu a nova e mandou a antiga sair, mas ela segue de pe (um 4409 no meio, uma versao sem o 4410):
                # pede a saida ordenada antes de qualquer derrubada.
                Request-OldExit $token
                $asked = $true
                $exitBy = (Get-Date).AddSeconds($handoverExitSeconds)
                Write-SupLog 'WARNING' ('a antiga nao saiu ' + [int]$handoverAskSeconds + ' s depois de a nova ser confirmada; pedi a saida ordenada')
            }
        }
        Start-Sleep -Milliseconds 400
    }
    if ($new.HasExited) {
        $code = $null
        try { $code = $new.ExitCode } catch { }
        Clear-OwnTrial $sha
        if ($old.HasExited) {
            # Os dois sairam: o laco do supervisor reinicia o agente da versao em uso (a antiga).
            # A antiga pode ter atendido o 4410 antes de o supervisor ver a queda da candidata.
            # Isso nao pode esconder uma falha da versao nova como simples adiamento.
            if ($code -ne 5 -and $code -ne 6 -and $code -ne 7) {
                Add-BlockedVersion $sha
                Add-Diagnostic 'update.rolled_back' 'error' 'a versao nova caiu na passagem; foi bloqueada e o agente reiniciou pela versao em uso'
                Set-UpdateState @{ outcome = 'blocked'; blockedSha = $sha; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'a versao nova caiu na passagem; bloqueada' } | Out-Null
            }
            elseif ($code -eq 5) {
                Add-DeferredVersion $sha
            }
            Write-SupLog 'ERROR' ('a versao nova e a atual sairam juntas (codigo ' + $code + '); o agente reinicia pela versao em uso')
            return 'failed'
        }
        if ($code -eq 6) {
            Write-SupLog 'INFO' 'a API ainda nao sabe passar a conexao para uma versao nova; uso o caminho de reserva'
            return 'unsupported'
        }
        # Depois da confirmacao da API (a nova conectou) a antiga ja foi mandada sair e nao reconecta: se a nova cai agora, so o
        # reinicio pela versao em uso recoloca um agente no ar. A antiga termina o que tem em curso e, passado um instante, e
        # derrubada, e o laco reinicia o agente na hora, sem esperar a deteccao de travamento.
        $mark = Get-HandoverMark $token
        $standing = 'o agente atual segue servindo'
        if ($null -ne $mark -and [bool]$mark['connectedAt']) {
            Stop-WhenGone $old $handoverOldGraceSeconds
            $standing = 'o agente reinicia pela versao em uso'
        }
        if ($code -eq 5 -or $code -eq 7) {
            # 5: a anterior nao largou a trava a tempo; 7: outro agente com a mesma identidade disputa. Nenhum dos dois e defeito da
            # versao nova: tenta de novo na proxima checagem.
            if ($code -eq 5) { Add-DeferredVersion $sha }
            Write-SupLog 'WARNING' ('a passagem nao se completou (codigo ' + $code + '); ' + $standing)
            Add-Diagnostic 'update.handover_failed' 'warn' ('a passagem para a versao nova nao se completou (codigo ' + $code + '); ' + $standing)
            Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = ('a passagem para a versao nova nao se completou; ' + $standing) } | Out-Null
            return 'failed'
        }
        # A versao nova caiu: o defeito e dela. Ela fica bloqueada.
        Add-BlockedVersion $sha
        Write-SupLog 'ERROR' ('a versao nova caiu ao subir (codigo ' + $code + '); bloqueada, ' + $standing)
        Add-Diagnostic 'update.rolled_back' 'error' ('a versao nova caiu na passagem sem queda; foi bloqueada e ' + $standing)
        Set-UpdateState @{ outcome = 'blocked'; blockedSha = $sha; checkedAt = (Get-UtcStamp (Get-Date)); reason = ('a versao nova caiu na passagem; ' + $standing) } | Out-Null
        return 'failed'
    }
    if ($null -eq $oldExitedAt) {
        # Passou o prazo sem a antiga sair. Sem queda de qualquer jeito: a antiga segue servindo. Mas o motivo muda o que se faz com a
        # versao: o processo novo grava `connected.json` (com o codigo desta passagem) quando conecta.
        $mark = Get-HandoverMark $token
        $connectedInTime = ($null -ne $mark -and [bool]$mark['connectedAt'])
        if (-not $connectedInTime) {
            # Nao conectou no prazo: rede ou API lentas (partida a frio, proxy, recusa passageira) sao do PC, nao da versao. Ela e
            # encerrada e ADIADA (24 h, 72 h, uma semana), nunca bloqueada; uma que cai ao subir segue bloqueada (outro ramo).
            Stop-Tree $new
            Clear-OwnTrial $sha
            Add-DeferredVersion $sha
            Write-SupLog 'WARNING' ('a versao nova nao conectou em ' + [int]$handoverSeconds + ' s; encerrada e adiada, o agente atual segue servindo')
            Add-Diagnostic 'update.handover_failed' 'warn' ('a versao nova nao conectou em ' + [int]$handoverSeconds + ' segundos na passagem sem queda; foi adiada e o agente atual segue servindo')
            Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'a versao nova nao conectou a tempo; adiada, o agente atual segue servindo' } | Out-Null
            return 'failed'
        }
        # Conectou (a API confirmou: ela ja a promoveu e mandou a antiga sair, que nao reconecta), mas a antiga nao largou a trava:
        # nao e defeito da versao nova. Quem tem de servir agora e a nova, entao e a ANTIGA que se derruba; a nova pega a trava, vira a
        # dona e o ponteiro muda como numa passagem normal. Matar a nova deixaria o PC sem agente.
        # Primeiro o pedido de saida ordenada (se ainda nao foi feito) e um prazo para a antiga atender; so depois a derrubada.
        if (-not $asked) {
            Request-OldExit $token
            $asked = $true
            $exitBy = (Get-Date).AddSeconds($handoverExitSeconds)
            Write-SupLog 'WARNING' ('a antiga nao saiu em ' + [int]$handoverSeconds + ' s; pedi a saida ordenada')
        }
        while (-not $old.HasExited -and -not $new.HasExited -and (Get-Date) -lt $exitBy) { Touch-Alive; Start-Sleep -Milliseconds 200 }
        if ($old.HasExited) {
            Write-SupLog 'INFO' 'a antiga saiu de forma ordenada a pedido do supervisor; a nova assume'
        }
        elseif ($new.HasExited) {
            # A nova caiu enquanto se esperava a antiga: nao ha o que assumir (o ramo abaixo da posse a encerra e adia).
            Write-SupLog 'WARNING' 'a versao nova saiu enquanto se esperava a antiga sair'
        }
        else {
            Write-SupLog 'ERROR' ('a versao nova conectou, mas a antiga nao saiu em ' + [int]$handoverExitSeconds + ' s depois do pedido de saida ordenada; a antiga foi derrubada para a nova assumir')
            Add-Diagnostic 'update.handover_forced' 'warn' ('a versao nova conectou mas a antiga nao saiu em ' + [int]$handoverExitSeconds + ' segundos depois do pedido; a antiga foi derrubada para a nova assumir')
            Stop-Tree $old
        }
        $oldExitedAt = Get-Date
    }
    # Tanto a saida espontanea quanto a derrubada da antiga deixam a nova como unica candidata. Em
    # ambos os casos o ponteiro e a prova so avancam depois de ela ter virado dona (`readyAt`).
    $takeoverBy = $oldExitedAt.AddSeconds($handoverTakeoverSeconds)
    $ready = $false
    while ($true) {
        Touch-Alive
        if ($new.HasExited) { break }
        $again = Get-HandoverMark $token
        if ($null -ne $again -and [bool]$again['readyAt']) { $ready = $true; break }
        if ((Get-Date) -ge $takeoverBy) { break }
        Start-Sleep -Milliseconds 400
    }
    if (-not $ready) {
        # Sem `readyAt` a candidata nunca serviu. Se ela caiu, isso e defeito da versao (salvo os
        # codigos transitorios); uma candidata ainda viva pode estar presa por condicao do PC e e
        # so adiada. Nos dois casos o ponteiro ainda e o da versao anterior.
        $newAlreadyExited = $new.HasExited
        $newCode = $null
        if ($newAlreadyExited) { try { $newCode = $new.ExitCode } catch { } }
        Stop-Tree $new
        Clear-OwnTrial $sha
        if ($newAlreadyExited -and $newCode -ne 5 -and $newCode -ne 7) {
            Add-BlockedVersion $sha
            Write-SupLog 'ERROR' ('a versao nova caiu antes de assumir (codigo ' + $newCode + '); bloqueada, o agente reinicia pela versao em uso')
            Add-Diagnostic 'update.rolled_back' 'error' 'a versao nova caiu antes de assumir na passagem; foi bloqueada e o agente reiniciou pela versao em uso'
            Set-UpdateState @{ outcome = 'blocked'; blockedSha = $sha; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'a versao nova caiu antes de assumir na passagem; bloqueada' } | Out-Null
            return 'failed'
        }
        Add-DeferredVersion $sha
        Write-SupLog 'ERROR' ('a versao nova nao assumiu em ' + [int]$handoverTakeoverSeconds + ' s depois de a antiga sair; o agente reinicia pela versao em uso')
        Add-Diagnostic 'update.handover_failed' 'error' 'a versao nova nao assumiu depois de a antiga sair; o agente reiniciou pela versao em uso'
        Set-UpdateState @{ outcome = 'failed'; checkedAt = (Get-UtcStamp (Get-Date)); reason = 'a versao nova nao assumiu na passagem; o agente reiniciou pela versao em uso' } | Out-Null
        return 'failed'
    }
    # A antiga saiu com a nova de pe: a nova e o agente agora. O ponteiro muda aqui (com tentativas: antivirus solta em instantes).
    $oldCode = $null
    try { $oldCode = $old.ExitCode } catch { }
    $wrote = $false
    for ($try = 1; $try -le 3 -and -not $wrote; $try++) {
        $wrote = Write-Pointer $Slot $script:currentSlot
        if (-not $wrote -and $try -lt 3) { Start-Sleep -Seconds 1 }
    }
    if (-not $wrote) {
        # Sem o ponteiro a versao em uso e a antiga, e a nova nao poderia ser confirmada nem revertida: encerra a nova e deixa o
        # laco reiniciar o agente pela versao em uso (a antiga ja saiu).
        Stop-Tree $new
        Clear-OwnTrial $sha
        Write-SupLog 'ERROR' 'nao consegui gravar o ponteiro da versao nova; o agente reinicia pela versao em uso'
        Add-Diagnostic 'update.pointer_unwritable' 'error' 'nao consegui gravar o ponteiro da versao nova; o agente reiniciou pela versao em uso'
        return 'failed'
    }
    Update-Layout
    # O ambiente da versao nova ja passou num sync completo (na preparacao): as proximas voltas nao o refazem.
    $script:syncedVersion = $sha
    $script:syncReal = $true
    $script:noSyncLaunch = $true
    $script:keptForDisk = $false
    Remove-Item -LiteralPath (Join-Path $runtime 'prepared.json') -Force -ErrorAction SilentlyContinue
    $script:process = $new
    $script:started = $began
    # A deteccao de travamento recomeca: o pulso que conta e o do processo novo.
    $script:silent = 0
    $script:lastWrite = $null
    $script:previousLap = Get-Date
    # O icone roda do ambiente da versao que saiu: o proximo Update-Tray o abre de novo, ja da nova.
    Stop-Tree $script:tray
    $script:tray = $null
    Set-UpdateWindow 'handover' $sha $token $began $oldExitedAt
    Set-UpdateState @{ outcome = 'updated'; checkedAt = (Get-UtcStamp (Get-Date)); latestSha = $sha; reason = $null; rolledBack = $null; blockedSha = $null } | Out-Null
    Write-SupLog 'INFO' ('versao nova no ar sem queda, em prova: ' + $short + ' (a antiga saiu com codigo ' + $oldCode + ' ' + [int](((Get-Date) - $began).TotalSeconds) + ' s depois)')
    return 'done'
}

# Os tempos do pulso e da confirmacao da versao em prova (os testes os encurtam por estas variaveis; sem elas valem os de producao).
function Get-Setting([string]$Name, [double]$Default) {
    $value = 0.0
    if ([double]::TryParse([string][Environment]::GetEnvironmentVariable($Name), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$value) -and $value -gt 0) { return $value }
    return $Default
}
$lapSeconds = Get-Setting 'UNIOVER_SUPERVISOR_LAP_SECONDS' 15
$hangLaps = [int](Get-Setting 'UNIOVER_SUPERVISOR_HANG_LAPS' 20)
$hangGraceSeconds = Get-Setting 'UNIOVER_SUPERVISOR_HANG_GRACE_SECONDS' 240
$confirmAfterSeconds = Get-Setting 'UNIOVER_SUPERVISOR_CONFIRM_SECONDS' 600
$slowLapSeconds = [Math]::Max(60, $lapSeconds * 4)
# Saida do agente que encontrou outro dono da instalacao (EXIT_ALREADY_RUNNING, em single_instance.py).
$ownedElsewhereCode = 5
# Saida do agente que viu outro agente da MESMA identidade (outra pasta, uma execucao manual) tomar a conexao duas vezes em poucos
# minutos: ele ja registrou `agent.duplicate` e saiu para nao disputar. Nao e queda da versao: espera calma, sem contar contra a prova.
$duplicateCode = 7
$ownedElsewhereWait = Get-Setting 'UNIOVER_SUPERVISOR_OWNED_WAIT_SECONDS' 60
# Quanto o supervisor espera o agente encerrado sair de fato (e, de novo, depois do encerramento forcado de quem sobrou).
$stopWaitSeconds = Get-Setting 'UNIOVER_SUPERVISOR_STOP_WAIT_SECONDS' 10
# Prazos de tudo que o supervisor espera: nada abaixo roda sem fim. O teto do self-update (2400 s) tem de passar da soma dos
# limites internos dele (consulta, download, extracao, duas tentativas de uv sync, auto-diagnostico: 1863 s em
# self_update.WORST_CASE_SECONDS, com folga), para nunca matar uma atualizacao lenta mas legitima, e de acabar antes de o
# agente dar a atualizacao por interrompida (50 min). Um teste confere as duas desigualdades.
$updateTimeoutSeconds = Get-Setting 'UNIOVER_SUPERVISOR_UPDATE_TIMEOUT_SECONDS' 2400
$syncTimeoutSeconds = Get-Setting 'UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS' 900
# Passagem sem queda (so com `update_handover` ligada): quanto esperar a versao nova conectar. Depois do ACK, a antiga recebe
# um pedido em `handoverAskSeconds`, tem `handoverExitSeconds` para sair e e derrubada logo em seguida. O prazo da candidata
# e derivado desses dois valores mais a margem, e e o mesmo que o supervisor usa depois da saida: ha uma fonte de verdade e ela
# nunca desiste antes da derrubada. Sem a passagem (API antiga) a troca volta ao caminho de reserva por 30 minutos.
$handoverSeconds = Get-Setting 'UNIOVER_SUPERVISOR_HANDOVER_SECONDS' 60
$handoverMarginSeconds = Get-Setting 'UNIOVER_SUPERVISOR_HANDOVER_MARGIN_SECONDS' 10
$handoverOldGraceSeconds = Get-Setting 'UNIOVER_SUPERVISOR_HANDOVER_OLD_GRACE_SECONDS' 10
# Com a nova ja confirmada pela API a antiga deveria sair sozinha (4410) em poucos segundos: passados `handoverAskSeconds` sem ela
# sair, o supervisor pede a saida ordenada (arquivo `runtime\handover-exit`, que a antiga atende como o 4410: termina o que tem em
# curso, solta o PC e a TV e sai). So se ela nao sair em `handoverExitSeconds` depois do pedido (uma versao que nao conhece o
# pedido, um processo preso) e que a arvore dela e derrubada.
$handoverAskSeconds = Get-Setting 'UNIOVER_SUPERVISOR_HANDOVER_ASK_SECONDS' 4
$handoverExitSeconds = Get-Setting 'UNIOVER_SUPERVISOR_HANDOVER_EXIT_SECONDS' 10
$handoverTakeoverSeconds = $handoverAskSeconds + $handoverExitSeconds + $handoverMarginSeconds
$script:handoverRetryAt = [DateTime]::MinValue
# Abaixo disto de espaco livre (MB) nenhuma atualizacao comeca e o ambiente Python nunca e apagado.
$minFreeMb = Get-Setting 'UNIOVER_SUPERVISOR_MIN_FREE_MB' 600
# De quanto em quanto tempo a atualizacao adiada por causa do ambiente apenas mantido volta a ser considerada (30 min).
$keptRetrySeconds = Get-Setting 'UNIOVER_SUPERVISOR_KEPT_RETRY_SECONDS' 1800
# Um agente que passa disto de pe nao esta em laco de quedas rapidas (a baliza de "abriu" volta a valer).
$stableSeconds = Get-Setting 'UNIOVER_SUPERVISOR_STABLE_SECONDS' 60
# Com o agente de pe por tanto tempo, o supervisor confere a versao do uv (uma vez por execucao).
# Partida com o ambiente pronto: sem conexao ate aqui, a conferencia do ambiente e a atualizacao rodam assim mesmo.
$lateUpdateSeconds = Get-Setting 'UNIOVER_SUPERVISOR_LATE_UPDATE_SECONDS' 60
# Sem conexao ate aqui, a partida e fechada (prioridade normal) e a linha sai sem o tempo de conexao.
$startLimitSeconds = Get-Setting 'UNIOVER_SUPERVISOR_START_LIMIT_SECONDS' 300
# Partida com o ambiente pronto: sem conexao ate aqui, o icone e os atalhos sobem assim mesmo.
$sessionWaitSeconds = Get-Setting 'UNIOVER_SUPERVISOR_SESSION_WAIT_SECONDS' 30
$uvCheckAfterSeconds = Get-Setting 'UNIOVER_SUPERVISOR_UV_CHECK_SECONDS' 60

New-Item -ItemType Directory -Path $runtime -Force | Out-Null
Set-Location -LiteralPath $base
# Um unico supervisor por instalacao: dois (por exemplo, o lancador subindo outro enquanto o antigo nao morreu) disputariam o
# agente e o icone. O nome vem do caminho da instalacao; um supervisor morto abandona o mutex e o seguinte o assume.
$installHash = ([System.BitConverter]::ToString([System.Security.Cryptography.SHA1]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($base.ToLowerInvariant()))) -replace '-', '').Substring(0, 12)
$supervisorMutex = New-Object System.Threading.Mutex($false, ('Local\UniOver-Supervisor-' + $installHash))
$ownsSupervisor = $false
try { $ownsSupervisor = $supervisorMutex.WaitOne(0) }
catch [System.Threading.AbandonedMutexException] { $ownsSupervisor = $true }
if (-not $ownsSupervisor) {
    Write-SupLog 'WARNING' 'ja existe um supervisor desta instalacao; este encerra'
    # 43: o lancador sabe que nao e um supervisor ruim e nao roda o fallback (copia antiga, possivelmente sem este mutex).
    exit 43
}
Update-Layout
$startupNames = Get-WindowsStartupNames
# Sobra de uma passagem que um supervisor morto nao terminou: a marca nao vale mais (a trava morreu com ele).
Remove-Item -LiteralPath (Join-Path $runtime 'handover-sha.txt') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $runtime 'handover-exit') -Force -ErrorAction SilentlyContinue
Write-SupLog 'INFO' 'supervisor iniciado'
Touch-Alive
Ensure-TvUseMarker
# So na partida pelo lancador, que acabou de encerrar qualquer sobra: nos reinicios o sync continua vindo primeiro.
$script:fastStart = ($script:startOpen -and (Test-EnvironmentReady))
$script:sessionReady = $false
if ($script:fastStart) { $script:sessionWaits = $true } else { Initialize-Session }
$fastPass = $script:fastStart
$afterConnect = $script:fastStart
Touch-Alive
$wait = 5
$syncFalls = 0
$syncErrorFalls = 0
$syncDiskFalls = 0
$script:fastExits = 0
# Se o ultimo update estourou o prazo (e o lancador reiniciou tudo), a primeira volta nao o repete antes de subir o agente: o
# agente ficaria ate 40 min fora do ar a cada reinicio. A marca vale por 2 h; a proxima checagem sai meia hora depois.
$timedOutFlag = Join-Path $runtime 'update-timed-out'
$timedOutRecently = $false
try {
    if (Test-Path -LiteralPath $timedOutFlag) {
        $timedOutRecently = ((Get-Item -LiteralPath $timedOutFlag).LastWriteTimeUtc -gt [DateTime]::UtcNow.AddHours(-2))
        Remove-Item -LiteralPath $timedOutFlag -Force -ErrorAction SilentlyContinue
    }
} catch { }
$script:ownedElsewhere = $false
$script:ownerSeenStamp = $null
$script:ownerReported = $null
$updateFailures = 0
$nextUpdate = [DateTime]::MinValue
if ($timedOutRecently) { $nextUpdate = (Get-Date).AddMinutes(30); Write-SupLog 'INFO' 'o ultimo update estourou o prazo; a primeira volta sobe o agente sem repeti-lo' }
$tray = $null
$pendingRoots = $null
while ($true) {
    Touch-Alive
    Update-Layout
    $uv = Find-Uv
    if (-not $uv -or -not (Test-Path -LiteralPath $source)) {
        Write-SupLog 'WARNING' 'sem uv ou sem a pasta do agente; espero 5 minutos'
        if (-not $uv) { $null = Send-Beacon 'supervisor' 'no_uv' ([string](Get-Version)) } else { $null = Send-Beacon 'bootstrap' 'no_app' }
        Set-BeaconNeedsOk
        Sleep-Beating 300; continue
    }
    $rollbackReady = Test-RollbackReady
    # O sync vem ANTES do update: com o ambiente ja preparado para esta versao o `self-update` roda com UV_NO_SYNC e o `uv run` nao
    # faz sync implicito (sem --frozen e sem encerrar quem usa o ambiente), que foi onde o incidente travou. Com outro dono da
    # instalacao (codigo 5) o ambiente acabou de ser preparado e o sync (que antes encerra quem usa o ambiente) nao roda a cada
    # tentativa: so mataria o dono que esta vivo e bem.
    $synced = $true
    # A saida do processo acompanhado permite concluir a parada. Tanto o reinicio rapido quanto o sync depois de
    # um travamento precisam conferir os sobreviventes antes de iniciar o substituto.
    if ($null -ne $pendingRoots) {
        while (-not (Stop-AgentLeftovers $pendingRoots $process $processPaths)) {
            Write-SupLog 'WARNING' 'reinicio adiado; vou conferir e tentar a parada de novo'
            Sleep-Beating ([Math]::Max(1, $stopWaitSeconds))
        }
        $pendingRoots = $null
    }
    # Reinicio pedido pelo dono (bandeja, app ou `uniover-agent restart`) com o ambiente desta versao ja pronto: nada a
    # sincronizar, e o sync encerraria quem usa o ambiente, inclusive o icone. So o agente reinicia; o icone fica.
    $quickRestart = ($script:restartOnly -and (Test-EnvironmentSynced) -and -not $rollbackReady)
    $script:restartOnly = $false
    if ($quickRestart) {
        Write-SupLog 'INFO' 'reinicio pedido com o ambiente pronto; o icone da bandeja fica'
        # Sem o sync, quem encerrava um outro dono da instalacao era ele: se o agente novo achar outro dono, o pedido de
        # reinicio continua valendo para encerra-lo.
        $script:restartPending = $true
    }
    elseif ($fastPass -and -not $rollbackReady) {
        $script:syncedVersion = Get-Version
        $script:syncReal = $true
        $script:noSyncLaunch = $true
        $late = (Get-Date).AddSeconds($lateUpdateSeconds)
        if ($nextUpdate -lt $late) { $nextUpdate = $late }
    }
    elseif (-not $script:ownedElsewhere) {
        Clear-EnvironmentReady
        $synced = Sync-Agent $uv $rollbackReady
        if ($synced -and $script:syncReal) { Set-AgentProgramName; Save-EnvironmentReady }
        # `syncedVersion` (UV_NO_SYNC do update) so com sync real desta versao: falha ou ambiente apenas mantido o limpam.
        # `noSyncLaunch` (agente e icone) vale tambem com o ambiente mantido: o sync acabou de rodar, com prazo.
        $script:syncedVersion = $null
        if ($synced -and $script:syncReal) { $script:syncedVersion = Get-Version }
        $script:noSyncLaunch = $synced
    }
    # O update roda mesmo com o sync falho: uma versao nova pode ser a cura de um ambiente que a atual nao consegue preparar
    # (sem o sync bom, sem UV_NO_SYNC: o `uv run` sincroniza sozinho, com prazo).
    $updated = $false
    $forceUpdate = Test-Path (Join-Path $runtime 'update-now')
    $updateDue = (-not $fastPass -and ((Get-Date) -ge $nextUpdate -or $forceUpdate))
    if ($synced -and -not (Test-EnvironmentSynced) -and $updateDue) {
        # Ambiente apenas MANTIDO (o sync estourou o prazo ou faltou espaco): o `self-update` rodaria um sync implicito, sem
        # --frozen e sem prazo proprio alem dos 40 min, com o agente fora do ar por tras. Nesta volta o agente sobe primeiro e
        # o update fica para daqui a 30 min (um `update-now` do dono continua la, para quando o ambiente estiver sincronizado).
        if ((Get-Date) -ge $nextUpdate) {
            Write-SupLog 'INFO' 'o ambiente foi apenas mantido (sem sync completo); o update fica para daqui a 30 minutos e o agente sobe primeiro'
            $nextUpdate = (Get-Date).AddSeconds($keptRetrySeconds)
        }
    }
    elseif ($updateDue) {
        Remove-Item -LiteralPath (Join-Path $runtime 'update-now') -Force -ErrorAction SilentlyContinue
        $updated = Invoke-Update $uv $forceUpdate
        $updateFailures = if ((Get-UpdateOutcome) -eq 'failed') { $updateFailures + 1 } else { 0 }
        $nextUpdate = Schedule-NextUpdate $updateFailures
        if ($updated) {
            Set-StopReason 'update'
            Set-UpdateWindow 'restart' ([string](Get-Version))
            Stop-Tree $tray
            exit 42
        }
    }
    if (-not $synced) {
        # O servidor fica sabendo por que o agente nao sobe (disco cheio e o motivo que a tela do dono ja sabe nomear).
        $syncCode = 'sync_failed'
        if ($script:lastSyncCause -eq 'lowdisk') { $syncCode = 'disk_full' }
        $null = Send-Beacon 'supervisor' $syncCode ([string](Get-Version))
        Set-BeaconNeedsOk
        # Versao em prova que nao consegue preparar o proprio ambiente nunca chegaria a rodar, nem a cair: sem esta conta o
        # laco esperaria para sempre. Na terceira falha seguida volta para a anterior, pela mesma rotina do pedido do dono. So
        # bloqueia a versao se TODAS as falhas foram defeito dela (erro do uv): demora e disco cheio sao do PC.
        if ($rollbackReady) {
            $syncFalls++
            if ($script:lastSyncCause -eq 'error') { $syncErrorFalls++ }
            if ($script:lastSyncCause -eq 'lowdisk') { $syncDiskFalls++ }
            if ($syncFalls -ge 3) {
                Stop-Tree $tray
                $rollbackCause = ''
                if ($syncDiskFalls -ge $syncFalls) { $rollbackCause = 'lowdisk' }
                if (Invoke-Rollback 'a versao nova nao conseguiu preparar o ambiente (3 falhas seguidas); voltei para a anterior' ($syncErrorFalls -ge $syncFalls) $rollbackCause) {
                    Set-StopReason 'rollback'
                    exit 42
                }
            }
        }
        else { $syncFalls = 0; $syncErrorFalls = 0; $syncDiskFalls = 0 }
        Sleep-Beating $wait; $wait = [Math]::Min($wait * 2, 300); continue
    }
    $syncFalls = 0
    $syncErrorFalls = 0
    $syncDiskFalls = 0
    # O icone sobe depois do sync: antes, ele prenderia o executavel que o sync troca. Daqui em diante as esperas tambem o
    # vigiam.
    $script:trayWatch = $uv
    if (-not $fastPass) { Update-Tray $uv }
    Ensure-AgentPulse
    $arguments = 'run --project "' + $source + '" --no-dev uniover-agent run'
    # Os caminhos desta partida; a conferencia dos sobreviventes junta a eles os de cada versao valida do ponteiro, porque uma
    # passagem de versao troca o processo acompanhado sem passar por aqui.
    $processPaths = @($source, $script:agentVenv)
    $process = $null
    if ($fastPass -and -not $rollbackReady) { $process = Start-ReadyAgent $uv }
    $via = $(if ($null -ne $process) { 'direct' } else { 'uv' })
    if ($null -eq $process) {
        $process = Start-Hidden $uv $arguments ([bool]$script:noSyncLaunch) $(if ($fastPass) { @{ UNIOVER_START_FILES = $startFiles } } else { $null })
    }
    $started = Get-Date
    if ($null -eq $script:firstLaunch) { $script:firstLaunch = $started; $script:startVia = $via }
    Write-SupLog 'INFO' ('agente iniciado (pid ' + $process.Id + ')')
    # Again here: a session prepared before this first launch still keeps the tray waiting for the agent to connect.
    if ($fastPass) { $script:sessionWaits = $true }
    $fastPass = $false
    # Num laco de quedas rapidas o "abriu" de cada volta apagaria no servidor a falha da volta anterior: so o primeiro conta.
    # Uma partida normal respeita a janela de 10 minutos; so a que vem depois de uma falha avisada fura a janela, para apagar a falha.
    if ($script:fastExits -lt 1) {
        $clearsFailure = Test-BeaconNeedsOk
        $launched = Send-Beacon 'child_spawn' 'ok' ([string](Get-Version)) $clearsFailure
        # So se o POST saiu de fato a falha avisada deixa de estar pendente (senao a proxima partida tenta de novo).
        if ($clearsFailure -and $launched) { Clear-BeaconNeedsOk }
    }
    $restartForUpdate = $false
    $hung = $false
    # O pulso do agente e o `last-alive`, que ele regrava a cada minuto de dentro do laco de eventos: se o laco trava
    # (conexao aberta, processo vivo, mas parado) o arquivo para de mudar. O supervisor so conta voltas dele
    # proprio (a cada 15 s) em que o arquivo nao mudou; uma volta que demorou muito (PC suspenso, atualizacao) zera a conta.
    $alivePath = Join-Path $runtime 'last-alive'
    $lastWrite = $null
    $silent = 0
    $previousLap = Get-Date
    while (-not $process.HasExited) {
        Wait-Lap $lapSeconds $uv
        Touch-Alive
        Complete-UpdateWindow
        $lap = Get-Date
        if ($afterConnect -and ($null -ne (Get-ConnectedTime) -or ($lap - $started).TotalSeconds -ge $lateUpdateSeconds)) {
            $afterConnect = $false
            if (Test-EnvironmentDrift $uv) {
                Write-SupLog 'WARNING' 'o ambiente Python nao confere com o uv.lock; reinicio o agente com o sync completo'
                Set-StopReason 'restart'
                $pendingRoots = @{}
                Stop-TrackedAgent $process $pendingRoots
                $restartForUpdate = $true
                break
            }
            if (-not $timedOutRecently) { $nextUpdate = Get-Date }
        }
        # Com o agente de pe ha um minuto: confere a versao do uv (uma vez), sem atrasar nada.
        if (-not $script:uvChecked -and (($lap - $started).TotalSeconds -ge $uvCheckAfterSeconds)) { Test-UvVersion $uv }
        # Depois de quedas rapidas, o agente que se firmou conta como recuperado: o "abriu" apaga no servidor a falha antiga.
        if ($script:fastExits -gt 0 -and (($lap - $started).TotalSeconds -ge $stableSeconds)) {
            $script:fastExits = 0
            $launched = Send-Beacon 'child_spawn' 'ok' ([string](Get-Version)) $true
            if ($launched) { Clear-BeaconNeedsOk }
        }
        $slow = (($lap - $previousLap).TotalSeconds -gt $slowLapSeconds)
        $previousLap = $lap
        $write = $null
        try { $write = (Get-Item -LiteralPath $alivePath).LastWriteTimeUtc } catch { }
        # Sem o arquivo (disco cheio ou sem permissao antes de ele existir) o agente so e dado por mudo depois da carencia:
        # o `$silent` zerado a cada volta escondia um agente travado para sempre.
        if ($slow) { $silent = 0; $lastWrite = $write }
        elseif ($null -eq $write) { if (($lap - $started).TotalSeconds -lt $hangGraceSeconds) { $silent = 0 } else { $silent++ } }
        elseif ($write -ne $lastWrite) { $silent = 0; $lastWrite = $write }
        else { $silent++ }
        # So conta como pulso o que o agente gravou DEPOIS de subir (o arquivo que o supervisor criou, ou o da execucao
        # anterior, nao prova que este agente esta bem).
        $agentWrote = ($null -ne $write -and $write -gt $started.ToUniversalTime())
        if (($lap - $started).TotalSeconds -ge $hangGraceSeconds -and $silent -ge $hangLaps) {
            Write-SupLog 'ERROR' ('o agente esta vivo (pid ' + $process.Id + ') mas mudo ha cerca de 5 minutos; vou reinicia-lo')
            Add-Diagnostic 'process.unresponsive' 'error' 'o agente parou de dar sinal de vida por 5 minutos e foi reiniciado'
            Set-StopReason 'unresponsive'
            $pendingRoots = @{}
            Stop-TrackedAgent $process $pendingRoots
            $hung = $true
            break
        }
        if (Test-Path -LiteralPath $trial) {
            if (($lap - $started).TotalSeconds -ge $confirmAfterSeconds -and $silent -lt 6 -and $agentWrote) { Confirm-Trial }
        }
        if (Test-Path (Join-Path $runtime 'restart-now')) {
            Remove-Item -LiteralPath (Join-Path $runtime 'restart-now') -Force -ErrorAction SilentlyContinue
            Write-SupLog 'INFO' 'reinicio pedido; reinicio o agente'
            Set-StopReason 'restart'
            # Espera o agente sair de fato (com prazo, depois o encerramento forcado de quem sobrou) antes de subir o novo, e
            # sai do laco ja: seguir nesta volta rodaria a checagem de atualizacao com o agente fora do ar.
            $pendingRoots = @{}
            Stop-TrackedAgent $process $pendingRoots
            $restartForUpdate = $true
            $script:restartOnly = $true
            break
        }
        $rollbackFlag = Join-Path $runtime 'rollback-now'
        if (Test-Path -LiteralPath $rollbackFlag) {
            $fresh = Test-FreshFlag $rollbackFlag
            Remove-Item -LiteralPath $rollbackFlag -Force -ErrorAction SilentlyContinue
            if ($fresh -and (Test-Path -LiteralPath $previous)) {
                Set-StopReason 'rollback'
                Stop-Tree $process
                Stop-Tree $tray
                if (Get-Command Stop-VenvUsers -ErrorAction SilentlyContinue) { Stop-VenvUsers }
                $restartForUpdate = $true
                if (Invoke-Rollback) { exit 42 }
            }
        }
        $forceUpdate = Test-Path (Join-Path $runtime 'update-now')
        if (-not (Test-EnvironmentSynced) -and -not (Test-KeptForDiskRecovered ($silent -lt 6 -and $agentWrote)) -and ((Get-Date) -ge $nextUpdate -or $forceUpdate)) {
            # Ambiente apenas mantido: o update rodaria um sync implicito sobre o venv que o agente em execucao usa.
            if ((Get-Date) -ge $nextUpdate) { $nextUpdate = (Get-Date).AddSeconds($keptRetrySeconds) }
        }
        elseif ((Get-Date) -ge $nextUpdate -or $forceUpdate) {
            Remove-Item -LiteralPath (Join-Path $runtime 'update-now') -Force -ErrorAction SilentlyContinue
            if (Invoke-Update $uv $forceUpdate) {
                Set-StopReason 'update'
                Set-UpdateWindow 'restart' ([string](Get-Version))
                Stop-Tree $process
                $restartForUpdate = $true
                Stop-Tree $tray
                exit 42
            }
            $updateFailures = if ((Get-UpdateOutcome) -eq 'failed') { $updateFailures + 1 } else { 0 }
            $nextUpdate = Schedule-NextUpdate $updateFailures
        }
        Update-Tray $uv
    }
    $seconds = ((Get-Date) - $started).TotalSeconds
    $code = $null
    try { $code = $process.ExitCode } catch { }
    # Uma partida sem sync que nao se firmou: a proxima volta prepara o ambiente primeiro, como sempre.
    if ($afterConnect -or $hung -or (-not $restartForUpdate -and $seconds -lt $stableSeconds)) { Clear-EnvironmentReady }
    if ($afterConnect -and $code -eq $ownedElsewhereCode) { $afterConnect = $false; continue }
    $afterConnect = $false
    # Codigo 5: outro agente ja e dono desta instalacao (uma execucao manual aberta, um processo antigo que sobreviveu).
    # Nao e queda: nao conta contra a versao em prova, nao entra na fila de diagnostico e a espera e fixa e calma.
    if (-not $restartForUpdate -and -not $hung -and $code -eq $ownedElsewhereCode) {
        $script:ownedElsewhere = $true
        Write-SupLog 'INFO' 'outro agente ja roda nesta instalacao; espero antes de tentar de novo'
        # Os pedidos do dono (reiniciar, voltar a versao) nao podem ficar esperando um agente nosso: valem agora.
        $restartFlag = Join-Path $runtime 'restart-now'
        if ($script:restartPending -or (Test-Path -LiteralPath $restartFlag)) {
            $script:restartPending = $false
            Remove-Item -LiteralPath $restartFlag -Force -ErrorAction SilentlyContinue
            Write-SupLog 'INFO' 'reinicio pedido; encerro o outro agente desta instalacao'
            Set-StopReason 'restart'
            Stop-VenvUsers
            $script:ownedElsewhere = $false
            continue
        }
        $rollbackFlag = Join-Path $runtime 'rollback-now'
        if (Test-Path -LiteralPath $rollbackFlag) {
            $fresh = Test-FreshFlag $rollbackFlag
            Remove-Item -LiteralPath $rollbackFlag -Force -ErrorAction SilentlyContinue
            if ($fresh -and (Test-Path -LiteralPath $previous)) {
                Set-StopReason 'rollback'
                Stop-Tree $tray
                Stop-VenvUsers
                $script:ownedElsewhere = $false
                if (Invoke-Rollback) { exit 42 }
                continue
            }
        }
        # O dono pode ser um processo travado que sobrou de um supervisor morto: ele segura a trava para sempre e ninguem
        # mais olharia o pulso dele. Pulso parado nas duas ultimas tentativas (a segunda ve o mesmo carimbo parado da
        # primeira, o que descarta um PC que acabou de acordar) e o dono e encerrado; pulso em dia, ele e deixado em paz.
        if (Test-OwnerStalled) {
            # Um dono que o supervisor nao consegue encerrar (por exemplo, rodando como administrador) voltaria a cada volta:
            # o aviso e o diagnostico saem uma vez por dono. O carimbo do pulso parado o identifica (o dono travado nao o muda,
            # e outro dono grava um novo); os numeros dos processos do ambiente incluiriam o icone, que sobe de novo a cada volta.
            $ownerKey = [string]$script:ownerSeenStamp.Ticks
            if ($ownerKey -ne $script:ownerReported) {
                $script:ownerReported = $ownerKey
                Write-SupLog 'ERROR' 'o outro agente desta instalacao esta mudo ha mais de 5 minutos; vou encerra-lo'
                Add-Diagnostic 'process.unresponsive' 'error' 'o agente que segurava a instalacao parou de dar sinal de vida e foi encerrado'
            }
            Set-StopReason 'unresponsive'
            Stop-VenvUsers
            $script:ownedElsewhere = $false
            $script:ownerSeenStamp = $null
            continue
        }
        # Com pulso: o lancador (e o autocuidado) leem o `supervisor-alive` e nao distinguem uma espera calma de um travamento.
        Sleep-Beating $ownedElsewhereWait
        continue
    }
    if (-not $restartForUpdate -and -not $hung -and $code -eq $duplicateCode) {
        Write-SupLog 'WARNING' 'outro agente com a mesma identidade disputa a conexao; espero antes de tentar de novo'
        Sleep-Beating $ownedElsewhereWait
        continue
    }
    $script:ownedElsewhere = $false
    $script:restartPending = $false
    $script:ownerReported = $null
    # Quedas rapidas e seguidas sobre um ambiente apenas MANTIDO (nunca passou num sync completo: por exemplo, o da versao
    # rejeitada logo depois de uma volta atras, com o disco cheio) quase sempre sao o venv inutilizavel. Dai em diante: um
    # unico diagnostico claro em vez de um `process.exited` por volta, e a espera entre as tentativas nao fica abaixo de 1 min.
    $keptEnvironment = ($script:noSyncLaunch -and -not $script:syncReal -and -not $script:ownedElsewhere)
    if ($seconds -gt 600 -or $script:syncReal) { $script:keptCrashes = 0 }
    elseif ($keptEnvironment -and -not $restartForUpdate -and -not $hung -and $seconds -lt 60) { $script:keptCrashes++ }
    $envUnusable = ($script:keptCrashes -ge 2)
    if (-not $restartForUpdate) {
        Write-SupLog 'WARNING' ('o agente terminou (codigo ' + $code + ') depois de ' + [int]$seconds + ' s')
        # Quedas rapidas e seguidas (menos de 60 s cada) viram `crash_loop`, o codigo que a tela do dono ja sabe nomear.
        if ($seconds -lt $stableSeconds) { $script:fastExits++ } else { $script:fastExits = 0 }
        $exitBeacon = Get-BeaconExitCode $code
        if ($hung) { $exitBeacon = 'unresponsive' }
        elseif ($script:fastExits -ge 3) { $exitBeacon = 'crash_loop' }
        $null = Send-Beacon 'child_exit' $exitBeacon ([string](Get-Version))
        Set-BeaconNeedsOk
        if ($envUnusable) {
            Add-Diagnostic 'agent.env_unusable' 'error' 'o agente cai ao subir sobre o ambiente Python mantido (sem sync completo); espero para tentar de novo'
            $wait = [Math]::Max($wait, 60)
        }
        elseif (-not $hung) {
            Add-Diagnostic 'process.exited' 'warn' ('o agente terminou sozinho (codigo ' + $code + ') depois de ' + [int]$seconds + ' segundos')
        }
        $script:wentBack = $false
        Note-Run $seconds
        if ($script:wentBack) {
            # Este supervisor e o icone ainda sao os da versao recusada, talvez com o proprio defeito: o lancador abre os da
            # anterior, como nas outras voltas atras.
            Stop-Tree $tray
            exit 42
        }
    }
    if ($seconds -gt 600 -or $restartForUpdate) { $wait = 5 }
    Sleep-Beating $wait
    $wait = [Math]::Min($wait * 2, 300)
}
