"""Entradas inválidas e falhas do arquivo de aparelhos que as outras suítes não exercitam."""

import json
from pathlib import Path
from typing import cast

import pytest

from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.ports.pc_devices import DeviceRecord

_RECORD = DeviceRecord("approved", "Aparelho de teste", 1.5)


@pytest.mark.parametrize("state", [None, True, 1, "APPROVED", ""])
def test_an_invalid_state_drops_only_its_entry(tmp_path: Path, state: object) -> None:
    path = tmp_path / "pc-devices.json"
    devices = {
        "bad": {"state": state, "name": "x", "at": 1.0},
        "good": {"state": "approved", "name": "Aparelho de teste", "at": 1.5},
    }
    path.write_text(json.dumps({"devices": devices}), encoding="utf-8")

    assert JsonDeviceStore(path).load() == {"good": _RECORD}


@pytest.mark.xfail(
    raises=TypeError,
    strict=True,
    reason="defeito conhecido: um estado em lista ou objeto derruba a leitura",
)
@pytest.mark.parametrize("state", [[], {}], ids=["list", "object"])
def test_an_unhashable_state_drops_only_its_entry(tmp_path: Path, state: object) -> None:
    path = tmp_path / "pc-devices.json"
    devices = {"bad": {"state": state, "name": "x", "at": 1.0}}
    path.write_text(json.dumps({"devices": devices}), encoding="utf-8")

    assert JsonDeviceStore(path).load() == {}


def test_marking_over_a_corrupt_file_replaces_it_with_a_valid_one(tmp_path: Path) -> None:
    path = tmp_path / "pc-devices.json"
    path.write_text("{ broken", encoding="utf-8")

    JsonDeviceStore(path).mark_api_seen()

    again = JsonDeviceStore(path)
    assert again.api_seen()
    assert again.load() == {}


def test_a_record_that_cannot_be_serialized_keeps_the_previous_file(tmp_path: Path) -> None:
    path = tmp_path / "pc-devices.json"
    store = JsonDeviceStore(path)
    store.save({"old": _RECORD})
    before = path.read_bytes()
    invalid = DeviceRecord("approved", "x", cast("float", object()))

    with pytest.raises(TypeError):
        store.save({"new": invalid})

    assert path.read_bytes() == before
    assert list(tmp_path.iterdir()) == [path]
