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
#     de maquina pelo processo do usuario; este script so copia o blob).
# Remover: para e apaga o servico, os arquivos conhecidos dos dados e a pasta do programa (sem seguir links).
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action,
    [string]$Source = '',
    [string]$Handoff = '',
    [string]$ApiUrl = '',
    [string]$AgentId = '',
    [string]$Uv = '',
    [string]$LogFile = '',
    [string]$PythonVersion = '3.14',
    [int]$ServiceWaitSeconds = 30,
    [switch]$AllowInsecure
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ServiceName = 'UniOverPresence'
$DisplayName = 'UniOver - presenca do PC'
$Description = 'Informa ao UniOver que este PC esta ligado e se ha sessao aberta, mesmo antes do logon. Nao recebe comandos.'
$ServiceAccount = 'NT AUTHORITY\LocalService'
$MaxTokenBytes = 4096
$AdminsSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
$SystemSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
$TrustedInstaller = 'NT SERVICE\TrustedInstaller'

$ProgramFilesRoot = [Environment]::GetFolderPath('ProgramFiles')
$ProgramDataRoot = [Environment]::GetFolderPath('CommonApplicationData')
$ProgramParent = Join-Path $ProgramFilesRoot 'UniOver'
$ProgramRoot = Join-Path $ProgramParent 'presence'
$DataParent = Join-Path $ProgramDataRoot 'UniOver'
$DataRoot = Join-Path $DataParent 'presence'
$DataLogs = Join-Path $DataRoot 'logs'
$KnownDataFiles = @('presence.json', 'token.bin', 'logs\presence.log', 'logs\presence.log.1', 'logs\presence.log.2')

function Write-Log([string]$Message) {
    if (-not $LogFile) { return }
    try {
        $folder = Split-Path -Parent $LogFile
        if ($folder -and -not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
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
    if (-not $ProgramRoot.EndsWith('\UniOver\presence')) { throw "pasta do programa inesperada: '$ProgramRoot'" }
    if (-not $DataRoot.EndsWith('\UniOver\presence')) { throw "pasta de dados inesperada: '$DataRoot'" }
}

function Test-ReparsePoint([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Assert-TrustedFolder([string]$Path) {
    # Pasta que ja existia: precisa ser pasta de verdade (nao link) e ter dono administrador, SYSTEM ou TrustedInstaller.
    # Em %ProgramData% qualquer usuario cria pastas; uma criada antes por outra conta nao e reaproveitada.
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (Test-ReparsePoint $Path) { throw "'$Path' e um link; remova-o antes de instalar" }
    $owner = (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier])
    $trusted = @($AdminsSid.Value, $SystemSid.Value)
    $installer = (New-Object System.Security.Principal.NTAccount($TrustedInstaller)).Translate([System.Security.Principal.SecurityIdentifier]).Value
    if (($trusted + $installer) -notcontains $owner.Value) { throw "'$Path' foi criada por outra conta; remova-a antes de instalar" }
}

function New-Rule($Identity, [string]$Rights) {
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $propagation = [System.Security.AccessControl.PropagationFlags]::None
    return New-Object System.Security.AccessControl.FileSystemAccessRule($Identity, $Rights, $inherit, $propagation, 'Allow')
}

function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetOwner($AdminsSid)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $Rules) { $acl.AddAccessRule($rule) }
    Set-Acl -LiteralPath $Path -AclObject $acl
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
    $allowed = @($ProgramRoot, (Join-Path $ProgramRoot 'app'), (Join-Path $ProgramRoot 'python'))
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

function Stop-PresenceService {
    $service = Get-PresenceService
    if ($null -eq $service) { return }
    if ($service.Status -ne 'Stopped') {
        Write-Log 'parando o servico'
        Stop-Service -Name $ServiceName -Force
        $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds($ServiceWaitSeconds))
    }
}

function Assert-InstallArguments {
    if ($AgentId -notmatch '^[a-z0-9][a-z0-9-]{0,63}$') { throw 'AgentId fora do formato' }
    $uri = $null
    if (-not [Uri]::TryCreate($ApiUrl, [UriKind]::Absolute, [ref]$uri)) { throw 'ApiUrl invalido' }
    $schemes = @('https')
    if ($AllowInsecure) { $schemes += 'http' }
    if ($schemes -notcontains $uri.Scheme -or -not $uri.Host) { throw 'ApiUrl precisa ser https' }
    foreach ($file in @('pyproject.toml', 'uv.lock', 'src\uniover_agent\main.py')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Source $file))) { throw "codigo do agente incompleto: falta $file" }
    }
    if (-not (Test-Path -LiteralPath $Uv)) { throw 'uv nao encontrado' }
    $blob = Get-Item -LiteralPath $Handoff
    if ($blob.Length -le 0 -or $blob.Length -gt $MaxTokenBytes) { throw 'arquivo de passagem fora do tamanho esperado' }
}

