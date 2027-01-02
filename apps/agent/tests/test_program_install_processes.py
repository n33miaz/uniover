# ruff: noqa: E501 - PowerShell scripts as text
"""Uninstall, and which processes of an install the scripts stop or spare.

The functions come from the scripts themselves and run in Windows PowerShell 5.1 against a made-up
list of processes. Nothing is stopped.
"""

import os
import re
import subprocess
from pathlib import Path

import pytest

from .support_uninstall_windows import UNINSTALL, Pc
from .test_installer_swap import INSTALLER, POWERSHELL

LAUNCHER = INSTALLER.with_name("launcher.ps1")

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


PROGRAM_FILES = ("uniover.exe", "uniover.exe.old", "uniover.exe.new")


@pytest.mark.parametrize("force", [False, True])
def test_the_uninstaller_removes_the_program_and_follows_the_rule_for_the_data(
    tmp_path: Path, force: bool
) -> None:
    pc = Pc(tmp_path)
    for name in PROGRAM_FILES:
        (pc.base / name).write_bytes(b"MZ")
    done = pc.run(force=force)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not any((pc.base / name).exists() for name in PROGRAM_FILES)
    assert (pc.base / "config" / "agent.toml").exists() is not force


def stopped(tmp_path: Path, script: Path, body: str) -> set[str]:
    """The processes the functions of `script` would stop, out of a made-up list."""
    wrapper = tmp_path / "stop.ps1"
    wrapper.write_text(
        r"""
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$found = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)
foreach ($function in $found) { Invoke-Expression $function.Extent.Text }
function Get-CimInstance {
    [pscustomobject]@{ ProcessId = 900001; CommandLine = '"C:\a\UniOver\uniover.exe" --run' }
    [pscustomobject]@{ ProcessId = 900002; CommandLine = '"C:\a\UniOver\uniover.exe"' }
    [pscustomobject]@{ ProcessId = 900003; CommandLine = 'powershell.exe -File "C:\a\UniOver\launcher.ps1"' }
    [pscustomobject]@{ ProcessId = 900004; CommandLine = '"C:\other\uniover.exe" --run' }
    [pscustomobject]@{ ProcessId = 900005; CommandLine = '"C:\b\Downloads\uniover.exe"' }
    [pscustomobject]@{ ProcessId = 900006; CommandLine = '"C:\b\Downloads\uniover (1).exe"' }
}
function Stop-ScheduledTask { }
function Start-Sleep { }
function Wait-Process { }
function Stop-Process { param($Id, [switch]$Force) Write-Output ([string]$Id) }
$script:killed = @()
function taskkill.exe { $script:killed += [string]$args[1] }
"""
        + body
        + "\n$script:killed\n",
        encoding="ascii",
    )
    done = subprocess.run(  # noqa: S603 - system PowerShell running the test's own script
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
        env=os.environ | {"UNIOVER_TEST_SCRIPT": str(script)},
    )
    assert done.returncode == 0, done.stderr
    return set(done.stdout.split())


def test_the_uninstaller_stops_the_program_of_this_install_only(tmp_path: Path) -> None:
    call = r"Stop-InstalledProcesses 'C:\a\UniOver'"
    assert stopped(tmp_path, UNINSTALL, call) == {
        "900001",
        "900002",
        "900003",
    }


def process(image: str, line: str) -> str:
    name = image.rpartition("\\")[2]
    return (
        "function Get-CimInstance { [pscustomobject]@{ ProcessId = 900001; "
        f"Name = '{name}'; ExecutablePath = '{image}'; CommandLine = '{line}' }} }}\n"
    )


SHELL = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
SCRIPT_HOST = r"C:\Windows\System32\wscript.exe"


ONLY_MENTIONS = [
    (r"C:\Windows\notepad.exe", r'notepad.exe "{base}\app\README.md"'),
    (r"C:\Code\Code.exe", r'"C:\Code\Code.exe" "{base}\runtime"'),
    (r"C:\Tools\backup.exe", r'backup.exe --from "{base}\uniover.exe" --to D:\copy'),
    (SHELL, r'powershell.exe -File "C:\my\copy.ps1" -From "{base}\app\tools"'),
    (SHELL, r'powershell.exe -Command "Get-Content -Wait {base}\runtime\state.json"'),
    (SCRIPT_HOST, r'wscript.exe //B "C:\my\copy.vbs" "{base}\launcher.vbs"'),
    (r"C:\uv\uv.exe", r'uv.exe run --project "C:\my\tool" tool "{base}\app\x"'),
    (r"C:\a\UniOver2\uniover.exe", r'"C:\a\UniOver2\uniover.exe" --run'),
    (r"{base}\runtime-tools\other.exe", r'"{base}\runtime-tools\other.exe"'),
    # Once the host has something else to run, a later -File or -f belongs to that, not to the host.
    (SHELL, r'powershell.exe C:/my/copy.ps1 -File "{base}\launcher.ps1"'),
    (SHELL, r'powershell.exe -NoProfile Copy-Item -f "{base}\launcher.ps1" D:/copy'),
    (SHELL, r'powershell.exe -com Copy-Item -f "{base}\launcher.ps1" D:/copy'),
    (SHELL, r'powershell.exe C:/my/lint.ps1 -File "{base}\app\tools\run-agent.ps1"'),
]

