"""O canal direto de verdade, com o `aiortc` dos dois lados no mesmo processo (só loopback).

Nada toca a rede local nem o desktop: os candidatos são só `127.0.0.1` (o `aioice` aqui é limitado a
ele) e o PC é falso. Serve também de teste de contrato do `av` falso: se uma atualização do `aiortc`
passar a exigir o pacote de verdade, o canal de dados deixa de abrir aqui.
"""

import asyncio
import contextlib
import importlib
import ipaddress
import json
import sys
import time
from threading import Event
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from uniover_agent.adapters import pc_direct_aiortc, pc_direct_stub_av, pc_screen_worker
from uniover_agent.adapters.pc_direct_aiortc import (
    aiortc_installed,
    build_peer,
    prepare_offer,
    warm_up_aiortc,
)
from uniover_agent.config_checks import IceServer
from uniover_agent.core.pc import lan
from uniover_agent.core.pc.lan import ExtraRanges
from uniover_agent.ports.pc_direct import PeerCallbacks

from .support_pc_direct import SESSION, TOKEN, Lab
from .test_pc_direct_network import adapters

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")

OFFER = (
    "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\n"
    "a=fingerprint:sha-256 AA:BB\r\na=candidate:1 1 udp 1 abc-123.local 5000 typ host\r\n"
    "a=candidate:2 1 udp 1 192.168.1.9 5000 typ host\r\na=sctp-port:5000\r\n"
)


async def test_warmup_loads_in_background_and_reuses_the_import(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started, release = Event(), Event()
    module = object()
    calls = 0

    def load() -> object:
        nonlocal calls
        calls += 1
        started.set()
        release.wait(5)
        return module

    monkeypatch.setattr(pc_direct_aiortc, "_loaded", {})
    monkeypatch.setattr(pc_direct_aiortc, "aiortc_installed", lambda: True)
    monkeypatch.setattr(pc_direct_aiortc, "_import_aiortc", load)
    task = asyncio.create_task(warm_up_aiortc())
    try:
        assert await asyncio.to_thread(started.wait, 5)
        assert not task.done()
        offer = asyncio.create_task(pc_direct_aiortc.load_aiortc())
    finally:
        release.set()
        await task
    assert await offer is module
    assert calls == 1


async def test_failed_warmup_leaves_import_for_first_offer(monkeypatch: pytest.MonkeyPatch) -> None:
    module = object()
    monkeypatch.setattr(pc_direct_aiortc, "_loaded", {})
    monkeypatch.setattr(pc_direct_aiortc, "aiortc_installed", lambda: True)

    def fail() -> object:
        raise ImportError("falha de importação")

    monkeypatch.setattr(pc_direct_aiortc, "_import_aiortc", fail)
    await warm_up_aiortc()
    monkeypatch.setattr(pc_direct_aiortc, "_import_aiortc", lambda: module)
    assert await pc_direct_aiortc.load_aiortc() is module


def test_the_offer_loses_its_local_names_and_keeps_the_rest() -> None:
    prepared = prepare_offer(OFFER)

    assert ".local" not in prepared
    assert "192.168.1.9" in prepared
    assert "a=fingerprint:sha-256 AA:BB" in prepared
    assert prepared.endswith("\r\n")


@pytest.mark.parametrize(
    "offer",
    [
        OFFER.replace("a=fingerprint:sha-256 AA:BB\r\n", ""),
        OFFER + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
        "v=0\r\ns=-\r\n",
    ],
)
def test_an_offer_without_the_fingerprint_or_with_media_is_refused(offer: str) -> None:
    with pytest.raises(ValueError, match="oferta"):
        prepare_offer(offer)


def test_the_fake_av_lets_aiortc_import_without_the_real_package() -> None:
    pc_direct_stub_av.install()
    pc_direct_stub_av.install()  # uma vez só

    module = importlib.import_module("av")

    assert module.__name__ == "av"
    assert module.AudioFrame is not None
    assert sum(isinstance(f, pc_direct_stub_av._Finder) for f in sys.meta_path) == 1


@pytest.fixture
def loopback_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """O celular de mentira é este mesmo processo: só 127.0.0.1, aceito pela política de endereços."""
    if "aiortc" not in pc_direct_aiortc._loaded:
        # Carrega antes (a carga instala a política de endereços da rede local); o teste vem depois dela.
        pc_direct_aiortc._loaded["aiortc"] = pc_direct_aiortc._import_aiortc()

    def addresses(use_ipv4: bool, use_ipv6: bool) -> list[str]:
        return ["127.0.0.1"]

    monkeypatch.setattr("aioice.ice.get_host_addresses", addresses)
    monkeypatch.setattr(lan, "ALLOW_LOOPBACK", True)


class Phone:
    """O celular: um `aiortc` com os dois canais de dados, como o app os abre."""

    def __init__(self, aiortc: Any) -> None:
        self.connection = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=[]))
        self.pointer = self.connection.createDataChannel("pointer", ordered=False, maxRetransmits=0)
        self.input = self.connection.createDataChannel("input", ordered=True)
        self.inbox: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.opened = asyncio.Event()
        self.aiortc = aiortc
        self.pongs: list[dict[str, Any]] = []
        self.input.on("message", lambda text: self.inbox.put_nowait(json.loads(text)))
        self.pointer.on("message", self._on_pointer_message)
        self.pointer.on("open", self._check)
        self.input.on("open", self._check)

    def _on_pointer_message(self, text: str) -> None:
        message = json.loads(text)
        if message.get("k") == "pong":
            self.pongs.append(message)

    def _check(self) -> None:
        if self.pointer.readyState == "open" and self.input.readyState == "open":
            self.opened.set()

    async def offer(self) -> str:
        await self.connection.setLocalDescription(await self.connection.createOffer())
        return str(self.connection.localDescription.sdp)

    async def accept(self, answer: str) -> None:
        await self.connection.setRemoteDescription(
            self.aiortc.RTCSessionDescription(sdp=answer, type="answer")
        )

    async def next(self) -> dict[str, Any]:
        return await asyncio.wait_for(self.inbox.get(), 10)


