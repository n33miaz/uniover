"""The permission given to the phone, proved on the TV and used by this PC (ADR 0062).

The agent is composed as it runs. The TV is a local TLS server with a certificate made here, and
the window, the API and the vault are fakes. Every key and token is invented.
"""

import asyncio
import base64
import contextlib
import json
import logging
import socket
import ssl
import threading
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import replace
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

import pytest

from uniover_agent.adapters import tv_samsung, tv_samsung_channel, tv_samsung_proof
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition import tv_access
from uniover_agent.composition.connection_capabilities import declarable_capabilities
from uniover_agent.composition.samsung_tokens import (
    KeptPermission,
    find_phone_permission,
    forget_phone_permission,
    keep_phone_permission,
    mark_samsung_permission,
    save_samsung_token,
)
from uniover_agent.composition.system import silence_noisy_loggers
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, CommandResult, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.tv.access import ACCESS_CAPABILITY, PhonePermission
from uniover_agent.core.tv.permission import PermissionMark
from uniover_agent.ports import TvPermissionNeeded

from .support_tv_access import (
    AGENT,
    CONTENT,
    FIRST,
    SECOND,
    TOKEN,
    FakeWindow,
    message_type_of,
    seal,
)
from .test_tv_samsung_pin import LocalTv, Network

ADDRESS = "192.168.0.11"
DEVICE = CONTENT["device"]
TV_ID = opaque_id(DiscoveredTv(ADDRESS, "samsung", (DEVICE,)))
OTHER_ID = opaque_id(DiscoveredTv("192.168.0.12", "samsung", ("synthetic-device-0002",)))
OWN = "own-token-777"
PHONE_NAME = base64.b64encode(b"UniOver Phone").decode()
SILENCE_SECONDS = 0.2


class ScriptedTv(LocalTv):
    """A TV that accepts, refuses, gives up or stays silent, and remembers what it was sent."""

    def __init__(self, folder: Path, name: str = "scripted") -> None:
        self.event: str | None = "ms.channel.connect"
        self.handshake_delay = 0.0
        self.upgrades = False  # a silent TV that still takes the WebSocket upgrade
        self._asked: dict[int, threading.Event] = {}
        super().__init__(folder, name)

    def asked(self, client_port: int) -> threading.Event:
        """Set once the silent TV has what that one connection sent."""
        return self._asked.setdefault(client_port, threading.Event())

    def _attend(self, raw: socket.socket) -> None:
        time.sleep(self.handshake_delay)
        super()._attend(raw)

    def _talk(self, connection: ssl.SSLSocket) -> None:
        if self.event is not None:
            super()._talk(connection)
            return
        with contextlib.suppress(OSError):
            request = connection.recv(8192)
            self.received.append(request)
            if self.upgrades:
                connection.sendall(super()._accept(request).split(b"\x81", 1)[0])
            self.asked(connection.getpeername()[1]).set()
            connection.recv(8192)  # ends when the client leaves

    def _accept(self, request: bytes) -> bytes:
        handshake = super()._accept(request).split(b"\x81", 1)[0]
        data = {} if self.hands_out is None else {"token": self.hands_out}
        event = json.dumps({"event": self.event, "data": data}).encode()
        size = len(event)
        header = bytes([size]) if size < 126 else bytes([126]) + size.to_bytes(2, "big")
        return handshake + b"\x81" + header + event

    @property
    def tokens(self) -> list[str]:
        lines = [request.split(b" ")[1].decode() for request in self.received if request]
        return [unquote(line.split("&token=", 1)[1]) for line in lines]

    @property
    def names(self) -> list[str]:
        lines = [request.split(b" ")[1].decode() for request in self.received if request]
        return [line.split("?name=", 1)[1].split("&", 1)[0] for line in lines]


class KeyedTv(ScriptedTv):
    """Accepts, and then reads the keys until the client leaves."""

    def __init__(self, folder: Path, name: str) -> None:
        self.keys: list[str] = []
        self.pressed = threading.Event()
        super().__init__(folder, name)

    def _talk(self, connection: ssl.SSLSocket) -> None:
        with contextlib.suppress(OSError), connection.makefile("rb") as stream:
            request = b"".join(iter(stream.readline, b"\r\n")) + b"\r\n"
            self.received.append(request)
            connection.sendall(self._accept(request))
            while (head := stream.read(2)) and head[0] & 0x0F != 8:
                size = head[1] & 0x7F
                if size == 126:
                    size = int.from_bytes(stream.read(2), "big")
                mask, data = stream.read(4), stream.read(size)
                if head[0] & 0x0F == 1:
                    plain = bytes(byte ^ mask[i % 4] for i, byte in enumerate(data))
                    self.keys.append(json.loads(plain)["params"]["DataOfCmd"])
                    self.pressed.set()


