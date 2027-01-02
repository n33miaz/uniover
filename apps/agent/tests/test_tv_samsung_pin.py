"""The saved Samsung token goes only to the TV whose certificate was remembered.

The TV is a local TLS server with a certificate made here; nothing leaves this machine and no real
vault is opened.
"""

import asyncio
import base64
import contextlib
import datetime
import hashlib
import json
import logging
import socket
import ssl
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
import websocket
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from uniover_agent.adapters import tv_samsung, tv_samsung_channel
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_pin import SamsungPin, open_samsung_tls, same_certificate
from uniover_agent.adapters.tv_samsung_steps import OpenSteps
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import (
    keep_samsung_token_names,
    kept_samsung_tokens,
    move_samsung_token,
    record_first_start,
    samsung_certificate,
    save_samsung_token,
    select_samsung_token,
    set_aside_samsung_token,
)
from uniover_agent.composition.tv import build_tv, tv_pair
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.ports import TvNotPaired, TvPermissionNeeded, TvUnreachable

from .support import AGENT_ID

ADDRESS, OTHER_ADDRESS = "192.168.0.11", "192.168.0.12"
TV_ID, OTHER_ID = "67247843-5ca9-4fef-9bd4-6226bd0e1bd0", "12ce8c0c-730b-4300-84e7-3ae19e12e536"
TOKEN = "saved-token-123"


def throwaway_certificate(folder: Path, name: str) -> tuple[Path, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    path = folder / f"{name}.pem"
    path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + certificate.public_bytes(serialization.Encoding.PEM)
    )
    der = certificate.public_bytes(serialization.Encoding.DER)
    return path, hashlib.sha256(der).hexdigest()


class LocalTv:
    """Speaks TLS and accepts the remote channel, handing out `hands_out` when it is set."""

    def __init__(self, folder: Path, name: str) -> None:
        self.hands_out: str | None = None
        self.answer: bytes | None = None
        self.connections = 0
        self.received: list[bytes] = []
        self._ended = threading.Semaphore(0)
        pem, self.certificate = throwaway_certificate(folder, name)
        self._context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self._context.load_cert_chain(pem)
        self._listener = socket.create_server(("127.0.0.1", 0))
        self.port: int = self._listener.getsockname()[1]
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        while True:
            try:
                raw, _ = self._listener.accept()
            except OSError:
                return
            self.connections += 1
            # One thread for each: a connection still closing never holds the next one.
            threading.Thread(target=self._attend, args=(raw,), daemon=True).start()

    def _attend(self, raw: socket.socket) -> None:
        raw.settimeout(5)
        with contextlib.suppress(OSError), self._context.wrap_socket(raw, server_side=True) as c:
            self._talk(c)
        self._ended.release()

    def _talk(self, connection: ssl.SSLSocket) -> None:
        request = b""
        # Leaving without a goodbye may surface as an error: what was read counts.
        with contextlib.suppress(OSError):
            while b"\r\n\r\n" not in request and (data := connection.recv(4096)):
                request += data
        self.received.append(request)
        if not request:
            return
        connection.sendall(self.answer or self._accept(request))
        connection.recv(4096)  # the goodbye of the channel

    def _accept(self, request: bytes) -> bytes:
        key = next(
            line.split(b": ", 1)[1]
            for line in request.split(b"\r\n")
            if line.lower().startswith(b"sec-websocket-key")
        )
        digest = hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest()  # noqa: S324
        data = {} if self.hands_out is None else {"token": self.hands_out}
        event = json.dumps({"event": "ms.channel.connect", "data": data}).encode()
        size = len(event)
        length = bytes([size]) if size < 126 else bytes([126]) + size.to_bytes(2, "big")
        return (
            b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Accept: " + base64.b64encode(digest) + b"\r\n\r\n"
            b"\x81" + length + event
        )

    def wait_connection_end(self) -> None:
        assert self._ended.acquire(timeout=5)

    def read_after_handshake(self) -> bytes:
        """Everything received so far; empty too when the client left right after its handshake."""
        self.wait_connection_end()
        return b"".join(self.received)

    def close(self) -> None:
        self._listener.close()


