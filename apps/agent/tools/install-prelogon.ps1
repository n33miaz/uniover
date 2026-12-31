# Instala, liga, desliga ou remove a peca de rede do acesso antes do logon (servico UniOverPrelogon, ADR 0046). Roda com
# elevacao (UAC), oculto; nunca pede nada na tela e nunca grava a credencial no log. Nao fala com a API.
#
# Reaproveita install-desktop.ps1 (que usa o da presenca) e nao traz codigo proprio: o servico roda o Python e o codigo que
# o UniOverDesktop ja tem em %ProgramFiles%\UniOver\desktop, onde so administradores gravam. Por isso ele vem antes.
#   - install: registra o servico e a regra do Firewall e termina sempre DESLIGADO. Sem -Handoff, nenhum prelogon.json fica.
#   - enable: liga, com a credencial de -Handoff ou a guardada, e so com o unlock.json valido (a trava, ADR 0042).
#   - disable: desliga e guarda a credencial. uninstall: tira servico, regra, credencial, arquivos e o log deste script.
# DESLIGADO: servico parado e desativado, regra desativada. LIGADO: servico automatico e no ar, regra ativada.
# O log deste script fica em %ProgramData%\UniOver\prelogon-install.log.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'enable', 'disable', 'uninstall')][string]$Action,
    # O pipe com a credencial ja cifrada, como em install-presence.ps1. Os tres seguintes so valem com ele.
    [string]$Handoff = '',
    [string]$ApiUrl = '',
    [string]$AgentId = '',
    # Faixas de uma VPN roteada, separadas por virgula.
    [string]$ExtraRanges = '',
    [int]$ServiceWaitSeconds = 30
)

# Antes de qualquer comando: so as pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1).
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Os scripts carregados tem parametros com estes nomes e os trocariam pelos padroes deles.
$PrelogonAction = $Action
$PrelogonGiven = @{ Handoff = $Handoff; ApiUrl = $ApiUrl; AgentId = $AgentId }
$LoadAs = if (@('install', 'enable') -ccontains $Action) { 'install' } else { 'uninstall' }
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
    'logs\prelogon.log', 'logs\prelogon.log.1', 'logs\prelogon.log.2'
)
$RuleName = 'UniOver-Prelogon-UDP-In'
# A regra anterior, desativada e inteira, ate a troca terminar.
$RuleAside = $RuleName + $PreviousSuffix
# So o prelogon.json.new que esta execucao criou sai numa falha.
$SettingsCreated = $false
# O carregador da propria peca, com a conferencia de permissoes e o formato que ela exige. Sem aspas duplas ($UnlockCheck).
$SettingsCheck = 'import sys; from pathlib import Path; from uniover_agent.adapters import prelogon_channel as c; ' +
    'c.SETTINGS_FILE = sys.argv[2]; c.load_settings(Path(sys.argv[1]))'

function Assert-PrelogonPaths {
    # O programa e o do UniOverDesktop; so os dados sao desta peca.
    if ($DataRoot -ne (Join-Path $DataParent $PrelogonFolder)) { throw "pasta de dados inesperada: '$DataRoot'" }
    $DataRoot = $DesktopData
    Assert-ProgramPaths
}

