"""The launcher checks a chosen install folder, with the rules of a reinstall, before any start.

The real `launcher.ps1` runs in Windows PowerShell 5.1 with an install in a temporary folder, and
each script it may start only notes which one it is. Another owner, or permissions that cannot be
read, come from a function put in front of the command: changing them for real needs an
administrator.
"""

import json
import os
import subprocess
from pathlib import Path
from typing import NamedTuple

import pytest

from . import support_install_script as installer
from .launcher_isolation import isolated_launcher
from .support import powershell_write_atomic, read_text_retrying

TASKKILL = installer.SYSTEM32 / "taskkill.exe"
pytestmark = installer.pytestmark
short = installer.short

CONFIGURED = "app/tools/run-agent.ps1"
OLDER = "agent-src/tools/run-agent.ps1"
FALLBACK = "run-agent.fallback.ps1"
ABOVE_CAN_CHANGE = "uma pasta acima da instalacao e um link ou esta aberta"

UNREADABLE_OWNER = installer.FOREIGN_OWNER.replace("return $acl", "throw 'ensaio'")
CLOSING_FAILS = UNREADABLE_OWNER.replace("-Name GetAccessControl", "-Name SetAccessControl")
UNREADABLE_PERMISSIONS = "function Get-Acl { Write-Error 'ensaio' }\n"


def install(base: Path, runner: str = CONFIGURED) -> None:
    script = base / runner
    script.parent.mkdir(parents=True, exist_ok=True)
    note = powershell_write_atomic("$env:UNIOVER_TEST_MARKER", f"'{runner}'")
    script.write_text(note + "Start-Sleep -Seconds 120\n", encoding="ascii")
    if runner == CONFIGURED:
        (base / "app" / "pyproject.toml").write_text("[project]\n", encoding="ascii")


def anchor_of(short: Path) -> Path:
    return short / "l" / "UniOver"


def point_to(short: Path, chosen: Path) -> None:
    anchor = anchor_of(short)
    anchor.mkdir(parents=True)
    (anchor / "location.txt").write_text(str(chosen), encoding="utf-8")


class Start(NamedTuple):
    """What the launcher had done before the test ended its tree."""

    code: int | None  # None: the launcher was still there
    script: str  # the script it started, if any
    anchor_log: str
    chosen_log: str


def start(short: Path, chosen: Path, override: str = "") -> Start:
    """Run the launcher until it exits or starts a script, then end what is left of it."""
    wrapper, marker = short / "partida.ps1", short / "started.txt"
    launcher = isolated_launcher(short)
    wrapper.write_text(f"{override}\n& '{launcher}'\nexit $LASTEXITCODE\n", encoding="ascii")
    process = subprocess.Popen(  # noqa: S603 - system PowerShell running the script of the repository
        [
            str(installer.POWERSHELL),
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(wrapper),
        ],
        env=os.environ
        | {
            "LOCALAPPDATA": str(short / "l"),
            "APPDATA": str(short / "a"),
            "UNIOVER_TEST_MARKER": str(marker),
            "UNIOVER_TEST_EXISTING": str(chosen),
        },
        creationflags=0x08000000,
    )
    try:
        for _ in range(600):
            try:
                process.wait(timeout=0.1)
                break
            except subprocess.TimeoutExpired:
                if marker.exists():
                    break
        started = read_text_retrying(marker, encoding="utf-8-sig") if marker.exists() else ""
        # Read before taskkill: the script can die first, and the launcher logs that end.
        return Start(process.poll(), started.strip(), log(anchor_of(short)), log(chosen))
    finally:
        subprocess.run(  # noqa: S603 - system taskkill, only for what the test started
            [str(TASKKILL), "/PID", str(process.pid), "/T", "/F"],
            check=False,
            capture_output=True,
            creationflags=0x08000000,
        )
        process.wait(timeout=10)


def powershell(short: Path, body: str, path: Path) -> str:
    done, out = installer.run(short, body, path=str(path))
    assert done.returncode == 0, done.stderr
    return installer.result(out)


def permissions(short: Path, folder: Path) -> str:
    return powershell(
        short, "Out-Result (Get-Acl -LiteralPath $env:UNIOVER_TEST_PATH).Sddl", folder
    )


def log(base: Path) -> str:
    path = base / "logs" / "supervisor.log"
    return path.read_text(encoding="utf-8") if path.exists() else ""


