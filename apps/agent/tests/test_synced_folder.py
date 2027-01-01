"""Nothing runs from a folder that a cloud client keeps in sync.

Whoever can write to such a folder from another device changes its files here, and the access list
of this computer does not stop it. The installer uses the fixed folder instead, and the launcher
starts nothing from there. Both run for real in Windows PowerShell 5.1, in temporary folders, below
a sync root registered with Windows.
"""

from pathlib import Path

import pytest

from . import support_install_script as installer
from .support_install_folders import cloud_folder
from .test_launcher_folder import (
    CONFIGURED,
    FALLBACK,
    OLDER,
    assert_refused,
    install,
    log,
    permissions,
    point_to,
    powershell,
    start,
)

pytestmark = installer.pytestmark
short = installer.short

# The folder the cloud client marks: one above the install, the install, or only one beside it.
MARKED = pytest.mark.parametrize(
    "marked", ["d/Nuvem", "d/Nuvem/UniOver", "d/Nuvem/Outra"], ids=["above", "itself", "beside"]
)
SYNCED = "sincronizada com a nuvem"

LINKS = r"""
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in $programs, "$programs\Startup") {
    [void](New-Item -ItemType Directory -Path $folder -Force)
    foreach ($item in @(@('uniover', $inside), @('Outro', 'C:\outra\app\tools\tray-open.vbs'))) {
        $link = $shell.CreateShortcut("$folder\$($item[0]).lnk")
        $link.TargetPath = "$env:SystemRoot\System32\wscript.exe"
        $link.Arguments = '"' + $item[1] + '"'
        if ($folder -like '*\Startup') {
            $link.TargetPath = $item[1].Replace('tray-open.vbs', 'uniover.exe')
            $link.Arguments = '--tray'
        }
        $link.Save()
    }
}
"""
PROGRAMS = Path("a/Microsoft/Windows/Start Menu/Programs")


def add_shortcuts(short: Path, chosen: Path) -> None:
    """What the supervisor leaves in the menu and at sign-in, beside one of another program."""
    names = f"$programs = '{short / PROGRAMS}'\n$inside = '{chosen}\\app\\tools\\tray-open.vbs'\n"
    powershell(short, names + LINKS, short)


def shortcuts(short: Path) -> set[str]:
    programs = short / PROGRAMS
    return {path.relative_to(programs).as_posix() for path in programs.rglob("*.lnk")}


def files(folder: Path) -> set[str]:
    return {path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file()}


@pytest.mark.parametrize("runner", [CONFIGURED, OLDER, FALLBACK])
@MARKED
def test_the_launcher_starts_nothing_from_a_synced_folder(
    short: Path, marked: str, runner: str
) -> None:
    chosen = short / "d" / "Nuvem" / "UniOver"
    with cloud_folder(short / marked):
        install(chosen, runner)
        point_to(short, chosen)
        before = permissions(short, chosen)
        assert_refused(short, chosen, start(short, chosen))
        assert permissions(short, chosen) == before
    assert SYNCED in log(short / "l" / "UniOver")


@pytest.mark.parametrize("runner", [CONFIGURED, FALLBACK])
def test_the_launcher_starts_nothing_from_a_synced_folder_behind_a_link(
    short: Path, runner: str
) -> None:
    link, target = short / "links" / "Antiga", short / "d" / "Nuvem" / "Pasta"
    with cloud_folder(short / "d" / "Nuvem" / "Outra"):
        powershell(short, installer.linked(link, target), target)
        chosen = link / "UniOver"
        install(chosen, runner)
        point_to(short, chosen)
        assert_refused(short, chosen, start(short, chosen))
    assert SYNCED in log(short / "l" / "UniOver")


def test_the_launcher_removes_the_shortcuts_that_open_a_synced_folder(short: Path) -> None:
    chosen = short / "d" / "Nuvem" / "UniOver"
    with cloud_folder(short / "d" / "Nuvem" / "Outra"):
        install(chosen)
        point_to(short, chosen)
        add_shortcuts(short, chosen)
        assert_refused(short, chosen, start(short, chosen))
    assert shortcuts(short) == {"Outro.lnk", "Startup/Outro.lnk"}