function Get-SharedPython {
    # O Python do UniOverDesktop, so se nenhuma outra conta puder mudar o que o servico vai rodar.
    $ServiceName = $DesktopService
    $python = Get-ServicePython
    $folders = @(Get-InputAncestors $python | Where-Object { ($_ + '\').StartsWith($ProgramParent + '\', [StringComparison]::OrdinalIgnoreCase) })
    foreach ($path in (@($python, (Join-Path $ProgramRoot 'app')) + $folders)) {
        if (Test-ReparsePoint $path) { throw "'$path' e um link" }
        if (Test-OpenToOthers $path $WriteRights $TrustedOwners -Capabilities) { throw "'$path' pode ser alterada por outros usuarios deste PC" }
    }
    return $python
}

function Assert-UnlockFile {
    # O carregador do ajudante: existe, no formato, e so administradores e SYSTEM podem muda-lo.
    $ServiceName = $DesktopService
    try { Invoke-ServicePython 'confere a trava' $UnlockCheck @($DesktopData, $UnlockName) } catch {
        throw 'a trava da tela de bloqueio nao esta ligada ou nao e confiavel; ligue-a antes'
    }
}

function Assert-Settings([string]$Python, [string]$Name) {
    try { Invoke-Checked 'confere a credencial' $Python @('-I', '-c', $SettingsCheck, $DataRoot, $Name) | Out-Null } catch {
        throw 'falta uma credencial valida e protegida (veja prelogon-install.log)'
    }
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
    $config = [ordered]@{ api_url = $ApiUrl; agent_id = $AgentId; credential = [Convert]::ToBase64String($HandoffBytes); extra_ranges = $ranges }
    $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes((ConvertTo-Json -InputObject $config -Compress))
    $security = New-UnlockSecurity
    $security.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($ServiceSid, 'Read', 'Allow')))
    $stream = New-Object System.IO.FileStream($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, $security)
    $script:SettingsCreated = $true
    try {
        try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
        Assert-Settings $Python $SettingsNew
    } catch { Remove-DataFile $path; throw }
}

function Switch-Settings {
    # O arquivo que valia vira *.previous; o novo, se ha um, entra no lugar. $before e o de Invoke-PrelogonChange: so volta ou
    # sai o que esta execucao marcou nele.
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

function Get-PrelogonRule([string]$Name) {
    # So "nao existe" vale como sem regra: uma falha ao ler o Firewall nunca passa por desligado.
    try { return Get-NetFirewallRule -Name $Name -ErrorAction Stop } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
    }
}

function Remove-PrelogonRule([string]$Name) {
    $rule = Get-PrelogonRule $Name
    if ($rule) { $rule | Remove-NetFirewallRule -ErrorAction Stop }
}

function Set-PrelogonRule([string]$Program, [string[]]$Addresses, [bool]$Enabled) {
    # A anterior muda de nome em vez de sair: se voltar, volta com tudo o que tinha.
    if (Get-PrelogonRule $RuleName) {
        Remove-PrelogonRule $RuleAside
        Disable-NetFirewallRule -Name $RuleName -ErrorAction Stop
        Rename-NetFirewallRule -Name $RuleName -NewName $RuleAside -ErrorAction Stop
        $before.RuleMoved = $true
    }
    New-NetFirewallRule -Name $RuleName -DisplayName 'uniover tela de entrada pelo celular' -Direction Inbound -Protocol UDP -Program $Program -Service $ServiceName -Action Allow -Profile Private -RemoteAddress $Addresses -Enabled $(if ($Enabled) { 'True' } else { 'False' }) -ErrorAction Stop | Out-Null
}

function Get-RuleAddresses {
    # A rede local e as faixas do arquivo que vale, ja conferido.
    $path = Join-Path $DataRoot $SettingsName
    if (-not (Test-Path -LiteralPath $path)) { return 'LocalSubnet' }
    return @('LocalSubnet') + @(([IO.File]::ReadAllText($path) | ConvertFrom-Json) | Select-Object -ExpandProperty extra_ranges -ErrorAction SilentlyContinue)
}

function Get-ServiceLine([string]$Python) { return '"' + $Python + '" -I -m uniover_agent.main ' + $ServiceCommand }

function Register-PrelogonService([string]$Python) {
    # Como Register-PresenceService, mas o servico ja nasce desativado: nem uma queda no meio o deixa ligado.
    $arguments = @{ DisplayName = $DisplayName; PathName = (Get-ServiceLine $Python); StartMode = 'Disabled'; StartName = $ServiceAccount; StartPassword = '' }
    $existing = Get-CimInstance -ClassName Win32_Service -Filter "Name='$ServiceName'"
    if ($null -eq $existing) {
        $arguments += @{ Name = $ServiceName; ServiceType = [byte]16; ErrorControl = [byte]1; DesktopInteract = $false }
        $result = Invoke-CimMethod -ClassName Win32_Service -MethodName Create -Arguments $arguments
        $before.Created = $result.ReturnValue -eq 0
    } else {
        $result = Invoke-CimMethod -InputObject $existing -MethodName Change -Arguments $arguments
    }
    if ($result.ReturnValue -ne 0) { throw "registro do servico falhou (codigo $($result.ReturnValue))" }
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
    # desligado.
    $failed = @()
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
            if ($Before.Binary) { Set-ServiceStart $Before.Start }
            if ($Before.Running) { Start-PresenceService }
            if ($Before.Rule -eq 'True') { Enable-NetFirewallRule -Name $RuleName -ErrorAction Stop }
        })
    foreach ($step in $steps) { try { & $step | Out-Null } catch { $failed += $_.Exception.Message } }
    if (-not $failed) { Write-Log 'estado anterior de volta'; return }
    Write-Log ('o estado anterior nao voltou por inteiro: ' + ($failed -join '; '))
    try { Disable-Prelogon } catch { Write-Log 'o modo pode ter ficado ligado; rode disable de novo' }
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
    if ($left) { throw ('a acao terminou, mas a copia anterior nao saiu: ' + ($left -join '; ')) }
}

