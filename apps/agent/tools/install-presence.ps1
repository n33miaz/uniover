# Instala ou remove o servico de presenca do UniOver (UniOverPresence). Roda com elevacao (UAC), oculto, chamado por
# `uniover-agent presence install|uninstall`; nunca pede nada na tela e nunca imprime o token.
#
# Instalar:
#   - Python proprio em %ProgramFiles%\UniOver\presence\python (uv, sem cache, sem atalhos e sem registro), com as
#     dependencias exatas do uv.lock conferidas por hash e o codigo do agente copiado para ...\presence\app;
#   - servico UniOverPresence: LocalService, inicio automatico atrasado, SID proprio (para a ACL), so o privilegio de
#     atravessar pastas, reinicio depois de falha;
#   - %ProgramData%\UniOver\presence com ACL protegida: administradores e SYSTEM, e o servico so le (escreve so em logs);
#   - presence.json (endereco da API e id do agente, nada secreto) e token.bin (o token de presenca ja cifrado com DPAPI
#     de maquina pelo processo do usuario; este script so copia o blob, que le num pipe daquele processo).
#   Numa reinstalacao, o que ja existia (app, python, presence.json, token.bin) e renomeado para *.previous antes de
#   mexer; se qualquer passo falhar, volta tudo ao lugar e o servico anterior e religado com o caminho de antes.
# Remover: para e apaga o servico, os arquivos conhecidos dos dados e a pasta do programa (sem seguir links).
# O log deste script fica em %ProgramData%\UniOver\presence-install.log (administradores e SYSTEM; usuarios so leem) e
# continua la depois da remocao.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action,
    [string]$Source = '',
    # O pipe em que a conta que pediu a instalacao entrega o token cifrado. Nunca um arquivo: este script alcanca o que ela nao.
    [string]$Handoff = '',
    [string]$ApiUrl = '',
    [string]$AgentId = '',
    [string]$Uv = '',
    # O resumo do codigo, feito antes do pedido (Get-ReleaseInputs do instalador ou elevated_inputs.py); sem ele nada e instalado.
    [string]$InputsDigest = '',
    [string]$PythonVersion = '3.14',
    [int]$ServiceWaitSeconds = 30,
    [int]$HandoffWaitSeconds = 30,
    [switch]$AllowInsecure
)

# Chamado de um PowerShell 7, o processo herda o PSModulePath dele e carregaria os modulos de la (Get-Acl e Set-Acl
# falham). Ficam so as pastas de modulos do Windows PowerShell; a do usuario fica de fora (gravavel por ele, e este
# processo e elevado). Montado sem cmdlets: qualquer um deles ja carregaria um modulo pelo caminho herdado. Por
# isso e a primeira instrucao de todo script e bloco elevado, antes ate do Set-StrictMode.
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# O processo elevado herda o ambiente do usuario: nenhuma variavel UV_* ou CONDA_* dele, nem um ambiente virtual ativo, muda o que o uv faz.
foreach ($variable in @(Get-ChildItem Env: | Where-Object { $_.Name -like 'UV_*' -or $_.Name -like 'CONDA_*' -or $_.Name -eq 'VIRTUAL_ENV' })) {
    [Environment]::SetEnvironmentVariable($variable.Name, $null, 'Process')
}

$ServiceName = 'UniOverPresence'
$DisplayName = 'uniover - presenca do PC'
$Description = 'Informa ao UniOver que este PC esta ligado e se ha sessao aberta, mesmo antes do logon. Nao recebe comandos.'
$ServiceAccount = 'NT AUTHORITY\LocalService'
# O que muda de um servico do UniOver para outro (install-desktop.ps1 carrega este script e troca estes valores).
$ServiceCommand = 'presence-service'
$ServicePrivileges = 'SeChangeNotifyPrivilege'
$PthName = 'uniover-presence.pth'
$ImportCheck = 'uniover_agent.composition.presence'
$InstallLogName = 'presence-install.log'
$MaxTokenBytes = 4096
$AdminsSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
$SystemSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
$TrustedInstaller = 'NT SERVICE\TrustedInstaller'
$TrustedOwners = @($AdminsSid.Value, $SystemSid.Value)
try {
    $TrustedOwners += (New-Object System.Security.Principal.NTAccount($TrustedInstaller)).Translate([System.Security.Principal.SecurityIdentifier]).Value
} catch {
    $TrustedOwners = @($AdminsSid.Value, $SystemSid.Value)
}
$UsersSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545')
# Direitos que mudam um arquivo ou pasta: gravar, criar dentro, apagar, trocar a ACL ou o dono (e os genericos).
$WriteRights = 0x2 -bor 0x4 -bor 0x10 -bor 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x40000000 -bor 0x10000000
# Numa pasta acima, so os que deixam trocar o que ja esta dentro dela (criar uma pasta nova ao lado nao troca nada).
$SwapRights = 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x40000000 -bor 0x10000000
# Vazio ate Initialize-InstallLog preparar a pasta protegida: antes disso nenhuma linha e gravada.
$LogFile = ''

