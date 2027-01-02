# Instala ou remove o servico do desktop seguro do UniOver (UniOverDesktop, ADR 0036). Roda com elevacao (UAC), oculto,
# chamado por `uniover-agent secure-desktop install|uninstall` ou dentro do pedido unico de install-windows.ps1. A unica
# coisa na tela e a janela de ligar a trava, na primeira instalacao e so com os candidatos -UnlockDevice e -UnlockKeys (ADR 0042).
#
# Reaproveita install-presence.ps1 (mesmas conferencias de origem, Python proprio em %ProgramFiles%, ACLs protegidas,
# volta ao anterior se algo falhar) e troca so o que e deste servico:
#   - %ProgramFiles%\UniOver\desktop\{app,python}: o codigo e o Python que o servico roda (administradores e SYSTEM);
#   - ...\desktop\app\tools: copia destes scripts e do unlock-trust.ps1, para ligar e desligar a trava depois;
#   - a peca de rede do acesso antes do logon (install-prelogon.ps1, ADR 0046), sempre DESLIGADA no fim;
#   - servico UniOverDesktop: LocalSystem (so ele entra na sessao do console e no desktop seguro), inicio automatico,
#     reinicio depois de falha, token restrito aos privilegios de lancar o ajudante na sessao do console;
#   - %ProgramData%\UniOver\desktop: administradores e SYSTEM; usuarios so atravessam a pasta (o segredo de cada sessao
#     tem ACL propria: SYSTEM e o usuario daquela sessao). Logs de auditoria em ...\desktop\logs.
#   Nada aqui e segredo: nao ha passagem de token.
#   - %ProgramData%\UniOver\desktop\unlock.json (ADR 0041): instalar e atualizar nunca o criam nem mudam o conteudo
#     (so tiram a leitura que uma versao anterior dava a usuarios); remover apaga. So o ajudante, como SYSTEM, o le.
#     Set-UnlockFile o grava, e so unlock-trust.ps1 a chama (ver o comentario dela).
# Remover: para e apaga o servico, os logs e segredos conhecidos e a pasta do programa (sem seguir links).
# O log deste script fica em %ProgramData%\UniOver\desktop-install.log.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action,
    [string]$Source = '',
    [string]$Uv = '',
    [string]$RequesterSid = '',
    [string]$InputsDigest = '',
    # So candidatos, sem confianca: vao para a janela de unlock-trust.ps1, que os confere com o codigo digitado.
    [string]$UnlockDevice = '',
    [string]$UnlockKeys = '',
    # A credencial do acesso antes do logon (ADR 0046), por um pipe como o da presenca, e a quem ela pertence.
    [string]$PrelogonHandoff = '',
    [string]$PrelogonApi = '',
    [string]$PrelogonAgent = '',
    [string]$PythonVersion = '3.14',
    [int]$ServiceWaitSeconds = 30
)

# Antes de qualquer comando: so as pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1).
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'install-presence.ps1') -Action $Action -Source $Source -Uv $Uv -InputsDigest $InputsDigest -PythonVersion $PythonVersion -ServiceWaitSeconds $ServiceWaitSeconds

$ServiceName = 'UniOverDesktop'
$DisplayName = 'uniover - tela de bloqueio'
$Description = 'Leva o controle e a tela do UniOver a tela de bloqueio, ao UAC e ao Ctrl+Alt+Del. So atende o usuario logado neste PC, por um pipe local; sem rede.'
$ServiceAccount = 'LocalSystem'
$ServiceCommand = 'desktop-service'
$ServicePrivileges = 'SeTcbPrivilege/SeAssignPrimaryTokenPrivilege/SeIncreaseQuotaPrivilege/SeChangeNotifyPrivilege'
$PthName = 'uniover-desktop.pth'
$ImportCheck = 'uniover_agent.composition.secure_desktop'
$InstallLogName = 'desktop-install.log'
$ServiceFolder = 'desktop'
$ProgramRoot = Join-Path $ProgramParent $ServiceFolder
$DataRoot = Join-Path $DataParent $ServiceFolder
$DataLogs = Join-Path $DataRoot 'logs'
$DataParts = @()
# O que a janela da trava carrega: unlock-trust.ps1 usa este script, que usa o da presenca.
$ProtectedScripts = @('unlock-trust.ps1', 'install-desktop.ps1', 'install-presence.ps1', 'install-prelogon.ps1')
$PrelogonFailedExit = 5  # EXIT_PRELOGON_FAILED em elevated_inputs.py
# As regras do Firewall da tela de entrada: a que vale e a anterior, desativada e inteira, ate uma troca terminar.
$PrelogonRules = @('UniOver-Prelogon-UDP-In', ('UniOver-Prelogon-UDP-In' + $PreviousSuffix))

