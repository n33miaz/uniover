# Instala, liga, desliga ou remove a peca de rede do acesso antes do logon (servico UniOverPrelogon, ADR 0046). Roda com
# elevacao (UAC), oculto; nunca pede nada na tela e nunca grava a credencial no log. Nao fala com a API.
#
# Reaproveita install-desktop.ps1 (que usa o da presenca) e nao traz codigo proprio: o servico roda o Python e o codigo que
# o UniOverDesktop ja tem em %ProgramFiles%\UniOver\desktop, onde so administradores gravam. Por isso ele vem antes.
#   - install: registra o servico e a regra do Firewall e termina sempre DESLIGADO. Sem -Handoff, a credencial guardada
#     fica (a API nao emite outra por cima dela); com -ExtraRanges, as faixas dela sao trocadas.
#   - enable: liga, com a credencial de -Handoff ou a guardada, e so com o unlock.json valido (a trava, ADR 0042).
#   - disable: desliga e guarda a credencial. uninstall: tira servico, regra, credencial, arquivos e o log deste script.
#   - restore: so para install-desktop.ps1, desfaz um disable que guardou o estado em -Previous.
# DESLIGADO: servico parado e desativado, regra desativada. LIGADO: servico automatico e no ar, regra ativada.
# O log deste script fica em %ProgramData%\UniOver\prelogon-install.log.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'enable', 'disable', 'restore', 'uninstall')][string]$Action,
    # O pipe com a credencial ja cifrada, como em install-presence.ps1. Os tres seguintes so valem com ele.
    [string]$Handoff = '',
    [string]$ApiUrl = '',
    [string]$AgentId = '',
    # Faixas de uma VPN roteada, separadas por virgula. Sem o parametro, as da credencial guardada ficam.
    [string]$ExtraRanges = '',
    # Onde disable guarda o estado de antes (Get-PrelogonState) e de onde restore o le. So no mesmo processo.
    [hashtable]$Previous,
    [int]$ServiceWaitSeconds = 30,
    # Quanto esperar por outra acao deste script que ja esteja rodando neste PC.
    [int]$LockWaitSeconds = 60
)

# Antes de qualquer comando: so as pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1).
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-ScriptsProtected([string]$Folder, [string[]]$Trusted) {
    # O mesmo que Test-OpenToOthers, sem usar nada dos vizinhos: eles so sao carregados depois disto. Passam a copia que o
    # pedido de elevacao faz (BOOTSTRAP em elevated_inputs.py) e a que a instalacao deixa em ...\app\tools.
    $names = @('install-prelogon.ps1', 'install-desktop.ps1', 'install-presence.ps1')
    foreach ($path in (@($Folder) + @($names | ForEach-Object { Join-Path $Folder $_ }))) {
        $item = Get-Item -LiteralPath $path -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "'$path' e um link" }
        $acl = $item.GetAccessControl('Access, Owner')
        $open = $Trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -ne 'Allow' -or ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
            # Os direitos de $WriteRights.
            if ($Trusted -notcontains $rule.IdentityReference.Value -and ([int]$rule.FileSystemRights -band 0x500D0056)) { $open = $true }
        }
        if ($open) { throw "'$path' pode ser alterada por outros usuarios deste PC" }
    }
}

