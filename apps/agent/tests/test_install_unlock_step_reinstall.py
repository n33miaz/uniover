"""What a reinstall, an update of the service and an uninstall do to `unlock.json`."""

import sys

import pytest

from uniover_agent.adapters import presence_elevation

from . import support_unlock_step as support
from .support_unlock_step import (
    ADMINS,
    OLD,
    OWNER_RIGHTS,
    SYSTEM,
    USERS,
    Pc,
    _icacls,
    _install_log,
    _refusal,
    _users_masks,
    _write_with_old_access,
    pc_fixture,  # noqa: F401 - the `pc` fixture
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")


def test_uninstall_with_a_file_held_removes_the_rest_and_can_be_run_again(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    key, helper_log = pc.data / "session-4242.key", pc.data / "logs" / "desktop-helper.log"
    leftover = pc.data / "unlock.json.previous"
    for path in (key, helper_log, leftover):
        path.write_text("x", encoding="ascii")
    program = pc.root / "pf" / "UniOver" / "desktop"
    (program / "app").mkdir()
    (program / "app" / "main.py").write_text("x", encoding="ascii")
    with pc.file.open("rb"), helper_log.open("rb"):
        result = pc.run("uninstall")
        assert result.startswith("failed: ")
        assert "rode a remocao de novo" in result
        assert pc.file.read_text(encoding="ascii") == OLD
        assert not program.exists()
        assert pc.names == {"logs", "unlock.json"}
        for path in (pc.file, helper_log):
            assert str(path) in result
            assert f"nao consegui apagar {path}: " in _install_log(pc)
    assert pc.run("uninstall") == "ok"
    assert not pc.data.exists()


def test_uninstall_keeps_the_file_while_the_service_does_not_stop(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("uninstall", fail="never-stops") == "failed: the service did not stop"
    assert pc.file.read_text(encoding="ascii") == OLD


@pytest.mark.parametrize("fail", ["", "restarted"])
def test_uninstall_removes_the_file_only_with_the_service_stopped(pc: Pc, fail: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("uninstall", fail=fail) == "ok"
    assert "lock goes: Stopped" in pc.calls
    assert "lock goes: Running" not in pc.calls


def test_a_reinstall_closes_an_old_file_to_users_and_changes_nothing_else(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_with_old_access(pc.file)
    leftover = pc.data / "unlock.json.previous"
    _write_with_old_access(leftover)
    before = (pc.file.stat().st_ino, pc.file.stat().st_mtime_ns)
    old = presence_elevation._read_security(pc.file)
    # A reader that is already there does not get in the way.
    with pc.file.open("rb"):
        assert pc.run("install") == "ok"
    assert pc.file.read_text(encoding="ascii") == OLD
    assert (pc.file.stat().st_ino, pc.file.stat().st_mtime_ns) == before
    new = presence_elevation._read_security(pc.file)
    assert new.owner == old.owner
    assert sorted(new.grants) == sorted(grant for grant in old.grants if grant[0] != USERS)
    assert _users_masks(leftover) == []
    assert _refusal(pc, monkeypatch) is None


def test_a_reinstall_does_not_make_a_file_users_could_change_trusted(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_with_old_access(pc.file, users="M")
    before = presence_elevation._read_security(pc.file)
    assert pc.run("install") == "ok"
    assert presence_elevation._read_security(pc.file) == before
    assert f"{pc.file} continua como estava: " in _install_log(pc)
    assert _refusal(pc, monkeypatch) is not None


def test_a_reinstall_that_cannot_close_the_file_keeps_the_lock_and_says_so(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    # Nobody, not even the owner, may change this access list.
    rules = [f"*{OWNER_RIGHTS}:(RX)", f"*{USERS}:(R)"]
    # An elevated runner creates the file with explicit rules of these two, which stay when
    # inheritance goes. Removed first, while this account may still change the list.
    _icacls(pc.file, "/remove:g", f"*{SYSTEM}", f"*{ADMINS}")
    _icacls(pc.file, "/inheritance:r", "/grant:r", *rules)
    before = presence_elevation._read_security(pc.file)
    assert {sid for sid, _mask in before.grants} == {OWNER_RIGHTS, USERS}
    assert pc.run("install") == "ok"
    assert pc.file.read_text(encoding="ascii") == OLD
    assert presence_elevation._read_security(pc.file) == before
    assert f"{pc.file} continua como estava: " in _install_log(pc)


@pytest.mark.parametrize("fail", ["", "runtime"], ids=["installed", "failed"])
@pytest.mark.parametrize("pinned", [True, False], ids=["pinned", "not-pinned"])
def test_a_reinstall_neither_creates_nor_changes_the_file(pc: Pc, pinned: bool, fail: str) -> None:
    if pinned:
        pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("install", fail=fail) == ("failed: the runtime failed" if fail else "ok")
    assert pc.file.exists() is pinned
    if pinned:
        assert pc.file.read_text(encoding="ascii") == OLD


def test_a_failed_first_install_does_not_drop_a_file_left_there(pc: Pc) -> None:
    # Without a registered service the rollback cleans the known data files.
    pc.file.write_text(OLD, encoding="ascii")
    script = support.HARNESS.replace("return $Binary }", "return $null }")
    assert script != support.HARNESS
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(support, "HARNESS", script)
        assert pc.run("install", fail="runtime") == "failed: the runtime failed"
    assert pc.file.read_text(encoding="ascii") == OLD


def test_uninstall_removes_the_file_and_its_leftovers(pc: Pc) -> None:
    for name in ("unlock.json", "unlock.json.new", "unlock.json.previous"):
        (pc.data / name).write_text(OLD, encoding="ascii")
    assert pc.run("uninstall") == "ok"


def test_an_install_with_a_console_user_waits_for_the_helper(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    assert "ajudante da tela de bloqueio no ar" in _install_log(pc)


def test_an_install_that_fails_keeps_the_ordinary_failure(pc: Pc) -> None:
    assert pc.run("install", fail="runtime") == "failed: the runtime failed"
    assert pc.code == 0  # the script then ends with 1


@pytest.mark.parametrize("console", ["none", "unknown"])
def test_an_install_without_a_known_console_user_only_logs_it(pc: Pc, console: str) -> None:
    pc.extra["UNIOVER_TEST_CONSOLE"] = console
    assert pc.run("install", fail="no-pipe") == "ok"
    assert "ajudante da tela de bloqueio nao visto" in _install_log(pc)