$ProgramFilesRoot = [Environment]::GetFolderPath('ProgramFiles')
$ProgramDataRoot = [Environment]::GetFolderPath('CommonApplicationData')
$ProgramParent = Join-Path $ProgramFilesRoot 'UniOver'
# Pasta deste servico dentro de ...\UniOver (o desktop seguro troca por 'desktop'); so as de $ServiceFolders valem.
$ServiceFolder = 'presence'
$ServiceFolders = @('presence', 'desktop')
$ProgramRoot = Join-Path $ProgramParent $ServiceFolder
$DataParent = Join-Path $ProgramDataRoot 'UniOver'
$DataRoot = Join-Path $DataParent $ServiceFolder
$DataLogs = Join-Path $DataRoot 'logs'
# O uv que o passo elevado roda: a versao e o SHA-256 do uv.exe que o projeto dele publicou, por arquitetura. O deste PC so
# serve se for esse mesmo arquivo; senao o publicado e baixado. Ao mudar a versao, mude os hashes juntos.
$UvVersion = '0.14.0'
$UvBuilds = @{
    AMD64 = @{ Target = 'x86_64'; Sha256 = '6f6a56ca3972fb9cee588969bb47ae8578c8a19e484eb3cb6bea3aeaca8f4646' }
    ARM64 = @{ Target = 'aarch64'; Sha256 = '7045eed7618878c5073489ff0c0c7f91ac1c69b00de4dac686269255229246e7' }
}
# Pasta do uv.exe que o passo elevado roda: Windows procura DLLs primeiro na pasta do programa, e a pasta de origem pode
# deixar outro usuario criar arquivos ao lado. Existe so durante a instalacao.
$UvCopyFolder = 'uv'
# TEMP e TMP do uv e do Python durante a instalacao: o uv sem cache desempacota ali e roda dali. Sai no fim.
$TempFolder = 'temp'
$PreviousSuffix = '.previous'
# Marca uma troca em andamento: se a execucao morrer no meio, a proxima sabe que o *.previous e a copia que funcionava.
$PendingMarker = 'install.pending'
$script:RecoveryIncomplete = $false
# O que Read-Handoff le: o token cifrado e a conta que o entregou.
$HandoffBytes = $null
$Requester = ''
# Saidas alem de 0 e 1 (as mesmas de elevated_inputs.py): os arquivos mudaram; instalado sem o ajudante confirmar.
$InputsChangedExit = 3
$HelperLateExit = 4
$ExitCode = 0
$ProgramParts = @('app', 'python')
# Scripts de tools que um passo elevado posterior roda da copia protegida, ...\app\tools: daqui sai a remocao do servico.
# Dentro de app: entram na mesma troca, volta e remocao do codigo.
$ScriptsFolder = 'tools'
$ProtectedScripts = @('install-presence.ps1')
$DataParts = @('presence.json', 'token.bin')
$KnownDataFiles = @(
    'presence.json', 'token.bin', 'presence.json.previous', 'token.bin.previous',
    'logs\presence.log', 'logs\presence.log.1', 'logs\presence.log.2'
)

function Test-LinkInPath([string]$Path) {
    # O proprio caminho ou alguma pasta acima dele e link (junction ou simbolico)?
    $current = $Path
    while ($current) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $true }
        }
        $parent = Split-Path -Parent $current
        if (-not $parent -or $parent -eq $current) { break }
        $current = $parent
    }
    return $false
}

function Write-Log([string]$Message) {
    # So depois de Initialize-InstallLog. Com algum link no caminho a linha nao e gravada (o log e so diagnostico; o
    # processo elevado nunca escreve atraves de um link).
    if (-not $LogFile -or -not [IO.Path]::IsPathRooted($LogFile)) { return }
    try {
        if (Test-LinkInPath $LogFile) { return }
        $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $Message + [Environment]::NewLine
        [IO.File]::AppendAllText($LogFile, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        return
    }
}

function Assert-ProgramPaths {
    # Os caminhos saem de pastas conhecidas do Windows; qualquer coisa fora do esperado para tudo antes de mexer.
    foreach ($root in @($ProgramFilesRoot, $ProgramDataRoot)) {
        if (-not $root -or -not [IO.Path]::IsPathRooted($root) -or $root.Length -le 3) { throw "pasta do sistema inesperada: '$root'" }
    }
    # Exatamente <pasta do sistema>\UniOver\<servico conhecido>: nada fora delas nem de outro servico.
    if ($ServiceFolders -cnotcontains $ServiceFolder) { throw "servico inesperado: '$ServiceFolder'" }
    $programParentExpected = Join-Path $ProgramFilesRoot 'UniOver'
    $dataParentExpected = Join-Path $ProgramDataRoot 'UniOver'
    if ($ProgramParent -ne $programParentExpected -or $ProgramRoot -ne (Join-Path $programParentExpected $ServiceFolder)) { throw "pasta do programa inesperada: '$ProgramRoot'" }
    if ($DataParent -ne $dataParentExpected -or $DataRoot -ne (Join-Path $dataParentExpected $ServiceFolder)) { throw "pasta de dados inesperada: '$DataRoot'" }
}

function Test-ReparsePoint([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Test-TrustedFolder([string]$Path) {
    # Pasta que ja existia: precisa ser pasta de verdade (nao link) e ter dono administrador, SYSTEM ou TrustedInstaller.
    # Em %ProgramData% qualquer usuario cria pastas; uma criada antes por outra conta nao e reaproveitada.
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    if (Test-ReparsePoint $Path) { return $false }
    $owner = (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier])
    return ($TrustedOwners -contains $owner.Value)
}

function Assert-TrustedFolder([string]$Path) {
    if (-not (Test-TrustedFolder $Path)) { throw "'$Path' e um link ou foi criada por outra conta; remova-a antes de instalar" }
}

function New-Rule($Identity, [string]$Rights) {
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $propagation = [System.Security.AccessControl.PropagationFlags]::None
    return New-Object System.Security.AccessControl.FileSystemAccessRule($Identity, $Rights, $inherit, $propagation, 'Allow')
}

function New-ProtectedAcl([object[]]$Rules) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $Rules) { $acl.AddAccessRule($rule) }
    return $acl
}

