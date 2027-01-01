"""A step that fails, a removal and a file held open: what is left and what the service does."""

import sys

import pytest

from uniover_agent.adapters import presence_elevation

from .support_unlock_step import (
    NEXT_KEY,
    OLD,
    WEAK_KEY,
    Pc,
    _users_masks,
    pc_fixture,  # noqa: F401 - the `pc` fixture
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")


@pytest.mark.parametrize("previous", [True, False], ids=["rotation", "first-time"])
@pytest.mark.parametrize("fail", ["move", "open-after-move", "start", "silent", "open-before-load"])
def test_a_failure_leaves_the_previous_state(pc: Pc, fail: str, previous: bool) -> None:
    before = None
    if previous:
        # Written by the step itself, so the rollback has its access list to bring back.
        assert pc.run("set") == "ok"
        pc.file.write_text(OLD, encoding="ascii")
        before = (pc.file.stat().st_ino, presence_elevation._read_security(pc.file))
    result = pc.run("set", keys=(NEXT_KEY,), fail=fail)
    assert result.startswith("failed: a protecao pedida para a tela de bloqueio NAO esta ligada")
    if previous:
        # The very same file, with its own access list: never a trusted copy of an untrusted one.
        assert pc.file.read_text(encoding="ascii") == OLD
        assert (pc.file.stat().st_ino, presence_elevation._read_security(pc.file)) == before
        assert _users_masks(pc.file) == []
        assert result.endswith("o arquivo anterior foi mantido")
        assert pc.names == {"logs", "unlock.json"}
    else:
        assert result.endswith("nenhum arquivo ficou")
        assert pc.names == {"logs"}
    assert pc.services[-2:] == ["stop", "start"]


def test_a_service_that_was_stopped_stays_stopped_after_a_failure(pc: Pc) -> None:
    assert "NAO esta ligada" in pc.run("set", fail="was-stopped")
    assert pc.services == ["stop", "start", "stop"]


def test_the_helper_log_is_followed_across_a_rotation(pc: Pc) -> None:
    # Full enough that the helper's first line moves the old log away.
    log = pc.data / "logs" / "desktop-helper.log"
    log.write_text("unlock.json recusado: old line\n" + "x" * 999_990 + "\n", encoding="ascii")
    assert pc.run("set") == "ok"
    assert log.with_name("desktop-helper.log.1").exists()


def test_removing_the_keys_restarts_the_helper_without_the_file(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("clear") == "ok"
    assert pc.names == {"logs"}
    assert pc.services == ["stop", "start"]


def test_a_removal_the_helper_does_not_confirm_puts_the_file_back(pc: Pc) -> None:
    assert pc.run("set") == "ok"
    pc.file.write_text(OLD, encoding="ascii")
    assert "NAO foi desligada" in pc.run("clear", fail="silent")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert _users_masks(pc.file) == []
    assert pc.names == {"logs", "unlock.json"}


@pytest.mark.parametrize("step", ["set", "clear"])
def test_a_file_held_by_a_reader_stays_and_the_step_can_be_retried(pc: Pc, step: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    with pc.file.open("rb"):
        result = pc.run(step, keys=(NEXT_KEY,))
        assert "em uso por outro programa; tente de novo" in result
        assert result.endswith("o arquivo anterior foi mantido")
        assert pc.file.read_text(encoding="ascii") == OLD
        assert pc.names == {"logs", "unlock.json"}
        assert pc.services[-2:] == ["stop", "start"]
    assert pc.run(step, keys=(NEXT_KEY,)) == "ok"
    assert pc.names == ({"logs", "unlock.json"} if step == "set" else {"logs"})


@pytest.mark.parametrize("after", ["set", "clear", "install"])
def test_a_failed_restoration_keeps_the_helper_stopped_until_the_file_is_back(
    pc: Pc, after: str
) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("clear", fail="hold-previous")
    assert result.endswith("o estado anterior NAO voltou por inteiro; o servico ficou parado")
    assert pc.services == ["stop", "start", "stop"]
    # Without the file the helper has no lock, so a reboot must not start it either.
    assert "autostart: disabled" in pc.calls
    assert pc.names == {"logs", "unlock.json.previous"}
    # The only good copy goes back in place before anything else, even if the next step fails.
    failed = pc.run(after, keys=(WEAK_KEY,), fail="runtime" if after == "install" else "start")
    assert failed.startswith("failed: ")
    assert pc.calls[1] == "autostart: delayed-auto"
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}


def test_a_new_file_that_cannot_be_undone_keeps_the_helper_stopped(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", keys=(NEXT_KEY,), fail="hold-new")
    assert result.endswith("o estado anterior NAO voltou por inteiro; o servico ficou parado")
    assert pc.services == ["stop", "start", "stop"]
    assert (pc.data / "unlock.json.previous").read_text(encoding="ascii") == OLD
    # A file is in place, so the lock stays on after a reboot.
    assert "autostart: disabled" not in pc.calls


@pytest.mark.parametrize(
    ("fail", "report"),
    [
        ("no-stop", "o servico NAO parou"),
        ("hold-previous-no-disable", "o servico AINDA sobe com o Windows, sem a trava"),
    ],
)
def test_a_rollback_that_leaves_the_service_unsafe_says_so(pc: Pc, fail: str, report: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("clear", fail=fail)
    assert result.endswith(f"o estado anterior NAO voltou por inteiro; {report}")
    assert pc.services == ["stop", "start", "stop"]


def test_a_brief_reader_does_not_stop_the_restoration(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("clear", fail="hold-previous-briefly")
    assert result.endswith("o arquivo anterior foi mantido")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start", "stop", "start"]


def test_a_helper_that_never_becomes_ready_fails_the_unlock_step(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", keys=(NEXT_KEY,), fail="no-pipe")
    assert result.startswith("failed: ")
    assert "o ajudante nao confirmou a leitura" in result
    assert pc.file.read_text(encoding="ascii") == OLD
