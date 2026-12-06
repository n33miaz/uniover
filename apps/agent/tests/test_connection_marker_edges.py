"""Casos de borda da marca de conexão que `test_handover_support.py` não cobre."""

import json
import logging
import os
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from uniover_agent.adapters import connection_marker
from uniover_agent.adapters.connection_marker import MARKER_FILE, TOKEN_ENV, ConnectionMarker

GOOD_TOKEN = "0123456789abcdef" * 2


def fixed(moment: datetime) -> Callable[[], datetime]:
    def clock() -> datetime:
        return moment

    return clock


def read(path: Path) -> dict[str, object]:
    loaded: dict[str, object] = json.loads((path / MARKER_FILE).read_text(encoding="utf-8"))
    return loaded


@pytest.fixture(autouse=True)
def _no_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(TOKEN_ENV, raising=False)


# ---- código da passagem (token) ----


@pytest.mark.parametrize(
    "token",
    [
        "",
        "   ",
        "a" * 31,
        "a" * 33,
        "A" * 32,  # maiúsculas não são hexadecimal minúsculo
        "g" * 32,
        GOOD_TOKEN + "\n",  # quebra de linha final não pode passar
        "\n" + GOOD_TOKEN,
        GOOD_TOKEN[:16] + "\n" + GOOD_TOKEN[17:],
        " " + GOOD_TOKEN[1:],
        chr(0xFF10) * 32,  # dígitos de largura total
    ],
)
def test_a_malformed_token_is_never_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, token: str
) -> None:
    monkeypatch.setenv(TOKEN_ENV, token)
    marker = ConnectionMarker(tmp_path, pid=5, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    marker.connected()
    assert "token" not in read(tmp_path)


def test_a_missing_token_variable_leaves_the_marker_without_a_token(tmp_path: Path) -> None:
    assert TOKEN_ENV not in os.environ
    ConnectionMarker(tmp_path, pid=5, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected()
    assert set(read(tmp_path)) == {"pid", "connectedAt"}


def test_the_token_is_read_once_when_the_marker_is_built(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(TOKEN_ENV, GOOD_TOKEN)
    marker = ConnectionMarker(tmp_path, pid=5, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    monkeypatch.setenv(TOKEN_ENV, "x")
    marker.connected()
    assert read(tmp_path)["token"] == GOOD_TOKEN


# ---- pid ----


def test_a_pid_of_zero_is_kept_and_not_replaced_by_the_process_id(tmp_path: Path) -> None:
    marker = ConnectionMarker(tmp_path, pid=0, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    marker.connected()
    assert read(tmp_path)["pid"] == 0


def test_the_pid_defaults_to_the_current_process(tmp_path: Path) -> None:
    ConnectionMarker(tmp_path, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected()
    assert read(tmp_path)["pid"] == os.getpid()


# ---- carimbo de tempo ----


@pytest.mark.parametrize(
    ("moment", "expected"),
    [
        (datetime(2026, 1, 1, tzinfo=UTC), "2026-01-01T00:00:00.000Z"),
        (datetime(2026, 1, 1, 0, 0, 0, 999999, tzinfo=UTC), "2026-01-01T00:00:00.999Z"),
        (datetime(2026, 1, 1, 0, 0, 0, 1, tzinfo=UTC), "2026-01-01T00:00:00.000Z"),
        (datetime(2026, 1, 1, 0, 0, 0, 1000, tzinfo=UTC), "2026-01-01T00:00:00.001Z"),
        (datetime(2026, 12, 31, 23, 59, 59, 999999, tzinfo=UTC), "2026-12-31T23:59:59.999Z"),
        (datetime(2024, 2, 29, 12, 0, 0, 5000, tzinfo=UTC), "2024-02-29T12:00:00.005Z"),
        (datetime(1, 1, 1, tzinfo=UTC), "0001-01-01T00:00:00.000Z"),
    ],
)
def test_the_stamp_is_utc_with_milliseconds_and_truncates_never_rounds(
    tmp_path: Path, moment: datetime, expected: str
) -> None:
    ConnectionMarker(tmp_path, pid=1, now=fixed(moment)).connected()
    assert read(tmp_path)["connectedAt"] == expected


def test_a_clock_in_another_zone_is_written_as_utc(tmp_path: Path) -> None:
    west = timezone(timedelta(hours=-3))
    moment = datetime(2026, 12, 31, 22, 30, 0, 250000, tzinfo=west)
    ConnectionMarker(tmp_path, pid=1, now=fixed(moment)).connected()
    assert read(tmp_path)["connectedAt"] == "2027-01-01T01:30:00.250Z"


def test_the_stamp_helper_matches_the_marker_format() -> None:
    moment = datetime(2026, 6, 1, 8, 9, 10, 11000, tzinfo=UTC)
    assert connection_marker._stamp(moment) == "2026-06-01T08:09:10.011Z"


# ---- ordem das chamadas ----


def test_ready_before_connected_writes_only_the_ready_time_then_both(tmp_path: Path) -> None:
    times = iter(
        [datetime(2026, 1, 1, 0, 0, 1, tzinfo=UTC), datetime(2026, 1, 1, 0, 0, 2, tzinfo=UTC)]
    )
    marker = ConnectionMarker(tmp_path, pid=9, now=lambda: next(times))
    marker.ready()
    assert read(tmp_path) == {"pid": 9, "readyAt": "2026-01-01T00:00:01.000Z"}
    marker.connected()
    assert read(tmp_path) == {
        "pid": 9,
        "readyAt": "2026-01-01T00:00:01.000Z",
        "connectedAt": "2026-01-01T00:00:02.000Z",
    }


def test_a_refresh_on_the_first_call_still_writes_the_connection_time(tmp_path: Path) -> None:
    ConnectionMarker(tmp_path, pid=9, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected(
        refresh=True
    )
    assert read(tmp_path)["connectedAt"] == "2026-01-01T00:00:00.000Z"


def test_a_refresh_keeps_the_ready_time_that_was_already_set(tmp_path: Path) -> None:
    times = iter([datetime(2026, 1, 1, 0, 0, s, tzinfo=UTC) for s in (1, 2, 3)])
    marker = ConnectionMarker(tmp_path, pid=9, now=lambda: next(times))
    marker.connected()
    marker.ready()
    marker.connected(refresh=True)
    data = read(tmp_path)
    assert data["readyAt"] == "2026-01-01T00:00:02.000Z"
    assert data["connectedAt"] == "2026-01-01T00:00:03.000Z"


def test_repeated_calls_do_not_read_the_clock_again(tmp_path: Path) -> None:
    calls: list[int] = []

    def clock() -> datetime:
        calls.append(1)
        return datetime(2026, 1, 1, tzinfo=UTC)

    marker = ConnectionMarker(tmp_path, pid=1, now=clock)
    marker.connected()
    marker.connected()
    marker.ready()
    marker.ready()
    assert len(calls) == 2


# ---- arquivo gravado ----


def test_the_file_is_compact_sorted_json_without_trailing_newline(tmp_path: Path) -> None:
    marker = ConnectionMarker(tmp_path, pid=3, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    marker.connected()
    marker.ready()
    raw = (tmp_path / MARKER_FILE).read_bytes()
    assert not raw.endswith(b"\n")
    stamp = "2026-01-01T00:00:00.000Z"
    assert raw.decode("utf-8") == f'{{"connectedAt": "{stamp}", "pid": 3, "readyAt": "{stamp}"}}'


def test_a_missing_runtime_folder_is_created_with_its_parents(tmp_path: Path) -> None:
    runtime = tmp_path / "a" / "b" / "runtime"
    ConnectionMarker(runtime, pid=1, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected()
    assert (runtime / MARKER_FILE).is_file()


def test_a_stale_or_corrupt_marker_from_an_earlier_run_is_replaced(tmp_path: Path) -> None:
    (tmp_path / MARKER_FILE).write_bytes(b"\x00\xff{ truncado")
    (tmp_path / (MARKER_FILE + ".tmp")).write_bytes(b"")
    ConnectionMarker(tmp_path, pid=4, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected()
    assert read(tmp_path) == {"pid": 4, "connectedAt": "2026-01-01T00:00:00.000Z"}
    assert not (tmp_path / (MARKER_FILE + ".tmp")).exists()


# ---- erros de E/S ----


def test_a_failed_replace_keeps_the_previous_marker_and_logs_only_the_error_type(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    marker = ConnectionMarker(tmp_path, pid=2, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    marker.connected()
    before = (tmp_path / MARKER_FILE).read_bytes()

    def broken(*_args: object, **_kwargs: object) -> None:
        raise PermissionError(13, "segredo-no-caminho C:\\x")

    monkeypatch.setattr(os, "replace", broken)
    with caplog.at_level(logging.WARNING, logger=connection_marker.__name__):
        marker.ready()  # não pode levantar erro
    assert (tmp_path / MARKER_FILE).read_bytes() == before
    assert any("PermissionError" in r.getMessage() for r in caplog.records)
    assert not any("segredo" in r.getMessage() for r in caplog.records)


def test_a_failed_temp_write_never_raises_and_leaves_no_marker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: Path, *_args: object, **_kwargs: object) -> int:
        raise OSError(28, "disco cheio")

    monkeypatch.setattr(Path, "write_text", broken)
    marker = ConnectionMarker(tmp_path, pid=2, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    marker.connected()
    marker.ready()
    assert not (tmp_path / MARKER_FILE).exists()


def test_a_failed_mkdir_never_raises(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(self: Path, *_args: object, **_kwargs: object) -> None:
        raise OSError(30, "somente leitura")

    monkeypatch.setattr(Path, "mkdir", broken)
    ConnectionMarker(
        tmp_path / "novo", pid=2, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))
    ).connected()
    assert not (tmp_path / "novo").exists()


def test_the_ready_call_after_a_failed_connected_write_recovers_both_times(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    times = iter([datetime(2026, 1, 1, 0, 0, s, tzinfo=UTC) for s in (1, 2)])
    marker = ConnectionMarker(tmp_path, pid=6, now=lambda: next(times))
    real_replace = os.replace

    def fail_once(*_args: object, **_kwargs: object) -> None:
        monkeypatch.setattr(os, "replace", real_replace)
        raise OSError(5, "falha passageira")

    monkeypatch.setattr(os, "replace", fail_once)
    marker.connected()
    assert not (tmp_path / MARKER_FILE).exists()
    marker.ready()
    assert read(tmp_path) == {
        "pid": 6,
        "connectedAt": "2026-01-01T00:00:01.000Z",
        "readyAt": "2026-01-01T00:00:02.000Z",
    }
    assert not list(tmp_path.glob("*.tmp"))


def test_a_folder_in_place_of_the_marker_never_raises_and_is_left_alone(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / MARKER_FILE).mkdir()
    marker = ConnectionMarker(tmp_path, pid=2, now=fixed(datetime(2026, 1, 1, tzinfo=UTC)))
    with caplog.at_level(logging.WARNING, logger=connection_marker.__name__):
        marker.connected()
        marker.ready()
    assert (tmp_path / MARKER_FILE).is_dir()
    warnings = [r.getMessage() for r in caplog.records if r.name == connection_marker.__name__]
    assert len(warnings) == 2
    assert not any(str(tmp_path) in message for message in warnings)


# ---- entradas vazias, limites e repetição ----


def test_an_empty_runtime_path_writes_the_marker_in_the_working_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    ConnectionMarker(Path(""), pid=1, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected()
    assert read(tmp_path) == {"pid": 1, "connectedAt": "2026-01-01T00:00:00.000Z"}


def test_a_valid_marker_from_an_earlier_run_is_not_merged_into_the_new_one(
    tmp_path: Path,
) -> None:
    earlier = {"pid": 1, "token": GOOD_TOKEN, "connectedAt": "x", "readyAt": "y"}
    (tmp_path / MARKER_FILE).write_text(json.dumps(earlier), encoding="utf-8")
    ConnectionMarker(tmp_path, pid=2, now=fixed(datetime(2026, 1, 1, tzinfo=UTC))).connected()
    assert read(tmp_path) == {"pid": 2, "connectedAt": "2026-01-01T00:00:00.000Z"}


def test_every_refresh_reads_the_clock_and_the_last_one_wins(tmp_path: Path) -> None:
    times = iter([datetime(2026, 1, 1, 0, 0, s, tzinfo=UTC) for s in range(1, 21)])
    marker = ConnectionMarker(tmp_path, pid=1, now=lambda: next(times))
    for _ in range(20):
        marker.connected(refresh=True)
    assert read(tmp_path)["connectedAt"] == "2026-01-01T00:00:20.000Z"
    assert next(times, None) is None
    assert sorted(p.name for p in tmp_path.iterdir()) == [MARKER_FILE]


def test_the_latest_representable_moment_is_stamped_without_overflow(tmp_path: Path) -> None:
    ConnectionMarker(tmp_path, pid=1, now=fixed(datetime.max.replace(tzinfo=UTC))).connected()
    assert read(tmp_path)["connectedAt"] == "9999-12-31T23:59:59.999Z"
