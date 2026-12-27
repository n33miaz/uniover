"""Desinstalador do Windows (`uninstall-windows.ps1`) e a entrada em Aplicativos instalados.

O script roda de verdade no Windows PowerShell, com perfil e AppData numa pasta de teste.
Ficam falsos só o Agendador de Tarefas, o `cmdkey` e a busca de processos; o registro é uma
chave de teste em HKCU. Nada do PC de quem roda os testes é tocado.
"""

import json
import os
import re
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.secret_store_keyring import SERVICE

from .support_install_folders import FOLDER_CASES, FolderCase, write_mark

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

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


def test_both_scripts_parse_and_stay_ascii() -> None:
    for script in (UNINSTALL, SUPERVISOR):
        assert script.read_bytes().isascii()
        check = (
            "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile("
            f"'{script}', [ref]$null, [ref]$e); "
            "if ($e) { $e | ForEach-Object { $_.Message }; exit 1 }"
        )
        done = subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
            [POWERSHELL, "-NoProfile", "-Command", check],
            capture_output=True,
            text=True,
            timeout=60,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        assert done.returncode == 0, done.stdout


def test_the_script_never_prompts_and_never_deletes_blindly() -> None:
    text = UNINSTALL.read_text(encoding="ascii")
    assert "Read-Host" not in text
    assert not re.search(r"Remove-Item[^\n]*-Recurse", text)


FAKE_AGENT = """import os, pathlib, sys
mark = pathlib.Path(os.environ["UNIOVER_TEST_MARK"])
mark.write_text(sys.prefix + "|" + " ".join(sys.argv[1:]))
mark.with_suffix(".app").write_text(os.environ.get("UNIOVER_APP_DIR", ""))
"""


