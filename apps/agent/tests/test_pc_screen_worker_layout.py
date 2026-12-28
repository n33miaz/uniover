"""Cobre a escolha do monitor e a releitura do arranjo sem abrir o desktop."""

import asyncio
import json
import sys
from contextlib import nullcontext
from typing import Any

import pytest
from PIL import Image

from uniover_agent.adapters import pc_screen_worker
from uniover_agent.adapters.pc_screen_monitors import Monitor, list_monitors
from uniover_agent.adapters.pc_screen_worker import (
    FRAME_TIMEOUT,
    Capture,
    FrameRequest,
    Probes,
    capture_frame,
)
from uniover_agent.core.pc.absolute import MAX_MONITOR_ID, layout_print

from .test_pc_screen_worker import LEFT, PRIMARY, WORKER, session


async def test_s_mon_lists_every_monitor_and_requests_pick_one_by_id() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    areas: list[tuple[int, int, int, int] | None] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(len(areas), 10, 10, b"jpeg")

    probes = Probes(monitors=lambda: [LEFT, PRIMARY])
    task = asyncio.create_task(measure.stream(capture, lambda: 0, nullcontext, probes))
    try:
        channel.message(k="s.get")
        await asyncio.sleep(0.05)
        channel.message(k="s.get", monitor=1)
        await asyncio.sleep(0.3)
        channel.message(k="s.get", monitor=0)
        await asyncio.sleep(0.3)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    first = json.loads(channel.sent[0])
    assert first == {
        "k": "s.mon",
        "monitors": [
            {"id": 1, "width": 1280, "height": 1024, "primary": False, "x": -1280, "y": -200},
            {"id": 0, "width": 1920, "height": 1080, "primary": True, "x": 0, "y": 0},
        ],
        "layout": layout_print([LEFT, PRIMARY]),
    }
    # Sem monitor pedido a captura fica no caminho do principal (sem área).
    assert areas == [None, (-1280, -200, 0, 824), (0, 0, 1920, 1080)]


async def test_monitor_layout_is_reread_and_announced_when_it_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(f"{WORKER}.MONITOR_RECHECK_FRAMES", 2)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    layout = [PRIMARY]
    areas: list[tuple[int, int, int, int] | None] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(len(areas), 10, 10, b"jpeg")

    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: list(layout)))
    )
    try:
        channel.message(k="s.get", monitor=0)
        await asyncio.sleep(0.1)
        layout[:] = [Monitor(0, 0, 0, 2560, 1440, True)]
        for _ in range(3):
            channel.message(k="s.get", monitor=0)
            await asyncio.sleep(0.3)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    texts = [json.loads(m) for m in channel.sent if isinstance(m, str)]
    announced = [m for m in texts if m.get("k") == "s.mon"]
    assert [a["monitors"][0]["width"] for a in announced] == [1920, 2560]
    # O arranjo novo tem outra impressão: o toque com a antiga é recusado como `stale_layout`.
    assert [a["layout"] for a in announced] == [
        layout_print([PRIMARY]),
        layout_print([Monitor(0, 0, 0, 2560, 1440, True)]),
    ]
    assert areas[0] == (0, 0, 1920, 1080)
    assert areas[-1] == (0, 0, 2560, 1440)


async def test_monitor_layout_refresh_waits_after_each_failure_and_recovers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 100.0
    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    monkeypatch.setattr(pc_screen_worker, "MONITOR_RECHECK_FRAMES", 2)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    updated = Monitor(0, 0, 0, 2560, 1440, True)
    read_times: list[float] = []
    areas: list[tuple[int, int, int, int] | None] = []
    frame_sent = asyncio.Event()
    send = channel.send

    def read_monitors() -> list[Monitor]:
        read_times.append(now)
        if len(read_times) in (2, 3):
            raise OSError("Falha ao enumerar os monitores.")
        return [PRIMARY if len(read_times) == 1 else updated]

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(1, 10, 10, b"jpeg")

    def send_frame(payload: str | bytes) -> None:
        send(payload)
        if isinstance(payload, bytes):
            frame_sent.set()

    monkeypatch.setattr(channel, "send", send_frame)
    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=read_monitors))
    )
    try:
        for frame_time in (100.0, 100.25, 100.5, 101.25, 101.5, 102.25, 102.5):
            now = frame_time
            channel.message(k="s.get", monitor=0)
            await asyncio.wait_for(frame_sent.wait(), timeout=FRAME_TIMEOUT)
            frame_sent.clear()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    assert read_times == [100.0, 100.25, 101.25, 102.25]
    assert areas == [PRIMARY.area] * 5 + [updated.area] * 2
    announced = [json.loads(message) for message in channel.sent if isinstance(message, str)]
    assert [message["k"] for message in announced] == ["s.mon", "s.mon"]
    assert [message["layout"] for message in announced] == [
        layout_print([PRIMARY]),
        layout_print([updated]),
    ]


async def test_unknown_monitor_triggers_a_layout_reread_before_rejecting() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    layout = [PRIMARY]
    areas: list[tuple[int, int, int, int] | None] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(1, 10, 10, b"jpeg")

    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: list(layout)))
    )
    try:
        await asyncio.wait_for(channel.message_sent.wait(), timeout=FRAME_TIMEOUT)
        layout.append(LEFT)
        channel.message(k="s.get", monitor=1)
        await asyncio.wait_for(channel.frame_sent.wait(), timeout=FRAME_TIMEOUT)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert (measure.invalid, areas) == (0, [LEFT.area])


async def test_unknown_monitor_is_an_invalid_request_and_the_loop_survives(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    captured: list[FrameRequest] = []
    rejected = asyncio.Event()
    reject_request = measure.reject_request

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        captured.append(request)
        return Capture(1, 10, 10, b"jpeg")

    def reject() -> None:
        reject_request()
        rejected.set()

    monkeypatch.setattr(measure, "reject_request", reject)
    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: [PRIMARY]))
    )
    try:
        channel.message(k="s.get", monitor=7)
        await asyncio.wait_for(rejected.wait(), timeout=FRAME_TIMEOUT)
        assert (measure.invalid, captured, measure.closed.is_set()) == (1, [], False)
        channel.message(k="s.get")
        await asyncio.wait_for(channel.frame_sent.wait(), timeout=FRAME_TIMEOUT)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert len(captured) == 1 and captured[0].monitor is None


def test_capture_uses_the_virtual_rectangle_and_the_width_limit_applies_to_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    grabbed: list[dict[str, Any]] = []

    def grab(**kwargs: Any) -> Image.Image:
        grabbed.append(kwargs)
        return Image.new("RGB", (1280, 1024), "#112233")

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_capture.ImageGrab.grab", grab)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_windows._input_desktop_name",
        lambda: "default",
        raising=False,
    )
    request = FrameRequest(640, 5, 0, False, 1, LEFT.area)
    shot = capture_frame(request)
    assert grabbed == [{"bbox": (-1280, -200, 0, 824), "all_screens": True}]
    assert (shot.width, shot.height) == (640, 512)


@pytest.mark.skipif(sys.platform != "win32", reason="usa a API real de monitores do Windows")
def test_list_monitors_reads_the_real_layout() -> None:
    monitors = list_monitors()
    assert monitors
    assert len({m.id for m in monitors}) == len(monitors)
    assert all(0 <= m.id <= MAX_MONITOR_ID for m in monitors)
    assert sum(m.primary for m in monitors) == 1
    assert all(m.width > 0 and m.height > 0 for m in monitors)
