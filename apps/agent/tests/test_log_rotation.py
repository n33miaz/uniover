"""Rodízio do registro com o arquivo preso por outro descritor (no Windows isso impede renomear)."""

import logging
import os
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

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