function Get-SessionKeyNames([string]$Folder) {
    # Um segredo por sessao do Windows, e o numero da sessao nao tem teto: vale o que esta na pasta.
    @(Get-ChildItem -LiteralPath $Folder -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^session-\d+(-\d{1,9})?\.key$' } | ForEach-Object { $_.Name })
}

$KnownDataFiles = @(
    'logs\desktop.log', 'logs\desktop.log.1', 'logs\desktop.log.2',
    'logs\desktop-helper.log', 'logs\desktop-helper.log.1', 'logs\desktop-helper.log.2'
) + @(Get-SessionKeyNames $DataRoot)

# A trava da tela de bloqueio (ADR 0041): o arquivo que o ajudante le ao subir, o novo antes de entrar no lugar e o
# anterior enquanto a troca nao foi confirmada.
$UnlockName = 'unlock.json'
$UnlockNew = 'unlock.json.new'
$UnlockPrevious = 'unlock.json.previous'
$UnlockProblem = ''  # o que a ultima volta de Edit-UnlockFile nao desfez
# So na remocao pedida: uma instalacao que falha tambem limpa os dados conhecidos, e nao pode desligar a trava.
if ($Action -eq 'uninstall') { $KnownDataFiles += @($UnlockName, $UnlockNew, $UnlockPrevious) }
$HelperLog = Join-Path $DataLogs 'desktop-helper.log'
# O ajudante escreve isto depois de ler o arquivo; uma recusa sai antes, com o nome do arquivo na linha.
$HelperReady = 'ajudante no ar na sess'
# Sem aspas duplas: o Windows PowerShell as perde ao chamar um programa. O carregador e o do proprio ajudante, com a
# conferencia de dono e permissoes dele; aqui so se acrescenta o teto de duas chaves (a atual e a anterior).
$UnlockCheck = 'import sys; from pathlib import Path; from uniover_agent.composition import secure_desktop as d; ' +
    'from uniover_agent.core.pc.unlock_gate import SignedProofs; d.UNLOCK_FILE = sys.argv[2]; ' +
    'g = d._pinned_gate(Path(sys.argv[1]), 0); ' +
    'sys.exit(0 if g and isinstance(g.verify, SignedProofs) and len(g.verify.keys) in (1, 2) else 1)'
# Troca numa operacao so, levando a ACL do arquivo de origem ([IO.File]::Replace manteria a do antigo).
$UnlockMove = 'import os, sys; os.replace(sys.argv[1], sys.argv[2])'
# O mesmo arquivo com outro nome, dono e ACL inclusive: voltar atras nunca torna confiavel um que nao era.
$UnlockKeep = 'import os, sys; os.link(sys.argv[1], sys.argv[2])'

# Um antivirus ou uma copia de seguranca pode segurar o arquivo por um instante: quantas vezes tentar e quanto esperar.
$UnlockTries = 5
$UnlockRetryMilliseconds = 200

function Assert-InstallArguments {
    if ($RequesterSid -notmatch '^S-1-5-21(-\d+){4}$') { throw 'RequesterSid fora do formato' }
    $scripts = @($ProtectedScripts | ForEach-Object { Join-Path $ScriptsFolder $_ })
    foreach ($file in (@('pyproject.toml', 'uv.lock', 'src\uniover_agent\main.py', 'src\uniover_agent\composition\secure_desktop.py') + $scripts)) {
        if (-not (Test-Path -LiteralPath (Join-Path $Source $file))) { throw "codigo do agente incompleto: falta $file" }
    }
    if (-not (Test-Path -LiteralPath $Uv -PathType Leaf)) { throw 'uv nao encontrado' }
    Assert-InputsProtected
}

function Assert-InputsProtected {
    # Como em install-presence.ps1: o passo elevado executa o uv e copia o codigo do agente, entao nenhum outro usuario
    # comum deste PC pode alterar esses arquivos nem trocar uma pasta acima deles. Quem pediu e $RequesterSid.
    $owners = @($TrustedOwners) + @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, $RequesterSid)
    $code = Join-Path $Source 'src\uniover_agent'
    $tops = @($code, (Join-Path $Source 'pyproject.toml'), (Join-Path $Source 'uv.lock'), $Uv)
    foreach ($name in $ProtectedScripts) { $tops += Join-Path (Join-Path $Source $ScriptsFolder) $name }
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
}

