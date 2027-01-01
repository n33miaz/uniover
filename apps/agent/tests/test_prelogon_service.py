"""The network component (ADR 0046, required tests 1, 5, 8, 9 and 10).

The core, the envelopes, the pipe client and the helper broker are the real ones; the API, the
phone and Windows are stand-ins."""

import asyncio
import base64
import json
import logging
import os
import subprocess
import sys
import threading
import time
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid7

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from websockets.exceptions import ConnectionClosedError
from websockets.frames import Close

from tests.test_prelogon_rules import FakeGuard
from uniover_agent import main as main_module
from uniover_agent.adapters import prelogon_channel as channel
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.composition import prelogon as composition
from uniover_agent.composition import system
from uniover_agent.composition.secure_desktop import UNLOCK_FILE
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SID,
    SessionReading,
    SessionState,
    SignInScreen,
    StartLog,
)
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_HIGH,
    LOCAL_SERVICE_SID,
    MAX_EVENTS,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    PeerFacts,
    RateLimiter,
    encode_message,
    read_message,
    service_refusal,
)
from uniover_agent.core.pc.unlock_gate import (
    PRELOGON_DOMAIN,
    PROOF_DOMAIN,
    Challenges,
    SignedProofs,
    UnlockGate,
    encode_proof,
    key_id,
    proof_message,
)
from uniover_agent.core.prelogon_service import (
    ApiLink,
    ApiRefused,
    HelperGone,
    PhoneSession,
    PrelogonEnvelopes,
    PrelogonService,
    PrelogonSettings,
    PrelogonTimings,
    SettingsUnavailable,
)
from uniover_agent.ports.transport import CredentialRejected, PolicyViolation, TransportError

AGENT = "pc-sala"
KEY = Ed25519PrivateKey.generate()
TOKEN = "t" * 43
CREDENTIAL = "c" * 43
SECRET = b"s" * 32
MARKED = "senha-marcada-8431"
SETTINGS = PrelogonSettings("https://uniover.example.com", AGENT, CREDENTIAL)
SIGN_IN_SCREEN = SessionReading(SessionState.CONNECTED, False)
SOMEONE = SessionReading(SessionState.ACTIVE, True)
AREA = (0, 0, 2, 1)
FAST = PrelogonTimings(poll_seconds=0.005, retry_seconds=0.001, max_backoff_seconds=0.001)


def typed(text: str) -> list[InputEvent]:
    return [InputEvent("keyboard", flags=4, scan=ord(letter)) for letter in text]


# --- stand-ins --------------------------------------------------------------------------------


class Windows:
    """The sign-in screen and its helper: the real broker and gate behind a pipe in memory."""

    def __init__(self) -> None:
        self.up = True
        self.alone = True
        self.typed: list[InputEvent] = []
        self.grabs = 0
        self.connections = 0
        self.challenges = Challenges(time.monotonic)
        verify = SignedProofs(
            (KEY.public_key(),), AGENT, 1, self.challenges, domain=PRELOGON_DOMAIN
        )
        self.gate = UnlockGate(
            verify, time.monotonic, challenges=self.challenges, key_ids=(key_id(KEY.public_key()),)
        )
        self.gate.arm()

    def current(self) -> str:
        return "Winlogon"

    def send(self, events: Sequence[InputEvent], *, ready: Any = None, hold: Any = None) -> int:
        assert ready is not None and ready()
        with hold():
            self.typed += events
        return len(events)

    def grab(self, _request: CaptureRequest, *, ready: Any = None) -> tuple[int, int, bytes]:
        assert ready is not None and ready()
        self.grabs += 1
        return 2, 1, bytes(6)

    def open(self) -> tuple[int, channel.Channel, bytes]:
        if not self.up or not self.alone:
            raise FileNotFoundError
        self.connections += 1
        return 1, Pipe(self), SECRET

    def sessions(self) -> list[SessionReading]:
        return [SIGN_IN_SCREEN if self.alone else SOMEONE]


class Pipe:
    def __init__(self, windows: Windows) -> None:
        self._windows = windows
        events, captures, states = (RateLimiter(9999, 9999, time.monotonic) for _ in range(3))
        screen = SignInScreen(lambda: windows.alone, lambda: [(1, 0, 0, 2, 1, True)])
        self._broker = BrokerSession(
            SECRET,
            windows,
            AuditCounters(),
            events,
            captures,
            states,
            gate=windows.gate,
            sign_in=screen,
        )
        self._answer = b""
        self._open = True

    def write(self, data: bytes) -> None:
        if not self._open or not self._windows.up:
            raise EOFError
        view = [data]

        def read(size: int) -> bytes:
            piece, view[0] = view[0][:size], view[0][size:]
            return piece

        reply, body, self._open = self._broker.handle(read_message(read)[0])
        self._answer = encode_message(reply, body)

    def read_exact(self, size: int) -> bytes:
        piece, self._answer = self._answer[:size], self._answer[size:]
        return piece

    def cancel(self) -> None: ...

    def close(self) -> None:
        self._open = False
        self._broker.close()