# Administradores, SYSTEM e TrustedInstaller. Carregado com `.` (os testes), quem carrega ja escolheu a pasta.
if ($MyInvocation.InvocationName -ne '.') {
    Assert-ScriptsProtected $PSScriptRoot @('S-1-5-32-544', 'S-1-5-18', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
}

# Os scripts carregados tem parametros com estes nomes e os trocariam pelos padroes deles.
$PrelogonAction = $Action
$RangesGiven = $PSBoundParameters.ContainsKey('ExtraRanges')
$PrelogonGiven = @{ Handoff = $Handoff; ApiUrl = $ApiUrl; AgentId = $AgentId }
$LoadAs = if (@('install', 'enable', 'restore') -ccontains $Action) { 'install' } else { 'uninstall' }
. (Join-Path $PSScriptRoot 'install-desktop.ps1') -Action $LoadAs -ServiceWaitSeconds $ServiceWaitSeconds
foreach ($name in $PrelogonGiven.Keys) { Set-Variable -Name $name -Value $PrelogonGiven[$name] }

$DesktopService = $ServiceName
$DesktopData = $DataRoot
$ServiceName = 'UniOverPrelogon'
# A identidade que o Windows da ao servico (PRELOGON_SID em core/pc/prelogon.py): vale antes de ele ser registrado.
$ServiceSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-80-2321712546-4235926734-2961207155-2309161475-2539952207')
$DisplayName = 'uniover - tela de entrada'
$Description = 'Leva a tela de entrada do Windows ao celular que confirmou com a passkey, so enquanto ninguem entrou. Vem desligado.'
$ServiceAccount = 'NT AUTHORITY\LocalService'
$ServiceCommand = 'prelogon-service'
$ServicePrivileges = 'SeChangeNotifyPrivilege'
$ImportCheck = 'uniover_agent.composition.prelogon'
$InstallLogName = 'prelogon-install.log'
$PrelogonFolder = 'prelogon'
$DataRoot = Join-Path $DataParent $PrelogonFolder
$DataLogs = Join-Path $DataRoot 'logs'
$SettingsName = 'prelogon.json'
$SettingsNew = 'prelogon.json.new'
$SettingsAside = $SettingsName + $PreviousSuffix
# O *.previous que outra execucao deixou, enquanto esta nao termina.
$SettingsStale = 'prelogon.json.stale'
$KnownDataFiles = @(
    $SettingsName, $SettingsNew, $SettingsAside, $SettingsStale,
    'logs\prelogon.log', 'logs\prelogon.log.1', 'logs\prelogon.log.2', 'logs\prelogon.log.rotating'
)
# Aberto do comeco ao fim de cada acao (Enter-Setup).
$SetupLockName = 'prelogon-setup.lock'
# As permissoes que o Windows da a um servico novo: so administradores mudam a configuracao. A ultima regra tira do dono do
# servico o direito de trocar esta lista.
$ServiceAccess = 'D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)(A;;RC;;;OW)'
# $PrelogonRules e de install-desktop.ps1, que tambem confere as duas.
$RuleName = $PrelogonRules[0]
$RuleAside = $PrelogonRules[1]
# So o prelogon.json.new que esta execucao criou sai numa falha.
$SettingsCreated = $false
# O carregador da propria peca, com a conferencia de permissoes e o formato que ela exige; devolve as faixas que aceitou. Sem
# aspas duplas ($UnlockCheck).
$SettingsCheck = 'import sys; from pathlib import Path; from uniover_agent.adapters import prelogon_channel as c; ' +
    'c.SETTINGS_FILE = sys.argv[2]; print(*c.load_settings(Path(sys.argv[1])).extra_ranges)'

function Assert-PrelogonPaths {
    # O programa e o do UniOverDesktop; so os dados sao desta peca.
    if ($DataRoot -ne (Join-Path $DataParent $PrelogonFolder)) { throw "pasta de dados inesperada: '$DataRoot'" }
    $DataRoot = $DesktopData
    Assert-ProgramPaths
}

function Assert-TreeProtected([string]$Root) {
    # Tudo o que o Python pode carregar dali. Um descritor igual a outro ja conferido nao e conferido de novo.
    $seen = @{}
    $folders = New-Object System.Collections.Generic.Stack[System.IO.DirectoryInfo]
    $folders.Push($Root)
    while ($folders.Count) {
        foreach ($entry in $folders.Pop().EnumerateFileSystemInfos()) {
            $path = $entry.FullName
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "'$path' e um link" }
            if ($entry -is [System.IO.DirectoryInfo]) { $folders.Push($entry) }
            $descriptor = $entry.GetAccessControl('Access, Owner').GetSecurityDescriptorSddlForm('Access, Owner')
            if ($seen.ContainsKey($descriptor)) { continue }
            if (Test-OpenToOthers $path $WriteRights $TrustedOwners -Capabilities) { throw "'$path' pode ser alterada por outros usuarios deste PC" }
            $seen[$descriptor] = $true
        }
    }
}