function Install-Data {
    $admins = New-Rule $AdminsSid 'FullControl'
    $system = New-Rule $SystemSid 'FullControl'
    # Usuarios so atravessam e listam esta pasta (sem heranca): cada segredo tem a ACL dele (SYSTEM e o usuario da sessao).
    $traverse = New-Object System.Security.AccessControl.FileSystemAccessRule($UsersSid, 'ReadAndExecute', 'None', 'None', 'Allow')
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) {
        Assert-TrustedFolder $folder
        if ($folder -eq $DataParent) {
            $rules = Get-DataParentRules
        } elseif ($folder -eq $DataRoot) {
            $rules = @($admins, $system, $traverse)
        } else {
            $rules = @($admins, $system)
        }
        if (-not (Test-Path -LiteralPath $folder)) { New-ProtectedFolder $folder $rules }
        Set-ProtectedAcl $folder $rules
    }
    Write-Log 'pastas de dados prontas'
    Close-UnlockFiles
}

function Get-UsersRules($Security) {
    return $Security.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
        Where-Object { $_.IdentityReference -eq $UsersSid }
}

function Close-UnlockFiles {
    # Uma versao anterior deixava usuarios lerem o arquivo, e quem le pode segura-lo aberto e atrasar uma troca ou a
    # remocao. Sai so essa regra: conteudo, dono e as outras regras ficam. Uma falha nao para a instalacao.
    foreach ($name in @($UnlockName, $UnlockNew, $UnlockPrevious)) {
        $path = Join-Path $DataRoot $name
        try {
            $entry = Get-DataEntry $name
            if ($null -eq $entry) { continue }
            if ($entry.PSIsContainer -or (Test-ReparsePoint $path)) { throw 'nao e um arquivo comum' }
            $security = [IO.File]::GetAccessControl($path, 'Access')
            $rules = @(Get-UsersRules $security)
            if ($rules.Count -eq 0) { continue }
            # Um arquivo que usuarios podiam mudar e recusado pelo ajudante; fecha-lo agora o tornaria confiavel.
            if ($rules | Where-Object { ([int]$_.FileSystemRights) -band $WriteRights }) { throw 'usuarios podem muda-lo' }
            $security.PurgeAccessRules($UsersSid)
            [IO.File]::SetAccessControl($path, $security)
            if (@(Get-UsersRules ([IO.File]::GetAccessControl($path, 'Access'))).Count -ne 0) { throw 'a leitura de usuarios nao saiu' }
            Write-Log "$path fechado para usuarios"
        } catch { Write-Log ("$path continua como estava: " + $_.Exception.Message) }
    }
}

function Test-Elevated {
    $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function New-UnlockSecurity {
    # Nada herdado: so Administradores e SYSTEM (nem o TrustedInstaller entra, que o ajudante tambem recusa). Usuarios nem
    # leem: o agente recebe do ajudante os identificadores das chaves, e quem le pode segurar o arquivo aberto.
    $security = New-Object System.Security.AccessControl.FileSecurity
    $security.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($AdminsSid, $SystemSid)) {
        $security.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
    }
    $security.SetOwner($AdminsSid)
    return $security
}

