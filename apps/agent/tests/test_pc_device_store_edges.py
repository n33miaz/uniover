"""Bordas do arquivo de aparelhos: ausente, corrompido, gravação atômica e erro de E/S."""

import json
import logging
import os
from pathlib import Path

import pytest

from uniover_agent.adapters.pc_device_store import VERSION, JsonDeviceStore
from uniover_agent.ports.pc_devices import DeviceRecord

_LOGGER = "uniover_agent.adapters.pc_device_store"
_RECORD = DeviceRecord("approved", "Aparelho de teste", 1.5)


def _path(tmp_path: Path) -> Path:
    return tmp_path / "runtime" / "pc-devices.json"


def test_a_missing_file_loads_empty_without_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    store = JsonDeviceStore(_path(tmp_path))
    with caplog.at_level(logging.WARNING, logger=_LOGGER):
        assert store.load() == {}
    assert not store.api_seen()
    assert caplog.records == []


@pytest.mark.parametrize(
    "content",
    [b"", b"{ not json", b"\xff\xfe\x00\x80", b'{"devices": '],
    ids=["empty", "garbage", "invalid-utf8", "truncated"],
)
def test_a_corrupt_file_loads_empty_and_logs_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, content: bytes
) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_bytes(content)

    store = JsonDeviceStore(path)
    with caplog.at_level(logging.WARNING, logger=_LOGGER):
        assert store.load() == {}
    assert not store.api_seen()
    assert len(caplog.records) == 1


@pytest.mark.parametrize("payload", ["[]", "3", "null", '"text"', '{"devices": []}'])
def test_a_valid_json_with_the_wrong_shape_loads_empty(tmp_path: Path, payload: str) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(payload, encoding="utf-8")

    store = JsonDeviceStore(path)
    assert store.load() == {}
    assert not store.api_seen()


@pytest.mark.parametrize("value", ["true", 1, None, [True]])
def test_only_a_literal_true_counts_as_api_seen(tmp_path: Path, value: object) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"apiSeen": value}), encoding="utf-8")

    assert not JsonDeviceStore(path).api_seen()


def test_malformed_entries_are_dropped_and_valid_ones_kept(tmp_path: Path) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    devices = {
        "ok": {"state": "denied", "name": "Bom", "at": 3},
        "bad-state": {"state": "pending", "name": "x", "at": 1.0},
        "bad-name": {"state": "approved", "name": 7, "at": 1.0},
        "bad-at": {"state": "approved", "name": "x", "at": "1"},
        "missing-at": {"state": "approved", "name": "x"},
        "not-a-dict": ["approved"],
    }
    path.write_text(json.dumps({"devices": devices}), encoding="utf-8")

    assert JsonDeviceStore(path).load() == {"ok": DeviceRecord("denied", "Bom", 3.0)}


@pytest.mark.parametrize("at", ["NaN", "Infinity", "-Infinity"])
def test_a_denial_without_a_finite_time_is_dropped(tmp_path: Path, at: str) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(
        f'{{"devices": {{"k": {{"state": "denied", "name": "x", "at": {at}}}}}}}', encoding="utf-8"
    )

    assert JsonDeviceStore(path).load() == {}