function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    $acl = New-ProtectedAcl $Rules
    $acl.SetOwner($AdminsSid)
    # Conferido de novo logo antes: num link, a ACL nova iria para o destino.
    if (Test-ReparsePoint $Path) { throw "'$Path' e um link" }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function New-ProtectedFolder([string]$Path, [object[]]$Rules) {
    # A pasta nasce ja com a ACL protegida, sem herdar de %ProgramData% (onde usuarios criam arquivos e pastas). Se
    # outra conta a criou no meio tempo, CreateDirectory nao falha: o dono diz quem criou.
    [IO.Directory]::CreateDirectory($Path, (New-ProtectedAcl $Rules)) | Out-Null
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $owner = (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    if ((Test-ReparsePoint $Path) -or (@($TrustedOwners) + $me) -notcontains $owner) {
        throw "'$Path' e um link ou foi criada por outra conta; remova-a antes de instalar"
    }
}

function Remove-TreeNoFollow([string]$Path) {
    # Apaga uma pasta sem nunca seguir link: um link (junction ou simbolico) sai sozinho, sem tocar no destino.
    $info = New-Object System.IO.DirectoryInfo($Path)
    if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        [IO.Directory]::Delete($info.FullName, $false)
        return
    }
    foreach ($entry in $info.EnumerateFileSystemInfos()) {
        if ($entry -is [System.IO.DirectoryInfo]) {
            Remove-TreeNoFollow $entry.FullName
        } else {
            $entry.Attributes = [IO.FileAttributes]::Normal
            $entry.Delete()
        }
    }
    $info.Delete($false)
}

function Remove-ProgramFolder([string]$Path) {
    # So as pastas do proprio servico, conferidas pelo caminho completo; nunca a partir de algo vindo de fora.
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    $allowed = @($ProgramRoot, (Join-Path $ProgramRoot $UvCopyFolder), (Join-Path $ProgramRoot $TempFolder))
    foreach ($part in $ProgramParts) {
        $allowed += (Join-Path $ProgramRoot $part)
        $allowed += (Join-Path $ProgramRoot ($part + $PreviousSuffix))
    }
    if ($allowed -notcontains $full) { throw "remocao recusada fora da pasta do servico: '$full'" }
    if (-not (Test-Path -LiteralPath $full)) { return }
    Write-Log "removendo $full"
    Remove-TreeNoFollow $full
}

function Remove-EmptyFolder([string]$Path) {
    if ((Test-Path -LiteralPath $Path) -and -not (Get-ChildItem -LiteralPath $Path -Force | Select-Object -First 1)) {
        Remove-Item -LiteralPath $Path -Force
    }
}

function Remove-DataFile([string]$Path) {
    # Um arquivo dos dados (ou o link deixado no lugar dele): sai so a entrada, nunca o destino.
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($item.FullName, $false) }
        return
    }
    $item.Attributes = [IO.FileAttributes]::Normal
    $item.Delete()
}

function Invoke-Checked([string]$What, [string]$Exe, [string[]]$Arguments) {
    # Devolve so a saida padrao; a de erro (o uv escreve o progresso ali) vai so para o log. No PowerShell 5.1 a saida
    # de erro de um programa vira ErrorRecord, que com `Stop` derrubaria o script na primeira linha.
    $stdout = New-Object System.Collections.Generic.List[string]
    $stderr = New-Object System.Collections.Generic.List[string]
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Exe @Arguments 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { $stderr.Add($_.ToString()) } else { $stdout.Add([string]$_) }
        }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    Write-Log ("$What (codigo $code): " + (($stdout + $stderr) -join ' | '))
    if ($code -ne 0) { throw "$What falhou (codigo $code)" }
    return ($stdout -join [Environment]::NewLine)
}

function Get-PresenceService {
    return Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
}

function Get-ServiceBinary {
    # O comando registrado do servico (com o caminho do Python), ou nulo quando o servico nao existe.
    $existing = Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'"
    if ($null -eq $existing) { return $null }
    return [string]$existing.PathName
}

function Set-ServiceBinary([string]$Binary) {
    $existing = Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'"
    if ($null -eq $existing) { throw 'o servico anterior nao esta mais registrado' }
    $result = Invoke-CimMethod -InputObject $existing -MethodName Change -Arguments @{ PathName = $Binary }
    if ($result.ReturnValue -ne 0) { throw "restaurar o servico anterior falhou (codigo $($result.ReturnValue))" }
}

function Remove-PresenceServiceEntry {
    if ($null -eq (Get-PresenceService)) { return }
    $sc = Join-Path ([Environment]::SystemDirectory) 'sc.exe'
    Invoke-Checked 'remove o servico' $sc @('delete', $ServiceName) | Out-Null
}

function Stop-PresenceService {
    $service = Get-PresenceService
    if ($null -eq $service) { return }
    if ($service.Status -ne 'Stopped') {
        # O servico avisa "parado" antes de o processo terminar; enquanto ele vive, o Python e as dependencias ficam
        # presos e a pasta nao pode ser renomeada nem apagada. Espera o processo (o servico roda sozinho no dele).
        $processId = [int](Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'").ProcessId
        Write-Log 'parando o servico'
        Stop-Service -Name $ServiceName -Force
        $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds($ServiceWaitSeconds))
        if ($processId -gt 0) { Wait-Process -Id $processId -Timeout $ServiceWaitSeconds -ErrorAction SilentlyContinue }
    }
}

function Start-PreviousService {
    Start-Service -Name $ServiceName
}

function Test-LoopbackHost([string]$HostName) {
    # `localhost` ou um endereco de loopback (127.0.0.0/8, ::1): a API neste mesmo PC.
    if ($HostName -eq 'localhost') { return $true }
    $address = $null
    if ([System.Net.IPAddress]::TryParse($HostName.Trim('[', ']'), [ref]$address)) { return [System.Net.IPAddress]::IsLoopback($address) }
    return $false
}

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