def test_the_launcher_keeps_the_shortcuts_of_a_folder_with_a_longer_name(short: Path) -> None:
    chosen, beside = short / "d" / "Nuvem" / "UniOver", short / "d" / "Nuvem" / "UniOver2"
    with cloud_folder(short / "d" / "Nuvem" / "Outra"):
        install(chosen)
        point_to(short, chosen)
        add_shortcuts(short, beside)
        for name in ("uniover.lnk", "Startup/uniover.lnk"):
            link = short / PROGRAMS / name
            link.rename(link.with_name("Vizinho.lnk"))
        add_shortcuts(short, chosen)
        assert_refused(short, chosen, start(short, chosen))
    kept = {"Outro.lnk", "Vizinho.lnk"}
    assert shortcuts(short) == kept | {f"Startup/{name}" for name in kept}


@MARKED
def test_a_first_install_in_a_synced_folder_uses_the_fixed_one(short: Path, marked: str) -> None:
    anchor, asked = short / "fixa", short / "d" / "Nuvem"
    with cloud_folder(short / marked):
        before = {path.name for path in asked.iterdir()}
        body = "Initialize-InstallFolder; Out-Result $base"
        done, out = installer.run(short, body, anchor=anchor, install_dir=str(asked))
        assert done.returncode == 0, done.stderr
        assert installer.result(out) == str(anchor)
        assert {path.name for path in asked.iterdir()} == before
        assert files(asked) == set()
    assert not (anchor / "location.txt").exists()
    assert SYNCED in done.stdout
    assert SYNCED in (anchor / "logs" / "instalacao.log").read_text(encoding="utf-8")


REINSTALL = r"""
$env:APPDATA = $env:UNIOVER_TEST_PATH
Set-Layout $existingBase
$script:stopped = @()
function Stop-Agent { $script:stopped += "$existingBase|$(Test-Path -LiteralPath $pointerFile)" }
Initialize-InstallFolder
Out-Result ((@($base, $existingBase) + $script:stopped) -join "`n")
"""


@MARKED
def test_a_reinstall_leaves_a_synced_folder_for_the_fixed_one(short: Path, marked: str) -> None:
    anchor, existing = short / "l" / "UniOver", short / "d" / "Nuvem" / "UniOver"
    with cloud_folder(short / marked):
        install(existing)
        (existing / "config").mkdir()
        (existing / "config" / "agent.toml").write_text("agent_id = 'x'\n", encoding="ascii")
        point_to(short, existing)
        add_shortcuts(short, existing)
        before = files(existing), permissions(short, existing)
        done, out = installer.run(
            short, REINSTALL, anchor=anchor, existing=existing, path=str(short / "a")
        )
        assert done.returncode == 0, done.stderr
        assert installer.result(out).split("\n") == [str(anchor), "", f"{existing}|True"]
        assert (files(existing), permissions(short, existing)) == before
    assert files(anchor) == {"logs/instalacao.log"}
    assert SYNCED in (anchor / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert shortcuts(short) == {"Outro.lnk", "Startup/Outro.lnk"}


def test_the_install_stops_when_the_fixed_folder_is_synced(short: Path) -> None:
    anchor = short / "d" / "Nuvem" / "UniOver"
    with cloud_folder(short / "d" / "Nuvem" / "Outra"):
        done, out = installer.run(short, installer.ATTEMPT, anchor=anchor)
        assert done.returncode == 0, done.stderr
        assert SYNCED in installer.result(out)


def test_a_folder_out_of_the_cloud_is_not_synced(short: Path) -> None:
    link, target, missing = short / "links" / "Antiga", short / "alvo", short / "nova" / "UniOver"
    body = installer.linked(link, target) + (
        f"Out-Result (@('{short}', '{link}', '{missing}', 'C:\\') "
        "| ForEach-Object { Test-SyncedFolder $_ })"
    )
    with cloud_folder(short / "d" / "Nuvem" / "Outra"):
        done, out = installer.run(short, body)
    assert done.returncode == 0, done.stderr
    assert installer.result(out) == "False False False False"
