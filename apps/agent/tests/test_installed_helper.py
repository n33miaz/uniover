"""An installed lock screen helper with other code is noticed; "older" is told only when proven."""

import ast
import logging
import shutil
from collections.abc import Iterable
from functools import cache
from pathlib import Path

import pytest

from uniover_agent.adapters.installed_helper import (
    HELPER_CHANGE_FILE,
    HELPER_CODE,
    HELPER_DIFFERENT_MESSAGE,
    HELPER_MESSAGE,
    HELPER_SCRIPTS,
    HelperChange,
    helper_change,
)
from uniover_agent.composition import secure_desktop

AGENT = Path(__file__).parents[1]
WINDOWS_PART = "uniover_agent/adapters/secure_desktop_windows.py"
COMPOSITION = "uniover_agent.composition.secure_desktop"
INSTALL = "uniover-agent secure-desktop install"
# Listed although the helper runs nothing from it: `pc_windows` loads it in the elevated process.
LOADED_ONLY = {"uniover_agent/adapters/pc_window_targets.py"}
# Imported by a listed module and left out: nothing reached from `run_service` or `run_helper`
# runs their code, which the test of the list proves.
_COMMANDS = "used by the agent and by the install and status commands, not by the helper"
_PC_CONTROL = "used by the agent's PC control and screen readings, not by the helper"
NOT_COUNTED = {
    **dict.fromkeys(
        (
            "uniover_agent/adapters/elevated_inputs.py",
            "uniover_agent/adapters/installation.py",
            "uniover_agent/adapters/installed_helper.py",
            "uniover_agent/adapters/maintenance_signals.py",
            "uniover_agent/adapters/prelogon_state.py",
            "uniover_agent/adapters/presence_files.py",
            "uniover_agent/adapters/presence_pipe.py",
            "uniover_agent/adapters/unlock_candidates.py",
            "uniover_agent/adapters/update_basics.py",
            "uniover_agent/composition/prelogon_credential.py",
            "uniover_agent/composition/presence.py",
            "uniover_agent/composition/secure_desktop_lock_state.py",
            "uniover_agent/config.py",
            "uniover_agent/core/presence_service.py",
            "uniover_agent/ports/presence.py",
        ),
        _COMMANDS,
    ),
    **dict.fromkeys(
        (
            "uniover_agent/adapters/pc_held_record.py",
            "uniover_agent/adapters/pc_input_guard.py",
            "uniover_agent/adapters/pc_lid_windows.py",
            "uniover_agent/adapters/pc_readings.py",
            "uniover_agent/adapters/pc_screen_monitors.py",
            "uniover_agent/core/pc/absolute.py",
        ),
        _PC_CONTROL,
    ),
}


def _module_file(module: str) -> Path | None:
    base = (AGENT / "src").joinpath(*module.split("."))
    return next((p for p in (base.with_suffix(".py"), base / "__init__.py") if p.is_file()), None)


@cache
def _module_names(
    module: str,
) -> tuple[dict[str, list[ast.stmt]], dict[str, tuple[str, str | None]]]:
    """What a module defines at its top level, and what it imports (anywhere) from the agent: the
    module and the name in it, or `None` when the name is a whole module."""
    path = _module_file(module)
    assert path is not None, module
    tree = ast.parse(path.read_text(encoding="utf-8"))
    defined: dict[str, list[ast.stmt]] = {}

    def define(nodes: Iterable[ast.AST]) -> None:
        for node in nodes:
            if isinstance(node, ast.If | ast.Try | ast.With):
                define(ast.iter_child_nodes(node))
            elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                defined.setdefault(node.name, []).append(node)
            elif isinstance(node, ast.Assign | ast.AnnAssign):
                for target in node.targets if isinstance(node, ast.Assign) else [node.target]:
                    for part in ast.walk(target):
                        if isinstance(part, ast.Name):
                            defined.setdefault(part.id, []).append(node)

    define(tree.body)
    imported: dict[str, tuple[str, str | None]] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):  # the walk below only follows `from ... import`
            assert not any(alias.name.startswith("uniover_agent") for alias in node.names), module
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, module
            if node.module is None or not node.module.startswith("uniover_agent"):
                continue
            for alias in node.names:
                whole = f"{node.module}.{alias.name}"
                found = (whole, None) if _module_file(whole) else (node.module, alias.name)
                imported[alias.asname or alias.name] = found
    return defined, imported