RUNS_FROM_INSTALL = [
    (r"{base}\uniover.exe", r'"{base}\uniover.exe" --run'),
    (r"{base}\runtime\platform-tools\adb.exe", "adb -L tcp:5037 fork-server server"),
    # The Python of a venv is started by its redirector: another image, the venv path first.
    (r"C:\Python\python.exe", r'"{base}\runtime\venv-abc\Scripts\python.exe" -m x'),
    (r"C:\Python\python.exe", r'"{base}\venv\Scripts\python.exe" -m x'),
    (SHELL, r'powershell.exe -NoProfile -WindowStyle Hidden -File "{base}\launcher.ps1"'),
    (SHELL, r'"' + SHELL + r'" -File "{base}\app.staging\abc\tools\run-agent.ps1"'),
    (SHELL, r'powershell.exe -Sta -File "{base}\app\tools\tray-host.ps1" -StatePath x'),
    (SCRIPT_HOST, r'"' + SCRIPT_HOST + r'" //B //Nologo "{base}\launcher.vbs"'),
    (r"C:\uv\uv.exe", r'"C:\uv\uv.exe" run --project "{base}\app" uniover-agent run'),
    (r"C:\uv\uv.exe", r'uv.exe run --project "{base}\agent-src" uniover-agent run'),
    # Host options that take a value come before -File.
    (SHELL, r'powershell.exe -ep Bypass -w Hidden -v 5.1 -File "{base}\app\a.ps1"'),
    (SHELL, r'pwsh.exe -of Text -wd C:/x -ExecutionPolicy Bypass -f "{base}\app\a.ps1"'),
]
BASES = [r"C:\a\UniOver", r"C:\a b\Uni [Over]"]


def stop_call(script: Path, base: str) -> str:
    """How each script is asked to stop the processes of the install in `base`."""
    if script == UNINSTALL:
        return f"Stop-InstalledProcesses '{base}'"
    if script == LAUNCHER:
        return f"$base = '{base}'\nStop-Leftovers"
    return (
        f"$base = '{base}'; $anchor = 'C:\\z\\UniOver'; $program = \"$anchor\\uniover.exe\"\n"
        "$taskName = 'x'; $previousTaskName = 'x'\nStop-Agent"
    )


def stopped_one(tmp_path: Path, script: Path, base: str, image: str, line: str) -> set[str]:
    body = process(image.replace("{base}", base), line.replace("{base}", base))
    return stopped(tmp_path, script, body + stop_call(script, base))


@pytest.mark.parametrize("script", [UNINSTALL, INSTALLER, LAUNCHER], ids=lambda path: path.stem)
@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("image", "line"), ONLY_MENTIONS)
def test_a_program_that_only_mentions_the_folder_is_spared(
    tmp_path: Path, script: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, script, base, image, line) == set()


@pytest.mark.parametrize(
    ("running", "session", "swept"),
    [
        ("notepad", 1, False),
        ("python", 2, False),
        ("uvicorn", 1, False),
        *((name, 1, True) for name in ("python", "pythonw", "uniover-agent", "uniover", "uv")),
        *((name, 1, True) for name in ("powershell", "pwsh", "wscript", "cscript", "adb")),
    ],
)
def test_the_launcher_reads_every_command_line_only_when_one_can_be_ours(
    tmp_path: Path, running: str, session: int, swept: bool
) -> None:
    body = process(r"C:\Python\python.exe", r'"C:\a\UniOver\runtime\venv\Scripts\python.exe" -m x')
    body += (
        "function Get-Process { param($Id)\n"
        "    $own = [pscustomobject]@{ Id = $PID; SessionId = 1; ProcessName = 'powershell' }\n"
        "    if ($Id) { return $own }\n"
        f"    $own; [pscustomobject]@{{ Id = 900001; SessionId = {session}; ProcessName = '{running}' }} }}\n"
    )
    assert stopped(tmp_path, LAUNCHER, body + stop_call(LAUNCHER, r"C:\a\UniOver")) == (
        {"900001"} if swept else set()
    )