function Get-SharedPython {
    # O Python do UniOverDesktop, so se nenhuma outra conta puder mudar o que o servico vai rodar.
    $ServiceName = $DesktopService
    $python = Get-ServicePython
    $folder = Split-Path -Parent $python
    if (Test-ReparsePoint $folder) {
        # O uv registra a versao curta, um link para a pasta da versao completa ao lado. O Firewall so reconhece o caminho final.
        $target = [string]@((Get-Item -LiteralPath $folder -Force).Target)[0]
        if ((Split-Path -Parent $target) -ne (Split-Path -Parent $folder)) { throw "'$folder' e um link" }
        $python = Join-Path $target (Split-Path -Leaf $python)
    }
    $app = Join-Path $ProgramRoot 'app'
    $folders = @(Get-InputAncestors $python | Where-Object { ($_ + '\').StartsWith($ProgramParent + '\', [StringComparison]::OrdinalIgnoreCase) })
    foreach ($path in (@($python, $app) + $folders)) {
        if (Test-ReparsePoint $path) { throw "'$path' e um link" }
        if (Test-OpenToOthers $path $WriteRights $TrustedOwners -Capabilities) { throw "'$path' pode ser alterada por outros usuarios deste PC" }
    }
    Assert-TreeProtected $app
    Assert-TreeProtected (Split-Path -Parent $python)
    return $python
}

function Assert-UnlockFile {
    # O carregador do ajudante: existe, no formato, e so administradores e SYSTEM podem muda-lo.
    $ServiceName = $DesktopService
    try { Invoke-ServicePython 'confere a trava' $UnlockCheck @($DesktopData, $UnlockName) } catch {
        throw 'a trava da tela de bloqueio nao esta ligada ou nao e confiavel; ligue-a antes'
    }
}

function Get-CheckedRanges([string]$Python, [string]$Name) {
    # As faixas do arquivo, como a propria peca as leu: sao elas que vao para o Firewall.
    try { $found = Invoke-Checked 'confere a credencial' $Python @('-I', '-c', $SettingsCheck, $DataRoot, $Name) } catch {
        throw 'falta uma credencial valida e protegida (veja prelogon-install.log)'
    }
    return @($found -split '\s+' | Where-Object { $_ })
}

function Initialize-DataFolders {
    $admins = New-Rule $AdminsSid 'FullControl'
    $system = New-Rule $SystemSid 'FullControl'
    $rules = @{
        $DataParent = @(Get-DataParentRules)
        $DataRoot = @($admins, $system, (New-Rule $ServiceSid 'ReadAndExecute'))
        $DataLogs = @($admins, $system, (New-Rule $ServiceSid 'Modify'))
    }
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) {
        Assert-TrustedFolder $folder
        if (-not (Test-Path -LiteralPath $folder)) { New-ProtectedFolder $folder $rules[$folder] }
        Set-ProtectedAcl $folder $rules[$folder]
    }
}

function Write-NewSettings([string]$Python) {
    # Ao lado do que vale, ja com a ACL final, e conferido pela propria peca antes de qualquer troca.
    $path = Join-Path $DataRoot $SettingsNew
    Remove-DataFile $path
    $ranges = @($ExtraRanges -split ',' | Where-Object { $_ })
    if ($Handoff) {
        $config = [ordered]@{ api_url = $ApiUrl; agent_id = $AgentId; credential = [Convert]::ToBase64String($HandoffBytes); extra_ranges = $ranges }
    } else {
        # So as faixas mudam. A guardada passa antes pela conferencia da peca: uma aberta a outros nao vira protegida.
        Get-CheckedRanges $Python $SettingsName | Out-Null
        $config = Get-Content -LiteralPath (Join-Path $DataRoot $SettingsName) -Raw -Encoding UTF8 | ConvertFrom-Json
        $config.extra_ranges = $ranges
    }
    $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes((ConvertTo-Json -InputObject $config -Compress))
    $security = New-UnlockSecurity
    $security.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($ServiceSid, 'Read', 'Allow')))
    $stream = New-Object System.IO.FileStream($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, $security)
    $script:SettingsCreated = $true
    try {
        try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
        return @(Get-CheckedRanges $Python $SettingsNew)
    } catch { Remove-DataFile $path; throw }
}