function Install-Prelogon {
    $python = Get-SharedPython
    Invoke-Checked 'importa o servico' $python @('-I', '-c', ('import ' + $ImportCheck)) | Out-Null
    if ($Handoff) { Read-Handoff }
    Invoke-PrelogonChange {
        Disable-Prelogon
        Initialize-DataFolders
        Remove-DataFile (Join-Path $DataRoot $SettingsNew)
        if ($Handoff) { Write-NewSettings $python }
        Switch-Settings
        Register-PrelogonService $python
        Set-PrelogonRule $python (Get-RuleAddresses) $false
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
            Write-NewSettings $python
        } else { Assert-Settings $python $SettingsName }
        Invoke-PrelogonChange {
            Stop-PresenceService
            if ($Handoff) { Switch-Settings }
            Set-ServiceBinary (Get-ServiceLine $python)
            Set-PrelogonRule $python (Get-RuleAddresses) $true
            Set-ServiceStart 'auto'
            Start-PresenceService
        }
    } finally { if ($SettingsCreated) { Remove-DataFile (Join-Path $DataRoot $SettingsNew) } }
}

function Disable-Prelogon {
    # Uma falha nao segura os outros passos, e nada e desfeito: fechar em parte e melhor do que reabrir.
    $failed = @()
    foreach ($step in @(
            { if (Get-PrelogonRule $RuleName) { Disable-NetFirewallRule -Name $RuleName -ErrorAction Stop } },
            { if ($null -ne (Get-PresenceService)) { Set-ServiceStart 'disabled' } },
            { Stop-PresenceService })) {
        try { & $step | Out-Null } catch { $failed += $_.Exception.Message }
    }
    if ($failed) { throw ($failed -join '; ') }
}

function Test-DesktopService {
    # So "nao existe" vale como ausente; uma consulta que falhou e erro.
    try { return $null -ne (Get-Service -Name $DesktopService -ErrorAction Stop) } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
        return $false
    }
}

function Uninstall-Prelogon {
    $problem = $null
    foreach ($name in @($RuleName, $RuleAside)) { try { Remove-PrelogonRule $name } catch { $problem = $_ } }
    # A pasta do programa e do UniOverDesktop: so sai daqui se ele comprovadamente ja nao existe.
    $shared = $true
    try { $shared = Test-DesktopService } catch { $problem = "nao deu para consultar $DesktopService, e a pasta do programa ficou: " + $_.Exception.Message }
    if ($shared) { $ProgramRoot = Join-Path $ProgramParent $PrelogonFolder }
    Uninstall-Presence
    if ($problem) { throw $problem }
}

function Remove-InstallLog {
    # So depois de uma remocao que deu certo: numa falha, o log e o que resta para entender.
    if (-not $LogFile) { return }
    Remove-DataFile $LogFile
    $script:LogFile = ''
    Remove-EmptyFolder $DataParent
}

function Invoke-PrelogonAction {
    if (-not (Test-Elevated)) { throw 'este passo so roda com elevacao' }
    Initialize-InstallLog
    Write-Log "inicio: $PrelogonAction (tela de entrada)"
    switch ($PrelogonAction) {
        'install' { Install-Prelogon }
        'enable' { Enable-Prelogon }
        'disable' { Disable-Prelogon }
        'uninstall' { Uninstall-Prelogon; Remove-InstallLog }
    }
    Write-Log "fim: $PrelogonAction (tela de entrada)"
}

if ($MyInvocation.InvocationName -eq '.') { return }

try {
    Assert-PrelogonPaths
    Invoke-PrelogonAction
    exit 0
} catch {
    Write-Log ('falhou: ' + $_.Exception.Message)
    exit 1
}
