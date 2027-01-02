"""A request that does not put the question on the TV says why, with a code the API passes on.

The whole setup of the TV is real; only the socket to the TV and its REST answer are replaced.
"""

import asyncio
import threading
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

import pytest
import websocket

from uniover_agent.adapters import tv_samsung
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.composition import tv_search
from uniover_agent.composition.samsung_access import samsung_permission_key
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, CommandResult, EnvelopeFactory, EnvelopeGate, HandleCommand
from uniover_agent.core.domain import ResultStatus
from uniover_agent.core.tv import permission as permission_module

from .support import AGENT_ID

HOST = "192.168.0.11"
REQUEST = "tv.permission.request.v1"
PAIR = "tv.pair.v1"
MINE = DiscoveredTv(HOST, "samsung", ("duid-1",), "Sala")
OTHER = DiscoveredTv("192.168.0.77", "samsung", ("duid-2",), "Quarto")
ACCEPTED = '{"event": "ms.channel.connect", "data": {"token": "kept"}}'


class Socket:
    """The channel of a TV that took the request: `answer` is what it says, `None` is silence."""

    def __init__(self, answer: str | None) -> None:
        self.answer = answer
        self.closed = threading.Event()

    def recv(self) -> str:
        if self.answer is None:
            self.closed.wait(5)
            raise websocket.WebSocketTimeoutException
        return self.answer

    def settimeout(self, seconds: float) -> None:
        del seconds

    def close(self, *_args: Any, **_kwargs: Any) -> None:
        self.closed.set()


class Tv:
    def __init__(self) -> None:
        self.power: str | None = "on"
        self.answer: str | None = None
        self.error: Exception | None = None
        # A TV that never finishes the handshake.
        self.stuck: threading.Event | None = None
        self.sockets: list[Socket] = []
        self.attempts = 0

    def connect(self, *_args: Any, **_kwargs: Any) -> Socket:
        self.attempts += 1
        if self.stuck is not None:
            self.stuck.wait(5)
        if self.error is not None:
            raise self.error
        self.sockets.append(Socket(self.answer))
        return self.sockets[-1]

    async def info(self, host: str) -> dict[str, Any]:
        del host
        device = {"type": "Samsung SmartTV", "duid": "duid-1"}
        return {"device": device | ({"PowerState": self.power} if self.power else {})}


@pytest.fixture
def tv(monkeypatch: pytest.MonkeyPatch) -> Tv:
    fake = Tv()
    monkeypatch.setattr(websocket, "create_connection", fake.connect)
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", fake.info)
    # Short waits; without the fix there is nothing to shorten.
    monkeypatch.setattr(permission_module, "ASK_SECONDS", 1.0, raising=False)
    monkeypatch.setattr(permission_module, "REFUSAL_SECONDS", 0.2, raising=False)
    return fake


class Pc:
    def __init__(self, *, marked: bool) -> None:
        self.store = FakeSecretStore()
        self.store.set(samsung_token_name("sala"), "kept")
        if marked:
            self.store.set(samsung_permission_key("sala"), "needed")
        self.transport = FakeTransport()
        self.transport._connected = True
        clock = FakeClock()
        settings = Settings(
            tv_kind="samsung",
            tv_host=HOST,
            tv_name="sala",
            tv_id_hint="duid-1",
            tv_samsung_cert_check=False,
        )
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
        setup = build_tv(settings, clock, self.transport, envelopes, self.store)
        assert setup is not None
        assert setup.leases is not None
        self.setup: TvSetup = setup
        setup.leases.grant("screen", 30)

    async def request(self, body: dict[str, Any] | None = None) -> CommandResult:
        return await self.setup.handlers[REQUEST](Command("c", REQUEST, body or {}))

    async def states(self) -> list[str]:
        await asyncio.sleep(0.1)
        sent = [m for m in self.transport.sent if m["type"] == "tv.permission.v1"]
        return [m["body"]["state"] for m in sent]

    @property
    def token(self) -> str | None:
        return self.store.get(samsung_token_name("sala"))


