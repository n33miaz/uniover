"""Casos de borda da marca da contagem de energia: arquivo ausente ou corrompido, hora estranha,
relógio para trás e gravação atômica."""

import json
import os
from pathlib import Path

import pytest

from uniover_agent.adapters.power_countdown_file import (
    LOST_CAPACITY,
    LOST_KEEP_SECONDS,
    POWER_COUNTDOWN_FILE,
    POWER_COUNTDOWN_LOST_FILE,
    PowerCountdownFile,
)

NOW = 1_000_000.0


def _lost_file(tmp_path: Path) -> Path:
    return tmp_path / POWER_COUNTDOWN_LOST_FILE


def _write_lost(tmp_path: Path, items: list[dict[str, object]]) -> None:
    _lost_file(tmp_path).write_text(json.dumps(items), encoding="utf-8")


def _marker(tmp_path: Path, now: float = NOW) -> PowerCountdownFile:
    return PowerCountdownFile(tmp_path, pid=lambda: 200, now=lambda: now)


# --- arquivo ausente ---------------------------------------------------------------------------


def test_missing_files_and_missing_folder_mean_nothing_lost(tmp_path: Path) -> None:
    marker = PowerCountdownFile(tmp_path / "nao" / "existe")
    assert marker.take_lost() == []
    marker.confirm_lost("cid-1")
    marker.clear()


def test_save_creates_the_missing_runtime_folder(tmp_path: Path) -> None:
    runtime = tmp_path / "a" / "b"
    PowerCountdownFile(runtime, pid=lambda: 100).save("SHUTDOWN", "cid-1")
    assert (runtime / POWER_COUNTDOWN_FILE).is_file()
    assert PowerCountdownFile(runtime, pid=lambda: 200).take_lost() == [("SHUTDOWN", "cid-1")]


def test_confirming_an_unknown_id_without_files_creates_nothing(tmp_path: Path) -> None:
    _marker(tmp_path).confirm_lost("cid-1")
    assert list(tmp_path.iterdir()) == []


# --- arquivo corrompido ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw",
    [b"", b"\xff\xfe\x00\x80 nao e utf-8", b"\x00" * 64, b"null", b'"texto"', b"123", b"[[[["],
)
def test_corrupt_mark_bytes_are_discarded_without_raising(tmp_path: Path, raw: bytes) -> None:
    (tmp_path / POWER_COUNTDOWN_FILE).write_bytes(raw)
    assert _marker(tmp_path).take_lost() == []
    assert not (tmp_path / POWER_COUNTDOWN_FILE).exists()


def test_a_mark_with_a_utf8_bom_is_still_read(tmp_path: Path) -> None:
    body = json.dumps({"action": "RESTART", "id": "cid-1", "pid": 100})
    (tmp_path / POWER_COUNTDOWN_FILE).write_bytes(b"\xef\xbb\xbf" + body.encode("utf-8"))
    assert _marker(tmp_path).take_lost() == [("RESTART", "cid-1")]


@pytest.mark.parametrize("identifier", ["", "x" * 65, 7, None, ["cid"]])
def test_a_mark_with_an_invalid_id_is_dropped(tmp_path: Path, identifier: object) -> None:
    body = {"action": "SHUTDOWN", "id": identifier, "pid": 100}
    (tmp_path / POWER_COUNTDOWN_FILE).write_text(json.dumps(body), encoding="utf-8")
    assert _marker(tmp_path).take_lost() == []
    assert not (tmp_path / POWER_COUNTDOWN_FILE).exists()


def test_an_id_of_exactly_the_maximum_length_is_accepted(tmp_path: Path) -> None:
    identifier = "x" * 64
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", identifier)
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", identifier)]