class Home:
    """The PC of one person, through `build_tv`, and the TV it drives."""

    def __init__(self, network: Network, monkeypatch: pytest.MonkeyPatch) -> None:
        self.network, self.monkeypatch = network, monkeypatch
        self.store, self.window, self.clock = FakeSecretStore(), FakeWindow(), FakeClock()
        self.sent: list[dict[str, Any]] = []
        self.reads = 0
        self.silences = 0  # reads that ran out while a silent TV had the token
        self.info: dict[str, Any] | None = {
            "device": {"type": "Samsung SmartTV", "duid": f"uuid:{DEVICE}", "PowerState": "on"}
        }
        self.drivers: list[SamsungTvDriver] = []
        self.setup: TvSetup
        self.connected = True

    @property
    def tv(self) -> ScriptedTv:
        tv = self.network.at[ADDRESS]
        assert isinstance(tv, ScriptedTv)
        return tv

    def permission(self, **values: str) -> PhonePermission:
        content = CONTENT | {"certificate": self.tv.certificate} | values
        return PhonePermission(**content)

    def keep(
        self,
        tv_id: str = TV_ID,
        name: str = DEVICE,
        *,
        delivery: str | None = FIRST,
        refused: bool = False,
    ) -> None:
        kept = KeptPermission(tv_id, self.permission(), refused, delivery)
        keep_phone_permission(self.store, (name,), kept)

    def open(self, host: str, *args: Any, **kwargs: Any) -> tuple[ssl.SSLSocket, str]:
        """Waits little for a silent TV, once for each connection and only after it has the token.

        Everything else keeps the limits of the product: a slow machine is not a silent TV. Nothing
        here raises: the product would take that for the silence of the TV. Tests count `silences`.
        """
        secure, certificate = self.network.open(host, *args, **kwargs)
        tv = self.network.at[host]
        if isinstance(tv, ScriptedTv) and tv.event is None:
            receive = secure.recv
            asked = tv.asked(secure.getsockname()[1])
            silent = False

            def recv(*values: Any) -> bytes:
                nonlocal silent
                short = not silent and asked.wait(5)
                if short:
                    secure.settimeout(SILENCE_SECONDS)
                try:
                    return receive(*values)
                except TimeoutError:
                    if short:
                        silent = True
                        self.silences += 1
                    raise

            self.monkeypatch.setattr(secure, "recv", recv)
        return secure, certificate

    async def read_info(self, _host: str) -> dict[str, Any] | None:
        self.reads += 1
        return self.info

    async def send(self, message: dict[str, Any]) -> None:
        self.sent.append(message)

    def start(self, **settings: Any) -> TvSetup:
        def driver(*args: Any, **kwargs: Any) -> SamsungTvDriver:
            self.drivers.append(SamsungTvDriver(*args, **kwargs))
            return self.drivers[-1]

        self.monkeypatch.setattr(tv_module, "SamsungTvDriver", driver)
        config = Settings(
            **{
                "agent_id": AGENT,
                "tv_kind": "samsung",
                "tv_host": ADDRESS,
                "tv_id_hint": DEVICE,
                **settings,
            }
        )
        envelopes = EnvelopeFactory(AGENT, EnvelopeGate(AGENT), self.clock)
        setup = build_tv(config, self.clock, self, envelopes, self.store)  # type: ignore[arg-type]
        assert setup is not None
        self.setup = setup
        return setup

    @property
    def driver(self) -> SamsungTvDriver:
        return self.drivers[-1]

    def hot(self) -> asyncio.Event:
        """Set when the session with the TV opens."""
        opened = asyncio.Event()
        self.setup.manager.subscribe(
            lambda state: opened.set() if state.connection == "hot" else None
        )
        return opened

    async def command(self, kind: str, **body: str) -> CommandResult:
        name = message_type_of(kind)
        return await self.setup.handlers[name](Command(SECOND, name, body))

    async def press(self, key: str) -> str:
        """A key as the API sends it; the code of the answer, or `ok`."""
        result = await self.setup.handlers["tv.key.v2"](Command(SECOND, "tv.key.v2", {"key": key}))
        return result.code or result.status.value

    async def drop(self, delivery: str = FIRST, tv_id: str = TV_ID) -> str:
        """The code of the answer, or `ok`."""
        return (await self.command("drop", transferId=delivery, tvId=tv_id)).code or "ok"

    async def deliver(self, delivery: str = FIRST, **content: str) -> str:
        """The `begin` and the `put` of one delivery; the code of the answer, or `ok`."""
        begun = await self.command("begin", transferId=delivery, tvId=TV_ID, name="Sala")
        assert begun.status.value == "ok", begun
        offer = next(m for m in reversed(self.sent) if m["type"] == "tv.access.offer.v1")
        values = CONTENT | {"certificate": self.tv.certificate} | content
        key = offer["body"]["publicKey"]
        sealed = seal(key, json.dumps(values), tv=TV_ID, transfer=delivery)
        result = await self.command("put", transferId=delivery, tvId=TV_ID, sealed=sealed)
        return result.code or "ok"

    def kept(self) -> KeptPermission | None:
        """What the next start would use."""
        return find_phone_permission(self.store, (TV_ID,), (DEVICE,))

    def secrets(self) -> dict[str, str]:
        return dict(self.store._data)

    async def close(self) -> None:
        for setup in [self.setup] if hasattr(self, "setup") else []:
            await setup.manager.aclose()
            for close in setup.closers:
                await close()