function Get-ServicePython {
    # O Python registrado no servico, o mesmo que roda o ajudante: um codigo instalado sem a trava falha na conferencia.
    $binary = Get-ServiceBinary
    if (-not $binary) { throw 'o servico da tela de bloqueio nao esta instalado' }
    if ($binary -notmatch '^"([^"]+)" ') { throw 'comando do servico inesperado' }
    $python = [IO.Path]::GetFullPath($Matches[1])
    if (-not $python.StartsWith((Join-Path $ProgramRoot 'python') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Python fora da pasta do servico: '$python'" }
    return $python
}

function Invoke-ServicePython([string]$What, [string]$Code, [string[]]$Arguments) {
    Invoke-Checked $What (Get-ServicePython) (@('-I', '-c', $Code) + $Arguments) | Out-Null
}

function Get-DataEntry([string]$Name) {
    # Pela lista da pasta: um link sem destino tambem aparece.
    return Get-ChildItem -LiteralPath $DataRoot -Force | Where-Object { $_.Name -eq $Name }
}

function Test-FileInUse([string]$Path) {
    try {
        (New-Object System.IO.FileStream($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)).Dispose()
        return $false
    } catch { return ($_.Exception.GetBaseException().HResult -band 0xFFFF) -eq 32 }  # ERROR_SHARING_VIOLATION
}

function Invoke-FileStep([string]$Path, [scriptblock]$Step) {
    # Quem le $Path sem permitir a exclusao barra a troca e a remocao. Se ainda barrar no fim, o erro diz que da para repetir.
    for ($try = 1; ; $try++) {
        try { & $Step | Out-Null; return } catch {
            if ($try -ge $UnlockTries) {
                if (Test-FileInUse $Path) { throw "'$Path' esta em uso por outro programa; tente de novo" }
                throw
            }
        }
        Start-Sleep -Milliseconds $UnlockRetryMilliseconds
    }
}

function Set-ServiceStart([string]$Mode) {
    Invoke-Checked "partida do servico: $Mode" (Join-Path ([Environment]::SystemDirectory) 'sc.exe') @('config', $ServiceName, 'start=', $Mode) | Out-Null
}

function Restore-UnlockPrevious {
    # So o *.previous na pasta: uma volta falhou e o servico ficou parado (Undo-UnlockEdit). Ele volta ao lugar antes de
    # qualquer outra coisa, porque sem o arquivo o ajudante subiria sem a trava. Se era sobra de um desligamento que deu
    # certo, a trava volta ligada: o erro possivel e recusar, nunca liberar.
    $target = Join-Path $DataRoot $UnlockName
    $aside = Join-Path $DataRoot $UnlockPrevious
    if ((Test-Path -LiteralPath $target) -or -not (Test-Path -LiteralPath $aside)) { return }
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) { Assert-TrustedFolder $folder }
    Invoke-FileStep $aside { Move-Entry $aside $target }
    if ($null -ne (Get-PresenceService)) { Set-ServiceStart 'delayed-auto' }
    Write-Log 'trava da tela de bloqueio: arquivo anterior de volta'
}

function Get-PrelogonEntry {
    # So "nao existe" vale como ausente; uma consulta que falhou e erro.
    try { return Get-Service -Name 'UniOverPrelogon' -ErrorAction Stop } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
    }
}

function Get-PrelogonRule([string]$Name) {
    # So "nao existe" vale como sem regra: uma falha ao ler o Firewall nunca passa por desligado.
    try { return Get-NetFirewallRule -Name $Name -ErrorAction Stop } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
    }
}