def test_a_mark_of_exactly_the_size_limit_is_read_and_one_byte_more_is_dropped(
    tmp_path: Path,
) -> None:
    path = tmp_path / POWER_COUNTDOWN_FILE
    head = '{"action": "SHUTDOWN", "id": "cid-1", "pid": 100, "pad": "'
    tail = '"}'
    pad = 4096 - len(head) - len(tail)
    path.write_text(head + "p" * pad + tail, encoding="utf-8")
    assert path.stat().st_size == 4096
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]
    _marker(tmp_path).confirm_lost("cid-1")
    path.write_text(head + "p" * (pad + 1) + tail, encoding="utf-8")
    assert _marker(tmp_path).take_lost() == []
    assert not path.exists()


def test_a_directory_in_place_of_the_mark_never_raises(tmp_path: Path) -> None:
    (tmp_path / POWER_COUNTDOWN_FILE).mkdir()
    marker = _marker(tmp_path)
    assert marker.take_lost() == []
    marker.clear()
    marker.save("SHUTDOWN", "cid-1")


def test_a_lost_list_keeps_valid_items_and_skips_the_broken_ones(tmp_path: Path) -> None:
    _write_lost(
        tmp_path,
        [
            {"action": "SHUTDOWN", "id": "ok-1", "at": NOW},
            {"action": "SLEEP", "id": "ruim", "at": NOW},
            {"action": "RESTART", "id": "", "at": NOW},
            {"action": "RESTART", "id": "ok-2", "at": NOW},
        ],
    )
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "ok-1"), ("RESTART", "ok-2")]


def test_a_non_dict_item_in_the_lost_list_is_skipped(tmp_path: Path) -> None:
    _lost_file(tmp_path).write_text(
        json.dumps([1, "x", None, ["a"], {"action": "RESTART", "id": "ok", "at": NOW}]),
        encoding="utf-8",
    )
    assert _marker(tmp_path).take_lost() == [("RESTART", "ok")]


def test_a_lost_list_longer_than_the_capacity_keeps_the_newest(tmp_path: Path) -> None:
    _write_lost(
        tmp_path,
        [
            {"action": "SHUTDOWN", "id": f"cid-{number}", "at": NOW}
            for number in range(LOST_CAPACITY + 3)
        ],
    )
    lost = _marker(tmp_path).take_lost()
    assert [identifier for _, identifier in lost] == [
        f"cid-{number}" for number in range(3, LOST_CAPACITY + 3)
    ]


# --- valor negativo ou gigante -----------------------------------------------------------------


@pytest.mark.parametrize("at", ["12", None, True, False, [1], {"x": 1}])
def test_a_non_numeric_time_counts_from_now(tmp_path: Path, at: object) -> None:
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1", "at": at}])
    marker = _marker(tmp_path)
    assert marker.take_lost() == [("SHUTDOWN", "cid-1")]


@pytest.mark.xfail(
    strict=True,
    reason="sem a hora a lista não é regravada: a entrada recomeça a contar a cada leitura (#2084)",
)
def test_defect_a_missing_time_never_expires_while_the_list_is_not_rewritten(
    tmp_path: Path,
) -> None:
    clock = [NOW]
    marker = PowerCountdownFile(tmp_path, pid=lambda: 200, now=lambda: clock[0])
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1"}])
    assert marker.take_lost() == [("SHUTDOWN", "cid-1")]
    clock[0] += LOST_KEEP_SECONDS + 1
    assert marker.take_lost() == []


@pytest.mark.parametrize("at", [-1.0, -1e12, 0, 0.0, NOW - LOST_KEEP_SECONDS - 1, -(10**18)])
def test_a_time_far_in_the_past_expires_the_entry(tmp_path: Path, at: float) -> None:
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1", "at": at}])
    assert _marker(tmp_path).take_lost() == []


def test_a_time_exactly_one_day_old_is_still_kept(tmp_path: Path) -> None:
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1", "at": NOW - LOST_KEEP_SECONDS}])
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]


def test_a_nan_time_expires_the_entry(tmp_path: Path) -> None:
    _lost_file(tmp_path).write_text(
        '[{"action": "SHUTDOWN", "id": "cid-1", "at": NaN}]', encoding="utf-8"
    )
    assert _marker(tmp_path).take_lost() == []


