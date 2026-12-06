"""Bordas da trava de instância única: nomes, arquivo de trava, falhas de E/S e repetição."""

import ctypes
import os
import re
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters import single_instance
from uniover_agent.adapters.single_instance import LOCK_FILE, acquire, acquire_slug, mutex_name


@pytest.fixture(autouse=True)
def isolated_held(monkeypatch: pytest.MonkeyPatch) -> dict[str, object]:
    held: dict[str, object] = {}
    monkeypatch.setattr(single_instance, "_held", held)
    return held


def lock_path(base: Path) -> Path:
    return base / "runtime" / LOCK_FILE


def alive_pids(monkeypatch: pytest.MonkeyPatch, alive: set[int]) -> list[int]:
    asked: list[int] = []

    def fake(pid: int) -> bool:
        asked.append(pid)
        return pid in alive

    monkeypatch.setattr(single_instance, "process_alive", fake)
    return asked


# --- nomes -------------------------------------------------------------------------------------


def test_mutex_names_have_a_fixed_shape(tmp_path: Path) -> None:
    assert re.fullmatch(r"Local\\UniOver-Agent-[0-9a-f]{16}", mutex_name(tmp_path))
    assert re.fullmatch(
        r"Local\\UniOver-AgentSlug-[0-9a-f]{16}", single_instance.slug_mutex_name("x")
    )


def test_the_slug_name_ignores_only_outer_whitespace_and_case() -> None:
    name = single_instance.slug_mutex_name
    assert name("") == name("   ") == name("\t\n")
    assert name("pc casa") != name("pc  casa")
    assert name("PC-Casa") == name("\tpc-casa\n")
    assert name("pc-casa") != name("pc-casa-")


def test_the_slug_name_accepts_non_ascii_and_very_long_identities() -> None:
    name = single_instance.slug_mutex_name
    assert name("máquina-ção") == name("MÁQUINA-ÇÃO")
    assert len(name("a" * 100_000)) == len(name("a"))


def test_the_installation_name_does_not_depend_on_whether_the_folder_exists(
    tmp_path: Path,
) -> None:
    missing = tmp_path / "ainda-nao-existe"
    before = mutex_name(missing)
    missing.mkdir()
    assert mutex_name(missing) == before


def test_the_installation_name_collapses_dot_segments(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    assert mutex_name(tmp_path / "a" / ".." / "a") == mutex_name(tmp_path / "a")


# --- arquivo de trava: o dono -------------------------------------------------------------------


@pytest.mark.parametrize("content", ["", "   \n", "0", "abc", "12abc", "1.5", "\x00"])
def test_a_lockfile_without_a_usable_owner_is_replaced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: str
) -> None:
    asked = alive_pids(monkeypatch, set())
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text(content, encoding="ascii")

    assert single_instance._acquire_lockfile(lock) is True

    assert lock.read_text(encoding="ascii") == str(os.getpid())
    assert asked == []  # dono 0 nem chega a ser consultado


def test_a_lockfile_with_non_ascii_bytes_is_replaced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alive_pids(monkeypatch, set())
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_bytes(b"\xff\xfe123")

    assert single_instance._acquire_lockfile(lock) is True
    assert lock.read_text(encoding="ascii") == str(os.getpid())


