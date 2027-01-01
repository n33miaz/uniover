"""Brokered send and refusal behavior tests."""

import pytest

from tests.secure_desktop_test_helpers import (
    RAWS,
    FakeDesktop,
    _client,
    _refuse,
)
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters.pc_windows import PartialSendError
from uniover_agent.ports.pc import CAUSE_ELEVATED_WINDOW, CAUSE_SESSION_LOCKED


def test_locked_refusal_goes_to_helper() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(0, CAUSE_SESSION_LOCKED), lambda: client)
    send(RAWS)
    assert [event.vk for event in desktop.sent] == [0x41, 0x41]


def test_partial_locked_refusal_forwards_only_the_rest() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(1, CAUSE_SESSION_LOCKED), lambda: client)
    send(RAWS)
    assert [event.flags for event in desktop.sent] == [2]


def test_without_helper_the_original_refusal_is_kept() -> None:
    """Regressão do #1037: sem o serviço, a recusa e a causa chegam iguais a antes."""
    send = bridge.brokered_sender(_refuse(0, CAUSE_SESSION_LOCKED), lambda: None)
    with pytest.raises(PartialSendError) as caught:
        send(RAWS)
    assert caught.value.cause == CAUSE_SESSION_LOCKED
    assert caught.value.sent == 0


def test_elevated_window_refusal_never_uses_helper() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(0, CAUSE_ELEVATED_WINDOW), lambda: client)
    with pytest.raises(PartialSendError):
        send(RAWS)
    assert desktop.sent == []


def test_helper_on_user_desktop_refuses_so_error_stays() -> None:
    desktop = FakeDesktop("Default")
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(0, CAUSE_SESSION_LOCKED), lambda: client)
    with pytest.raises(PartialSendError):
        send(RAWS)
    assert desktop.sent == []


def test_elevated_check_only_on_user_desktop() -> None:
    calls = []

    def elevated(x: int, y: int) -> bool:
        calls.append((x, y))
        return True

    names = iter(["Winlogon", None, "Default"])
    check = bridge.user_desktop_only(elevated, lambda: next(names))
    assert check(1, 2) is False
    assert check(1, 2) is False
    assert check(1, 2) is True
    assert calls == [(1, 2)]
