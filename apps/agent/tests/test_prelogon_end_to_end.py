"""The access before the first sign-in from end to end (ADR 0046, required tests 1, 3, 5, 9 and 10).

The phone opens the real direct channel over loopback, set up through the real service, and every
action goes through the real pipe client, helper broker and proof gate. Only Windows and the API are
stand-ins. The phone says what `contracts/agent/prelogon/vectors/phone.v1.json` says, the file the
API and the page are tested with too."""

import asyncio
import contextlib
import json
import logging
import threading
from collections.abc import AsyncIterator, Callable, Sequence
from pathlib import Path
from typing import Any

import pytest

from tests import test_prelogon_direct as direct
from tests import test_prelogon_rules as rules
from tests import test_prelogon_service as service
from tests.test_pc_direct_aiortc import loopback_only as loopback_only  # noqa: PLC0414 - fixture
from uniover_agent.adapters import pc_direct_aiortc
from uniover_agent.adapters import prelogon_channel as channel
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.prelogon_direct import PrelogonPeer
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.secure_desktop import UNLOCK_FILE, PrelogonWatch
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.pc.prelogon import SignInScreen
from uniover_agent.core.pc.secure_desktop import CaptureRequest, InputEvent
from uniover_agent.core.prelogon_service import PhoneSession
from uniover_agent.ports.transport import CredentialRejected

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc is not installed")

_FILE = Path(__file__).parents[3] / "contracts/agent/prelogon/vectors/phone.v1.json"
VECTORS: dict[str, Any] = json.loads(_FILE.read_text(encoding="utf-8"))
TOKEN: str = VECTORS["http"]["session"]["token"]
WRITTEN: str = VECTORS["commands"][0]["b"]["text"]
UNICODE = 4  # KEYEVENTF_UNICODE: the letter is in `scan`
RELEASE = 2  # KEYEVENTF_KEYUP


class Desk(service.Windows):
    """The sign-in screen, whose helper exists only while the rule of `unlock.json` allows it."""

    def __init__(self, folder: Path) -> None:
        super().__init__()
        self.folder = folder
        self.guard = rules.FakeGuard()
        self.defect: Exception | None = None
        self.held = threading.Event()  # an input is waiting inside Windows
        self.go = threading.Event()
        self.go.set()
        self.turn_on()

    def turn_on(self, **changes: Any) -> None:
        document = rules.LOCK | {"device": service.AGENT} | changes
        (self.folder / UNLOCK_FILE).write_text(json.dumps(document), encoding="utf-8")

    def data_dir(self) -> Path:
        return self.folder

    def read_sessions(self) -> Any:
        return self.sessions()

    def open(self) -> tuple[int, channel.Channel, bytes]:
        if not PrelogonWatch(self, self.guard).poll():
            raise FileNotFoundError
        session, pipe, secret = super().open()
        pipe._broker.sign_in = SignInScreen(  # type: ignore[attr-defined]
            lambda: self.alone, lambda: [(1, 0, 0, direct.WIDTH, direct.HEIGHT, True)]
        )
        return session, pipe, secret

    def send(self, events: Sequence[InputEvent], *, ready: Any = None, hold: Any = None) -> int:
        self.held.set()
        assert self.go.wait(5)
        if self.defect is not None:
            raise self.defect
        return super().send(events, ready=ready, hold=hold)

    def grab(self, request: CaptureRequest, *, ready: Any = None) -> tuple[int, int, bytes]:
        super().grab(request, ready=ready)
        return direct.WIDTH, direct.HEIGHT, bytes([40]) * (direct.WIDTH * direct.HEIGHT * 3)

    def text(self) -> str:
        """What was written, letter by letter."""
        keys = [event for event in self.typed if event.kind == "keyboard"]
        written = [e for e in keys if e.flags & UNICODE and not e.flags & RELEASE]
        return "".join(chr(event.scan) for event in written)


class House(service.Lab):
    """The service of the PC with the real peer, and the phone that reaches it through the API."""

    def __init__(self, folder: Path, aiortc: Any) -> None:
        super().__init__()
        self.windows: Desk = Desk(folder)
        self.service.helper = channel.HelperClient(self.windows.open, self.windows.sessions)
        self.peers = 0
        self.session = ""
        self.phone = direct.Phone(aiortc)

    def _phone(self, session: PhoneSession) -> Any:
        self.peers += 1
        return PrelogonPeer(session, EnvelopeGate(service.AGENT), service.AGENT)

    async def accept_offer(self, sdp: str) -> str:
        """The round trip of the app: its offer goes to the API and the answer comes from there."""
        _, self.session = self.offer(sdp=sdp, token=TOKEN)
        answer = await self.api.expect("answer", sessionId=self.session)
        text: str = answer["body"]["sdp"]
        return text

    async def greeted(self) -> dict[str, Any]:
        """Both channels open and with the token presented; what the PC said back."""
        await self.api.expect("state", state="ready")
        await self.phone.open(self)  # type: ignore[arg-type]
        for each in VECTORS["channels"]:
            getattr(self.phone, each["label"]).send(json.dumps(each["auth"]))
        return await self.phone.hear()

    async def proved(self) -> None:
        challenge = await self.api.expect("challenge", sessionId=self.session)
        self.prove(self.session, challenge["body"]["code"])
        await self.api.expect("result", sessionId=self.session, accepted=True)

    async def live(self) -> dict[str, Any]:
        """Approved, with the screen in sight; the monitors the PC told."""
        await self.greeted()
        await self.proved()
        monitors: dict[str, Any] = json.loads(await self.phone.see())
        assert monitors["k"] == "s.mon"
        return monitors

    def say(self, command: dict[str, Any]) -> None:
        self.phone.input.send(json.dumps(command))