@asynccontextmanager
async def running(*, marked: bool = True) -> AsyncIterator[Pc]:
    pc = Pc(marked=marked)
    try:
        yield pc
    finally:
        for close in pc.setup.closers:
            await close()
        await pc.setup.manager.aclose()


# --- the answer waits for the TV ------------------------------------------------------------------


@pytest.mark.parametrize("marked", [True, False])
@pytest.mark.parametrize(
    ("answer", "code"),
    [
        ('{"event": "ms.channel.unauthorized"}', "permission_refused"),
        ('{"event": "ms.channel.timeOut"}', "pair_timeout"),
    ],
)
async def test_a_tv_that_refuses_at_once_says_so(
    tv: Tv, answer: str, code: str, marked: bool
) -> None:
    tv.answer = answer
    async with running(marked=marked) as pc:
        result = await pc.request()
        assert (result.status, result.code) == (ResultStatus.FAILED, code)
        # The screens learn it too, and nothing the PC kept is lost.
        assert await pc.states() == ["needed"]
        assert pc.token == "kept"
        assert tv.attempts == 1


@pytest.mark.parametrize("error", [ConnectionRefusedError(HOST), TimeoutError(HOST)])
async def test_a_tv_that_does_not_open_the_channel_is_unreachable(tv: Tv, error: Exception) -> None:
    tv.error = error
    async with running() as pc:
        result = await pc.request()
        assert (result.status, result.code) == (ResultStatus.FAILED, "tv_unreachable")
        assert HOST not in result.detail


async def test_an_unexpected_error_has_a_code_and_keeps_its_text(tv: Tv) -> None:
    tv.error = ValueError("secret detail")
    async with running() as pc:
        result = await pc.request()
        assert (result.status, result.code) == (ResultStatus.FAILED, "pair_failed")
        assert "secret" not in result.detail


async def test_a_tv_that_never_takes_the_request_is_given_up(tv: Tv) -> None:
    tv.stuck = threading.Event()
    async with running() as pc:
        result = await pc.request()
        assert (result.status, result.code) == (ResultStatus.FAILED, "tv_unreachable")
        # Answered as failed, so the question may not appear afterwards.
        await asyncio.sleep(0.1)
        tv.stuck.set()
        await asyncio.sleep(0.1)
        assert all(socket.closed.is_set() for socket in tv.sockets)
        assert await pc.states() == []


async def test_a_question_on_the_tv_answers_ok_and_its_end_is_told(tv: Tv) -> None:
    async with running() as pc:
        result = await pc.request()
        assert result.status is ResultStatus.OK
        again = await pc.request()
        assert again.code == "permission_in_progress"
        assert await pc.states() == []
        tv.sockets[0].close()  # nobody accepted
        assert await pc.states() == ["needed"]
        assert tv.attempts == 1


@pytest.mark.parametrize("marked", [True, False])
async def test_a_tv_that_still_knows_the_pc_tells_it_once(tv: Tv, marked: bool) -> None:
    tv.answer = ACCEPTED
    async with running(marked=marked) as pc:
        assert (await pc.request()).status is ResultStatus.OK
        assert await pc.states() == ["granted"]


# --- a TV in standby ------------------------------------------------------------------------------


@pytest.mark.parametrize("power", ["standby", "off"])
async def test_a_tv_in_standby_is_not_asked(tv: Tv, power: str) -> None:
    tv.power = power
    async with running() as pc:
        result = await pc.request()
        assert (result.status, result.code) == (ResultStatus.FAILED, "tv_standby")
        assert tv.attempts == 0


async def test_a_tv_that_does_not_tell_its_power_is_asked(tv: Tv) -> None:
    tv.power = None
    async with running() as pc:
        assert (await pc.request()).status is ResultStatus.OK
        assert tv.attempts == 1


# --- right after a change of TV, and which TV the request is for ----------------------------------

Reached = tuple[TvSetup, list[str]]