def test_a_huge_but_finite_integer_time_never_raises(tmp_path: Path) -> None:
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1", "at": 10**300}])
    _marker(tmp_path).take_lost()


def test_a_mark_with_a_huge_pid_is_another_process(tmp_path: Path) -> None:
    body = {"action": "SHUTDOWN", "id": "cid-1", "pid": 10**30}
    (tmp_path / POWER_COUNTDOWN_FILE).write_text(json.dumps(body), encoding="utf-8")
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]


def test_a_mark_with_a_negative_or_boolean_pid_is_another_process(tmp_path: Path) -> None:
    for pid in (-200, "200", None):
        body = {"action": "SHUTDOWN", "id": "cid-1", "pid": pid}
        (tmp_path / POWER_COUNTDOWN_FILE).write_text(json.dumps(body), encoding="utf-8")
        assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]
        _marker(tmp_path).confirm_lost("cid-1")


# --- defeitos reais (descritos na resposta; xfail estrito até a correção) ----------------------


@pytest.mark.xfail(
    strict=True,
    raises=OverflowError,
    reason="float(inteiro gigante) estoura e não é capturado (#2084)",
)
def test_defect_an_integer_time_beyond_float_range_raises(tmp_path: Path) -> None:
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1", "at": 10**400}])
    assert _marker(tmp_path).take_lost() == []


@pytest.mark.xfail(strict=True, reason="hora infinita nunca expira: now - inf é negativo (#2084)")
def test_defect_an_infinite_time_never_expires(tmp_path: Path) -> None:
    _lost_file(tmp_path).write_text(
        '[{"action": "SHUTDOWN", "id": "cid-1", "at": Infinity}]', encoding="utf-8"
    )
    assert _marker(tmp_path).take_lost() == []


def test_deeply_nested_json_within_the_size_limit_never_raises(tmp_path: Path) -> None:
    (tmp_path / POWER_COUNTDOWN_FILE).write_text("[" * 2000 + "]" * 2000, encoding="utf-8")
    assert _marker(tmp_path).take_lost() == []


# --- relógio andando para trás -----------------------------------------------------------------


def test_a_clock_that_goes_back_a_little_keeps_the_entry(tmp_path: Path) -> None:
    clock = [NOW]
    marker = PowerCountdownFile(tmp_path, pid=lambda: 200, now=lambda: clock[0])
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", "cid-1")
    assert marker.take_lost() == [("SHUTDOWN", "cid-1")]
    clock[0] -= 3600
    assert marker.take_lost() == [("SHUTDOWN", "cid-1")]


def test_a_clock_that_goes_back_never_duplicates_or_loses_the_entry_on_retake(
    tmp_path: Path,
) -> None:
    clock = [NOW]
    marker = PowerCountdownFile(tmp_path, pid=lambda: 200, now=lambda: clock[0])
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("RESTART", "cid-1")
    marker.take_lost()
    clock[0] = 0.0
    assert marker.take_lost() == [("RESTART", "cid-1")]
    assert marker.take_lost() == [("RESTART", "cid-1")]


def test_the_entry_is_kept_with_its_original_time_when_the_clock_goes_back(
    tmp_path: Path,
) -> None:
    clock = [NOW]
    marker = PowerCountdownFile(tmp_path, pid=lambda: 200, now=lambda: clock[0])
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("RESTART", "cid-1")
    marker.take_lost()
    clock[0] = NOW - 5000
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", "cid-2")
    marker.take_lost()
    stored = json.loads(_lost_file(tmp_path).read_text(encoding="utf-8"))
    assert [(item["id"], item["at"]) for item in stored] == [("cid-1", NOW), ("cid-2", NOW - 5000)]