async def until(happened: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not happened():  # noqa: ASYNC110 - a condition of the code under test
            await asyncio.sleep(0.01)


@pytest.fixture
async def house(
    loopback_only: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[House]:
    monkeypatch.setattr(secure_desktop, "_network_service_enabled", lambda: True)
    made = House(tmp_path, await pc_direct_aiortc.load_aiortc())
    running = asyncio.create_task(made.service.run(made.stop))
    yield made
    made.windows.go.set()
    made.stop.set()
    async with asyncio.timeout(10):
        await running
    with contextlib.suppress(Exception):
        await asyncio.wait_for(made.phone.connection.close(), 3)


async def test_the_screen_and_the_typing_start_only_with_the_proof(house: House) -> None:
    phone, windows = house.phone, house.windows
    ready = await house.greeted()
    assert 0 < ready["life"] <= VECTORS["ready"]["life"]
    assert ready | {"life": 0} == VECTORS["ready"] | {"life": 0}

    phone.screen.send(json.dumps({"k": "s.get", "fps": 10}))
    house.say(VECTORS["commands"][0])
    assert await phone.hear() == VECTORS["acks"]["beforeTheProof"]
    await asyncio.sleep(0.3)  # longer than one retry of the capture
    assert (windows.typed, windows.grabs, phone.seen.qsize()) == ([], 0, 0)

    await house.proved()
    monitors = json.loads(await phone.see())
    (await phone.frame()).close()  # the picture asked for before
    assert windows.typed == []  # the typing asked for before was refused, not kept
    for command in VECTORS["commands"]:
        body = command["b"] | ({"l": monitors["layout"]} if command["t"] == "pc.tap.v1" else {})
        house.say(command | {"b": body})
        assert await phone.hear() == VECTORS["acks"]["accepted"] | {"i": command["i"]}
    assert windows.text() == WRITTEN * 2
    assert [e.kind for e in windows.typed].count("mouse") == 3
    done = len(windows.typed)
    for command in VECTORS["unsupported"]:
        house.say(command)
        assert await phone.hear() == VECTORS["acks"]["unsupported"] | {"i": command["i"]}
    assert len(windows.typed) == done


@pytest.mark.parametrize("lock", ["missing", "broken", "writable", "not turned on"])
async def test_without_a_lock_that_turns_it_on_no_phone_is_accepted(
    house: House, lock: str
) -> None:
    await house.api.expect("state", state="ready")
    file = house.windows.folder / UNLOCK_FILE
    if lock == "missing":
        file.unlink()
    elif lock == "broken":
        file.write_text("{", encoding="utf-8")
    elif lock == "writable":
        house.windows.guard.answer = "another account can write it"
    else:
        house.windows.turn_on(prelogon=False)
    _, session = house.offer(token=TOKEN)
    await house.api.expect("result", sessionId=session, accepted=False, reason="not_ready")
    assert (house.peers, house.windows.connections) == (0, 1)  # the one of the watch, before

    house.windows.guard.answer = None
    house.windows.turn_on()
    await house.live()  # the lock was all that was missing


async def test_a_sign_in_ends_the_connection_and_what_was_waiting(house: House) -> None:
    await house.live()
    windows = house.windows
    windows.held.clear()
    windows.go.clear()
    house.say(VECTORS["commands"][0])
    assert await asyncio.to_thread(windows.held.wait, 5)
    house.say(VECTORS["commands"][2])  # waits for the first one
    await asyncio.sleep(0.1)
    grabs = windows.grabs
    windows.alone = False
    windows.go.set()
    heard = await house.phone.hear()
    while heard["k"] == "ack":
        assert heard["ok"] is False
        heard = await house.phone.hear()
    assert heard == VECTORS["bye"]["signedIn"]
    await house.api.expect("state", state="closed", reason="signed_in")
    assert (windows.typed, windows.grabs) == ([], grabs)

    await until(lambda: house.service._phone is None)  # the goodbye takes a moment to leave
    _, session = house.offer(token=TOKEN)
    await house.api.expect("result", sessionId=session, accepted=False, reason="not_ready")
    assert house.peers == 1


async def test_what_was_typed_is_in_no_log_error_or_message_to_the_api(
    house: House, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    await house.live()
    house.say(VECTORS["commands"][0])
    heard = [await house.phone.hear()]
    assert house.windows.text() == WRITTEN
    house.say(VECTORS["commands"][2] | {"b": {"text": WRITTEN, "extra": WRITTEN}})
    heard.append(await house.phone.hear())
    house.windows.defect = OSError(5, f"could not type {WRITTEN}")
    house.say(VECTORS["commands"][2])
    heard.append(await house.phone.hear())
    assert [each["ok"] for each in heard] == [True, False, False]
    assert caplog.records
    assert WRITTEN not in caplog.text + json.dumps(house.api.sent) + json.dumps(heard)
    # The phone presents the token on the direct channel; the PC repeats it nowhere.
    assert TOKEN not in caplog.text + json.dumps(house.api.sent) + json.dumps(heard)


async def test_a_revoked_pc_loses_the_open_connection_and_its_channel(house: House) -> None:
    await house.live()
    house.api.failures = [CredentialRejected("revoked")] * 1000
    house.api.inbox.put_nowait(CredentialRejected("revoked"))
    assert await house.phone.hear() in VECTORS["bye"]["others"]
    with contextlib.suppress(Exception):  # the channel may be closed already
        house.say(VECTORS["commands"][0])
    await until(lambda: house.service.timings.rejected_seconds in house.pauses)
    assert not house.api.connected
    assert house.windows.typed == []
    assert house.phone.heard.empty()
