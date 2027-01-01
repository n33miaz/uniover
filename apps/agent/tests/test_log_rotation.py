"""Rodízio do registro com o arquivo preso por outro descritor (no Windows isso impede renomear)."""

import logging
import os
import shutil
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters import log_rotation
from uniover_agent.adapters.agent_log_file import UPDATE_HEADER, FileLogSource
from uniover_agent.adapters.log_offload import OffloadHandler
from uniover_agent.composition.system import configure_logging, log_file_for

_LIMIT = 1_000_000


@pytest.fixture
def restore_logging() -> Iterator[None]:
    yield
    configure_logging("WARNING")


def _write(count: int, prefix: str = "registro") -> list[str]:
    log = logging.getLogger("uniover_agent.teste_rodizio")
    marks = [f"{prefix}-{index:04d}" for index in range(count)]
    for mark in marks:
        log.warning(mark)
    for handler in logging.getLogger().handlers:
        assert isinstance(handler, OffloadHandler)
        assert handler.drain()
    return marks


def _everything(folder: Path) -> str:
    return "".join(
        item.read_text(encoding="utf-8", errors="replace") for item in sorted(folder.iterdir())
    )


def _hold(path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Fora do Windows um descritor aberto não impede renomear: imita a recusa."""
    if sys.platform == "win32":
        return
    for name in ("rename", "replace"):
        real = getattr(os, name)

        def refuse(source: str, target: str, *, _real: Callable[..., None] = real) -> None:
            if Path(source) == path:
                raise PermissionError(13, "arquivo em uso")
            _real(source, target)

        monkeypatch.setattr(os, name, refuse)


def test_held_log_keeps_every_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restore_logging: None
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x" * (_LIMIT - 200) + "\n", encoding="utf-8")
    (tmp_path / "agent.log.1").write_text("copia anterior\n", encoding="utf-8")
    with path.open("a", encoding="utf-8"):
        _hold(path, monkeypatch)
        configure_logging("INFO", str(path))
        marks = _write(50)

    text = _everything(tmp_path)
    assert [mark for mark in marks if mark not in text] == []
    assert "copia anterior" in text


def test_held_log_stays_bounded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restore_logging: None
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x" * (4 * _LIMIT - 200) + "\n", encoding="utf-8")
    with path.open("a", encoding="utf-8"):
        _hold(path, monkeypatch)
        configure_logging("INFO", str(path))
        marks = _write(50)

        assert path.stat().st_size < _LIMIT

    text = _everything(tmp_path)
    assert [mark for mark in marks if mark not in text] == []


def _fail_copy(monkeypatch: pytest.MonkeyPatch, *, partial: bytes = b"") -> list[str]:
    """Every copy fails, as on a full disk, after writing `partial` to the destination."""
    attempts: list[str] = []

    def fail(source: str, target: str) -> None:
        attempts.append(target)
        if partial:
            Path(target).write_bytes(partial)
        raise OSError(28, "no space left on device")

    monkeypatch.setattr(shutil, "copyfile", fail)
    return attempts


def test_log_is_not_emptied_when_the_copy_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restore_logging: None
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x" * (4 * _LIMIT) + "\n", encoding="utf-8")
    with path.open("a", encoding="utf-8"):
        _hold(path, monkeypatch)
        attempts = _fail_copy(monkeypatch)
        configure_logging("INFO", str(path))
        marks = _write(50)

    text = path.read_text(encoding="utf-8")
    assert text.startswith("x" * (4 * _LIMIT))
    assert [mark for mark in marks if mark not in text] == []
    # The next attempt waits for RETRY_SECONDS.
    assert len(attempts) == 1


def test_log_is_copied_on_a_later_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restore_logging: None
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x" * (4 * _LIMIT) + "\n", encoding="utf-8")
    monkeypatch.setattr(log_rotation, "RETRY_SECONDS", 0.0)
    real = shutil.copyfile
    with path.open("a", encoding="utf-8"):
        _hold(path, monkeypatch)
        _fail_copy(monkeypatch)
        configure_logging("INFO", str(path))
        _write(1, "before")
        monkeypatch.setattr(shutil, "copyfile", real)
        _write(1, "after")

    assert path.stat().st_size < _LIMIT
    assert (tmp_path / "agent.log.1").read_text(encoding="utf-8").startswith("xxx")


def test_log_at_the_absolute_ceiling_is_emptied_without_a_copy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restore_logging: None
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x" * (8 * _LIMIT) + "\n", encoding="utf-8")
    with path.open("a", encoding="utf-8"):
        _hold(path, monkeypatch)
        _fail_copy(monkeypatch)
        configure_logging("INFO", str(path))
        marks = _write(50)

        assert path.stat().st_size < _LIMIT

    text = path.read_text(encoding="utf-8")
    assert [mark for mark in marks if mark not in text] == []


def test_copy_cut_in_the_middle_keeps_the_former_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restore_logging: None
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x" * (4 * _LIMIT) + "\n", encoding="utf-8")
    (tmp_path / "agent.log.1").write_text("former backup\n", encoding="utf-8")
    with path.open("a", encoding="utf-8"):
        _hold(path, monkeypatch)
        _fail_copy(monkeypatch, partial=b"xxx")
        configure_logging("INFO", str(path))
        _write(1)

    assert (tmp_path / "agent.log.1").read_text(encoding="utf-8") == "former backup\n"
    assert sorted(item.name for item in tmp_path.iterdir()) == ["agent.log", "agent.log.1"]


def test_log_over_the_limit_rotates_on_start(tmp_path: Path, restore_logging: None) -> None:
    path = tmp_path / "agent.log"
    path.write_text("antigo " * 200_000, encoding="utf-8")

    configure_logging("INFO", str(path))
    marks = _write(1)

    assert marks[0] in path.read_text(encoding="utf-8")
    assert path.stat().st_size < 1000
    assert (tmp_path / "agent.log.1").read_text(encoding="utf-8").startswith("antigo ")


@pytest.mark.parametrize(
    ("command", "name"),
    [
        ("run", "agent.log"),
        ("tray", "tray.log"),
        ("self-update", "update.log"),
        ("status", "commands.log"),
    ],
)
def test_each_long_lived_process_owns_its_file(tmp_path: Path, command: str, name: str) -> None:
    assert log_file_for(command, str(tmp_path / "agent.log")) == str(tmp_path / name)


def test_without_a_log_file_no_command_gets_one() -> None:
    assert log_file_for("tray", None) is None


def test_the_log_excerpt_includes_the_update_log(tmp_path: Path) -> None:
    (tmp_path / "agent.log").write_text("linha do agente\n", encoding="utf-8")
    update = tmp_path / "update.log"
    source = FileLogSource(tmp_path / "agent.log", update=update)
    assert source.tail(100) == ["linha do agente"]

    update.write_text("linha da atualizacao\n", encoding="utf-8")

    assert source.tail(100) == ["linha do agente", UPDATE_HEADER, "linha da atualizacao"]
