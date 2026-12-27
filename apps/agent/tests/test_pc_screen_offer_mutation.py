"""Offer fields, queued frame discarding and pipe boundaries of the screen worker."""

import asyncio
import ctypes
import json
from functools import partial
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters import pc_screen_worker as worker
from uniover_agent.adapters.pc_screen_worker import (
    BINARY_PROTOCOL,
    Offer,
    drop_waiting_frames,
)


def offer_line(**changes: Any) -> bytes:
    data = {"sdp": "v=0", "token": "abc", "tokenTtlSeconds": 30, "maxLifetimeSeconds": 60}
    return json.dumps(data | changes).encode()


@pytest.mark.parametrize(("sent", "kept"), [("Celular", "Celular"), (7, None), (None, None)])
def test_the_offer_keeps_only_a_text_device_name(sent: Any, kept: str | None) -> None:
    assert Offer.parse(offer_line(deviceName=sent)).device_name == kept


def chunk(stream_id: int, protocol: int) -> SimpleNamespace:
    return SimpleNamespace(
        stream_id=stream_id, protocol=protocol, _abandoned=False, _retransmit=True
    )


def test_only_the_frames_of_this_channel_are_discarded() -> None:
    mine = MagicMock(id=1)
    other = MagicMock(id=3)
    frame = (mine, BINARY_PROTOCOL, b"abcd")
    text = (mine, BINARY_PROTOCOL - 2, b"text")
    foreign = (other, BINARY_PROTOCOL, b"other")
    sent = chunk(1, BINARY_PROTOCOL)
    kept = [chunk(1, BINARY_PROTOCOL - 2), chunk(3, BINARY_PROTOCOL)]
    sctp = MagicMock(
        _data_channel_queue=[frame, text, foreign],
        _sent_queue=[sent, *kept],
        _outbound_queue=[],
        _remote_partial_reliability=True,
    )
    mine.transport = sctp

    assert drop_waiting_frames(mine) is True

    assert sctp._data_channel_queue == [text, foreign]
    mine._addBufferedAmount.assert_called_once_with(-4)
    assert (sent._abandoned, sent._retransmit) == (True, False)
    assert [c._abandoned for c in kept] == [False, False]
    sctp._flight_size_decrease.assert_called_once_with(sent)


async def test_the_session_gets_the_viewing_and_device_of_the_offer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    viewing = "0123456789abcdef0123456789abcdef"
    offer = Offer("v=0", "abc", 30, 60, (), viewing, "Celular")
    seen: list[Any] = []
    replies: list[dict[str, Any]] = []

    class Session:
        def __init__(self, given: Offer) -> None:
            seen.append(given)

        async def run(self, *args: Any) -> None:
            seen.extend(args)

    def read_pipe(loop: Any, raw: asyncio.Future[bytes], *_: Any) -> None:
        loop.call_soon_threadsafe(raw.set_result, b"{}")

    monkeypatch.setattr(worker, "_read_pipe", read_pipe)
    monkeypatch.setattr(worker.Offer, "parse", lambda _line: offer)
    monkeypatch.setattr(worker, "tray_alive", lambda: True)
    monkeypatch.setattr(ctypes, "windll", MagicMock(), raising=False)
    monkeypatch.setattr(worker, "ScreenSession", Session)

    await worker._run_worker(replies.append)

    session_offer, run_offer, closed, reply, indicator = seen
    assert session_offer is offer and run_offer is offer
    assert isinstance(closed, asyncio.Event) and reply == replies.append
    assert isinstance(indicator, partial)
    assert (indicator.args, indicator.keywords) == ((viewing,), {"device_name": "Celular"})
    assert replies == []