async def close_quietly(phone: Phone) -> None:
    with contextlib.suppress(Exception):
        await asyncio.wait_for(phone.connection.close(), 3)


async def test_a_real_peer_opens_authenticates_and_drives_the_pc(loopback_only: None) -> None:
    aiortc = await pc_direct_aiortc.load_aiortc()
    lab = Lab(factory=build_peer)
    phone = Phone(aiortc)
    try:
        offer = await phone.offer()
        answer = await asyncio.wait_for(lab.service.open(SESSION, offer, TOKEN, 30), 20)
        assert "a=fingerprint:sha-256" in answer
        await phone.accept(answer)
        await asyncio.wait_for(phone.opened.wait(), 20)

        phone.input.send(json.dumps({"k": "auth", "tok": TOKEN}))
        ready = await phone.next()
        assert ready["k"] == "ready"
        assert 0 < ready["life"] <= 900

        # Dois sinais de vida firmam a escala de relógio; só então a entrada é aceita.
        for n in (1, 2):
            phone.pointer.send(json.dumps({"k": "ping", "n": n, "t": int(time.time() * 1000)}))
            await asyncio.sleep(0.05)
        for _ in range(100):
            if phone.pongs and phone.pongs[-1].get("c") is True:
                break
            await asyncio.sleep(0.05)
        assert phone.pongs[-1]["c"] is True

        phone.pointer.send(json.dumps({"k": "ptr", "s": 1, "x": 12, "y": -4, "w": 0, "h": 0}))
        click = {
            "k": "cmd",
            "i": "c1",
            "t": "pc.click.v1",
            "b": {"button": "LEFT", "action": "DOWN"},
            "ts": int(time.time() * 1000),
            "p": {"s": 1, "x": 12, "y": -4, "w": 0, "h": 0},
        }
        phone.input.send(json.dumps(click))
        assert await phone.next() == {"k": "ack", "i": "c1", "ok": True}
        assert lab.pc.calls == [("move", 12, -4), ("click", "LEFT", "DOWN")]

        # O celular some (aba fechada, rede perdida): o PC solta o botão que ficou apertado. O
        # fechamento do celular de mentira roda solto: com os dois pares no mesmo laço, ele pode
        # demorar a terminar.
        vanishing = asyncio.create_task(phone.connection.close())
        for _ in range(150):
            if ("release_all",) in lab.pc.calls:
                break
            await asyncio.sleep(0.1)
        assert lab.pc.calls[-1] == ("release_all",)
        vanishing.cancel()
    finally:
        await close_quietly(phone)
        await lab.aclose()