function Read-Handoff {
    # O servidor do pipe roda com os direitos de quem pediu: so chega aqui o que essa conta le, e nada dela e apagado. Quem
    # serve nao pode agir em nome deste processo (Anonymous); o dono do pipe e quem o criou.
    if ($Handoff -cnotmatch '\A\\\\\.\\pipe\\(uniover-presence-[0-9a-f]{32})\z') { throw 'passagem do token fora do formato' }
    $pipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', $Matches[1], [System.IO.Pipes.PipeDirection]::In,
        [System.IO.Pipes.PipeOptions]::Asynchronous, [System.Security.Principal.TokenImpersonationLevel]::Anonymous)
    try {
        $pipe.Connect($HandoffWaitSeconds * 1000)
        $script:Requester = $pipe.GetAccessControl().GetOwner([System.Security.Principal.SecurityIdentifier]).Value
        # Um byte alem do teto mostra uma passagem grande demais. Ela e escrita de uma vez e cabe numa leitura.
        $buffer = New-Object byte[] ($MaxTokenBytes + 1)
        $reading = $pipe.ReadAsync($buffer, 0, $buffer.Length)
        if (-not $reading.Wait($HandoffWaitSeconds * 1000)) { throw 'a passagem do token nao chegou' }
        if ($reading.Result -le 0 -or $reading.Result -gt $MaxTokenBytes) { throw 'passagem do token fora do tamanho esperado' }
        $script:HandoffBytes = [byte[]]$buffer[0..($reading.Result - 1)]
    } finally { $pipe.Dispose() }
}

function Assert-InputsProtected {
    # O passo elevado executa o uv e copia o codigo do agente: nenhum outro usuario comum deste PC pode alterar esses
    # arquivos nem trocar uma pasta acima deles. Entre a conferencia e o uso so o proprio usuario (que pediu a
    # instalacao) ou um administrador consegue mexer. Links nao sao seguidos: o processo do usuario ja passa o caminho
    # final.
    $owners = @($TrustedOwners) + @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, $Requester)
    $code = Join-Path $Source 'src\uniover_agent'
    $tops = @($code, (Join-Path $Source 'pyproject.toml'), (Join-Path $Source 'uv.lock'), $Uv)
    $items = @($tops) + @(Get-ChildItem -LiteralPath $code -Recurse -Force | ForEach-Object { $_.FullName })
    foreach ($item in $items) {
        if (Test-ReparsePoint $item) { throw "'$item' e um link" }
        if (Test-OpenToOthers $item $WriteRights $owners) { throw "'$item' pode ser alterada por outros usuarios deste PC" }
    }
    $seen = @{}
    foreach ($top in $tops) {
        foreach ($folder in @(Get-InputAncestors $top)) {
            if ($seen.ContainsKey($folder)) { continue }
            $seen[$folder] = $true
            if (Test-ReparsePoint $folder) { throw "'$folder' e um link" }
            if (Test-OpenToOthers $folder $SwapRights $owners) { throw "'$folder' pode ser trocada por outros usuarios deste PC" }
        }
    }
    # O Windows procura as DLLs do uv primeiro na pasta dele: criar um arquivo ali ja executa codigo elevado.
    $uvFolder = Split-Path -Parent $Uv
    if (Test-OpenToOthers $uvFolder $WriteRights $owners) { throw "'$uvFolder' pode ser alterada por outros usuarios deste PC" }
}

function Assert-InstallArguments {
    if ($AgentId -notmatch '^[a-z0-9][a-z0-9-]{0,63}$') { throw 'AgentId fora do formato' }
    $uri = $null
    if (-not [Uri]::TryCreate($ApiUrl, [UriKind]::Absolute, [ref]$uri)) { throw 'ApiUrl invalido' }
    $schemes = @('https')
    if ($AllowInsecure) { $schemes += 'http' }
    if ($schemes -notcontains $uri.Scheme -or -not $uri.Host) { throw 'ApiUrl precisa ser https' }
    # O token de presenca nunca sai em texto claro pela rede: http so com a API neste PC.
    if ($uri.Scheme -eq 'http' -and -not (Test-LoopbackHost $uri.Host)) { throw 'ApiUrl com http so vale para a API local' }
    foreach ($file in @('pyproject.toml', 'uv.lock', 'src\uniover_agent\main.py')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Source $file))) { throw "codigo do agente incompleto: falta $file" }
    }
    if (-not (Test-Path -LiteralPath $Uv -PathType Leaf)) { throw 'uv nao encontrado' }
    Read-Handoff
    Assert-InputsProtected
}

function Move-Entry([string]$From, [string]$To) {
    # Renomear nunca segue link: um link muda de nome sem tocar no destino.
    if ((Get-Item -LiteralPath $From -Force).PSIsContainer) { [IO.Directory]::Move($From, $To) } else { [IO.File]::Move($From, $To) }
}

function Clear-Leftover([string]$Path, [bool]$IsProgram) {
    # *.previous de uma execucao interrompida: sem o atual, ele volta ao lugar; com o atual, sai (o atual e o que
    # sera guardado agora).
    $aside = $Path + $PreviousSuffix
    if (-not (Test-Path -LiteralPath $aside)) { return }
    if (-not (Test-Path -LiteralPath $Path)) {
        Move-Entry $aside $Path
    } elseif ($IsProgram) {
        Remove-ProgramFolder $aside
    } else {
        Remove-DataFile $aside
    }
}

function Get-PendingMarkerPath { return (Join-Path $ProgramRoot $PendingMarker) }