@pytest.fixture
async def home(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> AsyncIterator[Home]:
    del isolated_env
    network = Network(tmp_path)
    network.at[ADDRESS] = ScriptedTv(tmp_path)
    home = Home(network, monkeypatch)
    monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", home.open)
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", home.read_info)
    monkeypatch.setattr(tv_samsung_proof, "fetch_samsung_info", home.read_info)
    monkeypatch.setattr(tv_access, "AccessCodeWindow", lambda: home.window)
    yield home
    await home.close()
    for tv in {network.tv, network.other, *network.at.values()}:
        tv.close()


def refusing(home: Home, tmp_path: Path, event: str = "ms.channel.unauthorized") -> ScriptedTv:
    tv = ScriptedTv(tmp_path, "refusing")
    tv.event, tv.hands_out = event, TOKEN[:4]
    home.network.at[ADDRESS] = tv
    return tv


# --- the proof --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("event", "code"),
    [
        ("ms.channel.connect", "ok"),
        ("ms.channel.unauthorized", "phone_permission_refused"),
        (None, "failed"),
    ],
)
async def test_a_slow_tls_handshake_does_not_change_the_answer(
    home: Home, event: str | None, code: str
) -> None:
    # A busy machine takes this long too: the wait for a silent TV starts after the token.
    home.tv.handshake_delay = 1.0
    home.tv.event = event
    home.start()
    assert await home.deliver() == code
    assert home.tv.tokens == [TOKEN]
    assert home.silences == (event is None)


async def test_an_accepted_permission_is_kept_for_the_next_start(home: Home) -> None:
    home.start(tv_samsung_inputs=False)
    hot = home.hot()
    assert await home.deliver() == "ok"
    await asyncio.wait_for(hot.wait(), 5)
    # The proof, and the session that opens by itself.
    assert (home.tv.names, home.tv.tokens) == ([PHONE_NAME] * 2, [TOKEN] * 2)
    found = home.kept()
    assert found is not None
    assert found.permission == home.permission()
    # The next process opens the session with it too.
    await home.close()
    home.start(tv_samsung_inputs=False)
    assert not home.driver.permission_needed
    await home.driver.connect()
    assert (home.tv.names, home.tv.tokens) == ([PHONE_NAME] * 3, [TOKEN] * 3)
    again = await home.command("begin", transferId=FIRST, tvId=TV_ID, name="Sala")
    assert again.code == "already_allowed"


@pytest.mark.parametrize("own", ["never allowed", "refused"])
async def test_a_pc_the_tv_does_not_allow_sends_keys_after_the_delivery(
    home: Home, tmp_path: Path, own: str
) -> None:
    """The phone was allowed and the PC was not: a key reaches the TV and the TV asks nothing."""
    tv = KeyedTv(tmp_path, "keyed")
    home.network.at[ADDRESS] = tv
    if own == "refused":
        save_samsung_token(home.store, "tv", (DEVICE,), OWN, tv.certificate)
        final = PermissionMark("refused", 2)
        mark_samsung_permission(home.store, "tv", (DEVICE,), needed=True, mark=final)
    home.start()
    assert home.driver.permission_needed
    assert await home.press("VOLUME_UP") == "tv_permission_needed"
    assert tv.connections == 0

    assert await home.deliver() == "ok"
    await home.close()
    home.start()
    assert not home.driver.permission_needed
    assert await home.press("VOLUME_UP") == "ok"
    assert await asyncio.to_thread(tv.pressed.wait, 5)

    assert tv.keys == ["KEY_VOLUP"]
    # Only the name and the token the TV already allowed: with any other it would ask.
    assert (set(tv.names), set(tv.tokens)) == ({PHONE_NAME}, {TOKEN})
    if own == "refused":
        assert home.store.get("samsung:tv") == OWN