class Api:
    """The API end of the channel. `down`: how many times the network is not there yet."""

    def __init__(self) -> None:
        self.failures: list[Exception] = []
        self.connects = 0
        self.connected = False
        self.sent: list[dict[str, Any]] = []
        self.inbox: asyncio.Queue[str | Exception] = asyncio.Queue()
        self.news = asyncio.Event()

    async def connect(self) -> None:
        self.connects += 1
        if self.failures:
            raise self.failures.pop(0)
        self.connected = True

    async def send(self, message: dict[str, Any]) -> None:
        self.sent.append(message)
        self.news.set()

    async def incoming(self) -> AsyncIterator[str]:
        while True:
            item = await self.inbox.get()
            if isinstance(item, Exception):
                raise item
            yield item

    async def close(self) -> None:
        self.connected = False

    def tell(self, kind: str, body: dict[str, Any]) -> str:
        message_id = str(uuid7())
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        envelope = {
            "v": 1,
            "id": message_id,
            "type": kind,
            "source": "api",
            "target": f"agent:{AGENT}",
            "ts": now,
            "correlationId": None,
            "body": body,
        }
        self.inbox.put_nowait(json.dumps(envelope))
        return message_id

    async def expect(self, kind: str, count: int = 1, **body: Any) -> dict[str, Any]:
        """The `count`th message of this kind with these fields in its body."""
        async with asyncio.timeout(5):
            while True:
                self.news.clear()
                found = [
                    m
                    for m in self.sent
                    if m["type"] == f"prelogon.{kind}.v1" and body.items() <= m["body"].items()
                ]
                if len(found) >= count:
                    return found[count - 1]
                await self.news.wait()


class Phone:
    """The direct channel, without WebRTC: what the peer would do with the session."""

    def __init__(self, session: PhoneSession) -> None:
        self.session = session
        self.closed_with: str | None = None
        self.closed = asyncio.Event()

    async def accept_offer(self, _sdp: str) -> str:
        return "v=0 answer"

    async def close(self, reason: str) -> None:
        self.closed_with = reason
        self.closed.set()


class Lab:
    def __init__(self, timings: PrelogonTimings = FAST) -> None:
        self.windows = Windows()
        self.api = Api()
        self.phones: list[Phone] = []
        self.pauses: list[float] = []
        self.stop = asyncio.Event()
        self.settings: list[PrelogonSettings | SettingsUnavailable] = [SETTINGS]
        self.steps: list[str] = []
        gate = EnvelopeGate(AGENT)
        self.link = ApiLink(
            self.api, PrelogonEnvelopes(AGENT, gate, FakeClock()), gate, self._phone
        )
        self.service = PrelogonService(
            load=self._load,
            connect=lambda _settings: self.link,
            helper=channel.HelperClient(self.windows.open, self.windows.sessions),
            version="1.2.3",
            start=StartLog(lambda: 7.25),
            timings=timings,
            jitter=lambda: 1.0,
            pause=self._pause,
        )

    def _load(self) -> PrelogonSettings:
        value = self.settings.pop(0) if len(self.settings) > 1 else self.settings[0]
        if isinstance(value, Exception):
            raise value
        return value

    def _phone(self, session: PhoneSession) -> Phone:
        self.phones.append(Phone(session))
        return self.phones[-1]

    async def _pause(self, _stop: asyncio.Event, seconds: float) -> None:
        self.pauses.append(seconds)
        await asyncio.sleep(0.001)

    def offer(self, **changes: Any) -> tuple[str, str]:
        session = str(uuid7())
        body = {
            "sessionId": session,
            "sdp": "v=0",
            "token": TOKEN,
            "tokenTtlSeconds": 60,
            "maxLifetimeSeconds": 300,
        }
        return self.api.tell("prelogon.offer.v1", body | changes), session

    async def connected(self) -> tuple[Phone, str, str]:
        """A phone that opened the channel and still has no proof."""
        await self.api.expect("state", state="ready")
        _, session = self.offer()
        challenge = await self.api.expect("challenge", sessionId=session)
        phone = self.phones[-1]
        assert phone.session.authenticate(TOKEN)
        return phone, session, challenge["body"]["code"]

    def prove(
        self, session: str, code: str, *, seconds: int = 60, domain: bytes = PRELOGON_DOMAIN
    ) -> str:
        nonce = bytes.fromhex(code)
        signature = KEY.sign(proof_message(AGENT, 1, nonce, seconds, domain=domain))
        proof = encode_proof(nonce, seconds, signature).hex()
        return self.api.tell("prelogon.proof.v1", {"sessionId": session, "proof": proof})

    async def approved(self, **options: Any) -> Phone:
        phone, session, code = await self.connected()
        self.prove(session, code, **options)
        await self.api.expect("result", sessionId=session, accepted=True)
        return phone


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    made = Lab()
    running = asyncio.create_task(made.service.run(made.stop))
    yield made
    made.stop.set()
    async with asyncio.timeout(5):
        await running


async def ended(phone: Phone) -> str:
    async with asyncio.timeout(5):
        await phone.session.ended.wait()
        await phone.closed.wait()
    assert phone.closed_with is not None
    return phone.closed_with


# --- the proof first (1) ----------------------------------------------------------------------


