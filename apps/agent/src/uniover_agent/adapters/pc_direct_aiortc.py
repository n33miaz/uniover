"""Canal direto (WebRTC) com o `aiortc`: dois canais de dados, sem mídia.

Carregado em segundo plano na partida ou, se preciso, na primeira oferta.
Sem servidores ICE configurados (o padrão), nenhum STUN ou TURN é usado. Com ou sem eles, o
canal só aceita endereços da rede local e das faixas extras configuradas (ver
`pc_direct_network`). Na resposta, o agente oferece IPv4 privados, IPv6 ULA e
endereços locais nas faixas extras, inclusive de VPN. Os candidatos `.local` da oferta são
tirados antes de aplicá-la: o `aioice` não os resolve no Windows (espera 1 s e desiste), e a
conexão fecha mesmo assim, pelo endereço de onde o app manda os testes de conectividade, que é
conferido quando ela fecha: se não for da rede local, o canal é derrubado.
A impressão digital DTLS da oferta e da resposta passa pelo canal autenticado (a API): é ela que o
`aiortc` e o navegador conferem no aperto de mão, então quem está na rede e não a conhece não abre
o canal. O porto UDP é efêmero e fecha com a sessão.
"""

import asyncio
import contextlib
import importlib.util
import logging
from contextvars import ContextVar
from threading import Lock
from typing import Any, Final

from uniover_agent.adapters import pc_direct_network, pc_direct_stub_av
from uniover_agent.config_checks import IceServer
from uniover_agent.core.pc.lan import ExtraRanges
from uniover_agent.ports.pc_direct import (
    INPUT_CHANNEL,
    POINTER_CHANNEL,
    DirectPeer,
    DirectUnavailable,
    PeerCallbacks,
)

_log = logging.getLogger(__name__)

_CHANNELS: Final = (POINTER_CHANNEL, INPUT_CHANNEL)
# Um estado da biblioteca (`connected`, `checking`...) nunca passa disto; o que passar não é rótulo.
_MAX_STATE_CHARS: Final = 24
_loaded: dict[str, Any] = {}
_load_lock = Lock()
_host_extra_ranges: ContextVar[ExtraRanges] = ContextVar("host_extra_ranges", default=())


def _state_of(owner: Any, attribute: str) -> str:
    """Um estado da biblioteca como texto curto; `n/d` se não existe (ainda ou mais)."""
    value = getattr(owner, attribute, None) if owner is not None else None
    if isinstance(value, str) and value.isascii() and len(value) <= _MAX_STATE_CHARS:
        return value
    return "n/d"


def aiortc_installed() -> bool:
    """A biblioteca está instalada (sem importá-la)."""
    return importlib.util.find_spec("aiortc") is not None


def _host_addresses(use_ipv4: bool, use_ipv6: bool) -> list[str]:
    return pc_direct_network.direct_host_addresses(use_ipv4, use_ipv6, _host_extra_ranges.get())


_DTLS_GROUPS: Final = b"X25519:P-256:P-384"


def _use_classic_dtls_groups(aiortc_dtls: Any) -> None:
    """Limita os grupos de troca de chaves do DTLS aos clássicos.

    O `aiortc` lê 1500 bytes do OpenSSL por vez e manda como um datagrama. Com o OpenSSL 4 o
    ClientHello com a troca de chaves híbrida (pós-quântica) passa de 1500 bytes num registro só:
    o registro era cortado no meio, o par descartava o resto e o canal não abria. Sem o grupo
    híbrido o ClientHello volta a caber num datagrama.
    """
    from OpenSSL import SSL  # noqa: PLC0415 - carregado junto com o aiortc

    original = aiortc_dtls.RTCCertificate._create_ssl_context
    if getattr(original, "_classic_dtls_groups", False):
        return

    def create_context(self: Any, *args: Any, **kwargs: Any) -> Any:
        context = original(self, *args, **kwargs)
        if not SSL._lib.SSL_CTX_set1_curves_list(context._context, _DTLS_GROUPS):  # type: ignore[attr-defined]
            raise DirectUnavailable("grupos DTLS não aceitos pelo OpenSSL")
        return context

    create_context._classic_dtls_groups = True  # type: ignore[attr-defined]
    aiortc_dtls.RTCCertificate._create_ssl_context = create_context