@pytest.mark.xfail(
    strict=True,
    reason="hora no futuro (relógio voltou ao gravar) não expira: now - since fica negativo"
    " (#2084)",
)
def test_defect_an_entry_stamped_in_the_future_outlives_the_one_day_limit(
    tmp_path: Path,
) -> None:
    year = 365 * 24 * 60 * 60.0
    _write_lost(tmp_path, [{"action": "SHUTDOWN", "id": "cid-1", "at": NOW + year}])
    # Um dia depois, sem o relógio alcançar a hora gravada, a entrada já passou do limite.
    assert _marker(tmp_path, now=NOW + LOST_KEEP_SECONDS + 1).take_lost() == []


# --- gravação atômica --------------------------------------------------------------------------


def test_save_leaves_no_temporary_file_behind(tmp_path: Path) -> None:
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", "cid-1")
    assert sorted(path.name for path in tmp_path.iterdir()) == [POWER_COUNTDOWN_FILE]


def test_a_failed_replace_keeps_the_previous_mark_and_removes_the_temporary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    marker = PowerCountdownFile(tmp_path, pid=lambda: 100)
    marker.save("SHUTDOWN", "cid-1")
    before = (tmp_path / POWER_COUNTDOWN_FILE).read_bytes()

    def refuse(src: object, dst: object) -> None:
        raise PermissionError("em uso")

    monkeypatch.setattr(os, "replace", refuse)
    marker.save("RESTART", "cid-2")  # não levanta
    monkeypatch.undo()
    assert (tmp_path / POWER_COUNTDOWN_FILE).read_bytes() == before
    assert sorted(path.name for path in tmp_path.iterdir()) == [POWER_COUNTDOWN_FILE]
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]


def test_a_failed_replace_still_reports_the_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def refuse(src: object, dst: object) -> None:
        raise OSError("disco cheio")

    monkeypatch.setattr(os, "replace", refuse)
    PowerCountdownFile(tmp_path).save("SHUTDOWN", "cid-1")
    assert "não consegui marcar a contagem" in caplog.text
    assert list(tmp_path.iterdir()) == []


def test_a_stale_temporary_file_does_not_disturb_a_new_save(tmp_path: Path) -> None:
    (tmp_path / (POWER_COUNTDOWN_FILE + ".tmp")).write_text("lixo de uma queda", encoding="utf-8")
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", "cid-1")
    assert sorted(path.name for path in tmp_path.iterdir()) == [POWER_COUNTDOWN_FILE]
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]


def test_a_stale_temporary_file_is_never_read_as_a_mark(tmp_path: Path) -> None:
    body = {"action": "SHUTDOWN", "id": "cid-1", "pid": 100}
    (tmp_path / (POWER_COUNTDOWN_FILE + ".tmp")).write_text(json.dumps(body), encoding="utf-8")
    assert _marker(tmp_path).take_lost() == []


def test_a_failed_lost_list_write_never_loses_the_running_mark(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", "cid-1")
    real_replace = os.replace

    def refuse_list(src: str | Path, dst: str | Path) -> None:
        if Path(dst).name == POWER_COUNTDOWN_LOST_FILE:
            raise OSError("disco cheio")
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", refuse_list)
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]
    assert (tmp_path / POWER_COUNTDOWN_FILE).exists()
    assert not _lost_file(tmp_path).exists()
    assert not (tmp_path / (POWER_COUNTDOWN_LOST_FILE + ".tmp")).exists()
    monkeypatch.undo()
    assert _marker(tmp_path).take_lost() == [("SHUTDOWN", "cid-1")]
    assert not (tmp_path / POWER_COUNTDOWN_FILE).exists()


def test_a_saved_mark_is_valid_json_with_only_the_expected_fields(tmp_path: Path) -> None:
    PowerCountdownFile(tmp_path, pid=lambda: 123).save("RESTART", "cid-1")
    data = json.loads((tmp_path / POWER_COUNTDOWN_FILE).read_text(encoding="utf-8"))
    assert data == {"action": "RESTART", "id": "cid-1", "pid": 123}