async def test_nothing_passes_before_the_helper_accepts_the_proof(lab: Lab) -> None:
    phone, session, code = await lab.connected()
    assert await phone.session.send(typed("a")) == "refused"
    assert await phone.session.capture(AREA) is None
    assert await phone.session.monitors() == []
    assert (lab.windows.typed, lab.windows.grabs) == ([], 0)
    proof = lab.prove(session, code)
    result = await lab.api.expect("result")
    assert result["correlationId"] == proof
    assert result["body"] == {"sessionId": session, "accepted": True}
    assert await phone.session.send(typed("a")) == "ok"
    assert await phone.session.capture(AREA) == (2, 1, bytes(6))
    assert lab.windows.typed == typed("a")


async def test_a_phone_without_the_token_gets_nothing_even_after_the_proof(lab: Lab) -> None:
    await lab.api.expect("state", state="ready")
    _, session = lab.offer()
    code = (await lab.api.expect("challenge"))["body"]["code"]
    phone = lab.phones[0]
    lab.prove(session, code)
    await lab.api.expect("result", accepted=True)
    assert await phone.session.send(typed("a")) == "refused"
    assert not phone.session.authenticate("x" * 43)
    assert await ended(phone) == "auth"
    assert lab.windows.typed == []


@pytest.mark.parametrize("wrong", ["lock screen", "another session", "forged"])
async def test_a_proof_the_helper_refuses_ends_the_connection(lab: Lab, wrong: str) -> None:
    phone, session, code = await lab.connected()
    if wrong == "another session":
        other = str(uuid7())
        lab.prove(other, code)
        await lab.api.expect("result", sessionId=other, accepted=False, reason="proof")
        assert not phone.session.ended.is_set()  # the open one is not touched
        return
    lab.prove(session, code, domain=PROOF_DOMAIN if wrong == "lock screen" else b"other\0")
    await lab.api.expect("result", sessionId=session, accepted=False, reason="proof")
    assert await ended(phone) == "proof"
    assert lab.windows.typed == []


async def test_the_answer_and_the_challenge_reply_to_the_offer(lab: Lab) -> None:
    await lab.api.expect("state", state="ready", serviceVersion="1.2.3")
    offer, session = lab.offer()
    answer = await lab.api.expect("answer")
    challenge = await lab.api.expect("challenge")
    assert answer["correlationId"] == challenge["correlationId"] == offer
    assert answer["body"] == {"sessionId": session, "sdp": "v=0 answer"}
    assert challenge["body"]["windowsSession"] == 1
    assert challenge["body"]["keyIds"] == [key_id(KEY.public_key())]
    await lab.api.expect("state", state="connected")


async def test_one_phone_at_a_time(lab: Lab) -> None:
    phone = await lab.approved()
    await lab.api.expect("state", state="connected")  # or "ready" again would be no news
    offer, session = lab.offer()
    refused = await lab.api.expect("result", sessionId=session)
    assert refused["correlationId"] == offer
    assert refused["body"]["reason"] == "busy"
    assert await phone.session.send(typed("a")) == "ok"
    phone.session.end("peer")  # it hangs up: the next one is welcome
    await lab.api.expect("state", 2, state="ready")
    await lab.connected()


async def test_without_a_helper_no_phone_is_accepted(lab: Lab) -> None:
    await lab.api.expect("state", state="ready")
    lab.windows.up = False
    await lab.api.expect("state", state="closed", reason="unavailable")
    _, session = lab.offer()
    await lab.api.expect("result", sessionId=session, accepted=False, reason="not_ready")
    assert lab.phones == []


# --- the end (5, 10) --------------------------------------------------------------------------


async def test_a_sign_in_closes_the_connection_and_nothing_more_passes(lab: Lab) -> None:
    phone = await lab.approved()
    lab.windows.alone = False
    assert await phone.session.send(typed("a")) == "refused"
    assert await phone.session.capture(AREA) is None
    assert await ended(phone) == "signed_in"
    await lab.api.expect("state", state="closed", reason="signed_in")
    assert (lab.windows.typed, lab.windows.grabs) == ([], 0)


async def test_a_sign_in_ends_an_idle_connection_too(lab: Lab) -> None:
    phone = await lab.approved()
    lab.windows.alone = False
    assert await ended(phone) == "signed_in"


async def test_a_revoked_approval_gives_an_idle_phone_s_place_to_the_next(lab: Lab) -> None:
    phone = await lab.approved()
    await lab.api.expect("state", state="connected")  # or "ready" again would be no news
    lab.windows.gate.revoke()  # nothing else is asked: no output would find it out
    assert await ended(phone) == "helper"
    await lab.api.expect("state", 2, state="ready")
    second, _, _ = await lab.connected()
    assert second is not phone


async def test_the_helper_leaving_ends_the_connection(lab: Lab) -> None:
    phone = await lab.approved()
    lab.windows.up = False
    assert await ended(phone) == "helper"


@pytest.mark.parametrize(
    "why", [CredentialRejected("revoked"), TransportError("lost"), RuntimeError("defect")]
)
async def test_a_revocation_or_a_lost_channel_closes_the_connection(
    lab: Lab, why: Exception
) -> None:
    phone = await lab.approved()
    lab.api.inbox.put_nowait(why)
    assert await ended(phone) == "api_lost"
    assert await phone.session.send(typed("a")) == "refused"
    assert lab.windows.typed == []


