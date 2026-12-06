"""Bordas de `maintenance_signals`: marca ausente ou truncada, erros de leitura e de gravação."""

import os
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import maintenance_signals as signals_module
from uniover_agent.adapters.connection_marker import TOKEN_ENV
from uniover_agent.adapters.maintenance_signals import (
    HandoverExitSignal,
    RuntimeFlagSignals,
    can_roll_back_to,
)

OTHER = "a" * 32
OWN = "b" * 32


def _previous(tmp_path: Path, *, version: bool, marker: bool) -> Path:
    previous = tmp_path / "app.previous"
    previous.mkdir()
    if version:
        (previous / ".version").write_text("a" * 40 + "\n", encoding="utf-8")
    if marker:
        care = previous / "src" / "uniover_agent" / "adapters"
        care.mkdir(parents=True)
        (care / "maintenance_signals.py").write_text("", encoding="utf-8")
    return previous


def _exit_signal(tmp_path: Path, own: str = OWN) -> HandoverExitSignal:
    return HandoverExitSignal(tmp_path, own, started_at=time.time() - 5)


def _request(tmp_path: Path, text: str | bytes) -> Path:
    path = tmp_path / "handover-exit"
    if isinstance(text, bytes):
        path.write_bytes(text)
    else:
        path.write_text(text, encoding="ascii")
    return path


# --- versão anterior e marca da manutenção remota -----------------------------------------------


def test_a_previous_folder_with_the_marker_but_no_version_file_cannot_be_rolled_back_to(
    tmp_path: Path,
) -> None:
    assert can_roll_back_to(_previous(tmp_path, version=False, marker=True)) is False


def test_a_missing_previous_folder_cannot_be_rolled_back_to(tmp_path: Path) -> None:
    assert can_roll_back_to(tmp_path / "does-not-exist") is False


def test_a_marker_or_version_that_is_a_folder_does_not_count(tmp_path: Path) -> None:
    previous = tmp_path / "app.previous"
    (previous / ".version").mkdir(parents=True)
    (previous / "src" / "uniover_agent" / "adapters" / "maintenance_signals.py").mkdir(parents=True)
    assert can_roll_back_to(previous) is False


def test_the_previous_version_is_read_again_on_every_question(tmp_path: Path) -> None:
    previous = _previous(tmp_path, version=True, marker=True)
    signals = RuntimeFlagSignals(tmp_path / "runtime", previous)
    assert signals.previous_available() is True
    (previous / ".version").unlink()
    assert signals.previous_available() is False


def test_the_previous_version_comes_from_the_pointer_when_none_is_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    previous = _previous(tmp_path, version=True, marker=True)
    seen: list[Path] = []

    def fake_previous_app(base: Path) -> Path:
        seen.append(base)
        return previous

    monkeypatch.setattr(signals_module, "previous_app", fake_previous_app)
    monkeypatch.setattr(signals_module, "installation_base", lambda: tmp_path)
    assert RuntimeFlagSignals().previous_available() is True
    assert seen == [tmp_path]


# --- gravação dos sinais ------------------------------------------------------------------------


def test_a_signal_is_idempotent_and_creates_missing_parent_folders(tmp_path: Path) -> None:
    runtime = tmp_path / "deep" / "runtime"
    signals = RuntimeFlagSignals(runtime)
    signals.request_update()
    signals.request_update()
    assert [p.name for p in runtime.iterdir()] == ["update-now"]


def test_a_runtime_path_that_is_a_file_makes_the_request_fail_without_leaving_a_flag(
    tmp_path: Path,
) -> None:
    runtime = tmp_path / "runtime"
    runtime.write_text("not a folder", encoding="utf-8")
    signals = RuntimeFlagSignals(runtime)
    for request in (signals.request_update, signals.request_restart, signals.request_rollback):
        with pytest.raises(OSError):
            request()
    assert runtime.read_text(encoding="utf-8") == "not a folder"


def test_a_flag_that_cannot_be_touched_raises_so_the_caller_can_report_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(self: Path, *args: object, **kwargs: object) -> None:
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "touch", refuse)
    with pytest.raises(PermissionError):
        RuntimeFlagSignals(tmp_path / "runtime").request_restart()


# --- pedido de saída ordenada -------------------------------------------------------------------


def test_the_own_code_comes_from_the_environment_when_not_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(TOKEN_ENV, OWN)
    signal = HandoverExitSignal(tmp_path, started_at=time.time() - 5)
    _request(tmp_path, "handover-exit:" + OWN)
    assert signal.requested() is False
    _request(tmp_path, "handover-exit:" + OTHER)
    assert signal.requested() is True


