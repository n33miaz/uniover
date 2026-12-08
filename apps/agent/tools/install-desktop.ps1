# Instala ou remove o servico do desktop seguro do UniOver (UniOverDesktop, ADR 0033). Roda com elevacao (UAC), oculto,
# chamado por `uniover-agent secure-desktop install|uninstall`; nunca pede nada na tela.
#
# Reaproveita install-presence.ps1 (mesmas conferencias de origem, Python proprio em %ProgramFiles%, ACLs protegidas,
# volta ao anterior se algo falhar) e troca so o que e deste servico:
#   - %ProgramFiles%\UniOver\desktop\{app,python}: o codigo e o Python que o servico roda (administradores e SYSTEM);
#   - servico UniOverDesktop: LocalSystem (so ele entra na sessao do console e no desktop seguro), inicio automatico,
#     reinicio depois de falha, token restrito aos privilegios de lancar o ajudante na sessao do console;
#   - %ProgramData%\UniOver\desktop: administradores e SYSTEM; usuarios so atravessam a pasta (o segredo de cada sessao
#     tem ACL propria: SYSTEM e o usuario daquela sessao). Logs de auditoria em ...\desktop\logs.
#   Nada aqui e segredo nem vem da API: nao ha passagem de token.
# Remover: para e apaga o servico, os logs e segredos conhecidos e a pasta do programa (sem seguir links).
# O log deste script fica em %ProgramData%\UniOver\desktop-install.log.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action,
    [string]$Source = '',
    [string]$Uv = '',
    [string]$RequesterSid = '',
    [string]$PythonVersion = '3.14',
    [int]$ServiceWaitSeconds = 30
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'install-presence.ps1') -Action $Action -Source $Source -Uv $Uv -PythonVersion $PythonVersion -ServiceWaitSeconds $ServiceWaitSeconds

$ServiceName = 'UniOverDesktop'
$DisplayName = 'UniOver - tela de bloqueio'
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

function Get-SessionKeyNames([string]$Folder) {
    # Um segredo por sessao do Windows, e o numero da sessao nao tem teto: vale o que esta na pasta.
    @(Get-ChildItem -LiteralPath $Folder -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^session-\d+\.key$' } | ForEach-Object { $_.Name })
}

$KnownDataFiles = @(
    'logs\desktop.log', 'logs\desktop.log.1', 'logs\desktop.log.2',
    'logs\desktop-helper.log', 'logs\desktop-helper.log.1', 'logs\desktop-helper.log.2'
) + @(Get-SessionKeyNames $DataRoot)

function Assert-InstallArguments {
    if ($RequesterSid -notmatch '^S-1-5-21(-\d+){4}$') { throw 'RequesterSid fora do formato' }
    foreach ($file in @('pyproject.toml', 'uv.lock', 'src\uniover_agent\main.py', 'src\uniover_agent\composition\secure_desktop.py')) {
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
}

if ($MyInvocation.InvocationName -eq '.') { return }

try {
    Assert-ProgramPaths
    Initialize-InstallLog
    Write-Log "inicio: $Action (desktop seguro)"
    if ($Action -eq 'install') { Install-Presence } else { Uninstall-Presence }
    Write-Log "fim: $Action (desktop seguro)"
    exit 0
} catch {
    Write-Log ("falhou: " + $_.Exception.Message)
    exit 1
}
