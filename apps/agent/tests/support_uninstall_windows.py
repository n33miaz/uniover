"""Desinstalador do Windows (`uninstall-windows.ps1`) e a entrada em Aplicativos instalados.

O script roda de verdade no Windows PowerShell, com perfil e AppData numa pasta de teste.
Ficam falsos só o Agendador de Tarefas, o `cmdkey` e a busca de processos; o registro é uma
chave de teste em HKCU. Nada do PC de quem roda os testes é tocado.
"""

import os
import subprocess
import uuid
from pathlib import Path

import pytest

from uniover_agent.adapters import installation

TOOLS = Path(__file__).resolve().parents[1] / "tools"
UNINSTALL = TOOLS / "uninstall-windows.ps1"
SUPERVISOR = TOOLS / "run-agent.ps1"
SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = str(SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe")
CMD = str(SYSTEM32 / "cmd.exe")
TRAY = "tray-open.vbs"

WRAPPER = r"""
$ErrorActionPreference = 'Stop'
$log = $env:UNIOVER_TEST_LOG
function Get-ScheduledTask {
    param($TaskName)
    if ($TaskName -eq $env:UNIOVER_TEST_NAME) {
        [pscustomobject]@{ TaskName = $TaskName; Description = 'uniover' }
    }
}
function Get-Service {
    param($Name, $ErrorAction)
    if ($Name -eq $env:UNIOVER_TEST_SERVICE) { [pscustomobject]@{ Name = $Name } }
}
function Get-NetFirewallRule {
    if ($env:UNIOVER_TEST_RULE) { [pscustomobject]@{ Name = $env:UNIOVER_TEST_RULE } }
}
function Stop-ScheduledTask { param($TaskName) Add-Content $log "stop:$TaskName" }
function Unregister-ScheduledTask {
    param($TaskName, $Confirm)
    Add-Content $log "unregister:$TaskName"
    # Between the check of the folder and its removal: another folder takes its place.
    $folder = $env:UNIOVER_TEST_SWAP_FOLDER
    if (-not $folder -or (Test-Path -LiteralPath "$folder.checked")) { return }
    [System.IO.Directory]::Move($folder, "$folder.checked")
    if ($env:UNIOVER_TEST_SWAP_KIND -eq 'junction') {
        New-Item -ItemType Junction -Path $folder -Target $env:UNIOVER_TEST_SWAP | Out-Null
    } else { [System.IO.Directory]::Move($env:UNIOVER_TEST_SWAP, $folder) }
}
function Stop-InstalledProcesses { param($Base) Add-Content $log "processes:$Base" }
function cmdkey {
    if ($args[0] -eq '/list') {
        'Target: LegacyGeneric:target=uniover-agent'
        'Target: LegacyGeneric:target=device-1@uniover-agent'
        'Target: LegacyGeneric:target=other@uniover-agent-x'
        'Target: LegacyGeneric:target=unrelated'
    } else { Add-Content $log ('cmdkey:' + $args[0]) }
}
$shell = New-Object -ComObject WScript.Shell
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
New-Item -ItemType Directory -Path $startup -Force | Out-Null
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$name = $env:UNIOVER_TEST_NAME
$pairs = @(@('UniOver Agente', $env:UNIOVER_TEST_FOREIGN), @($name, $env:UNIOVER_TEST_TRAY))
foreach ($pair in $pairs) {
    $link = $shell.CreateShortcut((Join-Path $startup ($pair[0] + '.lnk')))
    $link.TargetPath = $wscript
    $link.Arguments = '"' + $pair[1] + '"'
    if ($env:UNIOVER_TEST_TRAY_PROGRAM) {
        $link.TargetPath = Join-Path (Split-Path -Parent $pair[1]) 'uniover.exe'
        $link.Arguments = '--tray'
    }
    $link.Save()
}
$splat = @{}
if ($env:UNIOVER_TEST_DIR) { $splat['InstallDir'] = $env:UNIOVER_TEST_DIR }
if ($env:UNIOVER_TEST_FORCE) { $splat['ForceRemoveFolder'] = $true }
if ($env:UNIOVER_TEST_WINDOWS -ne '1') { $splat['NoDialogs'] = $true }
if ($env:UNIOVER_TEST_DECLINE) { $splat['DeclineQuestion'] = $true }
$scratch = 'Software\UniOverUninstallTest-' + $env:UNIOVER_TEST_ID
$hkcu = [Microsoft.Win32.Registry]::CurrentUser
$approved = $hkcu.CreateSubKey($scratch + '\Approved')
if (-not $env:UNIOVER_TEST_NOREG) {
    $kind = [Microsoft.Win32.RegistryValueKind]::Binary
    $approved.SetValue($name + '.lnk', [byte[]](2, 0, 0, 0), $kind)
}
$approved.Dispose()
$hkcu.CreateSubKey($scratch + '\Uninstall').Dispose()
if (-not $env:UNIOVER_TEST_NOREG) { $hkcu.CreateSubKey($scratch + '\Uninstall\UniOver').Dispose() }
$splat['UninstallKeyRoot'] = $scratch + '\Uninstall'
$splat['StartupApprovedKey'] = $scratch + '\Approved'
$fake = Join-Path $PSScriptRoot 'powercfg.ps1'
Set-Content -LiteralPath $fake -Value ($env:UNIOVER_TEST_POWERCFG + "`nexit 1")
$splat['PowerCfg'] = $fake
& $env:UNIOVER_TEST_SCRIPT @splat
$code = $LASTEXITCODE
$approved = $hkcu.OpenSubKey($scratch + '\Approved')
Add-Content $log ('approval-left:' + ($null -ne $approved.GetValue($name + '.lnk')))
$approved.Dispose()
$entry = $hkcu.OpenSubKey($scratch + '\Uninstall\UniOver')
Add-Content $log ('entry-left:' + ($null -ne $entry))
if ($null -ne $entry) { $entry.Dispose() }
$hkcu.DeleteSubKeyTree($scratch, $false)
exit $code
"""


class Pc:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.profile = root / "profile"
        self.local = self.profile / "AppData" / "Local"
        self.roaming = self.profile / "AppData" / "Roaming"
        self.base = self.local / "UniOver"
        self.tray = self.base / "app" / "tools" / TRAY
        self.log = root / "calls.log"
        self.temp = root / "new"  # a backslash followed by n: notices show paths as they are
        self.temp.mkdir()
        self.startup = (
            self.roaming / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
        )
        self.outside = root / "outside"
        self.installed_name = installation.STARTUP_APP_NAME
        self.extra: dict[str, str] = {}
        for folder in ("runtime", "config", "app/tools"):
            (self.base / folder).mkdir(parents=True)
        (self.base / "config" / "agent.toml").write_text("x", encoding="ascii")
        (self.base / "launcher.ps1").write_text("x", encoding="ascii")
        (self.base / "app" / "tools" / TRAY).write_text("x", encoding="ascii")
        self.outside.mkdir()
        (self.outside / "keep.txt").write_text("keep", encoding="ascii")
        self.log.write_text("", encoding="ascii")

    def run(
        self,
        *,
        install_dir: Path | None = None,
        force: bool = False,
        decline: bool = False,
        no_registry: bool = False,
        timeout: int = 90,
    ) -> subprocess.CompletedProcess[str]:
        wrapper = self.root / "wrapper.ps1"
        wrapper.write_text(WRAPPER, encoding="ascii")
        env = {
            **os.environ,
            "USERPROFILE": str(self.profile),
            "LOCALAPPDATA": str(self.local),
            "APPDATA": str(self.roaming),
            "UNIOVER_TEST_LOG": str(self.log),
            "UNIOVER_TEST_ID": uuid.uuid4().hex,
            "UNIOVER_TEST_SCRIPT": str(UNINSTALL),
            "UNIOVER_TEST_DIR": str(install_dir or ""),
            "UNIOVER_TEST_FORCE": "1" if force else "",
            "UNIOVER_TEST_DECLINE": "1" if decline else "",
            "UNIOVER_TEST_NOREG": "1" if no_registry else "",
            "UNIOVER_TEST_NAME": self.installed_name,
            "TEMP": str(self.temp),
            "TMP": str(self.temp),
            "UNIOVER_TEST_TRAY": str(self.tray),
            "UNIOVER_TEST_FOREIGN": str(self.outside / "other.vbs"),
            **self.extra,
        }
        return subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
            capture_output=True,
            text=True,
            env=env,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )

    def detail(self) -> str:
        return (self.temp / "uniover-desinstalacao.log").read_text(encoding="utf-8")

    def calls(self) -> list[str]:
        return self.log.read_text(encoding="ascii").splitlines()