def test_without_an_own_code_any_well_formed_request_counts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(TOKEN_ENV, raising=False)
    signal = HandoverExitSignal(tmp_path, started_at=time.time() - 5)
    _request(tmp_path, "handover-exit:" + OTHER)
    assert signal.requested() is True


@pytest.mark.parametrize(
    "text",
    [
        "handover-exit:" + OTHER + "\n",
        "handover-exit:" + OTHER + " ",
        " handover-exit:" + OTHER,
        "handover-exit:" + OTHER.upper(),
        "handover-exit:" + OTHER + "a",
        "handover-exit:" + "g" * 32,
        "handover-exit:handover-exit:" + OTHER,
        "handover-exit:"[:-3],
    ],
)
def test_a_truncated_or_padded_request_is_ignored(tmp_path: Path, text: str) -> None:
    _request(tmp_path, text)
    assert _exit_signal(tmp_path).requested() is False


def test_a_request_cut_in_the_middle_of_the_code_is_ignored_then_taken_once_complete(
    tmp_path: Path,
) -> None:
    signal = _exit_signal(tmp_path)
    path = _request(tmp_path, "handover-exit:" + OTHER[:16])
    assert signal.requested() is False
    path.write_text("handover-exit:" + OTHER, encoding="ascii")
    assert signal.requested() is True


def test_bytes_that_are_not_ascii_are_ignored_without_an_error(tmp_path: Path) -> None:
    _request(tmp_path, b"handover-exit:" + b"\xff\xfe" * 16)
    assert _exit_signal(tmp_path).requested() is False


def test_a_request_written_in_the_same_instant_the_run_started_is_ignored(
    tmp_path: Path,
) -> None:
    path = _request(tmp_path, "handover-exit:" + OTHER)
    mtime = path.stat().st_mtime
    assert HandoverExitSignal(tmp_path, OWN, started_at=mtime).requested() is False
    assert HandoverExitSignal(tmp_path, OWN, started_at=mtime - 1).requested() is True


def test_a_request_path_that_is_a_folder_is_not_a_request(tmp_path: Path) -> None:
    (tmp_path / "handover-exit").mkdir()
    assert _exit_signal(tmp_path).requested() is False


def test_a_missing_runtime_folder_is_no_request(tmp_path: Path) -> None:
    assert _exit_signal(tmp_path / "missing").requested() is False


def test_a_stale_request_is_logged_once_per_distinct_file(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    signal = _exit_signal(tmp_path)
    path = _request(tmp_path, "handover-exit:" + OTHER)
    past = time.time() - 3600
    os.utime(path, (past, past))
    with caplog.at_level("WARNING"):
        assert signal.requested() is False
        assert signal.requested() is False
        os.utime(path, (past - 10, past - 10))
        assert signal.requested() is False
    assert len([r for r in caplog.records if "ignorado" in r.getMessage()]) == 2


def test_a_stat_error_means_no_request(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _request(tmp_path, "handover-exit:" + OTHER)

    def refuse(self: Path, *args: object, **kwargs: object) -> os.stat_result:
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "stat", refuse)
    assert _exit_signal(tmp_path).requested() is False


def test_a_read_error_means_no_request_and_nothing_is_logged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _request(tmp_path, "handover-exit:" + OTHER)

    def refuse(self: Path, *args: object, **kwargs: object) -> str:
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "read_text", refuse)
    with caplog.at_level("WARNING"):
        assert _exit_signal(tmp_path).requested() is False
    assert not caplog.records


def test_a_request_unreadable_once_is_taken_when_it_becomes_readable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _request(tmp_path, "handover-exit:" + OTHER)
    signal = _exit_signal(tmp_path)
    real = Path.read_text
    state = {"fail": True}

    def flaky(self: Path, *args: object, **kwargs: object) -> str:
        if state["fail"]:
            raise PermissionError("locked")
        return real(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "read_text", flaky)
    assert signal.requested() is False
    state["fail"] = False
    assert signal.requested() is True


def test_clear_on_a_missing_request_does_nothing(tmp_path: Path) -> None:
    _exit_signal(tmp_path).clear()
    assert list(tmp_path.iterdir()) == []


def test_clear_swallows_an_error_on_removal_and_keeps_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = _request(tmp_path, "handover-exit:" + OTHER)

    def refuse(self: Path, *args: object, **kwargs: object) -> None:
        raise PermissionError("in use")

    monkeypatch.setattr(Path, "unlink", refuse)
    _exit_signal(tmp_path).clear()
    assert path.is_file()
