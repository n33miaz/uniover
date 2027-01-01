"""The administrator step for real: a real request, `%ProgramFiles%` and a real service.

Only for a disposable Windows machine whose account is an administrator that Windows does not ask
(the `agent-windows-elevated` job). Anywhere else, or with a UniOver service present, it skips.
"""

import asyncio
import ctypes
import json
import os
import shutil
import subprocess
import sys
import uuid
import zipfile
from base64 import b64decode, b64encode
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters import elevated_inputs
from uniover_agent.adapters.elevated_inputs import COMMAND_LIMIT, EXIT_CHANGED
from uniover_agent.adapters.presence_elevation import ShellElevator, powershell_path
from uniover_agent.adapters.unlock_candidates import UnlockCandidates
from uniover_agent.composition import presence, secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.ports.presence import ElevationResult

AGENT = Path(__file__).resolve().parents[1]
SERVICES = ("UniOverDesktop", "UniOverPresence")
ADMINS, SYSTEM = "S-1-5-32-544", "S-1-5-18"
# Read while loading: each test then sees a temporary one (`conftest.py`).
LOCAL_DATA = os.environ.get("LOCALAPPDATA", "")


def _blocked() -> str:
    """Why these tests cannot run here, or nothing."""
    if sys.platform != "win32" or os.environ.get("UNIOVER_ELEVATED_CI") != "1":
        return "only in the elevated Windows job"
    if not ctypes.windll.shell32.IsUserAnAdmin():
        return "needs an elevated account"
    from uniover_agent.adapters.windows_service import query_state  # noqa: PLC0415

    present = [name for name in SERVICES if query_state(name) != "not_installed"]
    return f"already installed here: {present}" if present else ""


BLOCKED = _blocked()
pytestmark = pytest.mark.skipif(bool(BLOCKED), reason=BLOCKED or "can run")


def _programs() -> Path:
    return Path(os.environ["ProgramFiles"]) / "UniOver"