function Switch-Settings {
    # O arquivo que valia vira *.previous; o novo, se ha um, entra no lugar. $before e o de Invoke-PrelogonChange: so volta ou
    # sai o que esta execucao marcou nele. Sem um novo, o que vale fica onde esta.
    if (-not $SettingsCreated) { return }
    $path = Join-Path $DataRoot $SettingsName
    $aside = Join-Path $DataRoot $SettingsAside
    $stale = Join-Path $DataRoot $SettingsStale
    Remove-DataFile $stale
    if (Test-Path -LiteralPath $aside) { Move-Entry $aside $stale; $before.Stale = $true }
    if (Test-Path -LiteralPath $path) { Move-Entry $path $aside; $before.Moved = $true }
    if ($SettingsCreated) { Move-Entry (Join-Path $DataRoot $SettingsNew) $path; $before.Placed = $true }
}

function Restore-Files {
    $path = Join-Path $DataRoot $SettingsName
    $aside = Join-Path $DataRoot $SettingsAside
    if ($before.Placed) { Remove-DataFile $path }
    if ($before.Moved) { Move-Entry $aside $path }
    if ($before.Stale) { Move-Entry (Join-Path $DataRoot $SettingsStale) $aside }
    if ($SettingsCreated) { Remove-DataFile (Join-Path $DataRoot $SettingsNew) }
    if (-not $before.Data) { foreach ($folder in @($DataLogs, $DataRoot)) { Remove-EmptyFolder $folder } }
}

function Remove-PrelogonRule([string]$Name) {
    $rule = Get-PrelogonRule $Name
    if ($rule) { $rule | Remove-NetFirewallRule -ErrorAction Stop }
}

function Set-PrelogonRule([string]$Program, [string[]]$Ranges, [bool]$Enabled) {
    # A anterior muda de nome em vez de sair: se voltar, volta com tudo o que tinha.
    if (Get-PrelogonRule $RuleName) {
        Remove-PrelogonRule $RuleAside
        Disable-NetFirewallRule -Name $RuleName -ErrorAction Stop
        Rename-NetFirewallRule -Name $RuleName -NewName $RuleAside -ErrorAction Stop
        $before.RuleMoved = $true
    }
    New-NetFirewallRule -Name $RuleName -DisplayName 'uniover tela de entrada pelo celular' -Direction Inbound -Protocol UDP -Program $Program -Service $ServiceName -Action Allow -Profile Private -RemoteAddress (@('LocalSubnet') + $Ranges) -Enabled $(if ($Enabled) { 'True' } else { 'False' }) -ErrorAction Stop | Out-Null
}

function Get-ServiceLine([string]$Python) { return '"' + $Python + '" -I -m uniover_agent.main ' + $ServiceCommand }