async def test_a_real_peer_with_the_wrong_token_is_closed_and_nothing_runs(
    loopback_only: None,
) -> None:
    aiortc = await pc_direct_aiortc.load_aiortc()
    lab = Lab(factory=build_peer)
    phone = Phone(aiortc)
    try:
        offer = await phone.offer()
        answer = await asyncio.wait_for(lab.service.open(SESSION, offer, TOKEN, 30), 20)
        await phone.accept(answer)
        await asyncio.wait_for(phone.opened.wait(), 20)

        phone.pointer.send(json.dumps({"k": "ptr", "s": 1, "x": 99, "y": 0, "w": 0, "h": 0}))
        phone.input.send(json.dumps({"k": "auth", "tok": "x" * 32}))
        for _ in range(100):
            if lab.service.session_id is None:
                break
            await asyncio.sleep(0.1)

        assert lab.service.session_id is None
        assert [c for c in lab.pc.calls if c[0] != "release_all"] == []
    finally:
        await close_quietly(phone)
        await lab.aclose()


async def test_a_real_peer_refuses_extra_or_unknown_channels(loopback_only: None) -> None:
    aiortc = await pc_direct_aiortc.load_aiortc()
    lab = Lab(factory=build_peer)
    phone = Phone(aiortc)
    stray = phone.connection.createDataChannel("outro")
    try:
        offer = await phone.offer()
        answer = await asyncio.wait_for(lab.service.open(SESSION, offer, TOKEN, 30), 20)
        await phone.accept(answer)
        await asyncio.wait_for(phone.opened.wait(), 20)
        for _ in range(100):
            if stray.readyState == "closed":
                break
            await asyncio.sleep(0.1)

        assert stray.readyState != "open"
    finally:
        await close_quietly(phone)
        await lab.aclose()


def test_the_library_is_loaded_with_the_local_network_address_policy() -> None:
    import aioice.ice

    pc_direct_aiortc._loaded.pop("aiortc", None)
    pc_direct_aiortc._loaded["aiortc"] = pc_direct_aiortc._import_aiortc()

    assert aioice.ice.get_host_addresses is pc_direct_aiortc._host_addresses