def _import_aiortc() -> Any:
    if importlib.util.find_spec("av") is None:
        pc_direct_stub_av.install()
    import aioice.ice  # noqa: PLC0415 - carregado sob demanda, junto com o aiortc
    import aiortc  # noqa: PLC0415 - carregado sob demanda (cerca de 1 s)
    import aiortc.rtcdtlstransport  # noqa: PLC0415

    _use_classic_dtls_groups(aiortc.rtcdtlstransport)

    # Aplica o filtro do agente à coleta de candidatos do aioice.
    aioice.ice.get_host_addresses = _host_addresses
    return aiortc


def _load_once() -> Any:
    with _load_lock:
        if "aiortc" not in _loaded:
            if not aiortc_installed():
                raise DirectUnavailable("aiortc não está instalado")
            _loaded["aiortc"] = _import_aiortc()
        return _loaded["aiortc"]


async def load_aiortc() -> Any:
    if "aiortc" in _loaded:
        return _loaded["aiortc"]
    return await asyncio.to_thread(_load_once)


def remote_is_lan(peer: Any, extra_ranges: ExtraRanges = ()) -> bool:
    """O endereço de onde o app de fato chegou (o par escolhido) é da rede local?

    Os candidatos da oferta já foram filtrados, mas o `aioice` aceita também o endereço de onde um
    teste de conectividade chega (o que fecha a conexão com `.local`); este é o conferido. Se a
    biblioteca mudar e o par não puder ser lido, a conferência FALHA FECHADA: o canal é derrubado
    (o app segue pela nuvem) em vez de ficar aberto para um endereço não conferido.
    """
    try:
        pair = peer.sctp.transport.transport._connection._nominated[1]
        return pc_direct_network.is_lan_address(str(pair.remote_addr[0]), extra_ranges)
    except Exception:
        _log.warning("canal direto derrubado: não consegui conferir o endereço do par")
        return False


async def warm_up_aiortc() -> None:
    try:
        await load_aiortc()
    except Exception as exc:
        _log.debug("WebRTC fica para a primeira oferta (%s)", type(exc).__name__)


def prepare_offer(sdp: str, extra_ranges: ExtraRanges = ()) -> str:
    """A oferta como o agente a aplica: só um canal de dados com impressão digital, e só candidatos
    da rede local (sem `.local`, sem endereço público, sem nome) ou das faixas extras configuradas.

    `ValueError` se a oferta pede mídia ou não traz a impressão digital DTLS.
    """
    lines = sdp.splitlines()
    media = [line for line in lines if line.startswith("m=")]
    if not media or any(not line.startswith("m=application") for line in media):
        raise ValueError("a oferta precisa ser só de canal de dados")
    if not any(line.startswith("a=fingerprint:") for line in lines):
        raise ValueError("a oferta não traz a impressão digital DTLS")
    kept = pc_direct_network.filter_offer_candidates(lines, extra_ranges)
    return "\r\n".join(kept) + "\r\n"


async def create_local_answer(peer: Any, extra_ranges: ExtraRanges) -> str:
    # A coleta ICE roda em tarefas filhas e herda as faixas desta resposta.
    with _host_extra_ranges.set(extra_ranges):
        await peer.setLocalDescription(await peer.createAnswer())
    return str(peer.localDescription.sdp)