function Get-PrelogonService { return Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'" }

function Reset-ServiceAccess {
    Invoke-Checked 'permissoes do servico' (Join-Path ([Environment]::SystemDirectory) 'sc.exe') @('sdset', $ServiceName, $ServiceAccess) | Out-Null
}

function Register-PrelogonService([string]$Python) {
    # Como Register-PresenceService, mas o servico ja nasce desativado: nem uma queda no meio o deixa ligado.
    $arguments = @{ DisplayName = $DisplayName; PathName = (Get-ServiceLine $Python); StartMode = 'Disabled'; StartName = $ServiceAccount; StartPassword = '' }
    $existing = Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'"
    if ($null -eq $existing) {
        $arguments += @{ Name = $ServiceName; ServiceType = [byte]16; ErrorControl = [byte]1; DesktopInteract = $false }
        $result = Invoke-CimMethod -ClassName Win32_Service -MethodName Create -Arguments $arguments
        $before.Created = $result.ReturnValue -eq 0
    } else {
        # Antes da configuracao: depois daqui so um administrador a muda.
        Reset-ServiceAccess
        $result = Invoke-CimMethod -InputObject $existing -MethodName Change -Arguments $arguments
    }
    if ($result.ReturnValue -ne 0) { throw "registro do servico falhou (codigo $($result.ReturnValue))" }
    if ($before.Created) { Reset-ServiceAccess }
    $sc = Join-Path ([Environment]::SystemDirectory) 'sc.exe'
    Invoke-Checked 'descricao' $sc @('description', $ServiceName, $Description) | Out-Null
    Invoke-Checked 'SID do servico' $sc @('sidtype', $ServiceName, 'unrestricted') | Out-Null
    Invoke-Checked 'reinicio depois de falha' $sc @('failure', $ServiceName, 'reset=', '86400', 'actions=', 'restart/60000/restart/60000/restart/300000') | Out-Null
    Invoke-Checked 'reinicio depois de erro' $sc @('failureflag', $ServiceName, '1') | Out-Null
    Invoke-Checked 'privilegios' $sc @('privs', $ServiceName, $ServicePrivileges) | Out-Null
}

function Get-PrelogonState {
    $service = Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'"
    $state = @{ Binary = $null; Start = ''; Running = $false; Created = $false; Rule = ''; RuleMoved = $false; Data = (Test-Path -LiteralPath $DataRoot); Placed = $false; Moved = $false; Stale = $false }
    if ($null -ne $service) {
        $state.Binary = [string]$service.PathName
        $state.Start = @{ Auto = 'auto'; Manual = 'demand'; Disabled = 'disabled' }[[string]$service.StartMode]
        $state.Running = $service.State -ne 'Stopped'
    }
    $rule = Get-PrelogonRule $RuleName
    if ($rule) { $state.Rule = [string]$rule.Enabled }
    return $state
}

function Restore-Prelogon($Before) {
    # Cada item volta ao que era, e a falha de um nao segura os outros. So com todos de volta o modo religa; senao fica
    # desligado. Devolve se tudo voltou.
    $failed = @()
    # Um servico desativado nao sobe: este volta a ficar desativado depois de subir.
    $disabledLater = $Before.Running -and $Before.Start -eq 'disabled'
    $steps = @(
        { Stop-PresenceService },
        { Restore-Files },
        {
            if ($Before.Created) { Remove-PresenceServiceEntry }
            elseif ($Before.Binary) { Set-ServiceBinary $Before.Binary }
        },
        {
            if ($Before.RuleMoved -or -not $Before.Rule) { Remove-PrelogonRule $RuleName }
            if ($Before.RuleMoved) { Rename-NetFirewallRule -Name $RuleAside -NewName $RuleName -ErrorAction Stop }
        },
        {
            if ($failed) { return }
            if ($Before.Binary) { Set-ServiceStart $(if ($disabledLater) { 'demand' } else { $Before.Start }) }
            if ($Before.Running) { Start-PresenceService }
            if ($disabledLater) { Set-ServiceStart 'disabled' }
            if ($Before.Rule -eq 'True') { Enable-NetFirewallRule -Name $RuleName -ErrorAction Stop }
        })
    foreach ($step in $steps) { try { & $step | Out-Null } catch { $failed += $_.Exception.Message } }
    if (-not $failed) { Write-Log 'estado anterior de volta'; return $true }
    Write-Log ('o estado anterior nao voltou por inteiro: ' + ($failed -join '; '))
    try { Disable-Prelogon } catch { Write-Log 'o modo pode ter ficado ligado; rode disable de novo' }
    return $false
}

function Invoke-PrelogonChange([scriptblock]$Change) {
    $before = Get-PrelogonState
    try { & $Change | Out-Null } catch {
        $failure = $_
        Write-Log ('falhou, voltando ao anterior: ' + $failure.Exception.Message)
        Restore-Prelogon $before | Out-Null
        throw $failure
    }
    $left = @()
    foreach ($old in @($SettingsAside, $SettingsStale | ForEach-Object { Join-Path $DataRoot $_ })) {
        try { Invoke-FileStep $old { Remove-DataFile $old } } catch { $left += "$old ($($_.Exception.Message))" }
    }
    try { Remove-PrelogonRule $RuleAside } catch { $left += "$RuleAside ($($_.Exception.Message))" }
    if (-not $left) { return }
    $said = 'a copia anterior nao saiu: ' + ($left -join '; ')
    # Quem estava desligado volta a ficar desligado. O que sobrou da copia fica para a proxima execucao.
    if ($before.Rule -ne 'True' -or -not ($before.Running -or @('auto', 'demand') -contains $before.Start)) {
        try { Disable-Prelogon; $said += '; o modo ficou desligado' } catch { $said += '; ' + $_.Exception.Message }
    }
    throw $said
}

function Install-Prelogon {
    $python = Get-SharedPython
    Invoke-PrelogonChange {
        # Fechado antes de o codigo rodar e de esperar pela credencial.
        Disable-Prelogon
        Invoke-Checked 'importa o servico' $python @('-I', '-c', ('import ' + $ImportCheck)) | Out-Null
        if ($Handoff) { Read-Handoff }
        Initialize-DataFolders
        Remove-DataFile (Join-Path $DataRoot $SettingsNew)
        $rewrite = $Handoff -or ($RangesGiven -and (Test-Path -LiteralPath (Join-Path $DataRoot $SettingsName)))
        $ranges = @(if ($rewrite) { Write-NewSettings $python })
        Switch-Settings
        Register-PrelogonService $python
        Set-PrelogonRule $python $ranges $false
    }
}

function Enable-Prelogon {
    # Tudo o que da para recusar e recusado antes de mexer no servico, na regra ou no arquivo que vale.
    if ($null -eq (Get-ServiceBinary)) { throw 'o servico da tela de entrada nao esta instalado' }
    $python = Get-SharedPython
    Assert-UnlockFile
    try {
        if ($Handoff) {
            Read-Handoff
            Initialize-DataFolders
            $ranges = @(Write-NewSettings $python)
        } else { $ranges = @(Get-CheckedRanges $python $SettingsName) }
        Invoke-PrelogonChange {
            Reset-ServiceAccess
            Stop-PresenceService
            if ($Handoff) { Switch-Settings }
            Set-ServiceBinary (Get-ServiceLine $python)
            Set-PrelogonRule $python $ranges $true
            Set-ServiceStart 'auto'
            Start-PresenceService
        }
    } finally { if ($SettingsCreated) { Remove-DataFile (Join-Path $DataRoot $SettingsNew) } }
}

function Get-OpenParts {
    # O que ainda esta ligado, ou que nao deu para conferir.
    foreach ($name in $PrelogonRules) {
        try {
            $rule = Get-PrelogonRule $name
            if ($rule -and [string]$rule.Enabled -ne 'False') { "a regra do Firewall continua ativada ($name)" }
        } catch { "nao deu para conferir a regra do Firewall ($name)" }
    }
    try {
        $service = Get-PrelogonService
        if ($service -and $service.State -ne 'Stopped') { 'o servico continua no ar' }
        if ($service -and $service.StartMode -ne 'Disabled') { 'o servico continua com a partida ligada' }
    } catch { 'nao deu para conferir o servico' }
}

function Close-PrelogonRule([string]$Name) {
    try { Disable-NetFirewallRule -Name $Name -ErrorAction Stop } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
    }
}