function Install-Runtime {
    # Codigo e Python ficam em %ProgramFiles%: o servico nunca roda nada de uma pasta que o usuario possa alterar.
    if (-not (Test-Path -LiteralPath $ProgramRoot)) { New-Item -ItemType Directory -Path $ProgramRoot -Force | Out-Null }
    if (Test-ReparsePoint $ProgramRoot) { throw "'$ProgramRoot' e um link" }
    $app = Join-Path $ProgramRoot 'app'
    $python = Join-Path $ProgramRoot 'python'
    Remove-ProgramFolder $app
    New-Item -ItemType Directory -Path $app -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $Source 'src\uniover_agent') -Destination $app -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $Source 'pyproject.toml') -Destination $app -Force
    Copy-Item -LiteralPath (Join-Path $Source 'uv.lock') -Destination $app -Force

    $env:UV_PYTHON_INSTALL_DIR = $python
    $env:UV_NO_CACHE = '1'
    $env:UV_LINK_MODE = 'copy'
    Push-Location -LiteralPath $ProgramRoot
    try {
        Invoke-Checked 'uv python install' $Uv @('python', 'install', $PythonVersion, '--no-bin', '--no-registry', '--no-config') | Out-Null
        $found = (Invoke-Checked 'uv python find' $Uv @('python', 'find', '--managed-python', '--no-project', '--no-config', $PythonVersion)).Trim()
        $py = [IO.Path]::GetFullPath($found)
        if (-not $py.StartsWith($python + '\') -or -not (Test-Path -LiteralPath $py)) { throw "Python fora da pasta do servico: '$py'" }
        $requirements = Join-Path $ProgramRoot 'requirements.txt'
        Invoke-Checked 'uv export' $Uv @('export', '--project', $app, '--frozen', '--no-dev', '--no-emit-project', '--no-header', '--no-config', '--format', 'requirements-txt', '--output-file', $requirements) | Out-Null
        # A lista exportada ja e completa e fixa (o uv.lock deixa o `av` de fora); `--no-deps` impede resolver de novo.
        Invoke-Checked 'uv pip install' $Uv @('pip', 'install', '--python', $py, '--system', '--break-system-packages', '--require-hashes', '--only-binary', ':all:', '--no-deps', '--no-config', '-r', $requirements) | Out-Null
    } finally {
        Pop-Location
    }
    $purelib = (Invoke-Checked 'site-packages' $py @('-I', '-c', "import sysconfig; print(sysconfig.get_paths()['purelib'])")).Trim()
    [IO.File]::WriteAllText((Join-Path $purelib 'uniover-presence.pth'), $app + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    Invoke-Checked 'compileall' $py @('-I', '-m', 'compileall', '-q', $app) | Out-Null
    Invoke-Checked 'importa o servico' $py @('-I', '-c', 'import uniover_agent.composition.presence') | Out-Null
    return $py
}

function Register-PresenceService([string]$Python) {
    $binary = '"' + $Python + '" -I -m uniover_agent.main presence-service'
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
    Invoke-Checked 'privilegios' $sc @('privs', $ServiceName, 'SeChangeNotifyPrivilege') | Out-Null
}

function Write-NewFile([string]$Path, [byte[]]$Bytes) {
    # Apaga antes e cria do zero: um arquivo ou link deixado ali nunca e reaproveitado.
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force }
    $stream = New-Object System.IO.FileStream($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($Bytes, 0, $Bytes.Length) } finally { $stream.Dispose() }
}

function Install-Data {
    $service = New-Object System.Security.Principal.NTAccount("NT SERVICE\$ServiceName")
    $admins = New-Rule $AdminsSid 'FullControl'
    $system = New-Rule $SystemSid 'FullControl'
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) {
        Assert-TrustedFolder $folder
        if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder | Out-Null }
        if ($folder -eq $DataParent) {
            Set-ProtectedAcl $folder @($admins, $system)
        } elseif ($folder -eq $DataRoot) {
            Set-ProtectedAcl $folder @($admins, $system, (New-Rule $service 'ReadAndExecute'))
        } else {
            Set-ProtectedAcl $folder @($admins, $system, (New-Rule $service 'Modify'))
        }
    }
    $config = [ordered]@{ api_url = $ApiUrl; agent_id = $AgentId; allow_insecure = [bool]$AllowInsecure }
    $json = ConvertTo-Json -InputObject $config -Compress
    Write-NewFile (Join-Path $DataRoot 'presence.json') ((New-Object System.Text.UTF8Encoding($false)).GetBytes($json))
    Write-NewFile (Join-Path $DataRoot 'token.bin') ([IO.File]::ReadAllBytes($Handoff))
    Write-Log 'configuracao e token gravados'
}

function Start-PresenceService {
    Start-Service -Name $ServiceName
    (Get-Service -Name $ServiceName).WaitForStatus('Running', [TimeSpan]::FromSeconds($ServiceWaitSeconds))
    Write-Log 'servico no ar'
}

function Install-Presence {
    Assert-InstallArguments
    $wasInstalled = $null -ne (Get-PresenceService)
    Stop-PresenceService
    try {
        $python = Install-Runtime
        Register-PresenceService $python
        Install-Data
        Start-PresenceService
    } catch {
        # Reinstalacao que falhou no meio: tenta deixar no ar o servico que ja existia (o token antigo segue valendo
        # ate o novo ser usado).
        if ($wasInstalled) {
            try { Start-Service -Name $ServiceName } catch { Write-Log ('servico anterior nao voltou: ' + $_.Exception.Message) }
        }
        throw
    }
}

function Uninstall-Presence {
    Stop-PresenceService
    if ($null -ne (Get-PresenceService)) {
        $sc = Join-Path ([Environment]::SystemDirectory) 'sc.exe'
        Invoke-Checked 'remove o servico' $sc @('delete', $ServiceName) | Out-Null
    }
    if ((Test-Path -LiteralPath $DataRoot) -and -not (Test-ReparsePoint $DataRoot)) {
        foreach ($name in $KnownDataFiles) {
            $path = Join-Path $DataRoot $name
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
        }
        Remove-EmptyFolder $DataLogs
        Remove-EmptyFolder $DataRoot
        Remove-EmptyFolder $DataParent
    }
    Remove-ProgramFolder $ProgramRoot
    Remove-EmptyFolder $ProgramParent
}

try {
    Assert-ProgramPaths
    Write-Log "inicio: $Action"
    if ($Action -eq 'install') { Install-Presence } else { Uninstall-Presence }
    Write-Log "fim: $Action"
    exit 0
} catch {
    Write-Log ("falhou: " + $_.Exception.Message)
    exit 1
}
