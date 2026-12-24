"""O desktop de entrada pode mudar entre a leitura e a captura local."""

from collections.abc import Callable

import pytest

from uniover_agent.adapters import pc_screen_capture
from uniover_agent.adapters.pc_screen_capture import capture_frame
from uniover_agent.adapters.pc_screen_frame import Capture, FrameRequest

REQUEST = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
HELPER_FRAME = Capture(1, 8, 4, b"helper")


def _desktops(monkeypatch: pytest.MonkeyPatch, *names: str | None) -> Callable[[], int]:
    """Cada leitura do desktop de entrada consome um nome; devolve quantas restam."""
    pending = list(names)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_windows._input_desktop_name",
        lambda: pending.pop(0),
        raising=False,
    )
    return lambda: len(pending)


def _failing_grab(monkeypatch: pytest.MonkeyPatch) -> list[FrameRequest]:
    calls: list[FrameRequest] = []

    def local(request: FrameRequest, _previous: int | None = None) -> Capture:
        calls.append(request)
        raise OSError("screen grab failed")

    monkeypatch.setattr(pc_screen_capture, "_capture_local", local)
    return calls


@pytest.mark.parametrize("after", ["Winlogon", None])
def test_a_lock_between_the_desktop_check_and_the_grab_uses_the_helper(
    monkeypatch: pytest.MonkeyPatch, after: str | None
) -> None:
    remaining = _desktops(monkeypatch, "Default", after)
    calls = _failing_grab(monkeypatch)
    monkeypatch.setattr(pc_screen_capture, "_capture_secure", lambda _r, _p: HELPER_FRAME)
    assert capture_frame(REQUEST) is HELPER_FRAME
    assert (len(calls), remaining()) == (1, 0)


def test_a_grab_failure_on_the_user_desktop_stays_fatal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _desktops(monkeypatch, "Default", "Default")
    calls = _failing_grab(monkeypatch)
    monkeypatch.setattr(pc_screen_capture, "_capture_secure", lambda _r, _p: HELPER_FRAME)
    with pytest.raises(OSError, match="screen grab failed"):
        capture_frame(REQUEST)
    assert len(calls) == 1