function Disable-Prelogon {
    # Uma falha nao segura os outros passos, e nada e desfeito: fechar em parte e melhor do que reabrir. Cada passo tem uma
    # segunda chance, e quem decide e o estado no fim. As regras vao pelo nome: nao depende de conseguir le-las.
    $failed = @()
    foreach ($step in @(
            { Close-PrelogonRule $RuleName },
            { Close-PrelogonRule $RuleAside },
            { if ($null -ne (Get-PrelogonService)) { Set-ServiceStart 'disabled' } },
            { Stop-PresenceService })) {
        try { & $step | Out-Null } catch {
            Write-Log ('desligar, de novo: ' + $_.Exception.Message)
            Start-Sleep -Milliseconds $UnlockRetryMilliseconds
            try { & $step | Out-Null } catch { $failed += $_.Exception.Message }
        }
    }
    $open = @(Get-OpenParts)
    if ($open) { throw (($open + $failed) -join '; ') }
}

function Save-PrelogonState {
    # Antes de mudar qualquer coisa: se nao der para ler o estado, nada muda.
    $state = Get-PrelogonState
    foreach ($name in $state.Keys) { $Previous[$name] = $state[$name] }
}

function Undo-Disable {
    # O que abre a rede, agora ou no proximo inicio do PC, passa antes pelas conferencias de Enable-Prelogon.
    if ($null -eq $Previous -or -not $Previous.Count) { throw 'restore so desfaz um disable que guardou o estado' }
    if ($Previous.Running -or $Previous.Start -eq 'auto' -or $Previous.Rule -eq 'True') {
        Get-SharedPython | Out-Null
        Assert-UnlockFile
    }
    if (-not (Restore-Prelogon $Previous)) { throw 'o estado anterior nao voltou por inteiro' }
}