def assert_refused(short: Path, chosen: Path, outcome: Start) -> None:
    assert (outcome.code, outcome.script) == (1, "")
    anchor = anchor_of(short)
    assert outcome.anchor_log.count("foi recusada") == len(outcome.anchor_log.splitlines()) == 1
    queue = (anchor / "runtime" / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    assert [json.loads(line)["kind"] for line in queue] == ["installation.refused"]
    assert not (chosen / "logs").exists()
    assert not (chosen / "runtime").exists()


def test_the_default_folder_starts_and_keeps_its_permissions(short: Path) -> None:
    anchor = anchor_of(short)
    install(anchor)
    powershell(short, installer.OPEN_FOLDER, anchor)
    before = permissions(short, anchor)
    outcome = start(short, anchor)
    assert (outcome.code, outcome.script) == (None, CONFIGURED)
    assert permissions(short, anchor) == before
    assert outcome.chosen_log == ""


def test_a_folder_closed_by_the_installer_starts_and_stays_as_it_is(short: Path) -> None:
    anchor, chosen = anchor_of(short), short / "Nova" / "UniOver"
    anchor.parent.mkdir()
    done, _ = installer.run(
        short, "Initialize-InstallFolder", anchor=anchor, install_dir=str(chosen)
    )
    assert done.returncode == 0, done.stderr
    install(chosen)
    before = permissions(short, chosen)
    outcome = start(short, chosen)
    assert (outcome.code, outcome.script) == (None, CONFIGURED)
    assert permissions(short, chosen) == before
    assert outcome.chosen_log == ""


def test_an_open_folder_of_this_account_is_closed_and_starts(short: Path) -> None:
    chosen = short / "Antiga" / "UniOver"
    install(chosen)
    point_to(short, chosen)
    powershell(short, installer.OPEN_FOLDER, chosen)
    outcome = start(short, chosen)
    assert (outcome.code, outcome.script) == (None, CONFIGURED)
    installer.protected_only_for_the_owner(short, chosen)


@pytest.mark.parametrize("runner", [CONFIGURED, OLDER, FALLBACK])
@pytest.mark.parametrize(
    "override",
    [installer.FOREIGN_OWNER, UNREADABLE_OWNER, UNREADABLE_PERMISSIONS],
    ids=["another-account", "unreadable-owner", "unreadable-permissions"],
)
def test_nothing_starts_from_a_folder_that_is_refused(
    short: Path, override: str, runner: str
) -> None:
    chosen = short / "Antiga" / "UniOver"
    install(chosen, runner)
    point_to(short, chosen)
    assert_refused(short, chosen, start(short, chosen, override))


def test_nothing_starts_from_an_open_folder_that_cannot_be_closed(short: Path) -> None:
    chosen = short / "Antiga" / "UniOver"
    install(chosen)
    point_to(short, chosen)
    powershell(short, installer.OPEN_FOLDER, chosen)
    assert_refused(short, chosen, start(short, chosen, CLOSING_FAILS))


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_nothing_starts_from_a_folder_that_is_a_link(short: Path, kind: str) -> None:
    chosen, target = short / "links" / "UniOver", short / "alvo"
    powershell(short, installer.linked(chosen, target, kind), target)
    install(chosen)
    point_to(short, chosen)
    assert_refused(short, chosen, start(short, chosen))


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_folder_below_a_link_starts_and_keeps_its_permissions(short: Path, kind: str) -> None:
    link, target = short / "links" / "Antiga", short / "alvo"
    powershell(short, installer.linked(link, target, kind), target)
    chosen = link / "UniOver"
    install(chosen)
    point_to(short, chosen)
    powershell(short, installer.OPEN_FOLDER, chosen)
    before = permissions(short, chosen)
    outcome = start(short, chosen)
    assert (outcome.code, outcome.script) == (None, CONFIGURED)
    logged = outcome.chosen_log
    assert logged.count(ABOVE_CAN_CHANGE) == len(logged.splitlines()) == 1
    assert permissions(short, chosen) == before


@pytest.mark.parametrize(
    "override",
    [installer.FOREIGN_OWNER, UNREADABLE_OWNER, UNREADABLE_PERMISSIONS],
    ids=["another-account", "unreadable-owner", "unreadable-permissions"],
)
def test_nothing_starts_below_a_link_from_a_folder_that_is_refused(
    short: Path, override: str
) -> None:
    link, target = short / "links" / "Antiga", short / "alvo"
    powershell(short, installer.linked(link, target), target)
    chosen = link / "UniOver"
    install(chosen)
    point_to(short, chosen)
    outcome = start(short, chosen, override)
    assert_refused(short, chosen, outcome)
    assert "e um link" not in outcome.anchor_log


def test_an_open_folder_above_a_closed_one_starts_and_is_in_the_log(short: Path) -> None:
    above = short / "Antiga"
    chosen = above / "UniOver"
    install(chosen)
    point_to(short, chosen)
    powershell(short, installer.OPEN_FOLDER, above)
    powershell(short, "Protect-InstallFolder $env:UNIOVER_TEST_PATH", chosen)
    before = permissions(short, above)
    outcome = start(short, chosen)
    assert (outcome.code, outcome.script) == (None, CONFIGURED)
    logged = outcome.chosen_log
    assert logged.count(ABOVE_CAN_CHANGE) == len(logged.splitlines()) == 1
    assert permissions(short, above) == before
