# Desinstalador do UniOver Agent (Aplicativos instalados do Windows). Somente ASCII.
# Sem janela de pergunta: a pasta de dados (configuracao e pareamento) so e apagada com -ForceRemoveFolder.
# Codigos de saida: 0 concluido; 2 pasta recusada pela trava de caminho (nada foi apagado).
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$ForceRemoveFolder,
    [string]$CredentialService = 'uniover-agent',
    [string]$UninstallKeyName = 'UniOver',
    [string]$UninstallKeyRoot = 'Software\Microsoft\Windows\CurrentVersion\Uninstall',
    [string]$StartupApprovedKey = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# Itens que o UniOver cria na pasta de instalacao. So estes saem, um a um; qualquer outra coisa fica.
$OwnedItems = @('app', 'app.previous', 'app.staging', 'runtime', 'config', 'logs', 'web', 'venv', 'agent-src',
    'launcher.ps1', 'launcher.vbs', 'run-agent.ps1', 'run-agent.fallback.ps1', 'location.txt', 'README.txt')

function Get-FullPath([string]$Path) {
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Test-Inside([string]$Path, [string]$Root) {
    # Igual ou filho, comparando por componente (C:\a\UniOver2 nao esta dentro de C:\a\UniOver).
    $p = (Get-FullPath $Path).ToLowerInvariant()
    $r = (Get-FullPath $Root).ToLowerInvariant()
    return ($p -eq $r) -or $p.StartsWith($r + '\')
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

function Remove-OwnedTree([string]$Path, [string]$Root) {
    # Um item por vez, sempre conferido contra a raiz. Link ou junction sai como link (o alvo nao e tocado).
    if (-not (Test-Inside $Path $Root) -or ((Get-FullPath $Path) -ieq (Get-FullPath $Root))) { throw "fora da raiz: $Path" }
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

function Remove-OwnedItems([string]$Folder) {
    Write-Host "Removendo itens do UniOver em: $Folder"
    foreach ($name in $OwnedItems) {
        $path = Join-Path $Folder $name
        if (Test-Path -LiteralPath $path) { Remove-OwnedTree $path $Folder }
    }
    # A pasta so sai se ficou vazia: o que a pessoa guardou la dentro nunca e apagado.
    if (-not (Get-ChildItem -LiteralPath $Folder -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
        Remove-Item -LiteralPath $Folder -Force -ErrorAction SilentlyContinue
    } else {
        Write-Host "A pasta tem outros arquivos e foi mantida: $Folder"
    }
}

function Get-StartupNames([string]$Base) {
    $names = @{ startup_app_name = 'UniOver'; scheduled_task_name = 'UniOver' }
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

function Stop-InstalledProcesses([string]$Base) {
    $mine = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and ($_.ProcessId -ne $PID) -and (
            $_.CommandLine -like "*$Base\launcher.ps1*" -or $_.CommandLine -like "*$Base\run-agent.ps1*" -or
            $_.CommandLine -like "*$Base\runtime*" -or $_.CommandLine -like "*$Base\app\*" -or
            $_.CommandLine -like "*$Base\agent-src*" -or $_.CommandLine -like "*$Base\venv*")
    }
    foreach ($process in $mine) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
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
                    foreach ($b in $Bases) { if ($b -and (Test-Inside $script $b)) { $ours = $true } }
                }
            }
            if ($ours) {
                Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
                if ($folder -eq $startup) { Remove-StartupApproval ($label + '.lnk') }
            } else {
                Write-Host "Atalho mantido (nao aponta para o UniOver): $path"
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
    $anchor = Join-Path $env:LOCALAPPDATA 'UniOver'
    $base = $anchor
    if ($InstallDir) {
        $base = $InstallDir
    } else {
        try {
            $chosen = ([System.IO.File]::ReadAllText((Join-Path $anchor 'location.txt'), [System.Text.Encoding]::UTF8) -split "`n")[0].Trim()
            if ($chosen) { $base = $chosen }
        } catch { }
    }
    try {
        $base = Assert-SafeBase $base
        $anchor = Assert-SafeBase $anchor
    } catch {
        Write-Host "Desinstalacao recusada, nada foi apagado: $($_.Exception.Message)"
        return 2
    }
    Write-Host "Pasta de instalacao: $base"
    $names = Get-StartupNames $base
    $taskNames = @($names.scheduled_task_name, 'UniOver', 'UniOver agente') | Select-Object -Unique
    foreach ($task in $taskNames) {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        }
    }
    Stop-InstalledProcesses $base
    foreach ($task in $taskNames) {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
        }
    }
    $labels = @($names.startup_app_name, 'UniOver Agente', 'UniOver agente')
    try { $labels += [System.IO.File]::ReadAllText((Join-Path $base 'runtime\startup-label.txt'), [System.Text.Encoding]::UTF8).Trim() } catch { }
    Remove-OwnedShortcuts $labels @($base, $anchor)
    Remove-AgentCredentials (Get-CredentialService $base $CredentialService)
    Remove-UninstallEntry $UninstallKeyName
    if ($ForceRemoveFolder) {
        Remove-OwnedItems $base
        if ($anchor -ine $base) { Remove-OwnedItems $anchor }
    } else {
        # So o lancador sai; configuracao, pareamento e logs ficam (sem -ForceRemoveFolder nada e perguntado).
        foreach ($name in @('launcher.ps1', 'launcher.vbs', 'run-agent.fallback.ps1')) {
            $path = Join-Path $anchor $name
            if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-OwnedTree $path $anchor }
        }
        Write-Host "Configuracao e pareamento mantidos em $base. Rode com -ForceRemoveFolder para apagar tambem."
    }
    Write-Host 'O UniOver foi removido deste computador.'
    return 0
}

exit (Invoke-Uninstall)