@pytest.mark.parametrize("own", ["none", "refused"])
async def test_an_accepted_permission_ends_the_mark_and_the_tv_is_tried_at_once(
    home: Home, tmp_path: Path, own: str
) -> None:
    """The running agent uses it: nobody restarts it, and no key is needed for the TV to open."""
    tv = KeyedTv(tmp_path, "keyed")
    home.network.at[ADDRESS] = tv
    if own == "refused":
        save_samsung_token(home.store, "tv", (DEVICE,), OWN, tv.certificate)
        mark_samsung_permission(home.store, "tv", (DEVICE,), needed=True)
    home.start(tv_samsung_inputs=False)
    assert home.driver.permission_needed
    hot = home.hot()

    assert await home.deliver() == "ok"
    assert not home.driver.permission_needed
    await asyncio.wait_for(hot.wait(), 5)

    assert await home.press("VOLUME_UP") == "ok"
    assert await asyncio.to_thread(tv.pressed.wait, 5)
    assert (tv.names, tv.tokens) == ([PHONE_NAME] * 2, [TOKEN] * 2)
    states = [m["body"]["state"] for m in home.sent if m["type"] == "tv.permission.v1"]
    assert states[-1] == "granted"
    if own == "refused":
        assert home.store.get("samsung:tv") == OWN


async def test_the_token_the_tv_renews_in_the_proof_is_the_one_kept(home: Home) -> None:
    home.start()
    home.tv.hands_out = "renewed-by-the-tv"
    assert await home.deliver() == "ok"
    found = home.kept()
    assert found is not None
    assert found.permission.token == "renewed-by-the-tv"


async def test_a_refused_permission_is_kept_marked_and_never_tried_again(
    home: Home, tmp_path: Path
) -> None:
    tv = refusing(home, tmp_path)
    home.start()
    assert await home.deliver() == "phone_permission_refused"
    assert tv.connections == 1
    assert any(json.loads(v)["token"] == TOKEN for k, v in home.secrets().items() if _is_slot(k))
    assert home.kept() is None
    # Neither now nor after a restart.
    for _ in range(2):
        with pytest.raises(Exception, match=r"permissão|pareada"):
            await home.driver.connect()
        await home.close()
        home.start()
    assert tv.connections == 1


def _is_slot(key: str) -> bool:
    return key.startswith("samsung-phone:")


@pytest.mark.parametrize("how", ["gave up", "silent"])
async def test_no_clear_answer_after_the_token_keeps_nothing(
    home: Home, tmp_path: Path, how: str
) -> None:
    tv = home.tv
    if how == "silent":
        tv.event = None
    else:
        tv = refusing(home, tmp_path, "ms.channel.timeOut")
    home.start()
    before = home.secrets()
    assert await home.deliver() == "failed"
    assert home.silences == (how == "silent")
    assert len(tv.received) == 1
    assert home.secrets() == before
    await home.close()
    home.start()
    assert home.driver.permission_needed
    assert tv.connections == 1


async def test_another_certificate_on_that_connection_gets_no_byte(home: Home) -> None:
    home.start()
    assert await home.deliver(certificate="0" * 64) == "tv_not_selected"
    assert home.tv.connections == 1
    assert await asyncio.to_thread(home.tv.read_after_handshake) == b""
    assert home.kept() is None


@pytest.mark.parametrize(
    ("info", "code"),
    [
        (None, "tv_unreachable"),
        ({"device": {"type": "Samsung SmartTV", "duid": "uuid:another-0001"}}, "tv_not_selected"),
        ({"device": {"type": "something else", "duid": DEVICE}}, "tv_not_selected"),
        (
            {"device": {"type": "Samsung SmartTV", "duid": DEVICE, "PowerState": "standby"}},
            "tv_standby",
        ),
    ],
)
async def test_what_is_known_before_opening_sends_nothing(
    home: Home, info: dict[str, Any] | None, code: str
) -> None:
    home.start()
    home.info = info
    assert await home.deliver() == code
    assert home.tv.connections == 0
    assert home.kept() is None


async def test_a_tv_that_answers_as_another_one_is_not_the_configured_one(home: Home) -> None:
    # The address went to another TV: the id that came sealed is its, and the PC drives the first.
    home.start()
    home.info = {"device": {"type": "Samsung SmartTV", "duid": "synthetic-device-0002"}}
    assert await home.deliver(device="synthetic-device-0002") == "tv_not_selected"
    assert home.tv.connections == 0