class AiortcPeer:
    """Um par WebRTC que atende a oferta do app (o agente nunca oferece)."""

    def __init__(
        self,
        callbacks: PeerCallbacks,
        extra_ranges: ExtraRanges = (),
        ice_servers: tuple[IceServer, ...] = (),
    ) -> None:
        self._callbacks = callbacks
        self._extra_ranges = extra_ranges
        self._ice_servers = ice_servers
        self._pc: Any = None
        self._channels: dict[str, Any] = {}
        self._opened: set[str] = set()
        self._closed = False
        self._close_info = ""

    async def accept_offer(self, sdp: str) -> str:
        aiortc = await load_aiortc()
        offer = prepare_offer(sdp, self._extra_ranges)
        servers = [
            aiortc.RTCIceServer(
                urls=list(server.urls),
                username=server.username.get_secret_value()
                if server.username is not None
                else None,
                credential=server.credential.get_secret_value()
                if server.credential is not None
                else None,
            )
            for server in self._ice_servers
        ]
        pc = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=servers))
        self._pc = pc

        async def on_state() -> None:
            if pc.connectionState in ("failed", "closed"):
                self._signal_closed(f"estado {pc.connectionState}")
            elif pc.connectionState == "connected" and not self._remote_is_lan():
                _log.warning("canal direto derrubado: o par não está na rede local")
                self._signal_closed("par fora da rede local")

        pc.on("datachannel", self._adopt)
        pc.on("connectionstatechange", on_state)

        await pc.setRemoteDescription(aiortc.RTCSessionDescription(sdp=offer, type="offer"))
        return await create_local_answer(pc, self._extra_ranges)

    def _remote_is_lan(self) -> bool:
        return remote_is_lan(self._pc, self._extra_ranges)

    def _adopt(self, channel: Any) -> None:
        label = str(channel.label)
        # Só os dois canais combinados, uma vez cada; o de entrada precisa ser ordenado e confiável.
        if label not in _CHANNELS or label in self._channels:
            channel.close()
            return
        if label == INPUT_CHANNEL and not channel.ordered:
            channel.close()
            return
        self._channels[label] = channel

        def on_message(message: Any) -> None:
            if isinstance(message, str):  # binário não é parte do protocolo
                self._callbacks.on_message(label, message)

        channel.on("message", on_message)
        channel.on("close", lambda: self._signal_closed(f"canal {label} fechado"))

        if channel.readyState == "open":
            self._mark_open(label)
        else:
            channel.on("open", lambda: self._mark_open(label))

    def _mark_open(self, label: str) -> None:
        self._opened.add(label)
        if self._opened.issuperset(_CHANNELS):
            self._callbacks.on_open()

    def _signal_closed(self, cause: str) -> None:
        if not self._closed:
            self._closed = True
            self._close_info = self._snapshot(cause)
            self._callbacks.on_closed()

    def close_info(self) -> str:
        return self._close_info

    def _snapshot(self, cause: str) -> str:
        """O que disparou o fechamento e os estados da conexão naquele instante.

        Só rótulos que a biblioteca define (`connected`, `failed`...): nunca endereço nem conteúdo.
        """
        parts = [f"evento: {cause}"]
        pc = self._pc
        sctp = getattr(pc, "sctp", None)
        states = (
            ("connectionState", pc, "connectionState"),
            ("iceConnectionState", pc, "iceConnectionState"),
            ("sctp", sctp, "state"),
        )
        for label, owner, attribute in states:
            parts.append(f"{label} {_state_of(owner, attribute)}")
        return "; ".join(parts)

    async def add_candidate(self, candidate: str, mid: str | None, index: int | None) -> None:
        if self._pc is None or self._closed:
            return
        # Defesa em profundidade: o serviço já recusou o que não é da rede local, e a oferta foi
        # filtrada; aqui a regra vale de novo, porque é a última porta antes da biblioteca.
        if not pc_direct_network.candidate_is_lan(candidate, self._extra_ranges):
            return
        from aiortc.sdp import candidate_from_sdp  # noqa: PLC0415 - só com a biblioteca carregada

        parsed = candidate_from_sdp(candidate.removeprefix("candidate:"))
        parsed.sdpMid = mid
        parsed.sdpMLineIndex = index
        await self._pc.addIceCandidate(parsed)

    def send(self, channel: str, text: str) -> bool:
        target = self._channels.get(channel)
        if target is None or target.readyState != "open":
            return False
        target.send(text)
        return True

    async def close(self) -> None:
        self._closed = True  # fechar por aqui não é uma queda a avisar
        pc, self._pc = self._pc, None
        if pc is not None:
            with contextlib.suppress(Exception):
                await pc.close()


def build_peer(
    callbacks: PeerCallbacks,
    extra_ranges: ExtraRanges = (),
    *,
    ice_servers: tuple[IceServer, ...] = (),
) -> DirectPeer:
    """A fábrica que a montagem entrega ao serviço."""
    return AiortcPeer(callbacks, extra_ranges, ice_servers)
