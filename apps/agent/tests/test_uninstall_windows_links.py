"""Links e pastas trocadas no desinstalador do Windows: nunca sao seguidos."""

import os
import subprocess
import sys

import pytest

from .support_install_folders import write_mark
from .support_uninstall_windows import (
    POWERSHELL,
    TRAY,
    UNINSTALL,
    Pc,
    junction,
    mark_outside,
    outside_is_intact,
    pc,
    project,
    tree,
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

__all__ = ["pc"]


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
