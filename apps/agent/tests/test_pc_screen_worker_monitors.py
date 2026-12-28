"""Cobre o anúncio de monitores (s.mon) e a validação do pedido de quadro (s.get).

Não abre o desktop nem usa a rede: alimenta o canal falso de
`test_pc_screen_worker.py`, de onde importa a sessão e os monitores fixos.
"""

import asyncio
import json
from contextlib import nullcontext
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_worker
from uniover_agent.adapters.pc_screen_monitors import Monitor
from uniover_agent.adapters.pc_screen_worker import Capture, FrameRequest, Probes
from uniover_agent.contracts.pc_screen_mon_v1 import PcScreenMonV1Message
from uniover_agent.core.pc.absolute import layout_print

from .test_pc_screen_worker import LEFT, PRIMARY, RIGHT, session


def test_announce_monitors_includes_virtual_desktop_origin_coordinates() -> None:
    measure, channel = session("192.168.1.6")
    measure.monitors = [PRIMARY, RIGHT]
    measure.announce_monitors()
    assert len(channel.sent) == 1
    assert json.loads(channel.sent[0]) == {
        "k": "s.mon",
        "monitors": [
            {"id": 0, "width": 1920, "height": 1080, "primary": True, "x": 0, "y": 0},
            {"id": 2, "width": 1920, "height": 1080, "primary": False, "x": 1920, "y": 0},
        ],
        "layout": layout_print([PRIMARY, RIGHT]),
    }


def test_frame_request_monitor_is_optional_and_validated() -> None:
    assert FrameRequest.parse({"k": "s.get"}).monitor is None
    assert FrameRequest.parse({"k": "s.get", "monitor": 3}).monitor == 3
    assert FrameRequest.parse({"k": "s.get", "monitor": 0}).monitor == 0
    assert FrameRequest.parse({"k": "s.get", "monitor": 2**31 - 1}).monitor == 2**31 - 1
    bad_values: list[Any] = [None, True, -1, 1.5, "1", 2**31, [], {}]
    for bad in bad_values:
        with pytest.raises(ValueError):
            FrameRequest.parse({"k": "s.get", "monitor": bad})


def test_frame_request_defaults_and_whole_floats_follow_the_schema() -> None:
    request = FrameRequest.parse({"k": "s.get"})
    assert (request.width, request.fps, request.marker, request.reset) == (1280, 5, 0, False)
    request = FrameRequest.parse({"k": "s.get", "width": 640.0, "fps": 10, "monitor": 1.0})
    assert (request.width, request.fps, request.monitor) == (640, 10, 1)


@pytest.mark.parametrize(
    "message",
    [
        {"k": "s.get", "extra": 1},
        {"k": "s.get", "monitor": 0, "unknown": None},
        {"k": "s.mon"},
        {"width": 1280},
        {},
        {"k": "s.get", "width": 127},
        {"k": "s.get", "width": 1921},
        {"k": "s.get", "fps": 0},
        {"k": "s.get", "fps": 11},
        {"k": "s.get", "marker": 65536},
        {"k": "s.get", "marker": -1},
        {"k": "s.get", "reset": 1},
        {"k": "s.get", "reset": None},
        {"k": "s.get", "width": True},
    ],
)
def test_frame_request_refuses_what_the_schema_refuses(message: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        FrameRequest.parse(message)


def test_frame_request_error_does_not_echo_the_payload() -> None:
    with pytest.raises(ValueError) as caught:
        FrameRequest.parse({"k": "s.get", "monitor": None, "segredo": "valor-sigiloso"})
    text = f"{caught.value!s} {caught.value!r}"
    assert "valor-sigiloso" not in text and "segredo" not in text
    assert caught.value.__cause__ is None and caught.value.__suppress_context__


def test_unknown_key_or_null_monitor_from_the_channel_is_rejected_and_counted() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    channel.message(k="s.get", monitor=None)
    channel.message(k="s.get", extra=True)
    assert measure.requests.empty()
    assert measure.invalid == 2
    channel.message(k="s.get", monitor=1)
    assert measure.requests.get_nowait().monitor == 1


def test_announce_monitors_never_sends_an_empty_list() -> None:
    measure, channel = session("192.168.1.6")
    measure.announce_monitors()
    assert channel.sent == []


def test_announced_monitors_match_the_contract_model() -> None:
    measure, channel = session("192.168.1.6")
    measure.monitors = [LEFT, PRIMARY, RIGHT]
    measure.announce_monitors()
    message = PcScreenMonV1Message.model_validate_json(channel.sent[0])
    assert [item.id for item in message.monitors] == [1, 0, 2]
    assert message.layout is not None


async def test_session_without_monitors_announces_nothing_and_still_serves_frames() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()

    def capture(_request: FrameRequest, _previous: int | None) -> Capture:
        return Capture(1, 10, 10, b"jpeg")

    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: []))
    )
    try:
        channel.message(k="s.get")
        async with asyncio.timeout(5):
            await channel.frame_sent.wait()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert [m for m in channel.sent if isinstance(m, str)] == []


async def test_initial_oserror_and_empty_list_retry_until_the_monitors_appear(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_screen_worker, "MONITOR_RETRY_INTERVAL", 0.001)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    calls = 0

    def read() -> list[Monitor]:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("transient")
        return [] if calls == 2 else [PRIMARY]

    task = asyncio.create_task(
        measure.stream(lambda *_: Capture(1, 10, 10, b"j"), lambda: 0, nullcontext, Probes(read))
    )
    try:
        async with asyncio.timeout(5):
            await channel.message_sent.wait()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert calls >= 3
    assert json.loads(channel.sent[0])["k"] == "s.mon"
    assert measure.monitors == [PRIMARY]


def test_announced_monitors_are_capped_at_16_keeping_the_primary() -> None:
    measure, channel = session("192.168.1.6")
    measure.monitors = [Monitor(i, i * 10, 0, 10, 10, i == 20) for i in range(21)]
    measure.announce_monitors()
    message = PcScreenMonV1Message.model_validate_json(channel.sent[0])
    ids = [item.id for item in message.monitors]
    assert len(ids) == 16 and 20 in ids and ids[:15] == list(range(15))


async def test_empty_layout_reading_keeps_the_announced_monitors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    layout = [PRIMARY]
    rejected = asyncio.Event()

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        return Capture(1, 10, 10, b"jpeg")

    original_reject = measure.reject_request

    def reject() -> None:
        original_reject()
        rejected.set()

    monkeypatch.setattr(measure, "reject_request", reject)
    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: list(layout)))
    )
    try:
        async with asyncio.timeout(5):
            await channel.message_sent.wait()
        layout.clear()
        channel.message(k="s.get", monitor=7)
        async with asyncio.timeout(5):
            await rejected.wait()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    announced_messages = [json.loads(m) for m in channel.sent if isinstance(m, str)]
    assert [m["k"] for m in announced_messages] == ["s.mon"]
    for item in announced_messages:
        PcScreenMonV1Message.model_validate(item)
    assert measure.monitors == [PRIMARY]