function Restore-Interrupted {
    # Uma execucao anterior morreu no meio da troca: o que esta no lugar e parcial e o *.previous e a copia que
    # funcionava; devolve-a antes de guardar qualquer coisa de novo.
    $marker = Get-PendingMarkerPath
    if (-not (Test-Path -LiteralPath $marker)) { return }
    $paths = @()
    foreach ($part in $ProgramParts) { $paths += Join-Path $ProgramRoot $part }
    foreach ($part in $DataParts) { $paths += Join-Path $DataRoot $part }
    $asides = @($paths | Where-Object { Test-Path -LiteralPath ($_ + $PreviousSuffix) })
    if ($asides.Count -gt 0) {
        Write-Log ('instalacao anterior interrompida, devolvendo: ' + ($asides -join ', '))
        # O marcador fica enquanto algum item nao voltou: sem ele, a proxima execucao apagaria o *.previous restante.
        if (-not (Restore-Installation $asides)) { $script:RecoveryIncomplete = $true; throw 'nao consegui devolver a instalacao anterior interrompida' }
    }
    [IO.File]::Delete($marker)
}

function Save-Installation([System.Collections.Generic.List[string]]$Saved) {
    # Guarda o que ja existia renomeando para *.previous; cada caminho guardado entra em $Saved na hora, para uma falha no
    # meio ainda saber o que devolver.
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) { Assert-TrustedFolder $folder }
    if (Test-Path -LiteralPath $ProgramRoot) {
        if (Test-ReparsePoint $ProgramRoot) { throw "'$ProgramRoot' e um link" }
        Restore-Interrupted
        [IO.File]::WriteAllBytes((Get-PendingMarkerPath), [byte[]]@())
        foreach ($part in $ProgramParts) {
            $path = Join-Path $ProgramRoot $part
            Clear-Leftover $path $true
            if (Test-Path -LiteralPath $path) {
                Move-Entry $path ($path + $PreviousSuffix)
                $Saved.Add($path)
            }
        }
    }
    if (Test-Path -LiteralPath $DataRoot) {
        foreach ($part in $DataParts) {
            $path = Join-Path $DataRoot $part
            Clear-Leftover $path $false
            if (Test-Path -LiteralPath $path) {
                Move-Entry $path ($path + $PreviousSuffix)
                $Saved.Add($path)
            }
        }
    }
    Write-Log ('guardado para voltar: ' + ($Saved -join ', '))
}