@pytest.mark.parametrize(
    ("folder", "swept"), [(r"C:\a\UniOver", False), (r"C:\a\UniOver\app\tools", True)]
)
def test_the_program_that_opened_the_launcher_does_not_cost_a_sweep(
    tmp_path: Path, folder: str, swept: bool
) -> None:
    body = process(r"C:\Python\python.exe", r'"C:\a\UniOver\runtime\venv\Scripts\python.exe" -m x')
    body += (
        "$anchor = 'C:\\a\\UniOver'\n"
        "function Get-Process { param($Id)\n"
        "    $own = [pscustomobject]@{ Id = $PID; SessionId = 1; ProcessName = 'powershell' }\n"
        "    if ($Id) { return $own }\n"
        "    $own; [pscustomobject]@{ Id = 900001; SessionId = 1; ProcessName = 'uniover';"
        f" Path = '{folder}\\uniover.exe' }} }}\n"
    )
    assert stopped(tmp_path, LAUNCHER, body + stop_call(LAUNCHER, r"C:\a\UniOver")) == (
        {"900001"} if swept else set()
    )


def test_the_launcher_sweeps_when_the_processes_cannot_be_listed(tmp_path: Path) -> None:
    body = process(r"C:\Python\python.exe", r'"C:\a\UniOver\runtime\venv\Scripts\python.exe" -m x')
    body += "function Get-Process { throw 'denied' }\n" + stop_call(LAUNCHER, r"C:\a\UniOver")
    assert stopped(tmp_path, LAUNCHER, body) == {"900001"}


def test_a_reinstall_that_changes_folder_stops_what_runs_in_the_old_one(tmp_path: Path) -> None:
    old = r"D:\data\UniOver"
    body = process(r"C:\Python\python.exe", rf'"{old}\runtime\venv\Scripts\python.exe" -m x')
    body += f"$existingBase = '{old}'\n" + stop_call(INSTALLER, r"C:\z\UniOver")
    assert stopped(tmp_path, INSTALLER, body) == {"900001"}


@pytest.mark.parametrize("script", [UNINSTALL, INSTALLER], ids=lambda path: path.stem)
@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("image", "line"), RUNS_FROM_INSTALL)
def test_everything_this_install_runs_is_stopped(
    tmp_path: Path, script: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, script, base, image, line) == {"900001"}


# What opens the launcher, or is the launcher: stopping one of these would take the new one down.
STARTS_THE_LAUNCHER = [
    (r"{base}\uniover.exe", r'"{base}\uniover.exe" --run'),
    (SHELL, r'powershell.exe -File "{base}\launcher.ps1"'),
    (SCRIPT_HOST, r'wscript.exe //B "{base}\launcher.vbs"'),
]


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(
    ("image", "line"),
    [case for case in RUNS_FROM_INSTALL if not re.search(r"(uniover\.exe|launcher\.)", case[1])],
)
def test_the_launcher_stops_every_leftover_agent(
    tmp_path: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, LAUNCHER, base, image, line) == {"900001"}


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("image", "line"), STARTS_THE_LAUNCHER)
def test_the_launcher_spares_what_starts_it(
    tmp_path: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, LAUNCHER, base, image, line) == set()


@pytest.mark.parametrize(
    ("options", "expected"),
    [("$Package = 'agent.zip'", {"900001"}), ("$Uninstall = $true", {"900001"}), ("", set())],
)
def test_the_install_script_spares_the_window_in_the_default_folder(
    tmp_path: Path, options: str, expected: set[str]
) -> None:
    """Data and program in the same folder: the program is under `$base` too."""
    base = r"C:\a\UniOver"
    body = f"""
$base = '{base}'; $anchor = '{base}'; $program = '{base}\\uniover.exe'
$taskName = 'x'; $previousTaskName = 'x'
{options}
Stop-Agent
"""
    window = process(rf"{base}\uniover.exe", rf'"{base}\uniover.exe"')
    assert stopped(tmp_path, INSTALLER, window + body) == set()
    agent = process(rf"{base}\uniover.exe", rf'"{base}\uniover.exe" --run')
    assert stopped(tmp_path, INSTALLER, agent + body) == expected


@pytest.mark.parametrize(
    ("options", "expected"),
    [
        # An install by the program, data in another folder: the window (no --run) stays open.
        ("$Package = 'agent.zip'", {"900001", "900003"}),
        ("$Uninstall = $true", {"900001", "900003"}),
        ("", set()),
    ],
)
def test_the_install_script_stops_the_program_and_never_its_window(
    tmp_path: Path, options: str, expected: set[str]
) -> None:
    body = rf"""
$base = 'D:\data'; $anchor = 'C:\a\UniOver'; $program = 'C:\a\UniOver\uniover.exe'
$taskName = 'x'; $previousTaskName = 'x'
{options}
Stop-Agent
"""
    assert stopped(tmp_path, INSTALLER, body) == expected