class Network:
    """Sends the addresses the agent uses to the local servers."""

    def __init__(self, folder: Path) -> None:
        self.tv = LocalTv(folder, "tv")
        self.other = LocalTv(folder, "other")
        self.at = {ADDRESS: self.tv, OTHER_ADDRESS: self.other}

    def open(
        self, host: str, port: int, timeout: float | None, steps: OpenSteps | None = None
    ) -> tuple[ssl.SSLSocket, str]:
        assert port == 8002
        return open_samsung_tls("127.0.0.1", self.at[host].port, timeout, steps)


@pytest.fixture
def network(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Network]:
    net = Network(tmp_path)

    async def no_info(_host: str) -> None:
        return None

    monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", net.open)
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", no_info)
    yield net
    net.tv.close()
    net.other.close()


Build = Callable[..., SamsungTvDriver]


@pytest.fixture
def build(monkeypatch: pytest.MonkeyPatch, isolated_env: Path) -> Build:
    """The driver exactly as the agent composes it, with a phone on the waiting screen."""
    del isolated_env

    def make(store: FakeSecretStore, host: str = ADDRESS, **settings: Any) -> SamsungTvDriver:
        built: list[SamsungTvDriver] = []

        def driver(*args: Any, **kwargs: Any) -> SamsungTvDriver:
            built.append(SamsungTvDriver(*args, **kwargs))
            return built[0]

        monkeypatch.setattr(tv_module, "SamsungTvDriver", driver)
        config = Settings(
            **{"tv_kind": "samsung", "tv_host": host, "tv_id_hint": TV_ID, **settings}
        )
        clock = FakeClock()
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
        setup = build_tv(config, clock, FakeTransport(), envelopes, store)
        assert setup is not None
        assert setup.leases is not None
        setup.leases.grant("screen", 30)
        return built[0]

    return make


async def reopened(driver: SamsungTvDriver) -> None:
    """Once allowed, the agent opens the session by itself."""
    async with asyncio.timeout(10):
        while not driver.connected:  # noqa: ASYNC110 - the change comes from another task
            await asyncio.sleep(0.01)
    await driver.disconnect()


def paired(certificate: str | None) -> FakeSecretStore:
    store = FakeSecretStore()
    save_samsung_token(store, "tv", (TV_ID,), TOKEN, certificate)
    return store


def started_elsewhere(store: FakeSecretStore) -> FakeSecretStore:
    record_first_start(store, "tv", "192.168.0.200")
    return store