def _fake_venv(venv: Path) -> None:
    """A real Python environment whose `uniover_agent.main` only records the call."""
    subprocess.run(  # noqa: S603 - the test interpreter creating a venv in tmp_path
        [sys.executable, "-m", "venv", "--without-pip", str(venv)],
        check=True,
        timeout=120,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    package = venv / "Lib" / "site-packages" / "uniover_agent"
    package.mkdir(parents=True)
    (package / "__init__.py").write_text("", encoding="ascii")
    (package / "main.py").write_text(FAKE_AGENT, encoding="ascii")


SYSTEM_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$case = [IO.File]::ReadAllText($env:UNIOVER_TEST_CASE) | ConvertFrom-Json
$programs = $case.programs
$realScript = ${function:Get-ServiceScript}
function Get-ServiceScript([string]$Service) { & $realScript $Service $programs }
# Giving a folder to Administrators asks for elevation: the owner and the access list are stand-ins
# (those of a folder in Program Files), the links are real.
function Get-Acl {
    param($LiteralPath)
    $owner = 'BA'
    if ($case.foreign -and $LiteralPath -like $case.foreign) { $owner = 'S-1-5-21-1-2-3-1001' }
    $installer = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    $sddl = "O:${owner}G:SYD:(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;CI;FA;;;$installer)"
    $sddl += '(A;OICI;0x1200a9;;;BU)(A;OICIIO;GA;;;CO)'
    $who = if ($case.who) { $case.who } else { 'AU' }
    if ($case.open -and $LiteralPath -like $case.open) { $sddl += "(A;;$($case.right);;;$who)" }
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetSecurityDescriptorSddlForm($sddl)
    return $acl
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:rules = @($case.rules | Where-Object { $_ } | ForEach-Object { $_.Replace('<sid>', $sid) })
$script:prompts = 0
function Get-Service {
    param($Name, $ErrorAction)
    if (Test-Path -LiteralPath "$programs\$Name.service") { [pscustomobject]@{ Name = $Name } }
}
function Get-NetFirewallRule {
    param([string[]]$Name, $ErrorAction)
    foreach ($rule in $script:rules) {
        foreach ($wanted in $Name) {
            if ($rule -like $wanted) { [pscustomobject]@{ Name = $rule } }
        }
    }
}
function Remove-NetFirewallRule {
    param([string[]]$Name, $ErrorAction)
    $script:rules = @($script:rules | Where-Object { $Name -notcontains $_ })
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru,
        $ErrorAction, $ArgumentList)
    $script:prompts++
    if ($case.answer -eq 'refused') { throw 'recusado' }
    if ($case.answer -eq 'killed') { return [pscustomobject]@{ ExitCode = 1 } }
    $text = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $code = & ([scriptblock]::Create(($text -replace '\bexit (\d|\$code)', '$1')))
    [pscustomobject]@{ ExitCode = $code }
}
$NetworkClass = 'HKCU:\Software\UniOverUninstallTest-none'
$first = Remove-SystemParts -NoPrompt:([bool]$case.quiet) -Adapters ([string]$case.adapters)
if ($case.twice) { [void](Remove-SystemParts) }
@{ said = ($first.Lines -join ' '); prompts = $script:prompts; services = @($first.Services)
   command = $first.Command; inUse = [bool]$first.InUse; adaptersLeft = [bool]$first.AdaptersLeft
   left = (@($script:rules | ForEach-Object { $_.Replace($sid, '<sid>') }) -join ',') } |
    ConvertTo-Json -Compress
"""
SSDP = "UniOver-SSDP-In"
OWN = "UniOver-Direct-UDP-In-<sid>"
OTHER = "UniOver-Direct-UDP-In-S-1-5-21-9"
PRESENCE, DESKTOP = "UniOverPresence", "UniOverDesktop"
SERVICE_SCRIPTS = {PRESENCE: "install-presence.ps1", DESKTOP: "install-desktop.ps1"}
REMOVALS = pytest.mark.parametrize(
    "script", [UNINSTALL, TOOLS / "install-windows.ps1"], ids=lambda path: path.stem
)


class Programs:
    """A stand-in for `%ProgramFiles%`: scripts that only record the call and drop the service."""

    def __init__(self, root: Path) -> None:
        self.root = root / "programs"
        self.case = root / "case.json"

    def tools(self, folder: str) -> Path:
        return self.root / "UniOver" / folder / "app" / "tools"

    def add(self, service: str, *, copies: tuple[str, ...] = (), code: int = 0) -> None:
        self.root.mkdir(exist_ok=True)
        (self.root / f"{service}.service").write_text("", encoding="ascii")
        for folder in copies:
            tools = self.tools(folder)
            tools.mkdir(parents=True, exist_ok=True)
            names = SERVICE_SCRIPTS if folder == "desktop" else {service: SERVICE_SCRIPTS[service]}
            for owner, name in names.items():
                if (tools / name).exists() and owner != service:
                    continue
                gone = "" if code else f"Remove-Item -LiteralPath '{self.root / owner}.service'\n"
                (tools / name).write_text(
                    "param($Action)\n"
                    f"Add-Content -LiteralPath '{self.root / 'ran.txt'}' "
                    f"-Value ('{folder}/{name} ' + $Action)\n{gone}exit {code}\n",
                    encoding="ascii",
                )

    def ran(self) -> list[str]:
        log = self.root / "ran.txt"
        return log.read_text(encoding="ascii").splitlines() if log.exists() else []

    def remove(self, script: Path, **case: object) -> dict[str, Any]:
        self.root.mkdir(exist_ok=True)
        self.case.write_text(json.dumps({"programs": str(self.root), **case}), encoding="ascii")
        done = subprocess.run(  # noqa: S603 - system PowerShell with stand-ins for the system
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", SYSTEM_HARNESS],
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "UNIOVER_TEST_SCRIPT": str(script),
                "UNIOVER_TEST_CASE": str(self.case),
            },
            timeout=60,
            stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        assert done.returncode == 0, done.stderr
        answer: dict[str, Any] = json.loads(done.stdout)
        return answer


@pytest.fixture
def programs(tmp_path: Path) -> Programs:
    return Programs(tmp_path)


@REMOVALS
@pytest.mark.parametrize(
    ("rules", "refuse", "left", "prompts"),
    [
        (f"{SSDP},{OWN},Foreign", False, "Foreign", 1),
        (f"{SSDP},{OWN},{OTHER}", False, f"{SSDP},{OTHER}", 1),
        ("Foreign", False, "Foreign", 0),
        (f"{SSDP},{OWN}", True, f"{SSDP},{OWN}", 1),
    ],
    ids=["own", "another-account", "none", "refused"],
)
def test_the_firewall_rules_leave_with_one_prompt(  # noqa: PLR0913, PLR0917 - one column each
    programs: Programs, script: Path, rules: str, refuse: bool, left: str, prompts: int
) -> None:
    answer = "refused" if refuse else ""
    result = programs.remove(script, rules=rules.split(","), answer=answer, twice=not refuse)
    assert (result["left"], result["prompts"]) == (left, prompts)
    assert ("mantidos" in result["said"]) is refuse


@REMOVALS
def test_both_services_and_the_rules_leave_with_one_prompt(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    programs.add(PRESENCE, copies=("presence",))
    result = programs.remove(script, rules=[SSDP, OWN], twice=True)
    assert programs.ran() == [
        "presence/install-presence.ps1 uninstall",
        "desktop/install-desktop.ps1 uninstall",
    ]
    assert (result["prompts"], result["left"], result["services"]) == (1, "", [])


@REMOVALS
@pytest.mark.parametrize("answer", ["", "refused", "killed", "quiet"])
def test_the_network_adapter_shares_the_prompt_of_the_rules(
    programs: Programs, script: Path, answer: str
) -> None:
    adapters = "'{11111111-2222-3333-4444-555555555555}' = '0'"
    result = programs.remove(
        script, rules=[SSDP, OWN], answer=answer, quiet=answer == "quiet", adapters=adapters
    )
    assert result["prompts"] == (0 if answer == "quiet" else 1)
    assert result["left"] == (f"{SSDP},{OWN}" if answer else "")
    assert result["adaptersLeft"] is bool(answer)


@REMOVALS
def test_an_older_presence_leaves_through_the_copy_of_the_desktop_service(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    programs.add(PRESENCE)
    result = programs.remove(script)
    assert programs.ran()[0] == "desktop/install-presence.ps1 uninstall"
    assert (result["prompts"], result["services"]) == (1, [])


@REMOVALS
@pytest.mark.parametrize("answer", ["refused", "killed", "quiet"])
def test_a_service_that_stays_is_told_with_the_way_to_remove_it(
    programs: Programs, script: Path, answer: str
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, answer=answer, quiet=answer == "quiet")
    assert programs.ran() == []
    assert result["prompts"] == (0 if answer == "quiet" else 1)
    assert result["services"] == [DESKTOP]
    copy = programs.tools("desktop") / "install-desktop.ps1"
    expected = f'powershell -ExecutionPolicy Bypass -File "{copy}" -Action uninstall'
    assert result["command"] == expected
    assert "removidos" not in result["said"]


@REMOVALS
def test_one_service_that_fails_does_not_hold_the_other(programs: Programs, script: Path) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    programs.add(PRESENCE, copies=("presence",), code=1)
    result = programs.remove(script)
    assert result["services"] == [PRESENCE]
    assert f"removidos: {DESKTOP}." in result["said"]


@REMOVALS
def test_the_services_stay_while_another_account_uses_them(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, rules=[SSDP, OWN, OTHER])
    assert programs.ran() == []
    assert (result["services"], result["inUse"]) == ([DESKTOP], True)
    assert (result["prompts"], result["left"]) == (1, f"{SSDP},{OTHER}")


@REMOVALS
@pytest.mark.parametrize("problem", ["owner", "script-owner", "link", "no-copy"])
def test_only_a_copy_of_administrators_without_links_runs_elevated(
    programs: Programs, script: Path, problem: str
) -> None:
    programs.add(DESKTOP, copies=() if problem == "no-copy" else ("desktop",))
    foreign = {"owner": "*\\desktop", "script-owner": "*\\install-presence.ps1"}.get(problem, "")
    if problem == "link":
        folder = programs.root / "UniOver" / "desktop"
        moved = programs.root / "moved"
        folder.rename(moved)
        junction(folder, moved)
    result = programs.remove(script, foreign=foreign)
    assert programs.ran() == []
    assert (result["prompts"], result["services"]) == (0, [DESKTOP])
    assert result["command"] == f"sc.exe delete {DESKTOP}"


@REMOVALS
@pytest.mark.parametrize("right", ["0x2", "0x40", "0x10000", "0x40000", "0x80000"])
@pytest.mark.parametrize(
    "place", ["*\\install-presence.ps1", "*\\tools", "*\\desktop", "*\\UniOver", "*\\programs"]
)
def test_a_copy_that_others_can_write_or_exchange_never_runs_elevated(
    programs: Programs, script: Path, place: str, right: str
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, open=place, right=right)
    assert programs.ran() == []
    assert (result["prompts"], result["services"]) == (0, [DESKTOP])
    assert result["command"] == f"sc.exe delete {DESKTOP}"


@REMOVALS
def test_a_copy_that_an_app_package_can_write_never_runs_elevated(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, open="*\\desktop", right="0x2", who="S-1-15-2-1")
    assert programs.ran() == []
    assert (result["prompts"], result["services"]) == (0, [DESKTOP])


@REMOVALS
@pytest.mark.parametrize(
    ("place", "right", "runs"),
    [
        ("folder", "0x10000", False),
        ("folder", "0x40", False),
        ("folder", "0x6", True),
        ("disk", "0x40", False),
        ("disk", "0x40000", False),
        ("disk", "0x10006", True),
    ],
)
def test_above_the_programs_folder_only_the_rights_to_exchange_it_count(
    programs: Programs, script: Path, place: str, right: str, runs: bool
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    above = programs.root.parent if place == "folder" else programs.root.anchor
    result = programs.remove(script, open=str(above), right=right)
    assert programs.ran() == (["desktop/install-desktop.ps1 uninstall"] if runs else [])
    assert result["services"] == ([] if runs else [DESKTOP])


@REMOVALS
def test_the_programs_folder_of_windows_is_accepted_as_it_is(script: Path) -> None:
    # The real access lists, from the folder to the root of the disk.
    check = r"""
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$programs = [Environment]::GetFolderPath('ProgramFiles')
foreach ($path in $programs, (Split-Path -Parent $programs)) { (Get-Acl -LiteralPath $path).Sddl }
'accepted:' + (Test-AdministratorsPath $programs $programs)
"""
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    done = subprocess.run(  # noqa: S603 - system PowerShell that only reads
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", check],
        capture_output=True,
        text=True,
        env={**inherited, "UNIOVER_TEST_SCRIPT": str(script)},
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines()[-1] == "accepted:True", done.stdout


TASKS = r"""
$log = $env:UNIOVER_TEST_LOG
$given = [IO.File]::ReadAllText($env:UNIOVER_TEST_TASKS) | ConvertFrom-Json
$tasks = @($given | ForEach-Object { $_ })
function Find-Task($Name, $Path) {
    $tasks | Where-Object { $_.TaskName -eq $Name -and (-not $Path -or $_.TaskPath -eq $Path) }
}
function Get-ScheduledTask {
    param($TaskName, $TaskPath, $ErrorAction)
    Find-Task $TaskName $TaskPath
}
function Stop-ScheduledTask {
    param($TaskName, $TaskPath, $ErrorAction)
    Find-Task $TaskName $TaskPath | ForEach-Object { Add-Content $log "stop:$($_.Mark)" }
}
function Unregister-ScheduledTask {
    param($TaskName, $TaskPath, $Confirm, $ErrorAction)
    Find-Task $TaskName $TaskPath | ForEach-Object { Add-Content $log "unregister:$($_.Mark)" }
}
function Get-CimInstance { }
function Get-Service { }
function Get-NetFirewallRule { }
function cmdkey { }
$splat = @{ Uninstall = $true }
if ($env:UNIOVER_TEST_SCRIPT -like '*uninstall-windows.ps1') {
    $scratch = 'Software\UniOverUninstallTest-' + $env:UNIOVER_TEST_ID
    $splat = @{ NoDialogs = $true; UninstallKeyRoot = $scratch; StartupApprovedKey = $scratch }
}
& $env:UNIOVER_TEST_SCRIPT @splat
exit $LASTEXITCODE
"""


def _task(mark: str, name: str, *, path: str = "\\", label: str = "", opens: str = "") -> object:
    action = {"Execute": "wscript.exe", "Arguments": opens or '//B "C:\\mine\\copy.vbs"'}
    return {
        "Mark": mark,
        "TaskName": name,
        "TaskPath": path,
        "Description": label,
        "Actions": [action],
    }


@REMOVALS
def test_only_tasks_of_uniover_are_stopped_and_removed(pc: Pc, script: Path) -> None:
    launcher = f'//B //Nologo "{pc.base / "launcher.vbs"}"'
    tasks = [
        _task("described", "uniover", label="UniOver"),
        _task("other-folder", "uniover", path="\\Mine\\", label="UniOver", opens=launcher),
        # Versions before the description.
        _task("opens-launcher", "UniOver agente", opens=launcher),
        _task("spare", "uniover-spare", label="uniover"),
        _task("other-program", "UniOver Agent", label="Backup"),
        _task("only-mentions", "UniOver Agent-spare", opens=f'//B "C:\\mine\\a.vbs" {launcher}'),
    ]
    listed, wrapper = pc.root / "tasks.json", pc.root / "tasks.ps1"
    listed.write_text(json.dumps(tasks), encoding="ascii")
    wrapper.write_text(TASKS, encoding="ascii")
    done = subprocess.run(  # noqa: S603 - system PowerShell with a stand-in for the scheduler
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "USERPROFILE": str(pc.profile),
            "LOCALAPPDATA": str(pc.local),
            "APPDATA": str(pc.roaming),
            "TEMP": str(pc.temp),
            "UNIOVER_TEST_ID": uuid.uuid4().hex,
            "UNIOVER_TEST_LOG": str(pc.log),
            "UNIOVER_TEST_TASKS": str(listed),
            "UNIOVER_TEST_SCRIPT": str(script),
        },
        timeout=90,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    ours = ("described", "opens-launcher", "spare")
    expected = [f"{verb}:{mark}" for verb in ("stop", "unregister") for mark in ours]
    assert sorted(pc.calls()) == sorted(expected)


@pytest.mark.parametrize("shared", [False, True], ids=["left", "in-use"])
def test_the_final_notice_never_says_that_all_is_gone_with_a_service_left(
    pc: Pc, shared: bool
) -> None:
    pc.extra = {"UNIOVER_TEST_SERVICE": DESKTOP, "UNIOVER_TEST_RULE": OTHER if shared else ""}
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "AVISO: O UniOver foi removido desta conta do Windows." in done.stdout
    assert "foi removido deste computador" not in done.stdout
    assert f"{DESKTOP} ficou no Windows" in done.stdout
    assert ("outra conta deste computador ainda usa" in done.stdout) is shared
    assert ("-Action uninstall" in done.stdout or "sc.exe delete" in done.stdout) is not shared


def test_the_firewall_is_not_touched_without_dialogs(pc: Pc) -> None:
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "Regras do UniOver no Firewall, se houver, mantidas" in done.stdout


def test_the_default_credential_service_is_the_one_the_keyring_store_uses() -> None:
    text = UNINSTALL.read_text(encoding="ascii")
    assert f"[string]$CredentialService = '{SERVICE}'" in text


def test_the_supervisor_registers_a_dynamic_entry_without_fixed_values() -> None:
    text = SUPERVISOR.read_text(encoding="ascii")
    assert "function Ensure-UninstallEntry" in text
    assert re.search(r"(?m)^\s*Ensure-UninstallEntry\s*$", text)
    assert re.search(r"(?m)^if \(-not \$script:fastStart\) \{ Initialize-Session \}$", text)
    assert "[string]$AboutUrl = 'https://" in text
    assert "DisplayVersion = '" not in text
    assert "Get-DisplayVersion" in text
    # A entrada usa o desinstalador da pasta app, nunca um caminho fixo.
    assert "Join-Path $source 'tools\\uninstall-windows.ps1'" in text


def test_without_force_it_removes_the_registrations_and_keeps_the_data(pc: Pc) -> None:
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    calls = pc.calls()
    assert {"stop:uniover", "unregister:uniover", "approval-left:False", "entry-left:False"} <= set(
        calls
    )
    assert "unregister:UniOver agente" not in calls
    assert sorted(c for c in calls if c.startswith("cmdkey:")) == [
        "cmdkey:/delete:device-1@uniover-agent",
        "cmdkey:/delete:uniover-agent",
    ]
    assert not (pc.startup / "uniover.lnk").exists()
    assert (pc.startup / "UniOver Agente.lnk").exists()  # aponta para outro programa
    assert (pc.base / "config" / "agent.toml").exists()
    assert not (pc.base / "launcher.ps1").exists()


@pytest.mark.parametrize(
    "name", ["uniover", "UniOver", "UniOver Agent", "UniOver Agente", "UniOver agente"]
)
def test_what_was_installed_under_any_name_leaves(pc: Pc, name: str) -> None:
    pc.installed_name = name
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    # Para o Windows as letras não mudam o nome: `uniover` acha também a tarefa `UniOver`.
    calls = [call.lower() for call in pc.calls()]
    assert calls.count(f"stop:{name.lower()}") == calls.count(f"unregister:{name.lower()}") == 1
    assert {"approval-left:false", "entry-left:false"} <= set(calls)
    assert not (pc.startup / f"{name}.lnk").exists()


def test_hidden_mode_without_force_exits_cleanly_without_waiting_for_input(pc: Pc) -> None:
    done = pc.run(timeout=60)  # stdin fechado e sem janela: um Read-Host travaria ou falharia
    assert done.returncode == 0, done.stdout + done.stderr
    assert (pc.base / "config" / "agent.toml").exists()
    assert (pc.base / "runtime").is_dir()


def test_force_removes_owned_items_one_by_one_and_keeps_foreign_files(pc: Pc) -> None:
    (pc.base / "minhas-notas.txt").write_text("minhas", encoding="ascii")
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not (pc.base / "app").exists()
    assert not (pc.base / "config").exists()
    assert not (pc.base / "runtime").exists()
    assert (pc.base / "minhas-notas.txt").read_text(encoding="ascii") == "minhas"


def test_force_with_a_chosen_folder_removes_each_item_only_from_the_folder_that_holds_it(
    pc: Pc,
) -> None:
    # Layout of an install into a folder the person chose: the data lives there, while the
    # launcher, the program and the pointer stay in the fixed folder under LOCALAPPDATA.
    chosen = pc.profile / "Documentos" / "UniOver"
    chosen.mkdir(parents=True)
    for name in ("app", "config", "runtime"):
        (pc.base / name).rename(chosen / name)
    write_mark(chosen)
    (chosen / "run-agent.fallback.ps1").write_text("x", encoding="ascii")
    (pc.base / "location.txt").write_text(str(chosen), encoding="utf-8")
    for name in ("launcher.vbs", "uniover.exe", "uniover.exe.old"):
        (pc.base / name).write_bytes(b"MZ")
    # The person's own files that happen to share names the uninstaller only ever writes in
    # the fixed folder.
    (chosen / "uniover.exe.old").write_text("my copy", encoding="ascii")
    (chosen / "uniover.exe").mkdir()
    (chosen / "uniover.exe" / "notes.txt").write_text("mine", encoding="ascii")
    (chosen / "launcher.vbs").write_text("mine", encoding="ascii")
    (chosen / "location.txt").write_text("mine", encoding="ascii")

    done = pc.run(force=True)

    assert done.returncode == 0, done.stdout + done.stderr
    for name in ("app", "config", "runtime", "run-agent.fallback.ps1"):
        assert not (chosen / name).exists(), name
    assert (chosen / "uniover.exe.old").read_text(encoding="ascii") == "my copy"
    assert (chosen / "uniover.exe" / "notes.txt").read_text(encoding="ascii") == "mine"
    assert (chosen / "launcher.vbs").read_text(encoding="ascii") == "mine"
    assert (chosen / "location.txt").read_text(encoding="ascii") == "mine"
    assert not pc.base.exists()


def test_force_removes_the_emptied_folder_and_a_junction_never_reaches_its_target(pc: Pc) -> None:
    (pc.base / "app" / "tools" / TRAY).unlink()
    (pc.base / "app" / "tools").rmdir()
    (pc.base / "app").rmdir()
    made = subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
        [CMD, "/c", "mklink", "/J", str(pc.base / "app"), str(pc.outside)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert made.returncode == 0, made.stdout + made.stderr
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    # O link dentro da pasta é removido como link; o alvo fora dela continua inteiro.
    assert not (pc.base / "app").exists()
    assert (pc.outside / "keep.txt").read_text(encoding="ascii") == "keep"


@pytest.mark.parametrize("where", ["outside", "profile", "local", "drive"])
def test_a_path_outside_the_allowed_prefix_is_rejected_without_deleting(pc: Pc, where: str) -> None:
    target = {
        "outside": pc.outside,
        "profile": pc.profile,
        "local": pc.local,
        "drive": Path(pc.root.anchor),
    }[where]
    if where != "drive":
        (target / "runtime").mkdir(exist_ok=True)
        (target / "sentinel.txt").write_text("keep", encoding="ascii")
    done = pc.run(install_dir=target, force=True)
    assert done.returncode == 2, done.stdout + done.stderr
    assert "recusada" in done.stdout
    if where != "drive":
        assert (target / "sentinel.txt").read_text(encoding="ascii") == "keep"
        assert (target / "runtime").is_dir()
    assert not any(c.startswith(("stop:", "unregister:", "cmdkey:")) for c in pc.calls())
    assert {"approval-left:True", "entry-left:True"} <= set(pc.calls())
    assert (pc.base / "config" / "agent.toml").exists()


SAFE_BASE_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
foreach ($path in $env:UNIOVER_TEST_PATHS.Split('|')) {
    try { [void](Assert-SafeBase $path); 'True' } catch { 'False' }
}
"""


def test_only_the_listed_folders_may_have_items_deleted(pc: Pc) -> None:
    paths = [
        case.path(profile=pc.profile, local=pc.local, other=pc.outside) for case in FOLDER_CASES
    ]
    for case, path in zip(FOLDER_CASES, paths, strict=True):
        if case.installs:
            write_mark(Path(path))
    done = subprocess.run(  # noqa: S603 - system PowerShell reading paths, nothing is deleted
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", SAFE_BASE_HARNESS],
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "USERPROFILE": str(pc.profile),
            "LOCALAPPDATA": str(pc.local),
            "UNIOVER_TEST_SCRIPT": str(UNINSTALL),
            "UNIOVER_TEST_PATHS": "|".join(paths),
        },
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    answers = dict(zip([c.name for c in FOLDER_CASES], done.stdout.split(), strict=True))
    assert answers == {case.name: str(case.deletes) for case in FOLDER_CASES}


def tree(folder: Path) -> dict[str, bytes]:
    return {
        str(item.relative_to(folder)): item.read_bytes() if item.is_file() else b""
        for item in folder.rglob("*")
    }


@pytest.mark.parametrize("force", [False, True], ids=["keep-data", "force"])
@pytest.mark.parametrize(
    "case", [c for c in FOLDER_CASES if c.installs and not c.deletes], ids=lambda c: c.name
)
def test_an_install_on_another_disk_stops_starting_at_logon(
    pc: Pc, case: FolderCase, force: bool
) -> None:
    # `new` keeps a backslash followed by n in the path: the notice must show it as it is.
    chosen = Path(case.path(profile=pc.profile, local=pc.local, other=pc.outside / "new"))
    chosen.mkdir(parents=True)
    for name in ("app", "config", "runtime"):
        (pc.base / name).rename(chosen / name)
    pc.tray = chosen / "app" / "tools" / TRAY
    (pc.base / "location.txt").write_text(str(chosen), encoding="utf-8")
    (pc.base / "uniover.exe").write_bytes(b"MZ")
    program = chosen / "runtime" / "agent.exe"
    program.write_bytes(Path(CMD).read_bytes())
    before = tree(chosen)
    with subprocess.Popen(  # noqa: S603 - a copy of cmd.exe that waits, in the test folder
        [str(program), "/d", "/k"],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ) as running:
        try:
            assert running.poll() is None
            done = pc.run(force=force)
            stopped = running.poll() is not None
        finally:
            running.kill()

    assert done.returncode == 0, done.stdout + done.stderr
    assert stopped
    assert {"unregister:uniover", "approval-left:False", "entry-left:False"} <= set(pc.calls())
    assert not (pc.startup / "uniover.lnk").exists()
    assert not (pc.base / "launcher.ps1").exists()
    assert not (pc.base / "uniover.exe").exists()
    assert tree(chosen) == before
    assert f"AVISO: O UniOver foi desinstalado. A pasta {chosen} ficou no disco" in done.stdout


@pytest.mark.parametrize("pointer", ["missing", "relative"])
def test_a_pointer_the_launcher_ignores_does_not_keep_the_install_starting(
    pc: Pc, pointer: str
) -> None:
    # The launcher runs the fixed folder in this case, and its data stays even with force.
    text = {"missing": str(pc.outside / "gone" / "UniOver"), "relative": "UniOver"}[pointer]
    (pc.base / "location.txt").write_text(text, encoding="utf-8")
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert {"unregister:uniover", "approval-left:False", "entry-left:False"} <= set(pc.calls())
    assert not (pc.base / "launcher.ps1").exists()
    assert (pc.base / "config" / "agent.toml").exists()
    assert "ficou no disco" not in done.stdout


def test_declining_the_question_removes_nothing(pc: Pc) -> None:
    done = pc.run(force=True, decline=True)
    assert done.returncode == 3, done.stdout + done.stderr
    assert not any(c.startswith(("stop:", "unregister:", "cmdkey:")) for c in pc.calls())
    assert {"approval-left:True", "entry-left:True"} <= set(pc.calls())
    assert (pc.base / "config" / "agent.toml").exists()
    assert (pc.base / "launcher.ps1").exists()
    assert (pc.startup / "uniover.lnk").exists()
    assert "AVISO: O UniOver foi removido" not in done.stdout


def test_the_final_notice_says_how_to_leave_the_device_list_after_success(pc: Pc) -> None:
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "AVISO: O UniOver foi removido deste computador." in done.stdout
    assert "Ajustes > Dispositivos" in done.stdout


def test_the_final_notice_says_nothing_was_deleted_after_a_refusal(pc: Pc) -> None:
    done = pc.run(install_dir=pc.outside, force=True)
    assert done.returncode == 2, done.stdout + done.stderr
    assert "AVISO: Nada foi apagado." in done.stdout
    assert f"Detalhes em: {pc.temp}" in done.stdout
    assert "recusada" in pc.detail()


def test_the_windows_questions_are_native_yes_no_boxes_with_no_as_default() -> None:
    text = UNINSTALL.read_text(encoding="ascii")
    assert "MessageBoxW" in text
    assert "0x100" in text  # botao padrao: o segundo (Nao)
    assert "[switch]$NoDialogs" in text


def test_a_missing_install_folder_still_cleans_the_registrations(pc: Pc) -> None:
    pc.base.rename(pc.root / "moved-base")
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not pc.base.exists()
    assert {"unregister:uniover", "approval-left:False", "entry-left:False"} <= set(pc.calls())
    assert not (pc.startup / "uniover.lnk").exists()


def test_a_missing_folder_chosen_by_install_dir_exits_cleanly(pc: Pc) -> None:
    ghost = pc.base / "nao-existe"
    done = pc.run(install_dir=ghost)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not ghost.exists()
    assert (pc.base / "config" / "agent.toml").exists()
    forced = pc.run(install_dir=ghost, force=True)
    assert forced.returncode == 0, forced.stdout + forced.stderr
    assert not ghost.exists()
    assert (pc.outside / "keep.txt").exists()


@pytest.mark.parametrize("force", [False, True])
def test_a_missing_uninstall_entry_and_approval_value_are_not_an_error(pc: Pc, force: bool) -> None:
    done = pc.run(force=force, no_registry=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert {"entry-left:False", "approval-left:False", "unregister:uniover"} <= set(pc.calls())


@pytest.mark.parametrize("force", [False, True])
def test_a_second_run_is_idempotent(pc: Pc, force: bool) -> None:
    (pc.base / "minhas-notas.txt").write_text("minhas", encoding="ascii")
    first = pc.run(force=force)
    assert first.returncode == 0, first.stdout + first.stderr
    pc.log.write_text("", encoding="ascii")
    second = pc.run(force=force)
    assert second.returncode == 0, second.stdout + second.stderr
    assert (pc.base / "minhas-notas.txt").read_text(encoding="ascii") == "minhas"
    assert {"entry-left:False", "approval-left:False"} <= set(pc.calls())
    assert not (pc.startup / "uniover.lnk").exists()
    assert (pc.startup / "UniOver Agente.lnk").exists()


def test_a_second_force_run_after_the_folder_is_gone_exits_cleanly(pc: Pc) -> None:
    assert pc.run(force=True).returncode == 0
    assert not pc.base.exists()
    pc.log.write_text("", encoding="ascii")
    again = pc.run(force=True)
    assert again.returncode == 0, again.stdout + again.stderr
    assert (pc.outside / "keep.txt").exists()


def test_a_junction_as_the_install_dir_is_refused_and_not_followed(pc: Pc) -> None:
    mark_outside(pc)
    link = pc.base / "escolhida"
    junction(link, pc.outside)
    done = pc.run(install_dir=link, force=True)
    assert done.returncode == 2, done.stdout + done.stderr
    assert "link ou junction" in done.stdout
    assert outside_is_intact(pc)
    assert not any(c.startswith(("stop:", "unregister:", "cmdkey:")) for c in pc.calls())


def test_a_junction_in_the_middle_of_the_path_is_refused(pc: Pc) -> None:
    mark_outside(pc)
    (pc.outside / "filho" / "runtime").mkdir(parents=True)
    junction(pc.base / "ponte", pc.outside)
    done = pc.run(install_dir=pc.base / "ponte" / "filho", force=True)
    assert done.returncode == 2, done.stdout + done.stderr
    assert "link ou junction" in done.stdout
    assert (pc.outside / "filho" / "runtime").is_dir()
    assert outside_is_intact(pc)


def test_a_junction_as_the_default_folder_is_refused_and_not_followed(pc: Pc) -> None:
    mark_outside(pc)
    moved = pc.root / "moved-base"
    pc.base.rename(moved)
    junction(pc.base, pc.outside)
    done = pc.run(force=True)
    assert done.returncode == 2, done.stdout + done.stderr
    assert outside_is_intact(pc)
    assert (moved / "config" / "agent.toml").exists()


def test_a_junction_nested_inside_an_owned_folder_is_unlinked_not_followed(pc: Pc) -> None:
    junction(pc.base / "app" / "dados", pc.outside)
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not (pc.base / "app").exists()
    assert (pc.outside / "keep.txt").read_text(encoding="ascii") == "keep"


def test_a_junction_named_like_an_owned_folder_is_unlinked_without_touching_its_target(
    pc: Pc,
) -> None:
    (pc.base / "app" / "tools" / TRAY).unlink()
    (pc.base / "app" / "tools").rmdir()
    (pc.base / "app").rmdir()
    junction(pc.base / "app.staging", pc.outside)
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not (pc.base / "app.staging").exists()
    assert (pc.outside / "keep.txt").read_text(encoding="ascii") == "keep"


def project(folder: Path) -> dict[str, bytes]:
    """A folder of the person with names that the uninstaller also knows."""
    for name in ("app", "config", "runtime", "web", "logs"):
        (folder / name).mkdir(parents=True)
        (folder / name / "mine.txt").write_text("mine", encoding="ascii")
    (folder / "app" / ".version").write_text("1.4.0", encoding="ascii")
    (folder / "location.txt").write_text("mine", encoding="ascii")
    return tree(folder)


@pytest.mark.parametrize("given", ["pointer", "parameter"])
def test_a_project_folder_without_the_mark_of_the_installer_is_kept(pc: Pc, given: str) -> None:
    folder = pc.profile / "Projects" / "site"
    before = project(folder)
    if given == "pointer":
        (pc.base / "location.txt").write_text(str(folder), encoding="utf-8")
    done = pc.run(install_dir=folder if given == "parameter" else None, force=True)
    assert tree(folder) == before
    assert "sem marca de instalacao do UniOver" in done.stdout
    if given == "pointer":
        assert done.returncode == 0, done.stdout + done.stderr
        assert f"A pasta {folder} ficou no disco" in done.stdout
    else:
        assert done.returncode == 2, done.stdout + done.stderr
        assert "AVISO: Nada foi apagado." in done.stdout


@pytest.mark.parametrize("kind", ["junction", "folder"])
@pytest.mark.parametrize("where", ["fixed", "chosen"])
def test_a_folder_exchanged_after_the_check_is_not_emptied(pc: Pc, where: str, kind: str) -> None:
    folder = pc.base
    if where == "chosen":
        folder = pc.profile / "Docs" / "UniOver"
        write_mark(folder)
        (pc.base / "location.txt").write_text(str(folder), encoding="utf-8")
    other = pc.profile / "Other"
    project(other)
    write_mark(other)
    before = tree(other)
    checked = tree(folder)
    pc.extra = {
        "UNIOVER_TEST_SWAP_FOLDER": str(folder),
        "UNIOVER_TEST_SWAP_KIND": kind,
        "UNIOVER_TEST_SWAP": str(other),
    }
    done = pc.run(force=True)
    assert "unregister:uniover" in pc.calls()
    assert tree(other if kind == "junction" else folder) == before
    assert tree(folder.with_name("UniOver.checked")) == checked
    assert done.returncode == 1, done.stdout + done.stderr
    assert "Nada mais foi apagado" in done.stdout


HELD_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$root = $env:UNIOVER_TEST_BASE
$held = Open-OwnedFolder "$root\app"
try { [System.IO.Directory]::Move("$root\app", "$root\moved"); 'moved' } catch { 'held' }
try { [System.IO.Directory]::Move($root, "$root.moved"); 'moved' } catch { 'held' }
$held.Dispose()
[System.IO.Directory]::Move("$root\app", "$root\moved")
New-Item -ItemType Junction -Path "$root\app" -Target "$root\moved" | Out-Null
try { [void](Open-OwnedFolder "$root\app"); 'entered' } catch { 'refused' }
if ($null -eq (Open-OwnedFolder "$root\gone")) { 'absent' }
"""


def test_a_folder_being_emptied_cannot_be_exchanged_and_a_link_is_not_entered(pc: Pc) -> None:
    done = subprocess.run(  # noqa: S603 - system PowerShell over the folder of the test
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", HELD_HARNESS],
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "UNIOVER_TEST_SCRIPT": str(UNINSTALL),
            "UNIOVER_TEST_BASE": str(pc.base),
        },
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["held", "held", "refused", "absent"]


# The whole removal with the windows answered: the service, the tasks and the shortcuts are fakes.
REFUSED_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$NoDialogs = $false
$InstallDir = ''
$ForceRemoveFolder = $false
$CredentialService = 'uniover-agent'
$UninstallKeyName = 'UniOver'
$LogPath = $env:UNIOVER_TEST_LOG
function Show-Box($Text, $Flags, $Kind, $Path, $Notice) {
    Write-Host "notice:$Notice"
    return 6
}
function Get-Service { param($Name, $ErrorAction) [pscustomobject]@{ Name = $Name } }
function Get-NetFirewallRule { }
function Start-Process { Write-Host 'elevated' }
function Get-ScheduledTask {
    param($TaskName, $ErrorAction)
    [pscustomobject]@{ TaskName = $TaskName; Description = 'uniover' }
}
function Stop-ScheduledTask { param($TaskName, $ErrorAction) Write-Host "stop:$TaskName" }
function Unregister-ScheduledTask {
    param($TaskName, $Confirm, $ErrorAction)
    Write-Host "unregister:$TaskName"
}
function Stop-InstalledProcesses { }
function Remove-OwnedShortcuts($Labels) { foreach ($name in $Labels) { Write-Host "label:$name" } }
function Remove-AgentCredentials { }
function Remove-UninstallEntry { }
exit (Invoke-Uninstall)
"""


@pytest.mark.parametrize("anchored", [False, True], ids=["no-agent", "agent-in-the-fixed-folder"])
def test_nothing_of_a_refused_folder_runs_or_names_what_leaves(pc: Pc, anchored: bool) -> None:
    refused = pc.outside / "UniOver"
    for base in (refused, pc.base) if anchored else (refused,):
        _fake_venv(base / "runtime" / "venv")
        (base / "app" / "tools").mkdir(parents=True, exist_ok=True)
        (base / "app" / "pyproject.toml").write_text("x", encoding="ascii")
    names = {"scheduled_task_name": "Backup", "startup_app_name": "Editor"}
    (refused / "app" / "tools" / "windows-startup.json").write_text(
        json.dumps(names), encoding="utf-8"
    )
    (refused / "runtime" / "startup-label.txt").write_text("Notes", encoding="utf-8")
    (pc.base / "location.txt").write_text(str(refused), encoding="utf-8")
    mark = pc.root / "mark.txt"
    done = subprocess.run(  # noqa: S603 - system PowerShell with fakes for what is of the system
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", REFUSED_HARNESS],
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "USERPROFILE": str(pc.profile),
            "LOCALAPPDATA": str(pc.local),
            "APPDATA": str(pc.roaming),
            "UNIOVER_TEST_SCRIPT": str(UNINSTALL),
            "UNIOVER_TEST_LOG": str(pc.log),
            "UNIOVER_TEST_MARK": str(mark),
        },
        timeout=120,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    # Neither folder has anything that may run elevated: the services stay and the notice says so.
    assert not mark.exists()
    said = done.stdout.splitlines()
    assert "elevated" not in said
    assert "sc.exe delete UniOverDesktop" in done.stdout
    assert {"stop:uniover", "unregister:uniover", "label:uniover"} <= set(said)
    assert not {"stop:Backup", "unregister:Backup", "label:Editor", "label:Notes"} & set(said)
