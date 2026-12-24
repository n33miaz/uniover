"""Capture bounds and unchanged-frame handling for local monitors."""

from types import SimpleNamespace

import pytest
from PIL import Image, ImageGrab

from uniover_agent.adapters import pc_screen_capture
from uniover_agent.adapters.pc_screen_capture import capture_frame
from uniover_agent.adapters.pc_screen_frame import FrameRequest


@pytest.mark.parametrize("area", [None, (-320, -180, 0, 0)])
def test_local_capture_uses_monitor_bounds_and_suppresses_an_unchanged_frame(
    monkeypatch: pytest.MonkeyPatch, area: tuple[int, int, int, int] | None
) -> None:
    metrics = {0: 640, 1: 360}
    user32 = SimpleNamespace(GetSystemMetrics=metrics.__getitem__)
    monkeypatch.setattr(
        pc_screen_capture, "ctypes", SimpleNamespace(windll=SimpleNamespace(user32=user32))
    )
    monkeypatch.setattr("uniover_agent.adapters.pc_windows._input_desktop_name", lambda: "default")
    calls: list[tuple[tuple[int, int, int, int], bool]] = []

    def grab(*, bbox: tuple[int, int, int, int], all_screens: bool = False) -> Image.Image:
        calls.append((bbox, all_screens))
        left, top, right, bottom = bbox
        return Image.new("RGB", (right - left, bottom - top), "#223344")

    monkeypatch.setattr(ImageGrab, "grab", grab)
    request = FrameRequest(320, 5, 0, False, area=area)

    first = capture_frame(request)
    second = capture_frame(request, first.crc)

    assert calls == [(area or (0, 0, 640, 360), area is not None)] * 2
    assert (first.width, first.height) == (320, 180)
    assert first.jpeg is not None
    assert second.crc == first.crc
    assert second.jpeg is None