async def test_another_certificate_gets_no_byte_and_asks_for_permission(
    network: Network, build: Build, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    store = paired(network.other.certificate)
    driver = build(store)
    events: list[tuple[str, str, str]] = []
    driver.record_with(lambda *event: events.append(event))
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    assert await asyncio.to_thread(network.tv.read_after_handshake) == b""
    assert driver.permission_needed
    assert [kind for kind, _, _ in events] == ["tv.permission_marked"]
    assert store.get("samsung-permission:tv") is not None
    # The token waits for the right TV, and nothing written names it, the address or the value.
    assert store.get("samsung:tv") == TOKEN
    written = caplog.text + "".join(detail for _, _, detail in events)
    for private in (TOKEN, ADDRESS, network.tv.certificate, network.other.certificate):
        assert private not in written


async def test_the_remembered_certificate_opens_the_session(network: Network, build: Build) -> None:
    driver = build(started_elsewhere(paired(network.tv.certificate)))
    await driver.connect()
    assert driver.connected
    assert not driver.permission_needed
    await driver.disconnect()
    assert network.tv.connections == 1
    assert f"token={TOKEN}".encode() in network.tv.received[0]


async def test_another_address_with_the_same_identifier_pairs_without_the_token(
    network: Network, build: Build
) -> None:
    store = paired(network.tv.certificate)
    network.other.hands_out = "new-token"
    driver = build(store, OTHER_ADDRESS)
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    # Allowed on that TV: it is paired as a new one, and from then on its certificate counts.
    await driver.request_permission()
    await reopened(driver)
    assert not any(TOKEN.encode() in request for request in network.other.received)
    assert b"token=new-token" in network.other.received[-1]
    assert samsung_certificate(store, "tv") == network.other.certificate


async def test_a_token_from_before_goes_once_to_the_tv_of_the_first_start(
    network: Network, build: Build
) -> None:
    store = paired(None)
    driver = build(store)
    await driver.connect()
    await driver.disconnect()
    assert TOKEN.encode() in network.tv.received[0]
    assert samsung_certificate(store, "tv") == network.tv.certificate
    assert store.get(f"samsung-cert:tv@{TV_ID}") == network.tv.certificate
    # The same address now answers with another certificate: the one use is over.
    network.at[ADDRESS] = network.other
    with pytest.raises(TvPermissionNeeded):
        await build(store).connect()
    assert await asyncio.to_thread(network.other.read_after_handshake) == b""


async def test_the_first_use_is_over_even_when_the_tv_does_not_answer_it(
    network: Network, build: Build
) -> None:
    store = paired(None)
    network.tv.answer = b"HTTP/1.1 500 Error\r\n\r\n"
    with pytest.raises(TvUnreachable):
        await build(store).connect()
    network.at[ADDRESS] = network.other
    with pytest.raises(TvPermissionNeeded):
        await build(store).connect()
    assert await asyncio.to_thread(network.other.read_after_handshake) == b""


@pytest.mark.parametrize(
    "later", [{"host": OTHER_ADDRESS}, {"host": ADDRESS, "tv_name": "tv-chosen"}]
)
async def test_a_token_from_before_is_not_sent_to_a_tv_chosen_later(
    network: Network, build: Build, later: dict[str, str]
) -> None:
    store = paired(None)
    save_samsung_token(store, "tv-chosen", (TV_ID,), TOKEN)
    build(store)
    driver = build(store, **later)
    assert driver.permission_needed
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    for tv in (network.tv, network.other):
        tv.hands_out = "new-token"
    await driver.request_permission()
    await reopened(driver)
    received = network.tv.received + network.other.received
    assert len(received) == 2
    assert not any(TOKEN.encode() in request for request in received)


async def test_the_first_start_counts_with_any_kind_of_tv(network: Network, build: Build) -> None:
    store = paired(None)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    build_tv(Settings(), clock, FakeTransport(), envelopes, store)
    assert build(store).permission_needed
    assert network.tv.connections == 0


async def test_a_tv_with_a_new_certificate_may_allow_the_same_token(
    network: Network, build: Build
) -> None:
    store = paired(network.other.certificate)
    network.tv.hands_out = TOKEN
    driver = build(store)
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    await driver.request_permission()
    assert samsung_certificate(store, "tv") == network.tv.certificate
    await reopened(driver)


async def test_a_new_tv_is_remembered_when_it_is_allowed(network: Network, build: Build) -> None:
    store = FakeSecretStore()
    network.tv.hands_out = "first-token"
    driver = build(store)
    with pytest.raises((TvPermissionNeeded, TvNotPaired)):
        await driver.connect()
    await driver.request_permission()
    await reopened(driver)
    assert store.get("samsung:tv") == "first-token"
    assert samsung_certificate(store, "tv") == network.tv.certificate


async def test_a_redirect_is_not_followed(network: Network, build: Build) -> None:
    network.tv.answer = (
        b"HTTP/1.1 302 Found\r\nLocation: wss://127.0.0.1:"
        + str(network.other.port).encode()
        + b"/\r\n\r\n"
    )
    driver = build(paired(network.tv.certificate))
    with pytest.raises(TvUnreachable):
        await driver.connect()
    assert network.other.connections == 0


def test_the_check_can_be_turned_off(network: Network) -> None:
    class Unchecked(Settings):
        tv_samsung_cert_check: bool = False

    settings = Unchecked(tv_host=ADDRESS)
    store = started_elsewhere(paired(None))
    assert tv_module.samsung_pin(settings, store, ADDRESS, (TV_ID,)) is None
    assert tv_module.samsung_token_usable(settings, store, "tv", ADDRESS)
    assert not tv_module.samsung_token_usable(Settings(), store, "tv", ADDRESS)


async def test_the_installer_does_not_call_an_unusable_token_paired(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = started_elsewhere(paired(None))
    settings = Settings(tv_kind="samsung", tv_host=ADDRESS, tv_id_hint=TV_ID)
    assert await tv_pair(settings, None, None, secrets=store, if_needed=True) == 0
    assert "já está pareada" not in capsys.readouterr().out
    assert store.get("samsung-permission:tv") == "needed"


def test_a_websocket_starts_on_a_connection_already_encrypted(network: Network) -> None:
    secure, seen = network.open(ADDRESS, 8002, 5)
    assert seen == network.tv.certificate
    channel = websocket.create_connection("wss://192.0.2.1:8002/", 5, socket=secure)
    assert "ms.channel.connect" in str(channel.recv())
    channel.close()
    assert network.tv.connections == 1


def test_the_connection_requires_tls_1_2_whatever_the_default(
    network: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    def permissive(context: ssl.SSLContext, *_args: Any) -> None:
        context.minimum_version = ssl.TLSVersion.MINIMUM_SUPPORTED

    # Every new context starts without a floor, as on an interpreter with a weaker default.
    monkeypatch.setattr(ssl.SSLContext, "__init__", permissive)
    default = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    assert default.minimum_version == ssl.TLSVersion.MINIMUM_SUPPORTED
    secure, _ = network.open(ADDRESS, 8002, 5)
    with secure:
        assert secure.context.minimum_version == ssl.TLSVersion.TLSv1_2


def test_an_unknown_certificate_is_never_allowed() -> None:
    assert not SamsungPin().allows("aa")
    assert same_certificate("AA", "aa")
    assert not same_certificate(None, "aa")


def test_a_certificate_that_cannot_be_recorded_sends_nothing() -> None:
    def broken(_certificate: str) -> None:
        raise OSError

    pin = SamsungPin(first_use=broken)
    with pytest.raises(OSError):
        pin.allows("aa")
    assert pin.remembered is None


def test_the_certificate_follows_the_token_when_another_tv_takes_the_slot() -> None:
    store = paired("cert-a")
    assert select_samsung_token(store, "tv", (OTHER_ID,)) == (None, False)
    assert samsung_certificate(store, "tv") is None
    save_samsung_token(store, "tv", (OTHER_ID,), "token-b", "cert-b")
    assert select_samsung_token(store, "tv", (TV_ID,)) == (TOKEN, True)
    assert samsung_certificate(store, "tv") == "cert-a"
    assert store.get(f"samsung-cert:tv@{OTHER_ID}") == "cert-b"


def test_the_certificate_follows_the_token_through_move_and_set_aside() -> None:
    store = paired("cert-a")
    displaced = kept_samsung_tokens(store, "tv", (TV_ID,))
    save_samsung_token(store, "tv", (TV_ID,), "token-b", "cert-b")
    move_samsung_token(store, "tv", displaced, (OTHER_ID,), "token-b")
    assert store.get(f"samsung-cert:tv@{TV_ID}") == "cert-a"
    assert store.get(f"samsung-cert:tv@{OTHER_ID}") == "cert-b"
    keep_samsung_token_names(store, "tv", ("aa:bb",), "token-b")
    assert store.get("samsung-cert:tv@aa:bb") == "cert-b"

    unnamed = FakeSecretStore()
    save_samsung_token(unnamed, "tv", (), TOKEN, "cert-a")
    set_aside_samsung_token(unnamed, "tv", (TV_ID,))
    assert unnamed.get(f"samsung-cert:tv@{TV_ID}") == "cert-a"