@pytest.mark.parametrize("taken", [0, 1])
async def test_a_batch_taken_in_part_stops_the_rest_and_is_not_a_success(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, taken: int
) -> None:
    phone = await lab.approved()
    batches: list[int] = []

    def send(events: Sequence[InputEvent], **_: Any) -> int:
        batches.append(len(events))
        return taken

    monkeypatch.setattr(lab.windows, "send", send)
    assert await phone.session.send(typed("a" * (3 * MAX_EVENTS))) == "failed"
    assert batches == [MAX_EVENTS]
    assert not phone.session.ended.is_set()


async def test_the_network_side_confirms_with_the_helper_before_each_output() -> None:
    windows = Windows()
    link = channel.PipeLink(windows.open)
    session = PhoneSession("id", TOKEN, 60, 300, time.monotonic)
    session.attach(link)
    assert link.authorized() is False  # nothing proved yet
    assert not await session.confirm()
    assert not session.ended.is_set()
    code = link.challenge()
    assert code is not None
    assert session.authenticate(TOKEN)
    nonce = bytes.fromhex(code)
    signature = KEY.sign(proof_message(AGENT, 1, nonce, 60, domain=PRELOGON_DOMAIN))
    assert await session.present(encode_proof(nonce, 60, signature).hex())
    assert await session.confirm()
    windows.gate.revoke()
    assert not await session.confirm()
    assert session.end_reason == "helper"


async def test_a_pipe_that_opens_after_the_stop_is_closed(lab: Lab) -> None:
    await lab.api.expect("state", state="ready")
    started, go, late = threading.Event(), threading.Event(), threading.Event()
    closed: list[bool] = []

    def slow() -> tuple[int, channel.Channel, bytes]:
        started.set()
        assert go.wait(5)
        session, pipe, secret = lab.windows.open()
        close = pipe.close

        def closing() -> None:
            closed.append(True)
            close()
            late.set()

        pipe.close = closing  # type: ignore[method-assign]
        return session, pipe, secret

    lab.service.helper._opener = slow  # type: ignore[attr-defined]
    lab.offer()
    assert await asyncio.to_thread(started.wait, 5)
    lab.stop.set()
    await asyncio.sleep(0.05)  # the offer is cancelled while the pipe is opening
    go.set()
    assert await asyncio.to_thread(late.wait, 2)
    assert closed == [True]