@pytest.fixture
def reached(tv: Tv, monkeypatch: pytest.MonkeyPatch) -> Reached:
    """The two requests as the setup wires them, over handlers that only note what got through."""
    seen: list[str] = []

    def note(kind: str) -> Callable[[Command], Awaitable[CommandResult]]:
        async def handle(command: Command) -> CommandResult:
            seen.append(kind)
            return CommandResult(command.id, ResultStatus.OK)

        return handle

    async def scan() -> list[DiscoveredTv]:
        return [MINE, OTHER]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    monkeypatch.setattr(
        "uniover_agent.adapters.tv_nearby.scan_targets", lambda: [("192.168.0.5", 24)]
    )
    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.on_searched_network", lambda *_: True)
    monkeypatch.setattr(RuntimeFlagSignals, "request_restart", lambda _self: None)
    setup = Pc(marked=True).setup
    setup.handlers.update({kind: note(kind) for kind in (REQUEST, PAIR)})
    tv_search.attach_discovery(
        setup,
        Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala", tv_id_hint="duid-1"),
        FakeClock(),
    )
    return setup, seen


async def send(setup: TvSetup, kind: str, body: dict[str, Any]) -> CommandResult:
    return await setup.handlers[kind](Command("c", kind, body))


async def search(setup: TvSetup) -> None:
    body = {"requestId": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea0"}
    await setup.handlers["tv.discover.v1"](
        Command("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1", "tv.discover.v1", body)
    )


@pytest.mark.parametrize("kind", [REQUEST, PAIR])
async def test_after_a_change_of_tv_the_previous_one_is_not_asked(
    reached: Reached, kind: str
) -> None:
    setup, seen = reached
    await search(setup)
    switched = await send(setup, "tv.select.v1", {"tvId": opaque_id(OTHER)})
    assert switched.status is ResultStatus.OK
    assert (await send(setup, kind, {})).code == "agent_stopping"
    assert seen == []
    # Giving up a pairing always goes through.
    assert (await send(setup, PAIR, {"cancel": True})).status is ResultStatus.OK


@pytest.mark.parametrize("searched", [True, False])
@pytest.mark.parametrize("kind", [REQUEST, PAIR])
async def test_a_request_for_another_tv_is_not_sent_to_this_one(
    reached: Reached, kind: str, searched: bool
) -> None:
    setup, seen = reached
    if searched:
        await search(setup)
    result = await send(setup, kind, {"tvId": opaque_id(OTHER)})
    assert (result.status, result.code) == (ResultStatus.REJECTED, "tv_not_selected")
    assert seen == []
    assert (await send(setup, kind, {"tvId": opaque_id(MINE)})).status is ResultStatus.OK
    # An API that does not name the TV is answered as before.
    assert (await send(setup, kind, {})).status is ResultStatus.OK
    assert seen == [kind, kind]


async def test_the_address_of_the_last_search_names_a_tv_without_an_identifier(
    reached: Reached, monkeypatch: pytest.MonkeyPatch
) -> None:
    setup, seen = reached
    # The search read another identifier than the one in the file.
    renamed = DiscoveredTv(HOST, "samsung", ("other-form", "duid-1"), "Sala")

    async def scan() -> list[DiscoveredTv]:
        return [renamed]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    await search(setup)
    assert (await send(setup, REQUEST, {"tvId": opaque_id(renamed)})).status is ResultStatus.OK
    assert seen == [REQUEST]


def test_the_target_is_offered_to_the_api() -> None:
    assert "tv.target.v1" in Pc(marked=True).setup.capabilities


# --- a PC that cannot ask -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "code"), [(REQUEST, "unsupported"), (PAIR, "unsupported"), ("tv.other.v1", "")]
)
async def test_a_pc_without_the_request_says_unsupported(kind: str, code: str) -> None:
    result = await HandleCommand({}, FakeClock())(Command("c", kind, {}))
    assert (result.status, result.code) == (ResultStatus.REJECTED, code)