function Test-DesktopService {
    # So "nao existe" vale como ausente; uma consulta que falhou e erro.
    try { return $null -ne (Get-Service -Name $DesktopService -ErrorAction Stop) } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
        return $false
    }
}

function Get-Leftovers([bool]$Shared) {
    # O Windows pode levar um instante para tirar da lista um servico apagado.
    for ($try = 1; $try -lt 5 -and (Get-PrelogonService); $try++) { Start-Sleep -Milliseconds 200 }
    if (Get-PrelogonService) { "o servico $ServiceName" }
    foreach ($name in @($RuleName, $RuleAside)) { if (Get-PrelogonRule $name) { "a regra $name" } }
    if (-not $Shared -and (Test-Path -LiteralPath $ProgramRoot)) { $ProgramRoot }
    if (Test-Path -LiteralPath $DataRoot) {
        $DataRoot
        if (Test-TrustedFolder $DataRoot) { Get-ChildItem -LiteralPath $DataRoot, $DataLogs -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } }
    }
}

function Uninstall-Prelogon {
    # Primeiro desliga: se algo daqui para baixo falhar, nem um reinicio do PC traz o acesso de volta. Depois, a falha de um
    # passo nao segura os outros, e quem decide se deu certo e a conferencia do fim.
    $problems = @()
    try { Disable-Prelogon } catch { Write-Log ('desligar antes de remover: ' + $_.Exception.Message) }
    foreach ($name in @($RuleName, $RuleAside)) { try { Remove-PrelogonRule $name } catch { $problems += $_.Exception.Message } }
    # A pasta do programa e do UniOverDesktop: so sai daqui se ele comprovadamente ja nao existe.
    $shared = $true
    try { $shared = Test-DesktopService } catch { $problems += "nao deu para consultar $DesktopService, e a pasta do programa ficou: " + $_.Exception.Message }
    # A ordem de Uninstall-Presence.
    $held = @()
    foreach ($step in @({ Stop-PresenceService }, { Remove-PresenceServiceEntry }, { Stop-PresenceService })) {
        try { & $step | Out-Null } catch { $held += $_.Exception.Message }
    }
    $problems += @($held | Select-Object -Unique)
    try {
        & {
            # Um servico que nao saiu fica com o programa dele, para a remocao poder ser repetida.
            if ($shared -or $held) { $ProgramRoot = Join-Path $ProgramParent $PrelogonFolder }
            Remove-PresenceFiles
        }
    } catch { $problems += $_.Exception.Message }
    $problems += @(Get-OpenParts)
    try { $left = @(Get-Leftovers $shared) } catch { $left = @('nao deu para conferir tudo: ' + $_.Exception.Message) }
    if ($left) { $problems += 'ainda neste PC: ' + ($left -join ', ') }
    if ($problems) { throw ($problems -join '; ') }
}

