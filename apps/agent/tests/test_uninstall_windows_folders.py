"""Windows uninstaller: which folders may lose items, and what stays in them."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from .support_install_folders import FOLDER_CASES, FolderCase, write_mark
from .support_uninstall_windows import (
    CMD,
    POWERSHELL,
    TRAY,
    UNINSTALL,
    Pc,
    pc,
    project,
    tree,
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

__all__ = ["pc"]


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