def test_a_path_that_is_a_directory_loads_empty_and_logs(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "pc-devices.json"
    path.mkdir()

    store = JsonDeviceStore(path)
    with caplog.at_level(logging.WARNING, logger=_LOGGER):
        assert store.load() == {}
    assert not store.api_seen()
    assert len(caplog.records) == 1


def test_save_creates_the_missing_folders_and_leaves_no_temporary_file(tmp_path: Path) -> None:
    path = tmp_path / "a" / "b" / "pc-devices.json"
    store = JsonDeviceStore(path)

    store.save({"k": _RECORD})

    assert sorted(p.name for p in path.parent.iterdir()) == ["pc-devices.json"]
    body = json.loads(path.read_text(encoding="utf-8"))
    assert body["version"] == VERSION
    assert body["apiSeen"] is False
    assert body["devices"] == {"k": {"state": "approved", "name": "Aparelho de teste", "at": 1.5}}


def test_non_ascii_names_are_stored_as_utf8_and_round_trip(tmp_path: Path) -> None:
    path = _path(tmp_path)
    record = DeviceRecord("approved", "Sala de estar ção", 2.0)
    JsonDeviceStore(path).save({"k": record})

    assert "ção" in path.read_text(encoding="utf-8")
    assert JsonDeviceStore(path).load() == {"k": record}


def test_save_replaces_a_corrupt_file_with_a_valid_one(tmp_path: Path) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text("{ broken", encoding="utf-8")
    store = JsonDeviceStore(path)

    store.save({"k": _RECORD})

    assert store.load() == {"k": _RECORD}


def test_a_failed_replace_keeps_the_previous_file_intact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = _path(tmp_path)
    store = JsonDeviceStore(path)
    store.save({"old": _RECORD})
    before = path.read_bytes()

    def failing_replace(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        raise PermissionError("held")

    monkeypatch.setattr(os, "replace", failing_replace)
    with pytest.raises(OSError):
        store.save({"new": DeviceRecord("denied", "Outro", 9.0)})
    monkeypatch.undo()

    assert path.read_bytes() == before
    assert store.load() == {"old": _RECORD}


def _refuse_open(self: Path, *args: object, **kwargs: object) -> None:
    raise PermissionError("no new files here")


def test_a_failed_temporary_write_keeps_the_previous_file_intact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = _path(tmp_path)
    store = JsonDeviceStore(path)
    store.save({"old": _RECORD})
    before = path.read_bytes()

    with monkeypatch.context() as patch, pytest.raises(OSError):
        patch.setattr(Path, "open", _refuse_open)
        store.save({"new": DeviceRecord("denied", "Outro", 9.0)})

    assert path.read_bytes() == before
    assert store.load() == {"old": _RECORD}


def test_a_failed_mark_does_not_set_the_flag_and_a_retry_succeeds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = _path(tmp_path)
    store = JsonDeviceStore(path)
    store.save({"k": _RECORD})

    def refuse_replace(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        raise PermissionError("held")

    with monkeypatch.context() as patch, pytest.raises(OSError):
        patch.setattr(os, "replace", refuse_replace)
        store.mark_api_seen()
    assert not store.api_seen()
    assert not JsonDeviceStore(path).api_seen()

    store.mark_api_seen()
    assert store.api_seen()
    again = JsonDeviceStore(path)
    assert again.api_seen()
    assert again.load() == {"k": _RECORD}


def test_mark_api_seen_twice_does_not_touch_the_file_again(tmp_path: Path) -> None:
    path = _path(tmp_path)
    store = JsonDeviceStore(path)
    store.mark_api_seen()
    first = path.read_bytes()
    path.write_text("{ changed after the first mark", encoding="utf-8")

    store.mark_api_seen()

    assert path.read_text(encoding="utf-8") == "{ changed after the first mark"
    assert json.loads(first)["apiSeen"] is True


def test_the_seen_flag_survives_a_corrupt_file_in_memory_only(tmp_path: Path) -> None:
    path = _path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"apiSeen": True}), encoding="utf-8")
    store = JsonDeviceStore(path)
    assert store.api_seen()

    path.write_text("{ broken", encoding="utf-8")

    assert store.api_seen()  # lido uma vez na criação
    assert not JsonDeviceStore(path).api_seen()


def test_saving_leaves_an_existing_temporary_name_alone(tmp_path: Path) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_text("keep", encoding="utf-8")
    path = _path(tmp_path)
    path.parent.mkdir()
    os.link(outside, path.with_suffix(".tmp"))

    JsonDeviceStore(path).save({"k": _RECORD})

    assert outside.read_text(encoding="utf-8") == "keep"
    assert JsonDeviceStore(path).load() == {"k": _RECORD}
    assert len(list(path.parent.iterdir())) == 2