function Test-PrelogonOn {
    # Ha alguma parte aberta, no servico ou nas regras? O que nao da para ler conta como aberto.
    try {
        $entry = Get-PrelogonEntry
        if ($null -ne $entry -and ($entry.Status -ne 'Stopped' -or $entry.StartType -ne 'Disabled')) { return $true }
        foreach ($name in $PrelogonRules) {
            $rule = Get-PrelogonRule $name
            if ($rule -and [string]$rule.Enabled -ne 'False') { return $true }
        }
        return $false
    } catch {
        Write-Log ('tela de entrada, estado ilegivel: ' + $_.Exception.Message)
        return $true
    }
}

function Test-PrelogonLeft {
    # Resta algo para a remocao, mesmo desligado? O que nao da para ler conta como resto.
    foreach ($name in @('prelogon', 'prelogon-install.log')) { if (Test-Path -LiteralPath (Join-Path $DataParent $name)) { return $true } }
    try {
        if ($null -ne (Get-PrelogonEntry)) { return $true }
        foreach ($name in $PrelogonRules) { if (Get-PrelogonRule $name) { return $true } }
        return $false
    } catch {
        Write-Log ('tela de entrada, estado ilegivel: ' + $_.Exception.Message)
        return $true
    }
}

function Invoke-PrelogonScript([string]$Do, [hashtable]$Values = @{}) {
    # O vizinho desta mesma copia. Ele confere a pasta e os outros scripts; quem o abre confere a ele.
    $path = Join-Path $PSScriptRoot 'install-prelogon.ps1'
    if ((Test-ReparsePoint $path) -or (Test-OpenToOthers $path $WriteRights $TrustedOwners)) { throw "'$path' pode ser alterada por outros usuarios deste PC" }
    $global:LASTEXITCODE = 1
    & $path -Action $Do -ServiceWaitSeconds $ServiceWaitSeconds @Values | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "tela de entrada: $Do falhou (veja prelogon-install.log)" }
}

function Install-PrelogonPart {
    # Falso se falhou. Sem credencial nova nada entra, e uma peca que ja existia e refeita com a guardada.
    try {
        if ($PrelogonHandoff) { Invoke-PrelogonScript 'install' @{ Handoff = $PrelogonHandoff; ApiUrl = $PrelogonApi; AgentId = $PrelogonAgent } }
        elseif ($null -ne (Get-PrelogonEntry)) { Invoke-PrelogonScript 'install' }
        return $true
    } catch {
        Write-Log ('tela de entrada: ' + $_.Exception.Message)
        return $false
    }
}

function Close-Prelogon {
    # Depois de o arquivo sair ou mudar: ate parar, a peca ainda diz a API que a trava saiu. Devolve o que dizer a pessoa.
    try { if (Test-PrelogonOn) { Invoke-PrelogonScript 'disable' } } catch {
        Write-Log ('tela de entrada: ' + $_.Exception.Message)
        return ' O servi\u00e7o da tela de entrada n\u00e3o foi desligado por inteiro. Abra esta janela e repita.'
    }
    return ''
}

function Uninstall-Desktop {
    # A peca da tela de entrada sai primeiro. Se ela nao sair, nada mais sai, e a remocao pode ser repetida.
    if (Test-PrelogonLeft) { Invoke-PrelogonScript 'uninstall' }
    Uninstall-Presence
}