def _uses(module: str, name: str) -> Iterable[tuple[str, str | None]]:
    """What the code of one top-level name uses, in its module and in the ones it imports."""
    defined, imported = _module_names(module)
    parts = [part for top in defined[name] for part in ast.walk(top)]
    owners = set()
    for part in parts:
        if isinstance(part, ast.Attribute) and isinstance(part.value, ast.Name):
            owner = imported.get(part.value.id)
            if owner is not None and owner[1] is None:  # `module.name`: only that name
                owners.add(id(part.value))
                yield owner[0], part.attr
    for part in parts:
        if isinstance(part, ast.Name) and id(part) not in owners:
            if part.id in defined:
                yield module, part.id
            elif part.id in imported:
                yield imported[part.id]


def _code_run_from(*entries: tuple[str, str | None]) -> set[str]:
    """The files with code that the entries reach. A module that is only loaded, because a part the
    helper never runs imports it, does not count; one passed around as a value counts whole."""
    seen: set[tuple[str, str | None]] = set()
    pending = list(entries)
    while pending:
        item = pending.pop()
        if item in seen:
            continue
        seen.add(item)
        module, name = item
        defined, imported = _module_names(module)
        if name is None:
            pending += [(module, each) for each in defined]
        elif name in defined:
            pending += _uses(module, name)
        elif name in imported:
            pending.append(imported[name])
    files = {_module_file(module) for module, _ in seen}
    return {path.relative_to(AGENT / "src").as_posix() for path in files if path is not None}


def test_the_list_has_every_module_the_helper_runs() -> None:
    run = _code_run_from((COMPOSITION, "run_service"), (COMPOSITION, "run_helper"))
    assert WINDOWS_PART in run
    assert sorted(set(HELPER_CODE) - LOADED_ONLY) == sorted(run)


def _imported_files(name: str) -> set[str]:
    """The files of the agent that one file imports, at the top or inside a function."""
    _, imported = _module_names(name.removesuffix(".py").replace("/", "."))
    files = (_module_file(module) for module, _ in imported.values())
    return {path.relative_to(AGENT / "src").as_posix() for path in files if path is not None}


def test_every_import_of_a_listed_module_is_listed_or_explained() -> None:
    imported = set().union(*(_imported_files(name) for name in HELPER_CODE))
    missing = sorted(imported - set(HELPER_CODE) - set(NOT_COUNTED))
    assert not missing, f"imported, and neither listed nor explained: {missing}"