async def test_a_tv_that_does_not_open_is_unreachable(home: Home) -> None:
    def closed(*_args: Any) -> Any:
        raise ConnectionRefusedError

    home.monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", closed)
    home.start()
    assert await home.deliver() == "tv_unreachable"
    assert home.kept() is None


async def test_giving_up_before_the_token_leaves_never_sends_it(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    held, left = threading.Event(), threading.Event()
    real = home.network.open

    def slow(*args: Any, **kwargs: Any) -> Any:
        held.wait(5)
        opened = real(*args, **kwargs)
        left.set()
        return opened

    monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", slow)
    monkeypatch.setattr(tv_samsung_proof, "PROOF_SECONDS", 0.05)
    home.start()
    assert await home.deliver() == "tv_unreachable"
    held.set()
    assert await asyncio.to_thread(left.wait, 5)
    assert await asyncio.to_thread(home.tv.read_after_handshake) == b""


async def test_the_proof_runs_with_the_session_closed(home: Home) -> None:
    setup = home.start()
    inside: list[tuple[int, int]] = []
    real = setup.manager.while_closed

    async def watched(action: Callable[[], Any]) -> Any:
        async def run() -> Any:
            reads, opened = home.reads, home.tv.connections
            result = await action()
            inside.append((home.reads - reads, home.tv.connections - opened))
            return result

        return await real(run)

    home.monkeypatch.setattr(type(setup.manager), "while_closed", lambda _self, act: watched(act))
    assert await home.deliver() == "ok"
    # The proof, and then the change of permission, which does not touch the TV.
    assert inside == [(1, 1), (0, 0)]


async def test_a_tv_known_only_by_its_address_is_found_after_the_restart(home: Home) -> None:
    home.start(tv_id_hint=None)
    found = home.setup.known
    tv_id = opaque_id(DiscoveredTv(ADDRESS, "samsung", ()))
    await home.command("begin", transferId=FIRST, tvId=tv_id, name="Sala")
    offer = home.sent[-1]["body"]["publicKey"]
    content = json.dumps(CONTENT | {"certificate": home.tv.certificate})
    sealed = seal(offer, content, tv=tv_id)
    result = await home.command("put", transferId=FIRST, tvId=tv_id, sealed=sealed)
    assert result.code == ""
    assert found.hint == DEVICE  # learned from the TV that proved itself
    await home.close()
    home.start()
    assert not home.driver.permission_needed


# --- the choice -------------------------------------------------------------------------------


async def test_the_pc_own_permission_comes_first(home: Home) -> None:
    save_samsung_token(home.store, "tv", (DEVICE,), OWN, home.tv.certificate)
    home.keep()
    before = home.secrets()
    home.start()
    await home.driver.connect()
    assert home.tv.tokens == [OWN]
    assert home.tv.names == [base64.b64encode(b"UniOver").decode()]
    assert {key: home.secrets()[key] for key in before} == before


async def test_using_the_phone_permission_never_touches_the_one_of_the_pc(home: Home) -> None:
    save_samsung_token(home.store, "tv", (DEVICE,), OWN, home.tv.certificate)
    mark_samsung_permission(home.store, "tv", (DEVICE,), needed=True)
    home.keep()
    home.tv.hands_out = "renewed-by-the-tv"
    home.start()
    own = {k: v for k, v in home.secrets().items() if not k.startswith("samsung-phone")}
    await home.driver.connect()
    assert home.tv.tokens == [TOKEN]
    after = {k: v for k, v in home.secrets().items() if not k.startswith("samsung-phone")}
    assert after == own
    found = home.kept()
    assert found is not None
    assert found.permission.token == "renewed-by-the-tv"


async def test_a_marked_phone_permission_is_not_used(home: Home) -> None:
    home.keep(refused=True)
    home.start()
    assert home.driver.permission_needed
    with pytest.raises(Exception, match="permissão"):
        await home.driver.connect()
    assert home.tv.connections == 0


async def test_a_refusal_in_use_marks_the_phone_permission_and_leaves_it(
    home: Home, tmp_path: Path
) -> None:
    tv = refusing(home, tmp_path)
    home.keep()
    home.start()
    with pytest.raises(Exception, match="permissão"):
        await home.driver.connect()
    assert home.kept() is None
    assert any(_is_slot(key) for key in home.secrets())
    with pytest.raises(Exception, match="permissão"):
        await home.driver.connect()
    assert tv.connections == 1


async def test_silence_in_use_rests_the_phone_permission_and_keeps_it(home: Home) -> None:
    home.keep()
    home.tv.event = "ms.channel.timeOut"  # nobody answered: the TV did not refuse it
    home.start()
    for _ in range(2):
        assert await home.press("VOLUME_UP") == "tv_permission_needed"
    assert home.tv.connections == 1
    await home.close()
    home.start()
    assert await home.press("VOLUME_UP") == "tv_permission_needed"
    assert home.tv.connections == 1  # the rest survives the restart
    kept = home.kept()
    assert kept is not None
    assert kept.mark is not None
    keep_phone_permission(home.store, (), kept._replace(mark=replace(kept.mark, at=0.0)))
    await home.close()
    home.tv.event = "ms.channel.connect"
    home.start()
    assert await home.press("VOLUME_UP") == "ok"
    kept = home.kept()
    assert kept is not None
    assert kept.mark is None


async def test_asking_the_tv_as_today_uses_the_name_of_the_pc(home: Home) -> None:
    # The phone's permission is in use and somebody asks the TV for the PC's own.
    home.keep()
    setup = home.start(tv_samsung_inputs=True)
    assert setup.leases is not None
    setup.leases.grant("screen", 30)
    home.tv.hands_out = OWN
    await home.driver.request_permission()
    own_name = base64.b64encode(b"UniOver").decode()
    assert (home.tv.names, home.tv.tokens) == ([own_name], ["None"])
    assert home.store.get("samsung:tv") == OWN
    assert home.store.get("samsung-permission:tv") is None
    assert home.kept() is not None  # nothing except `drop` deletes it
    async with asyncio.timeout(5):
        while not home.driver.connected:  # noqa: ASYNC110 - reopened by another task
            await asyncio.sleep(0.01)
    assert home.tv.names[1:2] == [own_name]
    assert home.tv.tokens[1:2] == [OWN]


async def test_a_refused_request_keeps_the_phone_permission_working(
    home: Home, tmp_path: Path
) -> None:
    home.keep()
    setup = home.start()
    assert setup.leases is not None
    setup.leases.grant("screen", 30)
    good, _ = home.tv, refusing(home, tmp_path)
    with pytest.raises(Exception, match="recusou"):
        await home.driver.request_permission()
    home.network.at[ADDRESS] = good
    await home.driver.connect()
    assert good.tokens == [TOKEN]
    assert home.kept() is not None


# --- `drop` -----------------------------------------------------------------------------------


async def test_drop_deletes_only_the_phone_permission_and_stops_using_it(home: Home) -> None:
    save_samsung_token(home.store, "tv", (DEVICE,), OWN, home.tv.certificate)
    mark_samsung_permission(home.store, "tv", (DEVICE,), needed=True)
    home.keep()
    home.start()
    await home.driver.connect()
    own = {k: v for k, v in home.secrets().items() if not k.startswith("samsung-phone")}
    assert await home.drop() == "ok"
    assert not home.driver.connected
    assert home.driver.permission_needed
    assert TOKEN not in "".join(home.secrets().values())
    assert not any(_is_slot(key) for key in home.secrets())
    assert {k: v for k, v in home.secrets().items() if not k.startswith("samsung-phone")} == own
    with pytest.raises(Exception, match="permissão"):
        await home.driver.connect()
    assert home.tv.connections == 1


async def test_drop_reaches_a_tv_that_is_not_driven_now(home: Home) -> None:
    home.keep()
    home.keep(OTHER_ID, "synthetic-device-0002", delivery=SECOND)
    home.start()
    await home.driver.connect()
    assert await home.drop(SECOND, OTHER_ID) == "ok"
    assert [key for key in home.secrets() if _is_slot(key)] == [f"samsung-phone:{TV_ID}"]
    assert home.driver.connected
    assert await home.drop(SECOND, OTHER_ID) == "ok"  # nothing to delete


async def test_drop_ends_an_opening_that_waits_for_the_tv(home: Home) -> None:
    # The TV took the connection and is silent: it stays open, waiting, outside the session.
    home.keep()
    home.tv.event, home.tv.upgrades = None, True
    home.start()
    with pytest.raises(TvPermissionNeeded):
        await home.driver.connect()
    assert home.silences == 1
    waiting = home.driver._prompt_task
    assert home.driver._prompted is not None
    assert waiting is not None
    # Nothing but the close ends it here: its own limit is the long wait of the product.
    assert not (await asyncio.wait({waiting}, timeout=SILENCE_SECONDS * 3))[0]
    assert await home.drop() == "ok"
    assert waiting.done()
    await asyncio.to_thread(home.tv.wait_connection_end)
    assert home.driver._prompted is None
    assert not home.driver.connected
    assert not any(_is_slot(key) for key in home.secrets())


async def test_each_connection_to_a_silent_tv_confirms_its_own_token(home: Home) -> None:
    home.tv.event = None
    first, _ = await asyncio.to_thread(home.open, ADDRESS, 8002, 5)
    with first:
        first.sendall(b"first")
        assert await asyncio.to_thread(home.tv.asked(first.getsockname()[1]).wait, 5)
        second, _ = await asyncio.to_thread(home.open, ADDRESS, 8002, 5)
        with second:
            assert not home.tv.asked(second.getsockname()[1]).is_set()


async def test_a_vault_that_fails_to_delete_answers_failed_and_stops_using_it(home: Home) -> None:
    home.keep()
    home.start()
    await home.driver.connect()

    def broken(_name: str) -> None:
        raise OSError("vault closed")

    home.monkeypatch.setattr(home.store, "delete", broken)
    assert await home.drop() == "failed"
    assert not home.driver.connected
    assert home.driver.permission_needed


def test_the_newest_permission_of_a_tv_is_found_and_one_deleted_is_not() -> None:
    store = FakeSecretStore()
    kept = KeptPermission(TV_ID, PhonePermission(**CONTENT), False, FIRST)
    keep_phone_permission(store, (DEVICE,), kept)
    # Whatever id the TV had in the search, its own names lead to it.
    assert find_phone_permission(store, (), (DEVICE,)) == kept
    assert find_phone_permission(store, (), ("another",)) is None
    forget_phone_permission(store, TV_ID)
    assert find_phone_permission(store, (TV_ID,), (DEVICE,)) is None
    assert TOKEN not in "".join(store._data.values())


# --- two people on one PC ---------------------------------------------------------------------


@pytest.mark.parametrize("when", ["begin", "no answer", "refused"])
async def test_one_person_never_takes_the_permission_of_another(
    home: Home, tmp_path: Path, when: str
) -> None:
    """The phone of one gave the permission (`FIRST`); another ends a delivery of theirs."""
    home.start()
    home.keep()  # in the vault and not in use: with it in use, no other delivery begins
    given = home.secrets()
    good = home.tv
    if when == "begin":
        begun = await home.command("begin", transferId=SECOND, tvId=TV_ID, name="Sala")
        assert begun.status.value == "ok"
    else:
        event = "ms.channel.timeOut" if when == "no answer" else "ms.channel.unauthorized"
        refusing(home, tmp_path, event)
        expected = "failed" if when == "no answer" else "phone_permission_refused"
        assert await home.deliver(SECOND) == expected
        home.network.at[ADDRESS] = good
    assert await home.drop(SECOND) == "ok"
    assert home.secrets() == given
    # And the TV still answers to it.
    await home.close()
    home.start()
    assert not home.driver.permission_needed
    await home.driver.connect()
    assert home.driver.connected
    assert good.tokens[-1] == TOKEN
    # Who gave it still takes it back.
    assert await home.drop() == "ok"
    assert not any(_is_slot(key) for key in home.secrets())


async def test_a_permission_just_accepted_lets_no_other_delivery_begin(home: Home) -> None:
    home.start()
    assert await home.deliver() == "ok"
    begun = await home.command("begin", transferId=SECOND, tvId=TV_ID, name="Sala")
    assert begun.code == "already_allowed"


async def test_a_proven_permission_replaces_the_one_of_another_person(home: Home) -> None:
    # Theirs is under another id of the same TV, which was known only by its address then.
    old_id = opaque_id(DiscoveredTv(ADDRESS, "samsung", ()))
    home.start()
    home.keep(old_id)
    assert await home.deliver(SECOND, token="of-the-second") == "ok"
    assert [key for key in home.secrets() if _is_slot(key)] == [f"samsung-phone:{TV_ID}"]
    for tv_id in (old_id, TV_ID):
        assert await home.drop(FIRST, tv_id) == "ok"
    found = home.kept()
    assert found is not None
    assert (found.permission.token, found.delivery) == ("of-the-second", SECOND)
    assert await home.drop(SECOND) == "ok"
    assert home.kept() is None


@pytest.mark.parametrize("refused", [False, True])
async def test_the_session_of_a_replaced_permission_does_not_write_on_the_new_one(
    home: Home, tmp_path: Path, refused: bool
) -> None:
    # The session still has the former one.
    home.keep()
    home.start()
    home.keep(delivery=SECOND)
    after = home.secrets()
    if refused:
        refusing(home, tmp_path)
        with pytest.raises(Exception, match="permissão"):
            await home.driver.connect()
    else:
        home.tv.hands_out = "renewed-by-the-tv"
        await home.driver.connect()
    assert home.secrets() == after


async def test_a_drop_stops_the_session_that_uses_a_replaced_permission(home: Home) -> None:
    home.keep()
    home.start()
    await home.driver.connect()
    home.keep(delivery=SECOND)
    after = home.kept()
    assert await home.drop() == "ok"
    assert not home.driver.connected
    assert home.kept() == after


async def test_a_permission_without_a_delivery_is_used_and_no_drop_erases_it(home: Home) -> None:
    home.keep(delivery=None)
    entry = json.loads(home.secrets()[f"samsung-phone:{TV_ID}"])
    del entry["delivery"]  # as the version before this one wrote it
    home.store.set(f"samsung-phone:{TV_ID}", json.dumps(entry))
    home.start()
    await home.driver.connect()
    assert await home.drop() == "ok"
    assert home.driver.connected
    assert home.kept() is not None


def test_the_largest_permission_fits_an_entry_of_the_vault_of_windows() -> None:
    store = FakeSecretStore()
    largest = CONTENT | {"token": "\x00" * 128, "device": "d" * 64}
    kept = KeptPermission(TV_ID, PhonePermission(**largest), False, FIRST)
    keep_phone_permission(store, (), kept)
    assert len(store._data[f"samsung-phone:{TV_ID}"].encode("utf-16-le")) <= 2560


# --- what the agent offers and writes ---------------------------------------------------------


async def test_nothing_changes_until_the_api_lists_the_capability(home: Home) -> None:
    setup = home.start()
    assert ACCESS_CAPABILITY in setup.capabilities
    before = tuple(name for name in setup.capabilities if name != ACCESS_CAPABILITY)
    unlisted = declarable_capabilities(setup.capabilities, lambda name: name != ACCESS_CAPABILITY)
    assert unlisted == before
    assert declarable_capabilities(setup.capabilities, lambda _name: True) == (
        *before[: setup.capabilities.index(ACCESS_CAPABILITY)],
        ACCESS_CAPABILITY,
        *before[setup.capabilities.index(ACCESS_CAPABILITY) :],
    )
    # Without a delivery nothing is opened, shown or written for it.
    assert home.driver.permission_needed
    assert (home.tv.connections, home.window.shown, home.sent) == (0, [], [])
    assert not any("samsung-phone" in key for key in home.secrets())


@pytest.mark.parametrize("kind", ["android", "roku"])
async def test_only_a_samsung_offers_it(home: Home, kind: str) -> None:
    setup = home.start(tv_kind=kind)
    assert ACCESS_CAPABILITY not in setup.capabilities
    assert not any(name.startswith("tv.access") for name in setup.handlers)


async def test_the_three_commands_do_not_hold_the_keys(home: Home) -> None:
    setup = home.start()
    expected = {"tv.access.begin.v1", "tv.access.put.v1", "tv.access.drop.v2"}
    assert expected <= setup.background_commands
    assert expected == {name for name in setup.handlers if name.startswith("tv.access.")}


@pytest.mark.parametrize("outcome", ["accepted", "refused", "silent", "certificate"])
async def test_the_log_of_a_whole_delivery_has_nothing_secret(
    home: Home, tmp_path: Path, caplog: pytest.LogCaptureFixture, outcome: str
) -> None:
    silence_noisy_loggers()  # as the agent does at the start
    caplog.set_level(logging.DEBUG)
    if outcome == "refused":
        refusing(home, tmp_path)
    elif outcome == "silent":
        home.tv.event = None
    home.tv.hands_out = "renewed-by-the-tv" if outcome == "accepted" else None
    home.start()
    await home.deliver(**({"certificate": "0" * 64} if outcome == "certificate" else {}))
    assert home.silences == (outcome == "silent")
    if outcome == "accepted":
        await home.close()
        home.start()
        await home.driver.connect()
    await home.drop()
    assert "tv.access.put.v1" in caplog.text
    written = caplog.text + json.dumps(home.sent, ensure_ascii=False)
    for record in caplog.records:
        written += repr(record.args) + repr(record.exc_info)
    code = home.window.shown[0][1]
    encoded = quote(TOKEN, safe="")
    secret = (TOKEN, encoded, repr(TOKEN)[1:-1], "renewed-by-the-tv", code, DEVICE)
    for private in (*secret, home.tv.certificate, ADDRESS):
        assert private not in written
