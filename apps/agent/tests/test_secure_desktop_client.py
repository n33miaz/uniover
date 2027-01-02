"""Broker client behavior tests."""

from typing import Any

import pytest

from tests.secure_desktop_test_helpers import FakeDesktop, LoopChannel, _client, _session
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.core.pc.secure_desktop import SECRET_BYTES, InputEvent


def test_client_sends_through_helper() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    events = [InputEvent("keyboard", 0, vk=0x0D), InputEvent("keyboard", 2, vk=0x0D)]
    assert client.send(events) == 2
    assert desktop.sent == events
    assert client.desktop() == "winlogon"


def test_client_with_wrong_secret_gets_nothing_and_backs_off() -> None:
    desktop = FakeDesktop()
    now = [0.0]
    session = _session(desktop)
    opened = []

    def opener() -> tuple[Any, bytes]:
        opened.append(1)
        return LoopChannel(session), b"\x00" * SECRET_BYTES

    client = bridge.BrokerClient(opener, retry_seconds=5, monotonic=lambda: now[0])
    assert client.send([InputEvent("keyboard", 0, vk=0x41)]) is None
    assert client.send([InputEvent("keyboard", 0, vk=0x41)]) is None
    assert len(opened) == 1
    assert desktop.sent == []
    now[0] = 6.0
    client.send([InputEvent("keyboard", 0, vk=0x41)])
    assert len(opened) == 2


def test_client_without_service_returns_none() -> None:
    def opener() -> tuple[Any, bytes]:
        raise FileNotFoundError

    client = bridge.BrokerClient(opener)
    assert client.send([InputEvent("keyboard", 0, vk=0x41)]) is None
    assert client.capture((0, 0, 4, 4)) is None
    assert client.desktop() is None


def test_client_capture_returns_pixels() -> None:
    client = _client(FakeDesktop())
    shot = client.capture((0, 0, 4, 2))
    assert shot is not None
    assert shot[:2] == (4, 2)
    assert len(shot[2]) == 4 * 2 * 3


def test_flag_off_disables_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(bridge.ENV_FLAG, "0")
    assert bridge.shared_client() is None
    assert bridge.enabled({bridge.ENV_FLAG: "off"}) is False
    assert bridge.enabled({}) is True