function Install-Desktop {
    Restore-UnlockPrevious
    $first = $null -eq (Get-ServiceBinary)
    $offset = 0
    if (Test-Path -LiteralPath $HelperLog) { $offset = (Get-Item -LiteralPath $HelperLog).Length }
    # O servico e a regra da tela de entrada como estavam. Vazio: nada mudou neles.
    $prelogonState = @{}
    $ruleLeft = ''
    try {
        # Sem o servico, uma regra que sobrou so fecha: nao ha estado a devolver, e uma falha nela nao para a instalacao,
        # mas sai no codigo dela se a regra continuar aberta no fim.
        if ($null -eq (Get-PrelogonEntry)) { $ruleLeft = Close-Prelogon }
        elseif (Test-PrelogonOn) { Invoke-PrelogonScript 'disable' @{ Previous = $prelogonState } }
        Install-Presence
    } catch {
        $failure = $_
        if ($prelogonState.Count) {
            try { Invoke-PrelogonScript 'restore' @{ Previous = $prelogonState } } catch { Write-Log ('tela de entrada, estado anterior: ' + $_.Exception.Message) }
        }
        throw $failure
    }
    $prelogonDone = Install-PrelogonPart
    if ($ruleLeft -and (Test-PrelogonOn)) { $prelogonDone = $false }
    # O servico ja esta no ar: um ajudante calado nao desfaz nada, so sai com codigo proprio e sem abrir a janela da trava.
    try { Confirm-Helper $offset } catch {
        Write-Log ('servico instalado, ajudante sem confirmar: ' + $_.Exception.Message)
        $script:ExitCode = $HelperLateExit
        return
    }
    if ($first -and $UnlockDevice -and $UnlockKeys) { Invoke-FirstUnlock }
    if (-not $prelogonDone) { $script:ExitCode = $PrelogonFailedExit }
}

function Invoke-FirstUnlock {
    # A janela da trava na elevacao que acabou de instalar o servico, pela copia protegida. O servico ja esta instalado:
    # "Agora nao", fechar a janela ou uma falha so deixam a trava como estava (Edit-UnlockFile desfaz o que mudou).
    try {
        # Carregado aqui dentro, o que o script define some no fim desta funcao.
        . (Join-Path $ProgramRoot "app\$ScriptsFolder\unlock-trust.ps1") -Lock on -Device $UnlockDevice -Keys $UnlockKeys -ServiceWaitSeconds $ServiceWaitSeconds
        $UnlockCancelText = Expand-UnlockText 'Agora n\u00e3o'
        Write-Log ('trava da tela de bloqueio na instalacao: codigo ' + (Invoke-UnlockTrust))
    } catch {
        $reason = $_.Exception.Message
        Write-Log "trava da tela de bloqueio na instalacao: $reason"
        try { Show-UnlockFailure $reason } catch { Write-Log 'sem o aviso da falha' }
    }
    if ((Get-PresenceService).Status -ne 'Running') { throw 'o servico foi instalado, mas nao voltou depois da troca da trava' }
}

