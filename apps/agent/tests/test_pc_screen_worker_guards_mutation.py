"""Guards of the screen worker that the other tests leave open."""

import asyncio
import ctypes
import json
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_worker as worker
from uniover_agent.adapters.pc_screen_worker import Offer, ScreenSession

from .test_pc_screen_worker import Channel, session

LAN = "192.168.0.10"
OFFER = json.dumps(
    {"sdp": "v=0", "token": "abc", "tokenTtlSeconds": 10, "maxLifetimeSeconds": 60}
).encode()


@pytest.mark.parametrize("state", ["closed", "failed", "disconnected"])
async def test_a_lost_connection_closes_the_session(state: str) -> None:
    screen, _ = session(LAN)
    screen.peer.connectionState = state
    screen.on_state()
    assert screen.closed.is_set()


@pytest.mark.parametrize(("address", "closed"), [("8.8.8.8", True), (LAN, False)])
async def test_only_a_lan_peer_stays_connected(address: str, closed: bool) -> None:
    screen, _ = session(address)
    screen.on_state()
    assert screen.closed.is_set() is closed


@pytest.mark.parametrize(
    ("label", "ordered", "retransmits", "lifetime"),
    [("other", True, None, None), ("screen", False, None, None),
     ("screen", True, 0, None), ("screen", True, None, 100)],
)  # fmt: skip
async def test_a_channel_that_may_lose_or_reorder_is_refused(
    monkeypatch: pytest.MonkeyPatch,
    label: str,
    ordered: bool,
    retransmits: int | None,
    lifetime: int | None,
) -> None:
    screen = ScreenSession(Offer.parse(OFFER))
    channel = Channel()
    channel.label, channel.ordered = label, ordered
    channel.maxRetransmits, channel.maxPacketLifeTime = retransmits, lifetime  # type: ignore[assignment]
    refused: list[bool] = []
    monkeypatch.setattr(channel, "close", lambda: refused.append(True), raising=False)
    screen.adopt(channel)
    assert refused == [True]
    assert screen.channel is None


@pytest.mark.parametrize(
    "message",
    [b'{"width":1280,"fps":5}', '{"width":1280,"fps":5}' + " " * worker.MAX_MESSAGE_CHARS],
)
async def test_binary_and_oversized_requests_are_rejected(message: str | bytes) -> None:
    screen, _ = session(LAN)
    screen.authorized = True
    screen.on_message(message)
    assert screen.requests.empty()
    assert screen.invalid == 1


async def test_the_token_is_ascii_only_single_use_and_expires_at_the_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    screen, _ = session(LAN)
    screen.authenticate("bilhéte")
    assert screen.closed.is_set()
    screen, _ = session(LAN)
    screen.authenticate("bilhete-de-teste")
    assert screen.authorized and screen.token == ""
    screen, _ = session(LAN)
    monkeypatch.setattr(worker, "monotonic", lambda: screen.auth_deadline)
    screen.authenticate("bilhete-de-teste")
    assert not screen.authorized


async def test_a_failed_state_read_reaches_the_caller() -> None:
    def fail() -> str:
        raise OSError("no desktop")

    async with asyncio.timeout(5):
        with pytest.raises(OSError, match="no desktop"):
            await worker._read_off_loop(fail)


def fake_pipe(monkeypatch: pytest.MonkeyPatch, *lines: bytes) -> None:
    """The parent pipe: hands over the offer (first line), then the unlock requests."""

    class Pipe:
        def __init__(self, target: Any, args: tuple[Any, ...], daemon: bool) -> None:
            loop, raw, _closed, command = args
            if lines:
                for line in lines[1:]:
                    command(line)
                loop.call_soon(raw.set_result, lines[0])

        def start(self) -> None:
            pass

    monkeypatch.setattr(worker, "Thread", Pipe)


async def test_a_parent_that_sends_no_offer_ends_the_worker_in_silence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_pipe(monkeypatch)
    monkeypatch.setattr(worker, "FRAME_TIMEOUT", 0.01)
    replies: list[Any] = []
    async with asyncio.timeout(5):
        await worker._run_worker(replies.append)
    assert replies == []


async def test_unlock_answers_are_relayed_and_dpi_awareness_is_per_monitor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_pipe(monkeypatch, b"not json", b"unlock request")
    contexts: list[int | None] = []

    def set_context(context: ctypes.c_void_p) -> bool:
        contexts.append(context.value)
        return False

    user32 = SimpleNamespace(SetProcessDpiAwarenessContext=set_context)
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(user32=user32), raising=False)
    monkeypatch.setattr(worker, "tray_alive", lambda: True)
    monkeypatch.setattr(worker, "answer_unlock", lambda line, reply: reply({"line": line}))
    monkeypatch.setattr(worker, "Offer", SimpleNamespace(parse=lambda _raw: None))
    replies: list[dict[str, Any]] = []
    await worker._run_worker(replies.append)
    assert {"line": b"unlock request"} in replies
    assert contexts == [ctypes.c_void_p(-4).value]


@pytest.mark.parametrize(
    ("first", "codes"), [({"error": "x", "code": "a"}, ["a"]), ({"k": "ok"}, [None, "unknown"])]
)
async def test_a_crash_is_reported_only_when_no_error_went_out(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    first: dict[str, str],
    codes: list[str | None],
) -> None:
    async def crash(reply: Any) -> None:
        reply(first)
        raise RuntimeError

    monkeypatch.setattr(worker, "_run_worker", crash)
    with pytest.raises(SystemExit):
        await worker.main()
    assert [json.loads(line).get("code") for line in capsys.readouterr().out.splitlines()] == codes