function Restore-Installation([string[]]$Saved) {
    # Tira o que a tentativa criou e devolve cada *.previous ao lugar. Uma falha num item nao impede os outros.
    # Devolve verdadeiro so se todos voltaram.
    $allBack = $true
    foreach ($path in $Saved) {
        try {
            if (Test-Path -LiteralPath $path) {
                if ($path.StartsWith($ProgramRoot + '\')) { $null = Remove-ProgramFolder $path } else { $null = Remove-DataFile $path }
            }
            $null = Move-Entry ($path + $PreviousSuffix) $path
            Write-Log "restaurado $path"
        } catch {
            $allBack = $false
            Write-Log ("nao consegui restaurar ${path}: " + $_.Exception.Message)
        }
    }
    return $allBack
}

function Clear-PendingMarker {
    $marker = Get-PendingMarkerPath
    if (Test-Path -LiteralPath $marker) { [IO.File]::Delete($marker) }
}

function Remove-Saved([string[]]$Saved) {
    Clear-PendingMarker
    foreach ($path in $Saved) {
        $aside = $path + $PreviousSuffix
        try {
            if ($path.StartsWith($ProgramRoot + '\')) { Remove-ProgramFolder $aside } else { Remove-DataFile $aside }
        } catch {
            # Sobra que nao saiu agora sai na proxima instalacao ou na remocao.
            Write-Log ("nao consegui descartar ${aside}: " + $_.Exception.Message)
        }
    }
}

function Get-UvArchive([string]$Address) {
    # O zip fica na memoria: so o uv.exe vai para o disco, e so roda depois de conferido.
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    for ($try = 1; ; $try++) {
        try { return (Invoke-WebRequest -UseBasicParsing -Uri $Address).RawContentStream } catch {
            Write-Log ("baixar o uv (tentativa $try): " + $_.Exception.Message)
            if ($try -ge 3) { throw }
        }
    }
}

function Test-UvFile([string]$Path, [string]$Sha256) {
    $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($Path))
    return [BitConverter]::ToString($hash).Replace('-', '') -eq $Sha256
}

function Copy-UvToProgram {
    # A pasta da copia nasce do zero e fica so com administradores e SYSTEM antes de o uv entrar nela.
    $folder = Join-Path $ProgramRoot $UvCopyFolder
    Remove-ProgramFolder $folder
    New-Item -ItemType Directory -Path $folder | Out-Null
    if (Test-ReparsePoint $folder) { throw "'$folder' e um link" }
    Set-ProtectedAcl $folder @((New-Rule $AdminsSid 'FullControl'), (New-Rule $SystemSid 'FullControl'))
    $copy = Join-Path $folder 'uv.exe'
    [IO.File]::Copy($Uv, $copy, $false)
    $build = $UvBuilds[[string]$env:PROCESSOR_ARCHITECTURE]
    if (-not $build) { $build = $UvBuilds['AMD64'] }
    if (Test-UvFile $copy $build.Sha256) { return $copy }
    Remove-DataFile $copy
    $archive = Get-UvArchive "https://github.com/astral-sh/uv/releases/download/$UvVersion/uv-$($build.Target)-pc-windows-msvc.zip"
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $bundle = New-Object System.IO.Compression.ZipArchive($archive)
    try { [System.IO.Compression.ZipFileExtensions]::ExtractToFile($bundle.GetEntry('uv.exe'), $copy) } finally { $bundle.Dispose() }
    if (-not (Test-UvFile $copy $build.Sha256)) { throw "o uv baixado nao e o publicado na versao $UvVersion" }
    return $copy
}

function New-TempFolder {
    # Uma pasta do programa que ja existia pode ter outra ACL: esta nao herda dela. Usuarios so leem, como no resto do
    # programa: um arquivo que o uv mova daqui leva a ACL junto, e o servico precisa le-lo.
    $folder = Join-Path $ProgramRoot $TempFolder
    Remove-ProgramFolder $folder
    New-Item -ItemType Directory -Path $folder | Out-Null
    if (Test-ReparsePoint $folder) { throw "'$folder' e um link" }
    Set-ProtectedAcl $folder @((New-Rule $AdminsSid 'FullControl'), (New-Rule $SystemSid 'FullControl'), (New-Rule $UsersSid 'ReadAndExecute'))
    return $folder
}

function Get-CodeFiles([string]$Root, [string]$Relative) {
    # Caminhos com /, a partir de $Root. O __pycache__ fica de fora: o agente grava nele a qualquer momento.
    foreach ($entry in @(Get-ChildItem -LiteralPath (Join-Path $Root $Relative) -Force)) {
        $name = $Relative + '/' + $entry.Name
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "'$($entry.FullName)' e um link" }
        if (-not $entry.PSIsContainer) { $name } elseif ($entry.Name -cne '__pycache__') { Get-CodeFiles $Root $name }
    }
}

function Copy-AgentCode([string]$App) {
    foreach ($name in @('pyproject.toml', 'uv.lock')) { [IO.File]::Copy((Join-Path $Source $name), (Join-Path $App $name), $false) }
    $from = Join-Path $Source 'src'
    foreach ($name in @(Get-CodeFiles $from 'uniover_agent')) {
        $copy = Join-Path $App $name
        [IO.Directory]::CreateDirectory((Split-Path -Parent $copy)) | Out-Null
        [IO.File]::Copy((Join-Path $from $name), $copy, $false)
    }
}

function Get-InputsDigest([string]$App) {
    # O mesmo de inputs_digest (elevated_inputs.py), calculado sobre as copias. O uv fica de fora: Copy-UvToProgram o confere.
    $sha = [Security.Cryptography.SHA256]::Create()
    $files = @{ 'pyproject.toml' = (Join-Path $App 'pyproject.toml'); 'uv.lock' = (Join-Path $App 'uv.lock') }
    foreach ($name in @(Get-CodeFiles $App 'uniover_agent')) { $files['src/' + $name] = Join-Path $App $name }
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($name in $files.Keys) {
        $hash = $sha.ComputeHash([IO.File]::ReadAllBytes($files[$name]))
        $lines.Add([BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant() + '  ' + $name + "`n")
    }
    $lines.Sort([StringComparer]::Ordinal)
    $all = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lines -join ''))
    return [BitConverter]::ToString($all).Replace('-', '').ToLowerInvariant()
}

function Copy-ProtectedScripts([string]$App) {
    # Usuarios so leem. A ACL entra antes dos arquivos, que a herdam, e o resultado e conferido: um script que outra conta
    # possa mudar nao fica instalado. Eles vem da pasta deste script, ja conferida, e nunca de $Source.
    $folder = Join-Path $App $ScriptsFolder
    New-Item -ItemType Directory -Path $folder | Out-Null
    Set-ProtectedAcl $folder @((New-Rule $AdminsSid 'FullControl'), (New-Rule $SystemSid 'FullControl'), (New-Rule $UsersSid 'ReadAndExecute'))
    $copies = @(foreach ($name in $ProtectedScripts) {
        $copy = Join-Path $folder $name
        [IO.File]::Copy((Join-Path $PSScriptRoot $name), $copy, $false)
        $copy
    })
    foreach ($path in (@($folder) + $copies)) {
        if (Test-OpenToOthers $path $WriteRights $TrustedOwners) { throw "'$path' pode ser alterada por outros usuarios deste PC" }
    }
    Write-Log ('scripts protegidos: ' + ($copies -join ', '))
}

function Install-Runtime {
    # Codigo e Python ficam em %ProgramFiles%: o servico nunca roda nada de uma pasta que o usuario possa alterar.
    if (-not (Test-Path -LiteralPath $ProgramRoot)) { New-Item -ItemType Directory -Path $ProgramRoot -Force | Out-Null }
    if (Test-ReparsePoint $ProgramRoot) { throw "'$ProgramRoot' e um link" }
    $app = Join-Path $ProgramRoot 'app'
    $python = Join-Path $ProgramRoot 'python'
    Remove-ProgramFolder $app
    New-Item -ItemType Directory -Path $app -Force | Out-Null
    Copy-AgentCode $app
    Copy-ProtectedScripts $app

    $env:UV_PYTHON_INSTALL_DIR = $python
    $env:UV_NO_CACHE = '1'
    $env:UV_LINK_MODE = 'copy'
    $previousTemp = $env:TEMP
    $previousTmp = $env:TMP
    try {
        $temp = New-TempFolder
        $env:TEMP = $temp
        $env:TMP = $temp
        Push-Location -LiteralPath $ProgramRoot
        try {
            # Antes de o uv rodar pela primeira vez: so seguem os bytes conferidos antes do pedido.
            if ((Get-InputsDigest $app) -cne $InputsDigest) {
                $script:ExitCode = $InputsChangedExit
                throw 'os arquivos do agente mudaram durante o pedido'
            }
            $uvCopy = Copy-UvToProgram
            Invoke-Checked 'uv python install' $uvCopy @('python', 'install', $PythonVersion, '--no-bin', '--no-registry', '--no-config') | Out-Null
            $found = (Invoke-Checked 'uv python find' $uvCopy @('python', 'find', '--managed-python', '--no-project', '--no-config', $PythonVersion)).Trim()
            $py = [IO.Path]::GetFullPath($found)
            if (-not $py.StartsWith($python + '\') -or -not (Test-Path -LiteralPath $py)) { throw "Python fora da pasta do servico: '$py'" }
            $requirements = Join-Path $ProgramRoot 'requirements.txt'
            # O grapheme so existe em codigo-fonte, que nunca e compilado como administrador; so o menu da bandeja o usa.
            Invoke-Checked 'uv export' $uvCopy @('export', '--project', $app, '--frozen', '--no-dev', '--no-emit-project', '--no-emit-package', 'grapheme', '--no-header', '--no-config', '--format', 'requirements-txt', '--output-file', $requirements) | Out-Null
            # A lista exportada ja e completa e fixa (o uv.lock deixa o `av` de fora); `--no-deps` impede resolver de novo.
            Invoke-Checked 'uv pip install' $uvCopy @('pip', 'install', '--python', $py, '--system', '--break-system-packages', '--require-hashes', '--only-binary', ':all:', '--no-deps', '--no-config', '-r', $requirements) | Out-Null
        } finally {
            Pop-Location
            try { Remove-ProgramFolder (Join-Path $ProgramRoot $UvCopyFolder) } catch { Write-Log ('copia do uv ficou: ' + $_.Exception.Message) }
        }
        $purelib = (Invoke-Checked 'site-packages' $py @('-I', '-c', "import sysconfig; print(sysconfig.get_paths()['purelib'])")).Trim()
        [IO.File]::WriteAllText((Join-Path $purelib $PthName), $app + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
        Invoke-Checked 'compileall' $py @('-I', '-m', 'compileall', '-q', $app) | Out-Null
        Invoke-Checked 'importa o servico' $py @('-I', '-c', ('import ' + $ImportCheck)) | Out-Null
        return $py
    } finally {
        [Environment]::SetEnvironmentVariable('TEMP', $previousTemp, 'Process')
        [Environment]::SetEnvironmentVariable('TMP', $previousTmp, 'Process')
        try { Remove-ProgramFolder (Join-Path $ProgramRoot $TempFolder) } catch { Write-Log ('pasta temporaria ficou: ' + $_.Exception.Message) }
    }
}

function Register-PresenceService([string]$Python) {
    $binary = '"' + $Python + '" -I -m uniover_agent.main ' + $ServiceCommand
    $existing = Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'"
    if ($null -eq $existing) {
        $arguments = @{
            Name = $ServiceName; DisplayName = $DisplayName; PathName = $binary; ServiceType = [byte]16
            ErrorControl = [byte]1; StartMode = 'Automatic'; DesktopInteract = $false
            StartName = $ServiceAccount; StartPassword = ''
        }
        $result = Invoke-CimMethod -ClassName Win32_Service -MethodName Create -Arguments $arguments
    } else {
        $arguments = @{ DisplayName = $DisplayName; PathName = $binary; StartName = $ServiceAccount; StartPassword = '' }
        $result = Invoke-CimMethod -InputObject $existing -MethodName Change -Arguments $arguments
    }
    if ($result.ReturnValue -ne 0) { throw "registro do servico falhou (codigo $($result.ReturnValue))" }
    $sc = Join-Path ([Environment]::SystemDirectory) 'sc.exe'
    Invoke-Checked 'inicio atrasado' $sc @('config', $ServiceName, 'start=', 'delayed-auto') | Out-Null
    Invoke-Checked 'descricao' $sc @('description', $ServiceName, $Description) | Out-Null
    Invoke-Checked 'SID do servico' $sc @('sidtype', $ServiceName, 'unrestricted') | Out-Null
    Invoke-Checked 'reinicio depois de falha' $sc @('failure', $ServiceName, 'reset=', '86400', 'actions=', 'restart/60000/restart/60000/restart/300000') | Out-Null
    # Um erro pego pelo servico termina em SERVICE_STOPPED com codigo de saida diferente de zero; sem esta marca, o
    # Windows so aplica o reinicio quando o processo cai.
    Invoke-Checked 'reinicio depois de erro' $sc @('failureflag', $ServiceName, '1') | Out-Null
    Invoke-Checked 'privilegios' $sc @('privs', $ServiceName, $ServicePrivileges) | Out-Null
}

function Write-NewFile([string]$Path, [byte[]]$Bytes) {
    # Apaga antes e cria do zero: um arquivo ou link deixado ali nunca e reaproveitado.
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force }
    $stream = New-Object System.IO.FileStream($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($Bytes, 0, $Bytes.Length) } finally { $stream.Dispose() }
}

function Get-DataParentRules {
    # %ProgramData%\UniOver: administradores e SYSTEM; usuarios so leem (o log desta instalacao). A pasta dos dados do
    # servico, dentro dela, tem ACL protegida propria e nao herda essa leitura.
    return @((New-Rule $AdminsSid 'FullControl'), (New-Rule $SystemSid 'FullControl'), (New-Rule $UsersSid 'ReadAndExecute'))
}

function Initialize-InstallLog {
    # O log do passo elevado nunca fica numa pasta que o usuario controla (conferir links e depois gravar deixaria uma
    # janela para troca-la por uma juncao): fica em %ProgramData%\UniOver, com a ACL protegida aplicada antes da primeira
    # linha. Pasta que e link ou de outra conta: sem log. Na remocao a pasta nao e criada so para o log.
    try {
        if (-not (Test-TrustedFolder $DataParent)) { return }
        if (-not (Test-Path -LiteralPath $DataParent)) {
            if ($Action -ne 'install') { return }
            New-ProtectedFolder $DataParent (Get-DataParentRules)
        }
        if (-not (Test-TrustedFolder $DataParent)) { return }
        Set-ProtectedAcl $DataParent (Get-DataParentRules)
        # Uma entrada deixada antes da ACL (arquivo, link ou hardlink) nunca e reaproveitada: o log comeca do zero.
        $path = Join-Path $DataParent $InstallLogName
        Remove-DataFile $path
        Write-NewFile $path ([byte[]]@())
        $script:LogFile = $path
    } catch {
        $script:LogFile = ''
    }
}

function Install-Data {
    $service = New-Object System.Security.Principal.NTAccount("NT SERVICE\$ServiceName")
    $admins = New-Rule $AdminsSid 'FullControl'
    $system = New-Rule $SystemSid 'FullControl'
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) {
        Assert-TrustedFolder $folder
        if ($folder -eq $DataParent) {
            $rules = Get-DataParentRules
        } elseif ($folder -eq $DataRoot) {
            $rules = @($admins, $system, (New-Rule $service 'ReadAndExecute'))
        } else {
            $rules = @($admins, $system, (New-Rule $service 'Modify'))
        }
        if (-not (Test-Path -LiteralPath $folder)) { New-ProtectedFolder $folder $rules }
        Set-ProtectedAcl $folder $rules
    }
    $config = [ordered]@{ api_url = $ApiUrl; agent_id = $AgentId; allow_insecure = [bool]$AllowInsecure }
    $json = ConvertTo-Json -InputObject $config -Compress
    Write-NewFile (Join-Path $DataRoot 'presence.json') ((New-Object System.Text.UTF8Encoding($false)).GetBytes($json))
    Write-NewFile (Join-Path $DataRoot 'token.bin') $HandoffBytes
    Write-Log 'configuracao e token gravados'
}

function Start-PresenceService {
    Start-Service -Name $ServiceName
    (Get-Service -Name $ServiceName).WaitForStatus('Running', [TimeSpan]::FromSeconds($ServiceWaitSeconds))
    Write-Log 'servico no ar'
}

function Undo-Install($PreviousBinary, [string[]]$Saved) {
    # Volta ao que havia antes desta tentativa. O token anterior segue valendo enquanto o novo nao for usado; se o servico
    # novo chegou a conectar antes da falha (o novo foi promovido), o anterior volta recusado e uma nova instalacao resolve.
    try { Stop-PresenceService } catch { Write-Log ('servico novo nao parou: ' + $_.Exception.Message) }
    if ($null -eq $PreviousBinary) {
        # Primeira instalacao: antes nao havia nada, e nada pela metade fica.
        try { Uninstall-Presence } catch { Write-Log ('limpeza da instalacao parcial falhou: ' + $_.Exception.Message) }
        return
    }
    $restored = [bool](Restore-Installation $Saved) -and -not $script:RecoveryIncomplete
    if (-not $restored) {
        # Com a copia anterior incompleta, subir o servico anterior o poria no ar sobre arquivos parciais.
        $script:ExitCode = 0
        Write-Log 'instalacao anterior nao voltou por inteiro; servico anterior nao iniciado'
        return
    }
    Clear-PendingMarker
    try {
        Set-ServiceBinary $PreviousBinary
        Start-PreviousService
        Write-Log 'servico anterior de volta'
    } catch {
        $script:ExitCode = 0
        Write-Log ('servico anterior nao voltou: ' + $_.Exception.Message)
    }
}

function Install-Presence {
    if ($InputsDigest -cnotmatch '^[0-9a-f]{64}$') { throw 'InputsDigest ausente ou fora do formato' }
    Assert-InstallArguments
    $previousBinary = Get-ServiceBinary
    $saved = New-Object System.Collections.Generic.List[string]
    try {
        Stop-PresenceService
        Save-Installation $saved
        $python = Install-Runtime
        Register-PresenceService $python
        Install-Data
        Start-PresenceService
    } catch {
        $failure = $_
        Write-Log ('instalacao falhou, voltando ao anterior: ' + $failure.Exception.Message)
        Undo-Install $previousBinary $saved.ToArray()
        throw $failure
    }
    Remove-Saved $saved.ToArray()
}

function Remove-PresenceFiles {
    # So apaga nos dados se as tres pastas forem de verdade (sem link) e de administrador: pastas que a instalacao nao
    # criou (outra conta pode cria-las em %ProgramData%) ficam como estao.
    $trusted = $true
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) {
        if (-not (Test-TrustedFolder $folder)) {
            Write-Log "dados mantidos: '$folder' e um link ou foi criada por outra conta"
            $trusted = $false
        }
    }
    # Um item preso por outro programa nao segura o resto: fica no log, e a remocao termina em falha para ser repetida.
    $left = New-Object System.Collections.Generic.List[string]
    if ($trusted -and (Test-Path -LiteralPath $DataRoot)) {
        $files = @($KnownDataFiles | ForEach-Object { Join-Path $DataRoot $_ })
        foreach ($path in ($files + @($DataLogs, $DataRoot, $DataParent))) {
            try {
                if ($files -contains $path) { Remove-DataFile $path } else { Remove-EmptyFolder $path }
            } catch {
                $left.Add($path)
                Write-Log ("nao consegui apagar ${path}: " + $_.Exception.Message)
            }
        }
    }
    Remove-ProgramFolder $ProgramRoot
    Remove-EmptyFolder $ProgramParent
    if ($left.Count -gt 0) { throw ('dados que nao sairam: ' + ($left -join ', ') + '; rode a remocao de novo') }
}

function Uninstall-Presence {
    Stop-PresenceService
    Remove-PresenceServiceEntry
    # O Windows pode ter religado, entre os dois passos, um servico que tinha caido. Apagado, ele nao sobe mais: parado
    # aqui, nada roda sem os arquivos que saem abaixo.
    Stop-PresenceService
    Remove-PresenceFiles
}

# Carregado com `. install-presence.ps1` (os testes), so define as funcoes.
if ($MyInvocation.InvocationName -eq '.') { return }

try {
    Assert-ProgramPaths
    Initialize-InstallLog
    Write-Log "inicio: $Action"
    if ($Action -eq 'install') { Install-Presence } else { Uninstall-Presence }
    Write-Log "fim: $Action"
    exit 0
} catch {
    Write-Log ("falhou: " + $_.Exception.Message)
    if ($ExitCode) { exit $ExitCode }
    exit 1
}