def test_a_negative_owner_is_looked_up_and_found_dead(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = alive_pids(monkeypatch, set())
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("-7", encoding="ascii")

    assert single_instance._acquire_lockfile(lock) is True
    assert asked == [-7]


def test_the_owner_may_have_whitespace_around_the_number(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = alive_pids(monkeypatch, {4321})
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_bytes(b"  4321\r\n")

    assert single_instance._acquire_lockfile(lock) is False
    assert asked == [4321]
    assert lock.read_bytes() == b"  4321\r\n"  # a trava de quem vive não é tocada


def test_a_live_owner_is_never_displaced_no_matter_how_often_we_ask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alive_pids(monkeypatch, {99})
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("99", encoding="ascii")

    assert [single_instance._acquire_lockfile(lock) for _ in range(5)] == [False] * 5
    assert lock.read_text(encoding="ascii") == "99"


# --- arquivo de trava: criação e repetição ------------------------------------------------------


def test_the_lockfile_creates_missing_parent_folders(tmp_path: Path) -> None:
    lock = tmp_path / "um" / "dois" / "runtime" / LOCK_FILE

    assert single_instance._acquire_lockfile(lock) is True

    assert lock.read_text(encoding="ascii") == str(os.getpid())
    assert single_instance._held[str(lock)] == lock


def test_the_lockfile_gives_up_after_exactly_two_attempts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dono morto, mas outro processo recria o arquivo toda vez: não há laço infinito."""
    alive_pids(monkeypatch, set())
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("5", encoding="ascii")
    calls: list[str] = []

    def always_exists(path: object, flags: int) -> int:
        calls.append(str(path))
        raise FileExistsError

    monkeypatch.setattr(os, "open", always_exists)

    assert single_instance._acquire_lockfile(lock) is False
    assert len(calls) == 2
    assert not lock.exists()  # a última tentativa já havia removido o arquivo velho


def test_the_lockfile_taken_by_a_competitor_between_unlink_and_retry_is_respected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alive_pids(monkeypatch, {777})
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("5", encoding="ascii")
    real_unlink = Path.unlink

    def unlink_then_competitor_wins(self: Path, missing_ok: bool = False) -> None:
        real_unlink(self, missing_ok=missing_ok)
        self.write_text("777", encoding="ascii")

    monkeypatch.setattr(Path, "unlink", unlink_then_competitor_wins)

    assert single_instance._acquire_lockfile(lock) is False
    assert lock.read_text(encoding="ascii") == "777"


def test_acquire_on_the_lockfile_path_is_idempotent_within_the_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    assert [acquire(tmp_path) for _ in range(4)] == [True] * 4

    assert lock_path(tmp_path).read_text(encoding="ascii") == str(os.getpid())
    assert list(single_instance._held) == [str(lock_path(tmp_path))]


def test_the_bare_lockfile_call_does_not_recognise_its_own_pid_on_a_second_call(
    tmp_path: Path,
) -> None:
    """Quem repete a chamada é `acquire`, que consulta `_held` antes; a função crua se barra."""
    lock = lock_path(tmp_path)

    assert single_instance._acquire_lockfile(lock) is True
    assert single_instance._acquire_lockfile(lock) is False


def test_acquire_uses_the_installation_base_when_none_is_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(single_instance, "installation_base", lambda: tmp_path / "padrao")

    assert acquire() is True

    assert lock_path(tmp_path / "padrao").is_file()


def test_the_lock_of_one_installation_does_not_cover_another(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    alive_pids(monkeypatch, {os.getpid()})
    assert acquire(tmp_path / "um") is True
    lock_path(tmp_path / "dois").parent.mkdir(parents=True)
    lock_path(tmp_path / "dois").write_text(str(os.getpid()), encoding="ascii")

    assert acquire(tmp_path / "um") is True  # já era nossa
    assert acquire(tmp_path / "dois") is False  # de um processo vivo que não está em `_held`


# --- falhas de leitura e escrita ----------------------------------------------------------------


def test_an_unreadable_lockfile_is_treated_as_ownerless_and_replaced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = alive_pids(monkeypatch, {4242})
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("4242", encoding="ascii")
    real_read = Path.read_text

    def deny(self: Path, *args: object, **kwargs: object) -> str:
        if self == lock:
            raise PermissionError("negado")
        return real_read(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "read_text", deny)

    assert single_instance._acquire_lockfile(lock) is True
    assert asked == []


def test_a_failure_removing_the_stale_lockfile_lets_the_agent_run_anyway(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    alive_pids(monkeypatch, set())
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("5", encoding="ascii")

    def fail(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError("sem permissão")

    monkeypatch.setattr(Path, "unlink", fail)

    with pytest.raises(PermissionError):
        single_instance._acquire_lockfile(lock)
    assert acquire(tmp_path) is True  # o agente não fica fora do ar por causa da trava
    assert single_instance._held == {}


def test_a_failure_creating_the_runtime_folder_lets_the_agent_run_anyway(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    (tmp_path / "runtime").write_text("sou um arquivo", encoding="utf-8")

    assert acquire(tmp_path) is True

    assert single_instance._held == {}
    assert (tmp_path / "runtime").is_file()


def test_a_failure_writing_the_owner_is_reported_and_leaves_no_registered_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    def fail_write(descriptor: int, mode: str, **kwargs: object) -> object:
        os.close(descriptor)
        raise OSError("disco cheio")

    monkeypatch.setattr(os, "fdopen", fail_write)

    assert acquire(tmp_path) is True  # falha de E/S não derruba o agente
    assert single_instance._held == {}
    assert lock_path(tmp_path).read_text(encoding="ascii") == ""  # fica um arquivo vazio


def test_the_file_left_empty_by_a_failed_write_is_taken_over_by_the_next_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    lock = lock_path(tmp_path)
    lock.parent.mkdir()
    lock.write_text("", encoding="ascii")

    assert acquire(tmp_path) is True

    assert lock.read_text(encoding="ascii") == str(os.getpid())
    assert str(lock) in single_instance._held


# --- plataforma e `acquire` -------------------------------------------------------------------


def test_acquire_on_windows_returns_what_the_mutex_says(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    names: list[str] = []
    answers = iter([False, True])

    def fake(name: str) -> bool:
        names.append(name)
        return next(answers)

    monkeypatch.setattr(single_instance, "_acquire_windows", fake)

    assert acquire(tmp_path) is False
    assert acquire(tmp_path) is True
    assert names == [mutex_name(tmp_path)] * 2
    assert not lock_path(tmp_path).exists()  # no Windows nenhum arquivo é criado


def test_acquire_on_windows_survives_an_os_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    def boom(name: str) -> bool:
        raise OSError("sem kernel32")

    monkeypatch.setattr(single_instance, "_acquire_windows", boom)

    assert acquire(tmp_path) is True


def test_a_name_already_held_short_circuits_before_any_system_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    single_instance._held[mutex_name(tmp_path)] = object()

    def forbidden(name: str) -> bool:
        raise AssertionError("não devia consultar o sistema")

    monkeypatch.setattr(single_instance, "_acquire_windows", forbidden)

    assert acquire(tmp_path) is True


def test_acquire_slug_outside_windows_always_succeeds_and_holds_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    assert acquire_slug("pc") is True
    assert acquire_slug("pc") is True
    assert acquire_slug("") is True
    assert single_instance._held == {}


def test_acquire_slug_on_windows_relays_refusal_and_does_not_remember_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    answers = iter([False, False, True])
    monkeypatch.setattr(single_instance, "_acquire_windows", lambda name: next(answers))

    assert acquire_slug("pc") is False
    assert acquire_slug("pc") is False  # recusa não vira trava
    assert acquire_slug("pc") is True


def test_acquire_slug_survives_an_os_error_and_respects_a_held_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    def boom(name: str) -> bool:
        raise OSError

    monkeypatch.setattr(single_instance, "_acquire_windows", boom)
    assert acquire_slug("pc") is True

    single_instance._held[single_instance.slug_mutex_name("pc")] = object()
    monkeypatch.setattr(single_instance, "_acquire_windows", lambda name: False)
    assert acquire_slug("  PC ") is True  # mesma identidade escrita de outro jeito


# --- mutex do Windows (com o kernel32 trocado) -------------------------------------------------


def fake_kernel32(monkeypatch: pytest.MonkeyPatch, *, handle: int, last_error: int) -> MagicMock:
    kernel32 = MagicMock()
    kernel32.CreateMutexW.return_value = handle
    monkeypatch.setattr(ctypes, "WinDLL", lambda *args, **kwargs: kernel32, raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: last_error, raising=False)
    return kernel32


@pytest.mark.skipif(sys.platform != "win32", reason="mutex nomeado do Windows")
def test_an_existing_mutex_is_refused_and_its_handle_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32 = fake_kernel32(monkeypatch, handle=1234, last_error=183)

    assert single_instance._acquire_windows("Local\\x") is False

    kernel32.CloseHandle.assert_called_once_with(1234)
    assert single_instance._held == {}


@pytest.mark.skipif(sys.platform != "win32", reason="mutex nomeado do Windows")
def test_a_fresh_mutex_is_kept_open_for_the_life_of_the_process(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32 = fake_kernel32(monkeypatch, handle=1234, last_error=0)

    assert single_instance._acquire_windows("Local\\x") is True

    kernel32.CloseHandle.assert_not_called()
    assert single_instance._held == {"Local\\x": 1234}


@pytest.mark.skipif(sys.platform != "win32", reason="mutex nomeado do Windows")
@pytest.mark.parametrize(("error", "expected"), [(5, False), (4, True), (0, True), (6, True)])
def test_a_null_handle_only_means_taken_when_access_is_denied(
    monkeypatch: pytest.MonkeyPatch, error: int, expected: bool
) -> None:
    fake_kernel32(monkeypatch, handle=0, last_error=error)

    assert single_instance._acquire_windows("Local\\x") is expected
    assert single_instance._held == {}