def _powershell(text: str, *, timeout: float = 100) -> subprocess.CompletedProcess[str]:
    encoded = b64encode(text.encode("utf-16-le")).decode()
    return subprocess.run(  # noqa: S603 - the system PowerShell with the test's own text
        [str(powershell_path()), "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        capture_output=True,
        text=True,
        check=False,
        timeout=timeout,
        env={k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"},
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


@pytest.fixture
def source(monkeypatch: pytest.MonkeyPatch) -> Path:
    """The agent of this checkout where the installer puts it: under the local data of the account.

    A folder of pytest carries an owner rights entry that the step refuses. It stays there at the
    end: the machine is disposable."""
    root = Path(LOCAL_DATA) / f"uniover test {uuid.uuid4().hex[:8]}" / "app"
    (root / "src").mkdir(parents=True)
    shutil.copytree(AGENT / "src" / "uniover_agent", root / "src" / "uniover_agent")
    shutil.copytree(AGENT / "tools", root / "tools")
    for name in ("pyproject.toml", "uv.lock", "README.md"):
        if (AGENT / name).exists():
            shutil.copy2(AGENT / name, root / name)
    found = shutil.which("uv")
    assert found
    shutil.copy2(os.path.realpath(found), root / "uv.exe")
    monkeypatch.setenv("UNIOVER_APP_DIR", str(root))
    monkeypatch.setenv("UV", str(root / "uv.exe"))
    monkeypatch.setattr(presence, "find_uv", lambda: str(root / "uv.exe"))
    return root


async def _no_candidates() -> UnlockCandidates | None:
    return None


def _step(folder: Path, body: str, name: str = "install-desktop.ps1") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    script = folder / name
    script.write_text(body, encoding="ascii")
    return script


@pytest.mark.parametrize("size", ["short", "longest"])
def test_a_request_starts_and_returns_the_code_of_the_script(tmp_path: Path, size: str) -> None:
    script = _step(tmp_path / "tools", "param([string]$Fill)\nexit 7\n")
    fill = ""
    if size == "longest":
        # Each character of the value takes 32 / 9 characters of the command.
        room = COMMAND_LIMIT - _length(script, "") - 100
        fill = "x" * (room * 9 // 32)
        assert COMMAND_LIMIT - 400 < _length(script, fill) <= COMMAND_LIMIT
    result = ShellElevator().run(script, ["-Fill", fill])
    assert result.exit_code == 7
    assert not (_programs() / "elevated").exists()


def _length(script: Path, fill: str) -> int:
    data = elevated_inputs.step_data(script, (), ["-Fill", fill])
    return len(elevated_inputs.pinned_parameters(data).split()[-1])


@pytest.fixture
def standard_user() -> Iterator[str]:
    """The SID of an account without any privilege, made for this test."""
    name = "uniover-test"
    made = _powershell(
        "$ErrorActionPreference = 'Stop'\n"
        "$text = [Guid]::NewGuid().ToString() + 'aA1!'\n"
        "$word = ConvertTo-SecureString $text -AsPlainText -Force\n"
        f"(New-LocalUser -Name '{name}' -Password $word).SID.Value\n"
    )
    assert made.returncode == 0, made.stderr
    yield made.stdout.strip()
    _powershell(f"Remove-LocalUser -Name '{name}'\n")


def test_only_administrators_can_write_where_the_copies_run(
    tmp_path: Path, standard_user: str
) -> None:
    report = tmp_path / "report.json"
    script = _step(
        tmp_path / "tools",
        "param([string]$Report)\n"
        "$all = foreach ($path in $PSScriptRoot, (Split-Path $PSScriptRoot), $PSCommandPath) {\n"
        "    $acl = (Get-Item -LiteralPath $path).GetAccessControl()\n"
        "    $sid = [Security.Principal.SecurityIdentifier]\n"
        "    @{ path = $path; owner = $acl.GetOwner($sid).Value\n"
        "        sids = @($acl.GetAccessRules($true, $true, $sid) |\n"
        "            ForEach-Object { $_.IdentityReference.Value }) }\n"
        "}\n"
        "[IO.File]::WriteAllText($Report, (ConvertTo-Json @($all) -Depth 4))\nexit 0\n",
    )
    assert ShellElevator().run(script, ["-Report", str(report)]).outcome == "ok"
    seen = json.loads(report.read_text(encoding="utf-8"))
    assert len(seen) == 3
    for entry in seen:
        assert Path(entry["path"]).is_relative_to(_programs() / "elevated")
        assert entry["owner"] == ADMINS
        assert set(entry["sids"]) == {ADMINS, SYSTEM}
        assert standard_user not in entry["sids"]


def test_both_sides_agree_on_the_digest_of_the_real_code(source: Path) -> None:
    def quoted(path: Path) -> str:
        return "'" + str(path).replace("'", "''") + "'"

    app = source.parent / "copied app"
    app.mkdir()
    script = quoted(source / "tools" / "install-presence.ps1")
    done = _powershell(
        f"Set-ExecutionPolicy Bypass -Scope Process -Force\n"
        f". {script} -Action install -Source {quoted(source)}\n"
        f"Copy-AgentCode {quoted(app)}\n"
        f"Get-InputsDigest {quoted(app)}\n"
    )
    assert done.stdout.strip() == elevated_inputs.inputs_digest(source)


def _append(path: Path) -> None:
    with path.open("ab") as handle:
        handle.write(b"\n")


CHANGES: dict[str, Callable[[Path], None]] = {
    "script": lambda root: _append(root / "tools" / "install-presence.ps1"),
    "code": lambda root: _append(root / "src" / "uniover_agent" / "main.py"),
    "extra": lambda root: _append(root / "src" / "uniover_agent" / "extra.py"),
    "lock": lambda root: _append(root / "uv.lock"),
}


@pytest.mark.parametrize("change", CHANGES)
async def test_files_that_changed_during_the_request_install_nothing(
    source: Path, change: str, capsys: pytest.CaptureFixture[str]
) -> None:
    ended: list[int | None] = []

    class Late:
        """Windows shows its question after the command was built: the files change there."""

        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            shell = ShellElevator(secure_desktop.ELEVATED_SCRIPTS)
            build = shell._parameters

            def parameters(script: Path, arguments: list[str]) -> str:
                line = build(script, arguments)
                CHANGES[change](source)
                return line

            shell._parameters = parameters  # type: ignore[method-assign]
            result = shell.run(script, arguments)
            ended.append(result.exit_code)
            return result

    assert await secure_desktop.install(elevator=Late(), load=_no_candidates) == EXIT_FAILURE
    assert ended == [EXIT_CHANGED]
    assert elevated_inputs.CHANGED_TEXT in capsys.readouterr().err
    assert secure_desktop._service_state() == "not_installed"
    assert not _programs().exists()


def _service() -> dict[str, str]:
    done = _powershell(
        "Get-CimInstance Win32_Service -Filter \"Name='UniOverDesktop'\" |\n"
        "    Select-Object StartName, PathName, State | ConvertTo-Json\n"
    )
    found: dict[str, str] = json.loads(done.stdout)
    return found


@pytest.mark.parametrize("requester", ["same", "other"])
async def test_the_service_is_installed_and_removed(
    source: Path,
    requester: str,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    if requester == "other":
        sid: str = request.getfixturevalue("standard_user")
        monkeypatch.setattr(secure_desktop, "_requester_sid", lambda: sid)
        # Not the published `uv`: the step downloads that one and never runs this file.
        (source / "uv.exe").write_bytes(b"not a program")
    cache = source / "src" / "uniover_agent" / "__pycache__"
    cache.mkdir(exist_ok=True)
    (cache / "planted.cpython-314.pyc").write_bytes(b"bytecode")
    program = _programs() / "desktop"
    try:
        assert await secure_desktop.install(load=_no_candidates) == EXIT_OK, _log_tail()
        service = _service()
        assert service["StartName"] == "LocalSystem"
        assert service["State"] == "Running"
        assert service["PathName"].startswith(f'"{program}')
        assert not list(program.rglob("planted*"))
        assert not (program / "temp").exists()
        for name in secure_desktop.ELEVATED_SCRIPTS:
            installed = program / "app" / "tools" / name
            assert installed.read_bytes() == (AGENT / "tools" / name).read_bytes()
    finally:
        # Nothing of the folder of the account takes part in the removal.
        shutil.rmtree(source / "tools")
        removed = await secure_desktop.uninstall()
    assert removed == EXIT_OK, _log_tail()
    assert secure_desktop._service_state() == "not_installed"
    assert not _programs().exists()


def _log_tail() -> str:
    path = secure_desktop._install_log()
    if not path.exists():
        return "no log"
    return "\n".join(path.read_text(encoding="utf-8", errors="replace").splitlines()[-12:])


REMOVAL_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$ast = [Management.Automation.Language.Parser]::ParseFile('SCRIPT', [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
foreach ($found in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($found.Extent.Text))
}
New-Service -Name 'UniOverPresence' -BinaryPathName 'C:\none.exe' -StartupType Manual | Out-Null
$result = Remove-SystemParts
ConvertTo-Json $result -Compress
"""


async def test_the_removal_of_uniover_takes_the_services_through_the_protected_copy(
    source: Path,
) -> None:
    assert await secure_desktop.install(load=_no_candidates) == EXIT_OK, _log_tail()
    # Nothing of the folder of the account takes part.
    shutil.rmtree(source / "tools")
    script = AGENT / "tools" / "uninstall-windows.ps1"
    done = _powershell(REMOVAL_HARNESS.replace("'SCRIPT'", f"'{script}'"), timeout=300)
    assert done.returncode == 0, done.stderr
    result = json.loads(done.stdout.strip().splitlines()[-1])
    assert (result["Services"], result["InUse"]) == ([], False), result
    assert result["Lines"] == ["Servicos do UniOver removidos: UniOverPresence, UniOverDesktop."]
    from uniover_agent.adapters.windows_service import query_state  # noqa: PLC0415

    assert {query_state(name) for name in SERVICES} == {"not_installed"}, _log_tail()
    assert not _programs().exists()


def test_the_plan_of_the_installer_carries_the_same_step(
    source: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert asyncio.run(secure_desktop.plan(load=_no_candidates)) == EXIT_OK
    line = capsys.readouterr().out.strip().removeprefix(secure_desktop.PLAN_PREFIX)
    step = json.loads(b64decode(line))
    assert set(step["Hashes"]) == set(secure_desktop.ELEVATED_SCRIPTS)
    assert step["InputsDigest"] == elevated_inputs.inputs_digest(source)


# The functions of the installer over the package, from the question to the agent to the end of the
# administrator step. No system setting is asked for: only the service.
INSTALLER_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$ast = [Management.Automation.Language.Parser]::ParseFile('SCRIPT', [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
$names = 'Get-Sha256', 'Get-PackageBytes', 'Get-ReleaseInputs', 'Get-DesktopPlan', 'Invoke-Native',
    'Get-AdministratorCommand', 'Set-SystemSettings', 'Send-PresenceHandoff'
foreach ($found in $ast.FindAll({ param($n) $n -is $kind -and $names -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($found.Extent.Text))
}
function Write-InstallLog([string]$Message) { [Console]::Error.WriteLine($Message) }
Add-Type -AssemblyName System.IO.Compression
$Package = 'PACKAGE'
$source = 'INSTALLED'
$AdministratorWaitSeconds = 300
$env:UV_PROJECT_ENVIRONMENT = 'ENVIRONMENT'
$memory = New-Object IO.MemoryStream(, (Get-PackageBytes))
$script:releaseInputs = Get-ReleaseInputs (New-Object IO.Compression.ZipArchive($memory))
$plan = Get-DesktopPlan 'UV'
if (-not $plan) { throw 'no plan' }
Set-SystemSettings '' @() $plan | Out-Null
$script:desktopLine
"""


@pytest.mark.parametrize("changed", ["", "tools/install-desktop.ps1", "src/uniover_agent/main.py"])
def test_the_installer_installs_only_what_its_package_brings(
    source: Path, tmp_path: Path, changed: str
) -> None:
    package = tmp_path / "agent.zip"
    with zipfile.ZipFile(package, "w") as bundle:
        for path in source.rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                name = path.relative_to(source).as_posix()
                bundle.write(path, f"uniover-abc/apps/agent/{name}")
    if changed:
        # Before the agent answers: the values that come with its answer match the changed file.
        _append(source / changed)
    text = INSTALLER_HARNESS
    for old, new in {
        "SCRIPT": AGENT / "tools" / "install-windows.ps1",
        "PACKAGE": package,
        "INSTALLED": source,
        "ENVIRONMENT": sys.prefix,
        "UV": source / "uv.exe",
    }.items():
        text = text.replace(f"'{old}'", f"'{new}'")
    done = _powershell(text, timeout=330)
    try:
        if changed:
            assert "nada dele foi instalado" in done.stdout, done.stderr
            assert secure_desktop._service_state() == "not_installed"
            assert not _programs().exists()
        else:
            assert "funciona tambem na tela de bloqueio" in done.stdout, done.stderr + _log_tail()
            assert _service()["State"] == "Running"
    finally:
        if secure_desktop._service_state() != "not_installed":
            assert asyncio.run(secure_desktop.uninstall()) == EXIT_OK, _log_tail()