function Remove-InstallLog {
    # So depois de uma remocao que deu certo: numa falha, o log e o que resta para entender.
    # Vale tambem para um log que esta execucao nao conseguiu abrir.
    $path = Join-Path $DataParent $InstallLogName
    $trusted = Test-TrustedFolder $DataParent
    if ($trusted) { try { Invoke-FileStep $path { Remove-DataFile $path } } catch { Write-Log $_.Exception.Message } }
    if (Test-Path -LiteralPath $path) { throw "ainda neste PC: $path" }
    $script:LogFile = ''
    if ($trusted) { Remove-EmptyFolder $DataParent }
}

function Enter-Setup {
    # Uma acao por vez neste PC. O arquivo fica numa pasta em que so administradores criam, so eles e o SYSTEM o abrem, e o
    # Windows o apaga quando o processo termina, mesmo derrubado. Um que sobrou de uma queda de energia nao tem quem o segure.
    $path = Join-Path $ProgramParent $SetupLockName
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        try {
            [IO.Directory]::CreateDirectory($ProgramParent) | Out-Null
            return New-Object System.IO.FileStream($path, [IO.FileMode]::OpenOrCreate, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose, (New-UnlockSecurity))
        } catch {
            # Presa por outra acao, ou no instante em que ela sai.
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [IO.IOException] -and $cause -isnot [UnauthorizedAccessException]) { throw }
            if ($clock.Elapsed.TotalSeconds -ge $LockWaitSeconds) {
                throw "outra instalacao, mudanca ou remocao da tela de entrada esta em andamento neste PC; tente de novo quando ela terminar ($($cause.Message))"
            }
        }
        Start-Sleep -Milliseconds $UnlockRetryMilliseconds
    }
}

function Invoke-PrelogonAction {
    if (-not (Test-Elevated)) { throw 'este passo so roda com elevacao' }
    # Antes ate do log, que e da acao em andamento.
    $setup = Enter-Setup
    try {
        Initialize-InstallLog
        Write-Log "inicio: $PrelogonAction (tela de entrada)"
        switch ($PrelogonAction) {
            'install' { Install-Prelogon }
            'enable' { Enable-Prelogon }
            'disable' {
                if ($null -ne $Previous) { Save-PrelogonState }
                Disable-Prelogon
            }
            'restore' { Undo-Disable }
            'uninstall' { Uninstall-Prelogon; Remove-InstallLog }
        }
        Write-Log "fim: $PrelogonAction (tela de entrada)"
    } catch {
        Write-Log ('falhou: ' + $_.Exception.Message)
        throw
    } finally {
        $setup.Dispose()
        try { Remove-EmptyFolder $ProgramParent } catch { Write-Log ('pasta vazia que ficou: ' + $_.Exception.Message) }
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }

try {
    Assert-PrelogonPaths
    Invoke-PrelogonAction
    exit 0
} catch {
    # O log ja tem a falha, menos a de quem nao chegou a abri-lo.
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