async def test_control_and_screen_answers_offer_their_own_extra_ranges(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from aioice.candidate import Candidate
    from aioice.ice import Connection

    async def gather(self: Connection, component: int, addresses: list[str]) -> list[Candidate]:
        # Produz os candidatos da coleta sem abrir sockets nos endereços simulados.
        return [
            Candidate(str(i), component, "udp", 1, ip, 5000, "host")
            for i, ip in enumerate(addresses)
        ]

    aiortc = await pc_direct_aiortc.load_aiortc()
    monkeypatch.setattr(Connection, "get_component_candidates", gather)
    monkeypatch.setattr("ifaddr.get_adapters", adapters)
    phone = Phone(aiortc)
    control = build_peer(
        PeerCallbacks(on_message=lambda c, t: None, on_open=lambda: None, on_closed=lambda: None),
        (ipaddress.ip_network("100.101.102.0/24"),),
    )
    screen = pc_screen_worker.ScreenSession(
        pc_screen_worker.Offer("", TOKEN, 30, 30, ("10.99.0.0/24", "0.0.0.0/0"))
    )

    def hosts(sdp: str) -> set[str]:
        return {line.split()[4] for line in sdp.splitlines() if line.startswith("a=candidate:")}

    try:
        offer = await phone.connection.createOffer()
        control_sdp, screen_sdp = await asyncio.gather(
            control.accept_offer(offer.sdp), screen.answer(offer.sdp)
        )

        assert hosts(control_sdp) == {"192.168.1.2", "fd00::2", "10.1.1.5", "100.101.102.103"}
        assert hosts(screen_sdp) == {"192.168.1.2", "fd00::2", "10.1.1.5", "10.99.0.2"}
    finally:
        await control.close()
        if screen.peer is not None:
            await screen.peer.close()
        await close_quietly(phone)


def test_the_offer_of_a_real_peer_loses_its_public_and_odd_candidates() -> None:
    offer = OFFER.replace(
        "a=sctp-port:5000",
        "a=candidate:3 1 udp 1 203.0.114.5 5000 typ srflx raddr 0.0.0.0 rport 0\r\n"
        "a=candidate:4 1 udp 1 2001:4860::1 5000 typ host\r\na=sctp-port:5000",
    )

    prepared = prepare_offer(offer)

    assert "203.0.114.5" not in prepared
    assert "2001:4860" not in prepared
    assert "192.168.1.9" in prepared


async def test_a_peer_that_reaches_us_from_outside_the_local_network_is_dropped(
    loopback_only: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    # O celular de mentira chega por 127.0.0.1 (peer-reflexive, já que a oferta foi limpa): sem a
    # permissão de loopback, o par escolhido não é "da rede local" e o canal é derrubado.
    monkeypatch.setattr(lan, "ALLOW_LOOPBACK", False)
    aiortc = await pc_direct_aiortc.load_aiortc()
    lab = Lab(factory=build_peer)
    phone = Phone(aiortc)
    try:
        offer = await phone.offer()
        answer = await asyncio.wait_for(lab.service.open(SESSION, offer, TOKEN, 30), 20)
        await phone.accept(answer)
        for _ in range(150):
            if lab.service.session_id is None:
                break
            await asyncio.sleep(0.1)

        assert lab.service.session_id is None
        assert lab.pc.calls == []
    finally:
        await close_quietly(phone)
        await lab.aclose()


async def test_a_peer_whose_address_cannot_be_read_is_dropped_not_trusted() -> None:
    # A conferência final falha FECHADA: se a biblioteca mudar e o par não puder ser lido, o canal
    # cai (o app segue pela nuvem) em vez de ficar aberto para um endereço que ninguém conferiu.
    closed: list[bool] = []
    peer = pc_direct_aiortc.AiortcPeer(
        PeerCallbacks(
            on_message=lambda channel, text: None,
            on_open=lambda: None,
            on_closed=lambda: closed.append(True),
        )
    )
    peer._pc = object()  # sem `sctp`: o caminho até o par nominado não existe

    assert peer._remote_is_lan() is False


@pytest.mark.parametrize(
    "transport",
    [
        SimpleNamespace(),  # sem `_connection`
        SimpleNamespace(_connection=SimpleNamespace()),  # sem `_nominated`
        SimpleNamespace(_connection=SimpleNamespace(_nominated={})),  # nenhum par nominado
        SimpleNamespace(
            _connection=SimpleNamespace(_nominated={1: SimpleNamespace(remote_addr=())})
        ),
    ],
)
def test_a_peer_with_a_changed_private_layout_is_dropped_not_trusted(transport: Any) -> None:
    # Os campos privados do `aioice` podem mudar numa atualização: qualquer falha na leitura do
    # par nominado derruba o canal em vez de levantar exceção ou aceitar o endereço.
    peer = _peer_with_remote("192.168.0.5")
    peer._pc = SimpleNamespace(sctp=SimpleNamespace(transport=SimpleNamespace(transport=transport)))

    assert peer._remote_is_lan() is False


async def test_the_peer_refuses_a_late_candidate_outside_the_local_network_before_the_library() -> (
    None
):
    reached: list[Any] = []

    class FakeConnection:
        async def addIceCandidate(self, candidate: Any) -> None:  # noqa: N802 - API da biblioteca
            reached.append(candidate)

    peer = pc_direct_aiortc.AiortcPeer(
        PeerCallbacks(on_message=lambda c, t: None, on_open=lambda: None, on_closed=lambda: None)
    )
    peer._pc = FakeConnection()

    await peer.add_candidate("candidate:1 1 udp 1 203.0.113.9 5000 typ srflx", "0", 0)
    await peer.add_candidate("candidate:2 1 tcp 1 192.168.1.9 9 typ host", "0", 0)
    await peer.add_candidate("candidate:3 1 udp 1 192.168.1.9 3478 typ relay", "0", 0)

    assert reached == []


def test_the_offer_keeps_a_vpn_candidate_only_when_the_range_is_configured() -> None:
    offer = OFFER.replace(
        "a=sctp-port:5000",
        "a=candidate:9 1 udp 1 100.64.1.1 5000 typ host\r\na=sctp-port:5000",
    )
    cgnat = (ipaddress.ip_network("100.64.0.0/10"),)
    assert "100.64.1.1" not in prepare_offer(offer)
    assert "100.64.1.1" in prepare_offer(offer, cgnat)


def _peer_with_remote(address: str, extra_ranges: ExtraRanges = ()) -> pc_direct_aiortc.AiortcPeer:
    peer = pc_direct_aiortc.AiortcPeer(
        PeerCallbacks(on_message=lambda c, t: None, on_open=lambda: None, on_closed=lambda: None),
        extra_ranges,
    )
    connection = SimpleNamespace(_nominated={1: SimpleNamespace(remote_addr=(address, 1234))})
    peer._pc = SimpleNamespace(
        sctp=SimpleNamespace(
            transport=SimpleNamespace(transport=SimpleNamespace(_connection=connection))
        )
    )
    return peer


def test_the_peer_accepts_a_vpn_remote_only_when_the_range_is_configured() -> None:
    cgnat = (ipaddress.ip_network("100.64.0.0/10"),)
    assert _peer_with_remote("100.64.0.5")._remote_is_lan() is False
    assert _peer_with_remote("100.64.0.5", cgnat)._remote_is_lan() is True
    assert _peer_with_remote("100.128.0.1", cgnat)._remote_is_lan() is False


async def test_the_peer_accepts_a_late_vpn_candidate_when_the_range_is_configured() -> None:
    await pc_direct_aiortc.load_aiortc()
    reached: list[Any] = []

    class FakeConnection:
        async def addIceCandidate(self, candidate: Any) -> None:  # noqa: N802 - API da biblioteca
            reached.append(candidate)

    peer = pc_direct_aiortc.AiortcPeer(
        PeerCallbacks(on_message=lambda c, t: None, on_open=lambda: None, on_closed=lambda: None),
        (ipaddress.ip_network("100.64.0.0/10"),),
    )
    peer._pc = FakeConnection()
    await peer.add_candidate("candidate:1 1 udp 1 100.64.1.1 5000 typ host", "0", 0)
    assert len(reached) == 1


def test_build_peer_passes_the_extra_ranges_to_the_peer() -> None:
    cgnat = (ipaddress.ip_network("100.64.0.0/10"),)
    peer = build_peer(
        PeerCallbacks(on_message=lambda c, t: None, on_open=lambda: None, on_closed=lambda: None),
        cgnat,
    )
    assert isinstance(peer, pc_direct_aiortc.AiortcPeer)
    assert peer._extra_ranges == cgnat


@pytest.mark.parametrize("configured", [False, True])
async def test_the_peer_gives_the_library_only_the_configured_ice_servers(
    configured: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    aiortc = await pc_direct_aiortc.load_aiortc()
    username, credential = str(uuid4()), str(uuid4())
    entries = [
        {"urls": "stun:ice.example"},
        {"urls": ["turns:relay.example"], "username": username, "credential": credential},
    ]
    seen: list[Any] = []

    class StopError(Exception):
        pass

    def connection(configuration: Any) -> Any:
        seen.extend(configuration.iceServers)
        raise StopError

    monkeypatch.setattr(aiortc, "RTCPeerConnection", connection)
    servers = tuple(IceServer.model_validate(entry) for entry in entries) if configured else ()
    callbacks = PeerCallbacks(lambda *_: None, lambda *_: None, lambda *_: None)
    with pytest.raises(StopError):
        await build_peer(callbacks, ice_servers=servers).accept_offer(OFFER)

    expected = [
        aiortc.RTCIceServer(urls=["stun:ice.example"]),
        aiortc.RTCIceServer(urls=["turns:relay.example"], username=username, credential=credential),
    ]
    assert seen == (expected if configured else [])


async def test_a_peer_that_drops_describes_the_event_and_the_connection_states() -> None:
    closed: list[bool] = []

    class FakeSctp:
        state = "closed"

    class FakeConnection:
        connectionState = "connected"  # noqa: N815 - API da biblioteca
        iceConnectionState = "completed"  # noqa: N815 - API da biblioteca
        sctp = FakeSctp()

    peer = pc_direct_aiortc.AiortcPeer(
        PeerCallbacks(
            on_message=lambda channel, text: None,
            on_open=lambda: None,
            on_closed=lambda: closed.append(True),
        )
    )
    assert peer.close_info() == ""
    peer._pc = FakeConnection()

    peer._signal_closed("canal input fechado")
    peer._signal_closed("estado failed")  # o segundo evento não troca o que disparou primeiro

    assert closed == [True]
    assert peer.close_info() == (
        "evento: canal input fechado; connectionState connected; "
        "iceConnectionState completed; sctp closed"
    )


async def test_the_description_of_a_peer_without_states_never_fails() -> None:
    peer = pc_direct_aiortc.AiortcPeer(
        PeerCallbacks(on_message=lambda c, t: None, on_open=lambda: None, on_closed=lambda: None)
    )

    peer._signal_closed("estado closed")

    assert peer.close_info() == (
        "evento: estado closed; connectionState n/d; iceConnectionState n/d; sctp n/d"
    )


_HYBRID_GROUP = 0x11EC  # X25519MLKEM768
_DTLS_1_2 = 0xFEFD


def negotiated_group(connection: Any) -> str:
    return str(connection.sctp.transport._ssl.get_group_name()).upper()


def client_hello(datagrams: list[bytes]) -> tuple[list[int], int]:
    """Os grupos que o ClientHello lista e em quantos datagramas ele foi."""
    fragments: dict[int, bytes] = {}
    carriers: set[bytes] = set()
    for datagram in datagrams:
        at = 0
        while at + 25 <= len(datagram) and 19 < datagram[at] < 26:
            end = at + 13 + int.from_bytes(datagram[at + 11 : at + 13], "big")
            # Registro 22 (handshake) da época 0, mensagem 1 (ClientHello).
            if (
                datagram[at] == 22
                and datagram[at + 3 : at + 5] == b"\0\0"
                and datagram[at + 13] == 1
            ):
                fragments[int.from_bytes(datagram[at + 19 : at + 22], "big")] = datagram[
                    at + 25 : end
                ]
                carriers.add(datagram)
            at = end
    body = b"".join(fragments[offset] for offset in sorted(fragments))

    def number(start: int, size: int = 2) -> int:
        return int.from_bytes(body[start : start + size], "big")

    at = 34  # versão e aleatório
    at += 1 + body[at]  # sessão
    at += 1 + body[at]  # cookie
    at += 2 + number(at)  # cifras
    at += 1 + body[at]  # compressão
    at += 2  # tamanho das extensões
    while number(at) != 10:  # supported_groups
        at += 4 + number(at + 2)
    return [number(i) for i in range(at + 6, at + 4 + number(at + 2), 2)], len(carriers)


async def test_the_channel_opens_with_the_hybrid_group_in_small_datagrams(
    loopback_only: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    from aioice.ice import Connection

    aiortc = await pc_direct_aiortc.load_aiortc()
    sent: list[bytes] = []
    send = Connection.send

    async def record(self: Any, data: bytes) -> None:
        sent.append(data)
        await send(self, data)

    monkeypatch.setattr(Connection, "send", record)
    lab = Lab(factory=build_peer)
    phone = Phone(aiortc)
    try:
        offer = await phone.offer()
        answer = await asyncio.wait_for(lab.service.open(SESSION, offer, TOKEN, 30), 20)
        await phone.accept(answer)
        await asyncio.wait_for(phone.opened.wait(), 20)

        assert max(map(len, sent)) <= 1200
        groups, datagrams = client_hello(sent)
        assert _HYBRID_GROUP in groups
        assert datagrams > 1
        assert negotiated_group(phone.connection) == "X25519MLKEM768"
    finally:
        await close_quietly(phone)
        await lab.aclose()


async def test_a_peer_with_only_classic_groups_and_dtls_1_2_opens_the_channel(
    loopback_only: None,
) -> None:
    from OpenSSL import SSL

    aiortc = await pc_direct_aiortc.load_aiortc()
    lab = Lab(factory=build_peer)
    phone = Phone(aiortc)
    certificate = phone.connection._RTCPeerConnection__certificates[0]
    create_context = certificate._create_ssl_context

    def classic_context(*args: Any, **kwargs: Any) -> Any:
        context = create_context(*args, **kwargs)
        assert SSL._lib.SSL_CTX_set1_curves_list(context._context, b"X25519:P-256:P-384")  # type: ignore[attr-defined]
        context.set_max_proto_version(_DTLS_1_2)
        return context

    certificate._create_ssl_context = classic_context
    try:
        offer = await phone.offer()
        answer = await asyncio.wait_for(lab.service.open(SESSION, offer, TOKEN, 30), 20)
        await phone.accept(answer)
        await asyncio.wait_for(phone.opened.wait(), 20)

        assert phone.connection.sctp.transport._ssl.get_protocol_version_name() == "DTLSv1.2"
        assert negotiated_group(phone.connection) == "X25519"
    finally:
        await close_quietly(phone)
        await lab.aclose()