async def test_a_flood_from_the_api_is_dropped_before_it_is_validated(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    await lab.api.expect("state", state="ready")
    for _ in range(500):
        lab.api.inbox.put_nowait("not an envelope")
    await asyncio.sleep(0.3)
    assert lab.api.inbox.empty()  # still read: a close with a revocation is not held behind them
    texts = [record.getMessage() for record in caplog.records]
    assert 0 < sum("mensagem recusada" in text for text in texts) <= 30
    assert sum("acima do limite" in text for text in texts) == 1
    _, session = lab.offer()  # the allowance came back
    await lab.api.expect("challenge", sessionId=session)


@pytest.mark.parametrize("sending", [False, True])
@pytest.mark.parametrize("code", [1000, 1008, 1012, 4999])
async def test_the_reason_of_a_close_never_reaches_the_log(
    caplog: pytest.LogCaptureFixture, code: int, *, sending: bool
) -> None:
    caplog.set_level(logging.DEBUG)
    close = Close(code, "marker-value")

    class Closed:
        protocol = SimpleNamespace(close_rcvd=close)

        async def send(self, _text: str) -> None:
            raise ConnectionClosedError(close, None)

        async def __aiter__(self) -> AsyncIterator[str]:
            yield "one"
            raise ConnectionClosedError(close, None)

    transport = channel.PrelogonTransport(SETTINGS)
    transport._ws = Closed()  # type: ignore[assignment]
    heard: list[object] = []
    with pytest.raises(TransportError) as lost:
        if sending:
            await transport.send({})
        async for raw in transport.incoming():
            heard.append(raw)
    assert heard == ([] if sending else ["one"])
    assert isinstance(lost.value, PolicyViolation) is (code == 1008)
    service = Lab().service
    assert service._wait_after(lost.value) == (
        service.timings.refused_seconds if code == 1008 else None
    )
    assert str(code) in service._told
    assert "marker-value" not in service._told + caplog.text + repr(lost.value)
    assert lost.value.__suppress_context__


async def test_a_malformed_address_is_waited_out_until_it_is_fixed(tmp_path: Path) -> None:
    lab = Lab()
    _write(tmp_path, GOOD | {"api_url": "https://[::1"})

    async def fix(_stop: asyncio.Event, seconds: float) -> None:
        lab.pauses.append(seconds)
        _write(tmp_path, GOOD)

    lab.service.load = lambda: channel.load_settings(tmp_path, FakeGuard(), _unseal)
    lab.service.pause = fix
    running = asyncio.create_task(lab.service.run(lab.stop))
    ready = asyncio.create_task(lab.api.expect("state", state="ready"))
    await asyncio.wait([running, ready], return_when=asyncio.FIRST_COMPLETED)
    lab.stop.set()
    await asyncio.wait_for(running, 5)
    assert lab.pauses == [lab.service.timings.retry_seconds]
    assert lab.api.connects == 1


async def test_a_busy_helper_after_the_first_batch_is_not_reported_as_retryable() -> None:
    outcomes = ["ok", "rate", "ok"]

    class Link:
        session, key_ids = 1, ("0" * 16,)

        def present(self, _proof: str) -> bool:
            return True

        def send(self, _events: Sequence[InputEvent]) -> str:
            return outcomes.pop(0)

    session = PhoneSession("id", TOKEN, 60, 300, time.monotonic)
    session.attach(Link())  # type: ignore[arg-type]
    assert session.authenticate(TOKEN)
    assert await session.present(encode_proof(bytes(32), 30, bytes(64)).hex())
    assert await session.send([InputEvent("keyboard", vk=0x41)] * (3 * MAX_EVENTS)) == "failed"
    assert outcomes == ["ok"]  # the batch after it was not sent
    assert not session.ended.is_set()


async def test_after_a_sign_in_every_request_of_the_link_tells_the_same_reason() -> None:
    windows = Windows()
    link = channel.PipeLink(windows.open)
    windows.alone = False
    for _ in range(2):  # the helper hangs up after the first one
        with pytest.raises(HelperGone) as gone:
            link.authorized()
        assert gone.value.signed_in


async def test_a_passing_refusal_is_asked_again_and_a_sign_in_ends_the_session() -> None:
    answers: list[bool | None] = [None, None, True]

    class Link:
        session, key_ids = 1, ("0" * 16,)

        def present(self, _proof: str) -> bool:
            return True

        def authorized(self) -> bool | None:
            if not answers:
                raise HelperGone(signed_in=True)
            return answers.pop(0)

    session = PhoneSession("id", TOKEN, 60, 300, time.monotonic)
    session.attach(Link())  # type: ignore[arg-type]
    assert session.authenticate(TOKEN)
    assert await session.present(encode_proof(bytes(32), 30, bytes(64)).hex())
    assert await session.confirm()
    assert answers == []
    assert not await session.confirm()
    assert session.end_reason == "signed_in"


async def test_the_batches_left_are_not_typed_after_the_session_ends() -> None:
    sizes: list[int] = []

    class Link:
        session, key_ids = 1, ("0" * 16,)

        def present(self, _proof: str) -> bool:
            return True

        def send(self, events: Sequence[InputEvent]) -> str:
            sizes.append(len(events))
            session.end("api_lost")
            return "ok"

    session = PhoneSession("id", TOKEN, 60, 300, time.monotonic)
    session.attach(Link())  # type: ignore[arg-type]
    assert session.authenticate(TOKEN)
    assert await session.present(encode_proof(bytes(32), 30, bytes(64)).hex())
    assert await session.send([InputEvent("keyboard", vk=0x41)] * (3 * MAX_EVENTS)) == "refused"
    assert sizes == [MAX_EVENTS]


async def test_the_connection_lasts_at_most_the_signed_window() -> None:
    now = [100.0]

    class Link:
        session, key_ids = 1, ("0" * 16,)

        def present(self, _proof: str) -> bool:
            return True

        def send(self, _events: Sequence[InputEvent]) -> str:
            return "ok"

    def fresh() -> PhoneSession:
        made = PhoneSession("id", TOKEN, 60, 300, lambda: now[0])
        made.attach(Link())  # type: ignore[arg-type]
        return made

    session = fresh()
    assert session.authenticate(TOKEN)
    assert await session.present(encode_proof(bytes(32), 30, bytes(64)).hex())
    assert await session.send(typed("a")) == "ok"
    now[0] += 30
    assert await session.send(typed("a")) == "refused"
    session.check_deadlines()
    assert session.end_reason == "lifetime"
    # Nobody opened the channel in time, or the proof never came.
    silent, unproven = fresh(), fresh()
    assert unproven.authenticate(TOKEN)
    now[0] += 60
    assert not silent.authenticate(TOKEN)
    assert silent.end_reason == "auth"
    now[0] += 60
    unproven.check_deadlines()
    assert unproven.end_reason == "proof"


@pytest.mark.parametrize("end", ["accepted", "proof", "token"])
async def test_no_credential_proof_or_token_is_in_the_log(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, end: str
) -> None:
    caplog.set_level(logging.DEBUG)
    credential, token = "credential-marker".ljust(43, "c"), "token-marker".ljust(43, "t")
    _write(tmp_path, GOOD | {"credential": _seal(credential)})
    lab = Lab()
    lab.service.load = lambda: channel.load_settings(tmp_path, FakeGuard(), _unseal)
    running = asyncio.create_task(lab.service.run(lab.stop))
    await lab.api.expect("state", state="ready")
    _, session = lab.offer(token=token)
    code = (await lab.api.expect("challenge", sessionId=session))["body"]["code"]
    phone = lab.phones[0]
    opened = phone.session.authenticate(token[::-1] if end == "token" else token)
    assert opened is (end != "token")
    nonce, domain = bytes.fromhex(code), b"other\0" if end == "proof" else PRELOGON_DOMAIN
    signature = KEY.sign(proof_message(AGENT, 1, nonce, 60, domain=domain))
    proof = encode_proof(nonce, 60, signature)
    if end == "token":
        assert await ended(phone) == "auth"
    lab.api.tell("prelogon.proof.v1", {"sessionId": session, "proof": proof.hex()})
    await lab.api.expect("result", sessionId=session, accepted=end == "accepted")
    if end == "accepted":
        assert await phone.session.send(typed("a")) == "ok"
        phone.session.end("peer")
    await ended(phone)
    lab.stop.set()
    async with asyncio.timeout(5):
        await running
    assert session[:8] in caplog.text  # the session is there, without its secrets
    written = caplog.text + "".join(repr(vars(record)) for record in caplog.records)
    assert lab.service.load().credential == credential
    for secret in (
        credential,
        _seal(credential),
        token,
        token[::-1],
        proof.hex(),
        repr(proof)[2:-1],
        signature.hex(),
        base64.b64encode(proof).decode(),
    ):
        assert secret not in written


# --- waiting (credential, helper, network) ----------------------------------------------------


async def test_it_waits_for_the_credential_the_helper_and_the_network(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab()
    lab.windows.up = False
    lab.settings = [*[SettingsUnavailable("missing")] * 3, SETTINGS]
    lab.api.failures = [TransportError("no network yet") for _ in range(6)]
    with caplog.at_level(logging.INFO, logger="uniover_agent"):
        running = asyncio.create_task(lab.service.run(lab.stop))
        await lab.api.expect("state", state="closed", reason="unavailable")
        lab.windows.up = True
        await lab.api.expect("state", state="ready")
        lab.stop.set()
        await running
    assert lab.api.connects == 7
    assert len(lab.pauses) == 9
    lines = [record.getMessage() for record in caplog.records]
    assert len([line for line in lines if "à espera da credencial" in line]) == 1
    steps = [line for line in lines if line.startswith("partida:")]
    assert [("7.2 s" in line or "7.3 s" in line) for line in steps] == [True] * 3
    assert "pronto para o celular" in steps[-1]


async def test_without_network_it_tries_again_soon_and_a_refusal_waits_longer() -> None:
    lab = Lab(PrelogonTimings())
    lab.api.failures = [TransportError("no network") for _ in range(6)]
    lab.api.failures += [ApiRefused("HTTP 404"), CredentialRejected("HTTP 401")]
    running = asyncio.create_task(lab.service.run(lab.stop))
    await lab.api.expect("state", state="ready")
    lab.stop.set()
    await running
    assert lab.pauses == [1, 2, 4, 8, 10, 10, 60, 300]


async def test_stopping_does_not_wait_for_an_api_that_never_answers() -> None:
    lab = Lab()

    async def never() -> None:
        await asyncio.Event().wait()

    lab.api.connect = never  # type: ignore[method-assign]
    running = asyncio.create_task(lab.service.run(lab.stop))
    await asyncio.sleep(0.02)
    lab.stop.set()
    async with asyncio.timeout(2):
        await running


# --- typed text (9) ---------------------------------------------------------------------------


async def test_typed_text_is_in_no_log_error_or_api_message(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    phone = await lab.approved()
    assert await phone.session.send(typed(MARKED)) == "ok"
    assert lab.windows.typed == typed(MARKED)

    def broken(events: Sequence[InputEvent], **_: Any) -> int:
        raise OSError(5, f"could not type {events}")

    lab.windows.send = broken  # type: ignore[method-assign]
    assert await phone.session.send(typed(MARKED)) == "rate"  # the helper says only that it failed

    def exploding(*_: Any) -> Any:
        raise ValueError(MARKED)

    phone.session._link.send = exploding  # type: ignore[union-attr,method-assign]
    assert await phone.session.send(typed(MARKED)) == "refused"
    await ended(phone)
    everything = caplog.text + json.dumps(lab.api.sent)
    assert MARKED not in everything
    assert "scan=" not in everything  # nor the keys, one by one


# --- the file ---------------------------------------------------------------------------------


def _seal(text: str) -> str:
    return base64.b64encode(text.encode()[::-1]).decode()


def _unseal(blob: bytes) -> str:
    return blob[::-1].decode("ascii")


GOOD: dict[str, Any] = {
    "api_url": "https://uniover.example.com",
    "agent_id": AGENT,
    "credential": _seal(CREDENTIAL),
}


def _write(folder: Path, document: Any) -> None:
    text = document if isinstance(document, str) else json.dumps(document)
    (folder / channel.SETTINGS_FILE).write_text(text, encoding="utf-8")


def test_everything_comes_from_the_protected_file(tmp_path: Path) -> None:
    _write(tmp_path, GOOD | {"extra_ranges": ["100.64.0.0/10"]})
    loaded = channel.load_settings(tmp_path, FakeGuard(), _unseal)
    assert (loaded.api_url, loaded.agent_id) == (GOOD["api_url"], AGENT)
    assert loaded.credential == CREDENTIAL
    assert [str(net) for net in loaded.extra_ranges] == ["100.64.0.0/10"]
    assert CREDENTIAL not in repr(loaded)
    url = channel.build_prelogon_url(loaded.api_url, loaded.agent_id)
    assert url == f"wss://uniover.example.com/api/v1/devices/agents/{AGENT}/prelogon"


@pytest.mark.parametrize(
    "document",
    [
        None,
        "",
        "not json",
        [],
        {},
        GOOD | {"credential": None},
        GOOD | {"credential": "***"},
        GOOD | {"credential": _seal("short")},
        GOOD | {"api_url": "http://uniover.example.com"},
        GOOD | {"api_url": "http://127.0.0.1", "allow_insecure": True},
        GOOD | {"agent_id": "../other"},
        GOOD | {"extra_ranges": ["0.0.0.0/0"]},
        GOOD | {"extra_ranges": "10.0.0.0/8"},
        json.dumps(GOOD) + " " * channel.MAX_SETTINGS_BYTES,
    ],
)
def test_a_missing_or_broken_file_is_waited_for_and_never_quoted(
    tmp_path: Path, document: Any
) -> None:
    if document is not None:
        _write(tmp_path, document)
    with pytest.raises(SettingsUnavailable) as refused:
        channel.load_settings(tmp_path, FakeGuard(), _unseal)
    assert _seal("short") not in str(refused.value)


@pytest.mark.parametrize("answer", ["another account can write it", PermissionError(5, "denied")])
def test_a_file_other_accounts_may_change_is_never_used(
    tmp_path: Path, answer: str | OSError
) -> None:
    _write(tmp_path, GOOD)

    def decrypt(_blob: bytes) -> str:
        raise AssertionError("never read")

    with pytest.raises(SettingsUnavailable):
        channel.load_settings(tmp_path, FakeGuard(answer), decrypt)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows permissions")
def test_the_real_guard_refuses_a_file_of_an_ordinary_account(tmp_path: Path) -> None:
    _write(tmp_path, GOOD)
    with pytest.raises(SettingsUnavailable, match="recusado"):
        channel.load_settings(tmp_path)


# --- the helper client ------------------------------------------------------------------------


def test_why_the_screen_is_closed() -> None:
    windows = Windows()
    client = channel.HelperClient(windows.open, windows.sessions)
    assert client.look() is None
    assert client.look() is None
    assert windows.connections == 1  # one connection for the state, kept open
    windows.alone = False
    assert client.look() == "signed_in"
    assert client.look() == "signed_in"
    windows.alone, windows.up = True, False
    assert client.look() == "unavailable"

    def failing() -> list[SessionReading]:
        raise OSError(5, "denied")

    assert channel.HelperClient(windows.open, failing).look() == "unknown"
    assert channel.HelperClient(windows.open, lambda: None).look() == "unknown"
    client.close()


def test_without_the_lock_the_screen_is_closed_because_of_it() -> None:
    windows, missing = Windows(), [True]
    client = channel.HelperClient(windows.open, windows.sessions, lock_missing=lambda: missing[0])
    assert client.look() is None  # the helper is the authority while it answers
    windows.up = False
    assert client.look() == "lock_invalid"
    windows.alone = False  # the lock comes before the sessions
    assert client.look() == "lock_invalid"
    missing[0] = False
    assert client.look() == "signed_in"
    windows.alone = True
    assert client.look() == "unavailable"
    client.close()


def test_only_an_absent_lock_file_counts_as_missing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(win, "data_dir", lambda: tmp_path)
    lock = tmp_path / UNLOCK_FILE
    assert composition.lock_missing()
    lock.write_text("not a lock", encoding="utf-8")  # the service cannot read it
    assert not composition.lock_missing()

    def denied(_path: Path) -> os.stat_result:
        raise PermissionError(5, "denied")

    monkeypatch.setattr(os, "lstat", denied)
    assert not composition.lock_missing()


def test_the_service_tells_the_api_that_the_lock_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    given: list[dict[str, Any]] = []

    class Service:
        def __init__(self, **parts: Any) -> None:
            given.append(parts)

        async def run(self, _stop: asyncio.Event) -> None:
            return

    monkeypatch.setattr(composition, "PrelogonService", Service)
    monkeypatch.setattr(composition, "lock_missing", lambda: True)
    asyncio.run(composition._serve(Path(), threading.Event(), StartLog(lambda: 0.0)))
    assert given[0]["helper"]._why() == "lock_invalid"


def test_a_passing_refusal_of_the_helper_does_not_close_the_screen_at_once() -> None:
    windows, now = Windows(), [0.0]
    client = channel.HelperClient(windows.open, windows.sessions, monotonic=lambda: now[0])
    assert client.look() is None
    desktop = ["Winlogon"]
    windows.current = lambda: desktop[0]  # type: ignore[method-assign]
    desktop[0] = ""  # it is changing
    assert client.look() is None
    now[0] += channel.PATIENCE_SECONDS
    assert client.look() == "unavailable"
    desktop[0] = "Winlogon"
    assert client.look() is None
    windows.alone = False  # a sign-in has no patience
    assert client.look() == "signed_in"
    client.close()


def test_closing_a_link_ends_a_request_in_progress() -> None:
    windows = Windows()
    link = channel.HelperClient(windows.open, windows.sessions).open()
    pipe: Any = link._channel
    waiting, cancelled = threading.Event(), threading.Event()

    def read(_size: int) -> bytes:
        waiting.set()
        assert cancelled.wait(5)
        raise EOFError

    pipe.read_exact, pipe.cancel = read, cancelled.set
    outcomes: list[str] = []

    def ask() -> None:
        try:
            link.state()
        except Exception as exc:
            outcomes.append(type(exc).__name__)

    asking = threading.Thread(target=ask)
    asking.start()
    assert waiting.wait(5)
    link.close()
    asking.join(5)
    assert outcomes == ["HelperGone"]


# --- the command ------------------------------------------------------------------------------


def test_the_command_starts_the_component_before_anything_of_the_user(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[Any] = []

    def run_service(*, console: bool, data_dir: Path | None) -> int:
        calls.append((console, data_dir))
        return 0

    def refuse() -> Any:
        raise AssertionError("the settings of the user are not read")

    monkeypatch.setattr(composition, "run_service", run_service)
    monkeypatch.setattr(main_module, "_load_settings", refuse)
    monkeypatch.setattr(main_module, "migrate_layout", refuse)
    folder = str(tmp_path)
    assert main_module.main(["prelogon-service", "--console", "--data-dir", folder]) == 0
    assert calls == [(True, tmp_path)]


OWN = PeerFacts(7, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH, service=True)


def _own_identity(monkeypatch: pytest.MonkeyPatch, facts: PeerFacts | OSError) -> list[str]:
    asked: list[str] = []

    def own_facts(sid: str) -> PeerFacts:
        asked.append(sid)
        if isinstance(facts, OSError):
            raise facts
        return facts

    monkeypatch.setattr(win, "own_facts", own_facts, raising=False)
    return asked


@pytest.mark.parametrize("console", [False, True])
@pytest.mark.parametrize(
    "facts",
    [
        replace(OWN, user_sid="S-1-5-18"),  # LocalSystem, the default account of a service
        replace(OWN, user_sid=None),
        replace(OWN, session=1),
        replace(OWN, service=False),  # another service of the same account
        OSError(5, "unreadable"),
    ],
)
def test_with_another_identity_neither_the_credential_nor_the_network_is_touched(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, facts: PeerFacts | OSError, *, console: bool
) -> None:
    from uniover_agent.adapters import windows_service  # noqa: PLC0415

    touched: list[str] = []

    class Links:
        def __call__(self, _settings: PrelogonSettings) -> ApiLink:
            touched.append("network")
            raise RuntimeError("no network in this test")

    def load(_folder: Path) -> PrelogonSettings:
        touched.append("credential")
        return SETTINGS

    asked = _own_identity(monkeypatch, facts)
    monkeypatch.setattr(composition, "load_settings", load)
    monkeypatch.setattr(composition, "_Links", Links)
    monkeypatch.setattr(windows_service, "run_as_service", lambda _, body: body(threading.Event()))
    monkeypatch.setattr(system, "configure_logging", lambda *_: None)
    code = composition.run_service(console=console, data_dir=tmp_path)
    assert (touched, code) == ([], system.EXIT_FAILURE)
    assert asked == [PRELOGON_SID]


@pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")
def test_the_identity_of_this_process_is_read_and_refused() -> None:
    facts = win.own_facts(PRELOGON_SID)
    assert (facts.pid, facts.session) == (os.getpid(), win.own_session())
    assert facts.user_sid is not None and facts.user_sid.startswith("S-1-5-")
    assert facts.integrity is not None
    assert not facts.service
    assert service_refusal(facts) is not None


def test_the_service_runs_stops_and_logs_its_start(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    from uniover_agent.adapters import windows_service  # noqa: PLC0415

    _own_identity(monkeypatch, OWN)
    names: list[str] = []

    def run(name: str, body: Callable[[threading.Event], int]) -> int:
        names.append(name)
        stop = threading.Event()
        threading.Timer(0.05, stop.set).start()
        return body(stop)

    monkeypatch.setattr(windows_service, "run_as_service", run)
    monkeypatch.setattr(system, "configure_logging", lambda *_: None)
    with caplog.at_level(logging.INFO, logger="uniover_agent"):
        assert composition.run_service(data_dir=tmp_path) == 0
    assert names == ["UniOverPrelogon"]
    assert any(line.startswith("partida: peça de rede") for line in caplog.messages)
    assert any("à espera da credencial" in line for line in caplog.messages)


def test_it_loads_nothing_of_files_commands_tv_clipboard_or_sound() -> None:
    script = (
        "import sys, uniover_agent.composition.prelogon as p; p._version();"
        "print(*(m for m in sys.modules if m.startswith('uniover_agent')))"
    )
    done = subprocess.run(  # noqa: S603 - this Python, a fixed script
        [sys.executable, "-c", script], capture_output=True, text=True, check=True, timeout=60
    )
    loaded = set(done.stdout.split())
    assert "uniover_agent.adapters.prelogon_direct" in loaded
    forbidden = (
        "adapters.pc_files",
        "adapters.pc_clipboard",
        "adapters.pc_audio",
        "adapters.pc_media",
        "adapters.pc_windows",
        "adapters.secret_store_keyring",
        "adapters.tv_adb.",
        "adapters.tv_samsung",
        "adapters.tv_roku",
        "adapters.vacuum",
        "composition.connection",
        "composition.pc",
        "composition.tv",
        "core.command_runner",
        "core.handle_command",
        "core.pc.apps",
        "core.pc.files",
        "core.pc.handlers",
        "core.tv.session",
    )
    found = [
        m for m in loaded if f"{m}.".startswith(tuple(f"uniover_agent.{f}" for f in forbidden))
    ]
    assert found == []