@pytest.fixture
def app(tmp_path: Path) -> Path:
    """The protected copy, as `install-presence.ps1` leaves it."""
    app = tmp_path / "app"
    for name in HELPER_CODE:
        (app / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(AGENT / "src" / name, app / name)
    (app / "tools").mkdir()
    for name in HELPER_SCRIPTS:
        shutil.copyfile(AGENT / "tools" / name, app / "tools" / name)
    return app


def _version(folder: Path, version: str) -> None:
    folder.mkdir(exist_ok=True)
    text = f'[project]\nname = "uniover-agent"\nversion = "{version}"\n'
    (folder / "pyproject.toml").write_text(text, encoding="utf-8")


@pytest.fixture
def agent(tmp_path: Path) -> Path:
    """This agent's code, with a version of its own."""
    agent = tmp_path / "agent"
    _version(agent, "0.10.0")
    for name in HELPER_CODE:
        (agent / "src" / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(AGENT / "src" / name, agent / "src" / name)
    (agent / "tools").mkdir()
    for name in HELPER_SCRIPTS:
        shutil.copyfile(AGENT / "tools" / name, agent / "tools" / name)
    return agent


@pytest.mark.parametrize("version", [None, "0.9.9", "0.10.0", "0.11.0"])
def test_a_copy_with_the_same_code_is_up_to_date(
    agent: Path, app: Path, version: str | None
) -> None:
    if version is not None:
        _version(app, version)
    assert helper_change(agent, app) is None


@pytest.mark.parametrize("name", [*HELPER_CODE, *(f"tools/{name}" for name in HELPER_SCRIPTS)])
@pytest.mark.parametrize("gone", [True, False])
def test_a_copy_with_other_code_and_no_version_is_only_different(
    app: Path, name: str, gone: bool
) -> None:
    if gone:
        (app / name).unlink()
    else:
        (app / name).write_text("# another code\n", encoding="utf-8")
    change = helper_change(AGENT, app)
    assert change is not None
    assert not change.older


@pytest.mark.parametrize(
    ("version", "older"),
    [
        ("0.9.9", True),  # by number, not by text
        ("0.10.0", False),
        ("0.10.1", False),  # the agent went back
        ("1.0.0", False),
        ("0.9", False),
        ("0.9.9rc1", False),
        ("", False),
    ],
)
def test_older_is_told_only_when_the_versions_prove_it(
    agent: Path, app: Path, version: str, older: bool
) -> None:
    (app / WINDOWS_PART).write_text("# another code\n", encoding="utf-8")
    _version(app, version)
    change = helper_change(agent, app)
    assert change is not None
    assert change.older is older
    assert (INSTALL in change.message) is older


@pytest.mark.parametrize("text", ["", "[project", "project = 1", "[project]\nversion = 1", "\xff"])
def test_an_unreadable_version_proves_nothing(agent: Path, app: Path, text: str) -> None:
    (app / WINDOWS_PART).write_text("# another code\n", encoding="utf-8")
    (app / "pyproject.toml").write_bytes(text.encode("latin-1"))
    change = helper_change(agent, app)
    assert change is not None
    assert not change.older


def test_nothing_installed_or_an_unreadable_agent_says_nothing(app: Path, tmp_path: Path) -> None:
    assert helper_change(AGENT, tmp_path / "missing") is None
    assert helper_change(tmp_path / "missing", app) is None


@pytest.mark.parametrize(
    ("version", "message"), [("0.9.0", HELPER_MESSAGE), ("0.11.0", HELPER_DIFFERENT_MESSAGE)]
)
async def test_the_check_leaves_the_note_for_the_tray_and_logs_it_once(  # noqa: PLR0913, PLR0917
    agent: Path,
    app: Path,
    tmp_path: Path,
    version: str,
    message: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING, logger="uniover_agent")
    monkeypatch.setattr(secure_desktop, "agent_source_dir", lambda: agent)
    monkeypatch.setattr(secure_desktop, "_installed_app", lambda: app)
    _version(app, version)
    note = tmp_path / "runtime" / HELPER_CHANGE_FILE
    old = (app / WINDOWS_PART).read_bytes()
    (app / WINDOWS_PART).write_bytes(b"# another code\n")
    for _ in range(2):
        await secure_desktop.check_helper(note.parent)
    change = helper_change(agent, app)
    assert change is not None
    assert note.read_text(encoding="ascii") == change.note
    assert HelperChange.from_note(change.note) == change
    assert [record.getMessage() for record in caplog.records] == [message]
    (app / WINDOWS_PART).write_bytes(old)  # installed again
    await secure_desktop.check_helper(note.parent)
    assert not note.exists()


@pytest.mark.parametrize("older", [True, False, None])
def test_the_status_says_to_install_again_only_over_older_code(
    older: bool | None, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    change = None if older is None else HelperChange("a" * 64, older=older)
    monkeypatch.setattr(secure_desktop, "_service_state", lambda: "running")
    monkeypatch.setattr(secure_desktop, "_helper_change", lambda: change)
    secure_desktop.status()
    out = capsys.readouterr().out
    assert (HELPER_MESSAGE in out) is (older is True)
    assert (HELPER_DIFFERENT_MESSAGE in out) is (older is False)
    assert (INSTALL in out) is (older is True)


async def test_the_watch_checks_the_helper_and_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[str] = []

    async def helper(_runtime: Path) -> None:
        asked.append("helper")

    async def lock(_runtime: Path) -> None:
        asked.append("lock")

    monkeypatch.setattr(secure_desktop, "check_helper", helper)
    monkeypatch.setattr(secure_desktop, "check_lock", lock)
    await secure_desktop.check_desktop(tmp_path)
    assert asked == ["helper", "lock"]
