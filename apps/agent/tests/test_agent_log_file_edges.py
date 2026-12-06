"""Bordas do leitor do registro do agente: arquivo ausente, rodízio e falha de E/S."""

from pathlib import Path

import pytest

from uniover_agent.adapters.agent_log_file import SUPERVISOR_HEADER, FileLogSource
from uniover_agent.ports.remote_care import LogUnavailable

LIMIT = 512 * 1024


def _break_open(monkeypatch: pytest.MonkeyPatch, target: Path, error: OSError) -> None:
    real_open = Path.open

    def fake_open(self: Path, *args: object, **kwargs: object) -> object:
        if self == target:
            raise error
        return real_open(self, *args, **kwargs)  # type: ignore[call-overload]

    monkeypatch.setattr(Path, "open", fake_open)


def test_a_missing_file_without_fallback_is_unavailable(tmp_path: Path) -> None:
    with pytest.raises(LogUnavailable):
        FileLogSource(tmp_path / "agent.log").tail(5)


def test_a_directory_in_place_of_the_log_is_unavailable(tmp_path: Path) -> None:
    (tmp_path / "agent.log").mkdir()
    with pytest.raises(LogUnavailable):
        FileLogSource(tmp_path / "agent.log").tail(5)


def test_the_primary_file_wins_over_the_fallback_when_both_exist(tmp_path: Path) -> None:
    primary = tmp_path / "novo.log"
    fallback = tmp_path / "antigo.log"
    primary.write_text("novo\n", encoding="utf-8")
    fallback.write_text("antigo\n", encoding="utf-8")
    assert FileLogSource(primary, fallback=fallback).tail(5) == ["novo"]


def test_an_empty_file_gives_no_lines(tmp_path: Path) -> None:
    path = tmp_path / "agent.log"
    path.write_bytes(b"")
    assert FileLogSource(path).tail(5) == []


def test_rotation_between_reads_shows_the_new_content_only(tmp_path: Path) -> None:
    path = tmp_path / "agent.log"
    rotated = tmp_path / "agent.log.1"
    path.write_text("velho 1\nvelho 2\n", encoding="utf-8")
    source = FileLogSource(path)
    assert source.tail(5) == ["velho 1", "velho 2"]
    path.replace(rotated)
    with pytest.raises(LogUnavailable):
        source.tail(5)
    path.write_text("novo 1\n", encoding="utf-8")
    assert source.tail(5) == ["novo 1"]


def test_a_file_that_vanishes_after_the_check_is_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x\n", encoding="utf-8")
    _break_open(monkeypatch, path, FileNotFoundError("rodízio"))
    with pytest.raises(LogUnavailable):
        FileLogSource(path).tail(5)


def test_an_io_error_hides_the_system_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.log"
    path.write_text("x\n", encoding="utf-8")
    _break_open(monkeypatch, path, PermissionError("/segredo/agent.log"))
    with pytest.raises(LogUnavailable) as caught:
        FileLogSource(path).tail(5)
    assert "segredo" not in str(caught.value)
    assert caught.value.__cause__ is None


def test_an_unreadable_supervisor_log_is_left_out_without_failing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = tmp_path / "agent.log"
    supervisor = tmp_path / "supervisor.log"
    agent.write_text("\n".join(f"a{i}" for i in range(20)), encoding="utf-8")
    supervisor.write_text("s\n", encoding="utf-8")
    _break_open(monkeypatch, supervisor, OSError("travado"))
    lines = FileLogSource(agent, supervisor=supervisor).tail(20)
    assert SUPERVISOR_HEADER not in lines
    assert lines[-1] == "a19"


def test_a_file_exactly_at_the_read_limit_keeps_its_first_line(tmp_path: Path) -> None:
    path = tmp_path / "agent.log"
    path.write_bytes(b"primeira\n" + b"x" * (LIMIT - len(b"primeira\n") - 1) + b"\n")
    assert path.stat().st_size == LIMIT
    assert FileLogSource(path).tail(10)[0] == "primeira"


def test_one_byte_over_the_read_limit_drops_the_cut_line(tmp_path: Path) -> None:
    path = tmp_path / "agent.log"
    path.write_bytes(b"Z" + b"corte\n" + b"y" * (LIMIT - len(b"corte\n") - 1) + b"\n")
    assert path.stat().st_size == LIMIT + 1
    lines = FileLogSource(path).tail(10)
    assert lines == ["y" * (LIMIT - len(b"corte\n") - 1)]