def junction(link: Path, target: Path) -> None:
    made = subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
        [CMD, "/c", "mklink", "/J", str(link), str(target)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert made.returncode == 0, made.stdout + made.stderr


def mark_outside(pc: Pc) -> None:
    (pc.outside / "runtime").mkdir(exist_ok=True)
    (pc.outside / "sentinel.txt").write_text("keep", encoding="ascii")


def outside_is_intact(pc: Pc) -> bool:
    return (
        (pc.outside / "keep.txt").read_text(encoding="ascii") == "keep"
        and (pc.outside / "sentinel.txt").read_text(encoding="ascii") == "keep"
        and (pc.outside / "runtime").is_dir()
    )


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    return Pc(tmp_path)


SSDP = "UniOver-SSDP-In"
OWN = "UniOver-Direct-UDP-In-<sid>"
OTHER = "UniOver-Direct-UDP-In-S-1-5-21-9"
PRESENCE, DESKTOP = "UniOverPresence", "UniOverDesktop"
REMOVALS = pytest.mark.parametrize(
    "script", [UNINSTALL, TOOLS / "install-windows.ps1"], ids=lambda path: path.stem
)


def tree(folder: Path) -> dict[str, bytes]:
    return {
        str(item.relative_to(folder)): item.read_bytes() if item.is_file() else b""
        for item in folder.rglob("*")
    }


def project(folder: Path) -> dict[str, bytes]:
    """A folder of the person with names that the uninstaller also knows."""
    for name in ("app", "config", "runtime", "web", "logs"):
        (folder / name).mkdir(parents=True)
        (folder / name / "mine.txt").write_text("mine", encoding="ascii")
    (folder / "app" / ".version").write_text("1.4.0", encoding="ascii")
    (folder / "location.txt").write_text("mine", encoding="ascii")
    return tree(folder)