function Read-LogFrom([string]$Path, [long]$Offset) {
    # Nulo se o arquivo nao existe ou e menor que $Offset (o rodizio do log o trocou).
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $stream = New-Object System.IO.FileStream($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
    try {
        if ($stream.Length -lt $Offset) { return $null }
        $stream.Position = $Offset
        return (New-Object System.IO.StreamReader($stream, [Text.Encoding]::UTF8)).ReadToEnd()
    } finally { $stream.Dispose() }
}

function Confirm-Helper([long]$Offset) {
    # O ajudante so sobe para quem esta logado no console. Sem ninguem (servidor, runner) ou sem resposta, so o log.
    $user = $null
    try { $user = (Get-CimInstance -ClassName Win32_ComputerSystem).UserName } catch {
        Write-Log ('usuario do console ilegivel: ' + $_.Exception.Message)
    }
    if (-not $user) {
        Write-Log 'ajudante da tela de bloqueio nao visto: nenhum usuario no console'
        return
    }
    Wait-HelperLoaded $Offset -AnyFile
    Write-Log 'ajudante da tela de bloqueio no ar'
}

function Wait-HelperLoaded([long]$Offset, [switch]$AnyFile) {
    # "Servico no ar" nao basta: quem le o arquivo e o ajudante, que o servico lanca depois.
    $deadline = [DateTime]::UtcNow.AddSeconds($ServiceWaitSeconds)
    do {
        $text = Read-LogFrom $HelperLog $Offset
        if ($null -eq $text) { $text = [string](Read-LogFrom ($HelperLog + '.1') $Offset) + (Read-LogFrom $HelperLog 0) }
        foreach ($line in ($text -split "`n")) {
            if (-not $AnyFile -and $line.Contains($UnlockName)) { throw 'o ajudante recusou o arquivo (veja logs\desktop-helper.log)' }
            if ($line.Contains($HelperReady)) { return }
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "o ajudante nao confirmou a leitura em $ServiceWaitSeconds s"
}

function Set-UnlockFile([string]$Device, [string[]]$Keys, [scriptblock]$OpenPrelogon) {
    # Liga a trava ou troca as chaves. UM SO CHAMADOR, unlock-trust.ps1 (ADR 0042): ele passa exatamente o PC e as chaves
    # (base64) que conferiram com o codigo que a pessoa leu no celular e digitou na janela elevada. Nunca chamar com
    # valores sem essa conferencia, nem direto dos argumentos deste script ou de um arquivo do agente: quem os
    # escolhe assinaria a propria aprovacao. Com $OpenPrelogon, o arquivo tambem liga o acesso antes do logon.
    $content = [ordered]@{ device = $Device; keys = @($Keys) }
    if ($OpenPrelogon) { $content.prelogon = $true }
    Edit-UnlockFile (ConvertTo-Json -InputObject $content -Compress) $OpenPrelogon
}

function Clear-PrelogonField {
    # Desliga so o acesso antes do logon; a trava fica. O carregador confere o arquivo antes: regravar um que outra conta
    # pode mudar o tornaria confiavel.
    if ($null -eq (Get-DataEntry $UnlockName)) { return }
    Invoke-ServicePython 'confere a trava' $UnlockCheck @($DataRoot, $UnlockName)
    $content = [IO.File]::ReadAllText((Join-Path $DataRoot $UnlockName)) | ConvertFrom-Json
    if ($null -eq $content.PSObject.Properties['prelogon']) { return }
    $content.PSObject.Properties.Remove('prelogon')
    Edit-UnlockFile (ConvertTo-Json -InputObject $content -Compress)
}

function Clear-UnlockFile {
    # Desliga a trava (volta ao ADR 0036). So unlock-trust.ps1 a chama, depois da confirmacao na janela dele.
    Edit-UnlockFile ''
}

function Edit-UnlockFile([string]$Json, [scriptblock]$Then) {
    # Grava $Json (ou tira o arquivo, se vazio), reinicia o servico e so termina bem com o ajudante no ar depois de ler.
    # $Then roda com o arquivo no lugar; se falhar, o anterior volta, com o dono e as permissoes dele.
    $target = Join-Path $DataRoot $UnlockName
    $new = Join-Path $DataRoot $UnlockNew
    $aside = Join-Path $DataRoot $UnlockPrevious
    $had = $false; $touched = $false; $changed = $false; $running = $false
    try {
        if (-not (Test-Elevated)) { throw 'este passo so roda com elevacao' }
        $running = (Get-ServicePython) -and (Get-PresenceService).Status -eq 'Running'
        foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) { Assert-TrustedFolder $folder }
        Restore-UnlockPrevious
        $entry = Get-DataEntry $UnlockName
        $had = $null -ne $entry
        if ($had -and ($entry.PSIsContainer -or (Test-ReparsePoint $target))) { throw "'$target' nao e um arquivo comum" }
        foreach ($leftover in @($new, $aside)) { Remove-DataFile $leftover }
        if ($Json) {
            # Texto invalido falha aqui, em vez de virar outro nome de PC.
            $bytes = (New-Object System.Text.UTF8Encoding($false, $true)).GetBytes($Json)
            # Nasce na propria pasta e ja com a ACL final: a troca leva a ACL da origem.
            $stream = New-Object System.IO.FileStream($new, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, (New-UnlockSecurity))
            try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
            Invoke-ServicePython 'confere o arquivo novo' $UnlockCheck @($DataRoot, $UnlockNew)
        } elseif (-not $had) {
            Write-Log 'trava da tela de bloqueio ja desligada'
            return
        }
        $touched = $true
        Stop-PresenceService
        if ($had) { Invoke-ServicePython 'guarda o arquivo anterior' $UnlockKeep @($target, $aside) }
        $changed = $true
        if ($Json) {
            Invoke-FileStep $target { Invoke-ServicePython 'troca o arquivo' $UnlockMove @($new, $target) }
            Invoke-ServicePython 'confere o arquivo no lugar' $UnlockCheck @($DataRoot, $UnlockName)
        } else {
            Invoke-FileStep $target { Remove-DataFile $target }
        }
        $offset = 0
        if (Test-Path -LiteralPath $HelperLog) { $offset = (Get-Item -LiteralPath $HelperLog).Length }
        Start-PresenceService
        Wait-HelperLoaded $offset
        if ($Then) { & $Then | Out-Null }
    } catch {
        $reason = $_.Exception.Message
        $problem = if ($touched) { Undo-UnlockEdit $changed $had $running } else { '' }
        $script:UnlockProblem = $problem
        $state = if (-not $touched) { 'nada mudou' } elseif ($problem) { "o estado anterior NAO voltou por inteiro; $problem" } elseif ($had) { 'o arquivo anterior foi mantido' } else { 'nenhum arquivo ficou' }
        $what = if ($Then) { 'o acesso antes do logon NAO foi ligado' } elseif ($Json) { 'a protecao pedida para a tela de bloqueio NAO esta ligada' } else { 'a protecao da tela de bloqueio NAO foi desligada' }
        throw "${what}: $reason; $state"
    } finally {
        try { Remove-DataFile $new } catch { Write-Log ("nao consegui apagar ${new}: " + $_.Exception.Message) }
    }
    try { Remove-DataFile $aside } catch { Write-Log ("nao consegui apagar ${aside}: " + $_.Exception.Message) }
    Write-Log $(if ($Json) { 'trava da tela de bloqueio ligada: o ajudante leu o arquivo' } else { 'trava da tela de bloqueio desligada' })
}

function Undo-UnlockEdit([bool]$Changed, [bool]$Had, [bool]$Running) {
    # O arquivo volta mesmo se o servico nao parar. Devolve vazio se tudo voltou, ou como o servico ficou. Com o arquivo
    # fora do lugar o servico nao sobe: sem ele, o ajudante atenderia sem a trava.
    $target = Join-Path $DataRoot $UnlockName
    $aside = Join-Path $DataRoot $UnlockPrevious
    $stopped = $true; $restored = $true
    try { Stop-PresenceService | Out-Null } catch {
        $stopped = $false
        Write-Log ('volta ao estado anterior: ' + $_.Exception.Message)
    }
    try {
        if ($Changed -and $Had) {
            Invoke-FileStep $target { Invoke-ServicePython 'devolve o arquivo anterior' $UnlockMove @($aside, $target) }
        } elseif ($Changed) {
            Invoke-FileStep $target { Remove-DataFile $target }
        }
    } catch {
        $restored = $false
        Write-Log ('volta ao estado anterior: ' + $_.Exception.Message)
    }
    if ($Had -and -not (Test-Path -LiteralPath $target)) {
        # O servico sobe com o Windows: ate o arquivo voltar (Restore-UnlockPrevious), nem assim.
        try { Set-ServiceStart 'disabled' } catch {
            Write-Log ('partida automatica: ' + $_.Exception.Message)
            return 'o servico AINDA sobe com o Windows, sem a trava'
        }
    }
    if (-not $stopped) { return 'o servico NAO parou' }
    if (-not $restored) { return 'o servico ficou parado' }
    if ($Running) {
        try { Start-PresenceService | Out-Null } catch {
            Write-Log ('volta ao estado anterior: ' + $_.Exception.Message)
            return 'o servico nao subiu'
        }
    }
    return ''
}
if ($MyInvocation.InvocationName -eq '.') { return }

try {
    Assert-ProgramPaths
    Initialize-InstallLog
    Write-Log "inicio: $Action (desktop seguro)"
    if ($Action -eq 'install') { Install-Desktop } else { Uninstall-Desktop }
    Write-Log "fim: $Action (desktop seguro)"
    exit $ExitCode
} catch {
    Write-Log ("falhou: " + $_.Exception.Message)
    if ($ExitCode) { exit $ExitCode }
    exit 1
}
