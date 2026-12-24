"""Canal direto (WebRTC) do controle do PC: um acelerador opcional, com a nuvem como reserva.

O app abre o canal pela API (a oferta e a resposta passam pelo canal autenticado que já existe) e
depois o ponteiro, os cliques, as teclas, o texto e a mídia vão direto ao PC. Nada aqui escolhe
quem pode abrir: quem entrega a oferta é a API, e só ao agente do próprio dono do PC. O que este
módulo garante é o resto:

- a primeira mensagem do canal de entrada precisa levar o token que a API emitiu (uso único, vida
  curta, contada aqui pelo relógio monotônico); sem ele o canal é fechado e o ponteiro não passa;
- o canal tem vida máxima (a API a tira do que resta do token de acesso da pessoa): ele nunca vive
  mais que a sessão que o autorizou, e a API o fecha na hora se a sessão, a senha, a conta ou a
  permissão da pessoa deixam de valer;
- as mensagens viram os MESMOS comandos `pc.*` da nuvem: passam pelo mesmo esquema (`EnvelopeGate`),
  pela mesma faixa e pelos mesmos handlers (idade, soltura de botão, registro sem o texto);
- fechar o canal, por qualquer motivo, solta o que o PC ficou segurando e descarta o que dele
  esperava na faixa (como a queda da conexão com a API);
- o canal tem ESCOPOS (`pc`, `tv`), decididos pela API na oferta: um canal só da TV nunca recebe o
  ponteiro nem comando `pc.*`, não pede a aprovação do aparelho no PC e, ao fechar, não solta o que
  o PC segura por outro caminho; um canal só do PC nunca leva tecla da TV. As teclas e o texto da TV
  (`tv.key.v2`, `tv.key.v3`, `tv.text.v1`) viram os MESMOS comandos da nuvem e entram no mesmo
  caminho
  (sessão da TV, descarte por idade, junção de repetições) por uma ponte que leva o comando ao laço
  principal sem prender este laço; `POWER` e as demais ações da TV só existem pela nuvem;
- no máximo um canal por vez: uma oferta nova troca o par;
- a API pode reiniciar com o canal aberto e perder o registro dele (uma revogação não o acharia): ao
  reconectar, o agente que sabe `pc.rtc.reconcile.v1` devolve à API o canal que segurou com o
  BILHETE que ela assinou na oferta (opaco: o agente nunca o lê nem declara nada por conta própria)
  e ela o confere de novo; sem a confirmação (`pc.rtc.reconciled.v1`) em `reconcile_seconds` o canal
  fecha. Um canal cuja oferta não trouxe o bilhete não pode ser reconhecido pela API e é reaberto
  pelo app (`rescoped`);
- chegou comando de entrada pela nuvem enquanto o canal em uso existe: o canal fecha PRIMEIRO, de
  modo que um aperto atrasado do canal nunca cai depois de um soltar da nuvem;
- sem mensagem por `idle_seconds`, sem autenticar a tempo ou além da vida máxima, o canal é fechado.

O toque na imagem da tela do PC (`pc.tap.v1` no canal de entrada, `pc.pointer.abs.v1` como `abs` no
do ponteiro) só passa com a tela ao vivo aberta e ligada a ESTE canal: a tela só abre com a flag da
API, para o dono com `pc:screen` e de um aparelho aprovado aqui, então o toque herda as mesmas
regras. Sem ela o toque é recusado (`not_allowed`), exceto o `UP`, que solta o botão sempre. A
posição absoluta que chega depois de uma mais nova (`s`) é descartada, e o toque aceito leva o maior
`s` que o app já mandou (`a`): uma posição atrasada nunca move o ponteiro depois do toque. E a
posição só move o ponteiro dentro de um arrasto cujo `DOWN` já executou: ela vai no canal sem ordem
e pode passar na frente do `DOWN`, que vai no de entrada. Se a tela que aceitou o `DOWN` para (no
meio do arrasto ou antes de ele executar), o agente solta só o botão dele e o arrasto não passa para
a tela seguinte.

O ponteiro viaja como TOTAL ACUMULADO com número de sequência, num canal sem retransmissão: a
mensagem perdida não perde caminho (a seguinte traz a soma), a que chega fora de ordem é ignorada.
Cada comando da entrada leva também o total do ponteiro no instante em que foi dado, e o agente o
aplica antes dele: o clique nunca passa na frente do movimento que o antecedeu, mesmo com os dois
canais sendo independentes.

A idade de um comando é medida como a da nuvem faz, só que com os sinais de vida do próprio canal
(`ping` no canal do ponteiro, que nunca espera atrás de um comando): a escala de relógio do app
contra o monotônico daqui. Sem essa escala (os dois primeiros sinais ainda não vieram) nenhum
comando de entrada é aceito, exceto o que solta (`UP`), que passa sempre.
"""

import asyncio
import contextlib
import hmac
import json
import logging
import re
import secrets
import statistics
import time
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any, Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelope_gate import Accepted, EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc import direct_protocol
from uniover_agent.core.pc.absolute import ABS_POINTER_TYPE, MAX_ABS_SEQ, TAP_TYPE
from uniover_agent.core.pc.clock_offset import ClockOffset
from uniover_agent.core.pc.devices import (
    DEVICE_DENIED,
    DEVICE_PENDING,
    DEVICE_UNKNOWN,
    DeviceApprovals,
    DeviceDecision,
)
from uniover_agent.core.pc.direct_rate import Bucket, Rate
from uniover_agent.core.pc.direct_touch import TouchState
from uniover_agent.core.pc.direct_types import (
    DirectRefused,
    DirectSettings,
    ReconcileClaim,
    TvCounts,
)
from uniover_agent.core.pc.freshness import MAX_COMMAND_AGE_SECONDS
from uniover_agent.core.pc.handlers import MAX_POINTER_DELTA, MAX_SCROLL_DELTA, POINTER_TYPE
from uniover_agent.core.pc.lan import ExtraRanges, candidate_is_lan
from uniover_agent.core.pc.peer_proof import proven_peer
from uniover_agent.core.tv.handlers import KEY_MAX_AGE_SECONDS
from uniover_agent.ports import Sender, TransportError
from uniover_agent.ports.pc_devices import ApprovalScope
from uniover_agent.ports.pc_direct import (
    INPUT_CHANNEL,
    POINTER_CHANNEL,
    SCREEN_MAX_LIFETIME_SECONDS,
    DirectPeer,
    DirectPeerFactory,
    DirectUnavailable,
    PeerCallbacks,
    ScreenPeer,
    ScreenStopHold,
    ScreenStopKeeper,
    ScreenViewing,
)

_log = logging.getLogger(__name__)

MAX_ERASE = direct_protocol.MAX_ERASE
MAX_KEY_REPEAT = direct_protocol.MAX_KEY_REPEAT
_as_int = direct_protocol.as_int
_as_millis = direct_protocol.as_millis
_bucket = direct_protocol.bucket
_iso = direct_protocol.iso
_is_release = direct_protocol.is_release
_press_cost = direct_protocol.press_cost

# Declarada no `agent.hello.v1`, e só depois de a API listá-la em `features`.
PC_RTC_CAPABILITY: Final = "pc.rtc.v1"
# O canal também leva as teclas e o texto da TV (escopo `tv` da oferta); só após a API listá-la.
TV_RTC_CAPABILITY: Final = "tv.rtc.v1"
# Ao reconectar, o agente conta à API o canal que ficou aberto; só após a API listá-la em
# `features`.
RECONCILE_CAPABILITY: Final = "pc.rtc.reconcile.v1"
SCOPE_PC: Final = "pc"
SCOPE_TV: Final = "tv"
SCOPE_SCREEN: Final = "screen"
PC_SCREEN_CAPABILITY: Final = "pc.screen.v1"
KNOWN_SCOPES: Final = frozenset({SCOPE_PC, SCOPE_TV})
OFFER_TYPE: Final = "pc.rtc.offer.v1"
CANDIDATE_TYPE: Final = "pc.rtc.candidate.v1"
CLOSE_TYPE: Final = "pc.rtc.close.v1"
# A API confirma o canal que o agente declarou ao reconectar (resposta a `pc.rtc.reconcile.v1`).
RECONCILED_TYPE: Final = "pc.rtc.reconciled.v1"
# Os `pc.rtc.*` não entram na faixa do PC: a oferta espera a biblioteca carregar e não pode segurar
# o mouse da nuvem.
RTC_TYPES: Final = frozenset({OFFER_TYPE, CANDIDATE_TYPE, CLOSE_TYPE, RECONCILED_TYPE})
# Sem resposta ao comando (a API os manda sem esperar): só a oferta é respondida.
RTC_SILENT_TYPES: Final = frozenset({CANDIDATE_TYPE, CLOSE_TYPE, RECONCILED_TYPE})

# O que o canal de entrada aceita. Energia e abrir favorito (com confirmação e trilha na API) só
# existem pela nuvem.
INPUT_TYPES: Final = frozenset(
    {
        "pc.click.v1",
        "pc.click.v2",
        "pc.key.v1",
        "pc.key.v2",
        "pc.text.v1",
        "pc.text.v2",
        "pc.text.v3",
        "pc.media.v1",
        # O zoom da pinça e o volume absoluto: a mesma validação, idade, taxa e fila das demais.
        "pc.pointer.zoom.v1",
        "pc.volume.v1",
    }
)
# O que o canal leva da TV (escopo `tv`): as teclas e o texto. Nunca o desligamento, abrir app nem
# limpeza: a API confere a permissão de cada um e grava a trilha, e só ela os manda.
TV_KEY_TYPES: Final = frozenset({"tv.key.v2", "tv.key.v3"})
TV_TEXT_TYPE: Final = "tv.text.v1"
TV_TYPES: Final = TV_KEY_TYPES | {TV_TEXT_TYPE}
# A tecla que o canal da TV recusa (desligar tem rota própria, permissão própria e trilha na API).
TV_BLOCKED_KEY: Final = "POWER"
# As mensagens v2 do canal de entrada: o `ready` as lista, e o app só as manda a quem as lista.
CHANNEL_V2_TYPES: Final = frozenset(
    {"pc.click.v2", "pc.text.v2", "pc.text.v3", "pc.pointer.zoom.v1", "pc.volume.v1"}
)
# O toque na tela do PC: o `ready` os lista só no agente que os sabe (com a tela ao vivo).
ABSOLUTE_TYPES: Final = frozenset({TAP_TYPE, ABS_POINTER_TYPE})
# O que, chegando pela nuvem, fecha o canal em uso: os comandos de entrada (clique, tecla, texto,
# mídia e segurar). O movimento do mouse NÃO está aqui: ele chega sem espera (a API responde antes
# de o agente o ler), então um movimento atrasado da nuvem é normal logo depois da troca de caminho,
# e é só somado.
CLOUD_INPUT_TYPES: Final = INPUT_TYPES

# Nenhuma mensagem legítima chega perto disto (o texto vai até 200 caracteres).
MAX_MESSAGE_CHARS: Final = 4096
# Mensagens inválidas (JSON ruim ou JSON bom com conteúdo recusado) sem nenhuma aceita no meio.
MAX_VIOLATIONS: Final = 30
# Peças em que um deslocamento acumulado grande é dividido (os limites do contrato são por comando).
MAX_POINTER_CHUNKS: Final = 8
# Quanto o fechamento do par pode levar antes de ser abandonado.
PEER_CLOSE_TIMEOUT_SECONDS: Final = 5.0
# Tempo para o `bye` (o aviso do motivo) sair antes de o par ser fechado.
BYE_FLUSH_SECONDS: Final = 0.1
# Amostras de RTT guardadas para o resumo ao fechar.
MAX_RTT_SAMPLES: Final = 200
# O pedido mais pesado que o contrato aceita em apertos de tecla: apagar o máximo e apertar a tecla
# do fim. O balde das teclas nunca é menor que isto, ou um pedido válido seria recusado só
# pelo canal. Na `pc.text.v3` cada quebra de linha e tabulação também conta; o app nunca manda
# mais de 81 apertos num pedido (ver `PC_TEXT_ERASE_CHUNK` no app), então ela cabe sempre.
MAX_PRESSES_PER_REQUEST: Final = MAX_ERASE + 1
# O maior `seq` que o contrato aceita nos pedidos de entrada da nuvem.
MAX_CLOUD_SEQ: Final = 2_147_483_647
# A época de uma página: 16 hexadecimais sorteados quando ela abre (o mesmo formato do contrato).
_EPOCH_PATTERN: Final = re.compile(r"[0-9a-f]{16}")
# O código de um comando do app (`i`): 1 a 40 letras, números, `_` e `-` (a operação do registro).
_COMMAND_ID_PATTERN: Final = re.compile(r"[A-Za-z0-9_-]{1,40}")

REASON_REQUESTED: Final = "requested"
REASON_REPLACED: Final = "replaced"
REASON_SHUTDOWN: Final = "shutdown"
REASON_DISCONNECTED: Final = "disconnected"
REASON_FAILED: Final = "failed"
REASON_IDLE: Final = "idle"
REASON_CONNECT_TIMEOUT: Final = "connect_timeout"
REASON_LIFETIME: Final = "lifetime"
REASON_REVOKED: Final = "revoked"
REASON_CLOUD: Final = "cloud"
# A pessoa perdeu um dos escopos (o do PC ou o da TV) mas não o acesso todo: o app abre outro já.
REASON_RESCOPED: Final = "rescoped"
# Os motivos que o app diz no `bye` ao fechar o canal por conta própria (a página saiu de vista, a
# tela fechou, o canal parou de responder...). Só estes viram `peer_<motivo>`; qualquer outro texto
# vira `peer_other`, para o registro nunca levar o que o par quiser escrever.
PEER_BYE_REASONS: Final = frozenset(
    {"hidden", "stopped", "stalled", "closed", "account", "rescope", "renew", "failed"}
)
# Os motivos que o contrato aceita em `pc.rtc.close.v1` (a API manda) e em `pc.rtc.closed.v1`.
KNOWN_REASONS: Final = frozenset(
    {
        REASON_REQUESTED,
        REASON_REPLACED,
        REASON_SHUTDOWN,
        REASON_DISCONNECTED,
        REASON_FAILED,
        REASON_IDLE,
        REASON_CONNECT_TIMEOUT,
        REASON_LIFETIME,
        REASON_REVOKED,
        REASON_CLOUD,
        REASON_RESCOPED,
    }
)

# Recusas da oferta (`command.result.v1`, código estável).
REFUSED_UNAVAILABLE: Final = "rtc_unavailable"
REFUSED_FAILED: Final = "rtc_failed"
# O fechamento daquela sessão chegou antes da oferta (ou durante ela): nenhum canal nasce de uma
# sessão que a API já mandou fechar.
REFUSED_CLOSED: Final = "rtc_closed"

# Quantas sessões fechadas o agente lembra, e por quanto tempo além da vida máxima de um canal.
MAX_TOMBSTONES: Final = 64
TOMBSTONE_MARGIN_SECONDS: Final = 60.0


AnnounceReconcile = Callable[[ReconcileClaim], Awaitable[None]]
Submit = Callable[[Command, Callable[[CommandResult], None] | None], None]
# Leva um comando da TV (já validado) ao laço principal: `received_at` é o instante da chegada aqui
# (relógio monotônico do processo), a resposta volta por `on_result`, neste laço, e `valid` diz se a
# sessão do canal ainda vale (fechou ou foi revogada: o que ainda esperava não pode chegar à TV).
TvSubmit = Callable[[Command, float, Callable[[CommandResult], None], Callable[[], bool]], None]
# O motivo e, de um canal com escopo `tv`, quantas teclas e textos da TV ele levou.
NotifyClosed = Callable[[str, str, TvCounts | None], Awaitable[None]]
Record = Callable[[str, str, str], None]

_UNREACHABLE_HINT: Final = (
    "o app negociou o canal direto mas nenhum pacote dele chegou a este PC: confira o Firewall do "
    "Windows (rede em perfil Público sem regra de entrada para o Python) e se a rede isola os "
    "aparelhos entre si; o app seguiu pela nuvem"
)


class _NoStopHold:
    def asked(self) -> bool:
        return False

    def release(self) -> None:
        return None


def _keep_nothing(_viewing: str) -> ScreenStopHold:
    return _NoStopHold()


@dataclass(slots=True)
class _ScreenViewing:
    """A visualização da tela que atravessa as renovações: mesmo canal de controle e aparelho."""

    id: str
    parent: str | None
    device: str | None
    hold: ScreenStopHold
    # Quando a última sessão dela acabou (nulo enquanto uma está aberta).
    ended: float | None = None
    expiry: asyncio.TimerHandle | None = None
    # Quando acabou a primeira sessão que entregou o aviso de parada. Entregue não quer dizer
    # ouvido (o app descarta o que vem de uma sessão que ele já trocou): o pedido fica até o prazo.
    stop_reported_at: float | None = None


def _unbound_submit(command: Command, on_result: Callable[[CommandResult], None] | None) -> None:
    raise RuntimeError("o canal direto não foi ligado à faixa do PC")


def _unbound_lost() -> None:
    raise RuntimeError("o canal direto não foi ligado à faixa do PC")


@dataclass(slots=True)
class _Session:
    id: str
    token: str
    created: float
    token_deadline: float
    lifetime: float
    clock: ClockOffset
    input_rate: Rate
    press_rate: Bucket
    text_rate: Rate
    release_rate: Rate
    pointer_rate: Rate
    tv_rate: Rate
    # O que a API concedeu a este canal (`pc`, `tv`); sem escopos na oferta, só o PC.
    scopes: frozenset[str] = frozenset({SCOPE_PC})
    # O bilhete assinado que a API deu na oferta, para ela reconhecer o canal depois de reiniciar
    # (só vem a quem declara `pc.rtc.reconcile.v1`; sem ele o canal não pode ser reconhecido).
    ticket: str | None = None
    device_id: str | None = None
    device_name: str | None = None
    # A API reconheceu o canal depois da reconexão.
    reconciled: bool = False
    peer: DirectPeer | None = None
    # Os dois canais de dados abriram (o app chegou a este PC).
    opened: bool = False
    authenticated: bool = False
    # Já comandou alguma coisa (movimento ou comando): só então um comando da nuvem o fecha.
    used: bool = False
    # O último número (`seq`) de pedido de entrada da nuvem que o app diz ter emitido antes de usar
    # o canal (`cs` do `auth` e dos comandos): o que a nuvem entrega com número até aqui é anterior
    # à troca de caminho e não fecha o canal.
    cloud_marker: int | None = None
    # A época da página que numerou esses pedidos (`ce`): um `seq` só vale ao lado dela, porque uma
    # página reaberta recomeça a contagem do zero.
    cloud_epoch: str | None = None
    closed: bool = False
    last_rx: float = 0.0
    violations: int = 0
    pointer_seq: int = 0
    # O maior `s` de posição absoluta já aplicado (ou coberto por um toque aceito).
    abs_seq: int = 0
    # O toque e o arrasto sobre a imagem (ver `direct_touch`).
    touch: TouchState = field(default_factory=TouchState)
    totals: list[int] = field(default_factory=lambda: [0, 0, 0, 0])
    lost_pointers: int = 0
    dropped: int = 0
    messages: int = 0
    rtts: list[int] = field(default_factory=list)
    # As teclas e os textos da TV que o canal levou (a soma do fechamento), e os que a TV recusou.
    tv_keys: int = 0
    tv_texts: int = 0
    tv_refused: int = 0
    watchdog: asyncio.Task[None] | None = None
    # Quando os dois canais de dados abriram e quando o app se autenticou (monotônico).
    opened_at: float | None = None
    ready_at: float | None = None
    # A oferta que abriu a sessão e a resposta dada a ela: a mesma oferta entregue de novo recebe a
    # mesma resposta, sem mexer no canal. `answered`: a resposta já saiu para a API.
    offer: str = field(default="", repr=False)
    answer: str | None = field(default=None, repr=False)
    answered: bool = False


class PcDirectService:
    """Ciclo de vida do canal direto: uma sessão por vez, validada e ligada à faixa do PC."""

    def __init__(  # noqa: PLR0913 - dependências injetadas, todas necessárias
        self,
        *,
        factory: DirectPeerFactory,
        agent_id: str,
        gate: EnvelopeGate,
        api_clock: ClockOffset,
        notify_closed: NotifyClosed,
        record: Record | None = None,
        settings: DirectSettings | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        devices: DeviceApprovals | None = None,
        announce_reconcile: AnnounceReconcile | None = None,
        screen_factory: Callable[[], ScreenPeer] | None = None,
        absolute: bool = False,
        extra_ranges: ExtraRanges = (),
        screen_stop_keeper: ScreenStopKeeper | None = None,
    ) -> None:
        self._factory = factory
        self._screen_factory = screen_factory
        self._keep_screen_stop = screen_stop_keeper or _keep_nothing
        # A visualização em curso (ou que acabou há pouco e ainda pode ser renovada).
        self._viewing: _ScreenViewing | None = None
        self._extra_ranges = extra_ranges
        # O toque na tela (`pc.tap.v1`, `pc.pointer.abs.v1`): só com a tela ao vivo neste agente.
        self._absolute = absolute and screen_factory is not None
        self._screen: tuple[str, ScreenPeer] | None = None
        # O canal de controle ao qual a tela aberta está ligada; só depois de a tela responder à
        # oferta (antes disso, ou fechada, nenhum toque passa).
        self._screen_parent: str | None = None
        self._screen_lifecycle = asyncio.Lock()
        self._screen_exit: asyncio.Task[None] | None = None
        self._screen_disconnects = 0
        self._agent_id = agent_id
        self._gate = gate
        # A faixa do PC (`ProcessMessage`) nasce depois deste serviço: `bind` a entrega.
        self._submit: Submit = _unbound_submit
        self._direct_lost: Callable[[], None] = _unbound_lost
        self._api_clock = api_clock
        self._notify_closed = notify_closed
        self._record = record
        self._settings = settings or DirectSettings()
        self._monotonic = monotonic
        self._devices = devices
        # A ponte para a TV (ligada por `bind_tv`): sem ela o escopo `tv` é recusado na oferta.
        self._tv: TvSubmit | None = None
        self._current: _Session | None = None
        # As sessões que fecharam (id -> instante): uma oferta delas que chegue depois do fechamento
        # é recusada. O `pc.rtc.offer` espera a biblioteca carregar em tarefa própria e o `close` da
        # API pode passar na frente dele.
        self._closed_ids: dict[str, float] = {}
        self._lifecycle = asyncio.Lock()
        self._tasks: set[asyncio.Task[None]] = set()
        # A espera da volta da conexão com a API (a queda curta não fecha o canal).
        self._grace: asyncio.Task[None] | None = None
        # A API reiniciada perde o registro do canal: ao reconectar, o agente o declara e espera a
        # confirmação por `reconcile_seconds`. Sem `announce_reconcile` (ou sem a capacidade) nada
        # disso roda.
        self._announce_reconcile = announce_reconcile
        self._reconcile: asyncio.Task[None] | None = None

    def bind(self, submit: Submit, direct_lost: Callable[[], None]) -> None:
        """Liga à faixa do PC: `submit` põe um comando nela; `direct_lost` solta o preso."""
        self._submit = submit
        self._direct_lost = direct_lost

    def bind_tv(self, submit: TvSubmit) -> None:
        """Liga a ponte da TV: o que o canal recebe de `tv.*` entra no caminho da nuvem."""
        self._tv = submit

    @property
    def carries_tv(self) -> bool:
        """Este agente sabe levar a TV pelo canal (só então `tv.rtc.v1` é declarada)."""
        return self._tv is not None

    @property
    def session_id(self) -> str | None:
        """A sessão aberta agora, se há uma."""
        current = self._current
        return current.id if current is not None and not current.closed else None

    @property
    def authenticated(self) -> bool:
        current = self._current
        return current is not None and current.authenticated and not current.closed

    @property
    def holds_inputs(self) -> bool:
        """Há um canal autenticado que já comandou algo: o que o PC segura agora é dele."""
        current = self._current
        return (
            current is not None
            and SCOPE_PC in current.scopes
            and current.authenticated
            and current.used
            and not current.closed
        )

    # ---- sinalização (vem da API) -------------------------------------------------------------

    async def open(  # noqa: PLR0913 - a oferta traz o aparelho e os prazos
        self,
        session_id: str,
        sdp: str,
        token: str,
        ttl_seconds: int,
        max_lifetime_seconds: int | None = None,
        *,
        device_id: str | None = None,
        device_name: str | None = None,
        scopes: Iterable[str] | None = None,
        ticket: str | None = None,
        parent_session_id: str | None = None,
        sent_at: str | None = None,
    ) -> str:
        """Atende a oferta: troca o par anterior, aplica a oferta e devolve a resposta SDP.

        A API sorteia um `session_id` por oferta: um repetido é a mesma oferta entregue de novo e
        nunca fecha o canal em uso (ver `_repeated_answer`). A que passou do próprio prazo
        (`ttl_seconds` desde `sent_at`) é recusada, também se venceu esperando a vez; sem como saber
        a idade, vale como veio.

        `scopes` é o que a API concedeu ao canal (sem eles, só o PC). De um aparelho que o dono não
        aprovou no PC (ou recusou) a oferta de escopo `pc` é recusada, e o app segue pela nuvem, que
        também o recusa; um canal só da TV não depende dessa aprovação (a TV pela nuvem também
        não)."""
        self._check_offer_age(sent_at, ttl_seconds)
        granted = frozenset(scopes) if scopes is not None else frozenset({SCOPE_PC})
        if granted == {SCOPE_SCREEN}:
            return await self._open_screen(
                session_id,
                sdp,
                token,
                ttl_seconds,
                max_lifetime_seconds,
                device_id,
                parent_session_id,
            )
        self._check_offer_scopes(granted, sdp, device_id, device_name)
        lifetime = self._offer_lifetime(max_lifetime_seconds)
        async with self._lifecycle:
            if self._was_closed(session_id):
                raise DirectRefused(REFUSED_CLOSED)
            if self._current is not None and self._current.id == session_id:
                return self._repeated_answer(self._current, sdp, token)
            # De novo: a espera pela vez pode ter passado do prazo da oferta.
            self._check_offer_age(sent_at, ttl_seconds)
            if self._current is not None:
                await self._finish(
                    self._current,
                    REASON_REPLACED,
                    notify=self._has_tv_sum(self._current),
                )
            session = self._new_session(
                session_id,
                token,
                ttl_seconds,
                lifetime,
                granted,
                ticket=ticket,
                device_id=device_id,
                device_name=device_name,
            )
            self._current = session
            session.peer = self._factory(
                PeerCallbacks(
                    on_message=lambda channel, text: self._on_message(session, channel, text),
                    on_open=lambda: self._on_peer_open(session),
                    on_closed=lambda: self._spawn(
                        self._finish(session, REASON_FAILED, detail=self._drop_detail(session))
                    ),
                )
            )
            answer = await self._accept_offer(session, sdp)
            if session.closed:
                # Mandaram fechar enquanto a oferta era atendida: a resposta não serve a ninguém.
                raise DirectRefused(REFUSED_CLOSED)
            session.offer = sdp
            session.answer = answer
            session.watchdog = asyncio.create_task(self._watch(session))
            return answer

    def _check_offer_age(self, sent_at: str | None, ttl_seconds: int) -> None:
        """Recusa a oferta que passou do próprio prazo; de idade desconhecida, aceita."""
        age = self._api_clock.age(sent_at)
        if age is not None and age > ttl_seconds:
            raise DirectRefused(REFUSED_CLOSED, "offer_expired")

    def _repeated_answer(self, session: _Session, sdp: str, token: str) -> str:
        """A oferta da sessão em uso chegou de novo: a mesma resposta enquanto o token ainda serve,
        senão a recusa. O canal e o prazo do token ficam como estão nos dois casos."""
        if (
            session.answer is None
            or session.authenticated
            or sdp != session.offer
            or not self._token_ok(session, token, self._monotonic())
        ):
            raise DirectRefused(REFUSED_CLOSED, "duplicate_session")
        return session.answer

    def answer_sent(self, session_id: str) -> None:
        """A resposta da oferta saiu para a API."""
        session = self._current
        if session is not None and session.id == session_id:
            session.answered = True

    async def answer_not_sent(self, session_id: str) -> None:
        """A resposta não saiu: fecha a sessão, salvo se a API já a tinha (oferta repetida)."""
        session = self._current
        if session is not None and session.id == session_id and session.answered:
            return
        await self.close(session_id, REASON_FAILED)

    def _check_offer_scopes(
        self,
        granted: frozenset[str],
        sdp: str,
        device_id: str | None,
        device_name: str | None,
    ) -> None:
        """Recusa a oferta cujos escopos o agente não atende, ou o aparelho não aprovado."""
        if not granted or not granted <= KNOWN_SCOPES:
            raise DirectRefused(REFUSED_UNAVAILABLE, "unsupported_scopes")
        if SCOPE_TV in granted and self._tv is None:
            # A API só oferece o escopo a quem declarou `tv.rtc.v1`; chegar aqui é uma configuração
            # que mudou no meio: a TV segue pela nuvem.
            raise DirectRefused(REFUSED_UNAVAILABLE)
        if SCOPE_PC in granted and self._devices is not None:
            self._check_device(sdp, device_id, device_name)

    def _offer_lifetime(self, max_lifetime_seconds: int | None) -> float:
        """A vida do canal: o teto do agente, ou o prazo menor que a API pediu."""
        lifetime = self._settings.max_lifetime_seconds
        if max_lifetime_seconds is not None:
            lifetime = min(lifetime, float(max_lifetime_seconds))
        return lifetime

    def _new_session(  # noqa: PLR0913 - a sessão leva o token, os prazos e o aparelho
        self,
        session_id: str,
        token: str,
        ttl_seconds: int,
        lifetime: float,
        granted: frozenset[str],
        *,
        ticket: str | None,
        device_id: str | None,
        device_name: str | None,
    ) -> _Session:
        """Monta a sessão do canal com os tetos de taxa das configurações."""
        settings = self._settings
        now = self._monotonic()
        return _Session(
            id=session_id,
            token=token,
            created=now,
            token_deadline=now + ttl_seconds,
            lifetime=lifetime,
            clock=ClockOffset(monotonic=self._monotonic),
            input_rate=Rate(settings.max_input_per_second),
            press_rate=Bucket(
                settings.max_presses_per_second,
                max(settings.max_press_burst, MAX_PRESSES_PER_REQUEST),
            ),
            text_rate=Rate(settings.max_text_chars_per_second),
            release_rate=Rate(settings.max_release_per_second),
            pointer_rate=Rate(settings.max_pointer_per_second),
            tv_rate=Rate(settings.max_tv_per_second),
            scopes=granted,
            ticket=ticket,
            device_id=device_id,
            device_name=device_name,
            last_rx=now,
        )

    async def _accept_offer(self, session: _Session, sdp: str) -> str:
        """Aplica a oferta ao par e devolve a resposta SDP; se falhar, encerra a sessão."""
        peer = session.peer
        assert peer is not None  # noqa: S101 - o par é criado logo antes
        try:
            # Com prazo: negociação que não termina nunca prende o `lifecycle`.
            return await asyncio.wait_for(
                peer.accept_offer(sdp), self._settings.accept_timeout_seconds
            )
        except DirectUnavailable:
            await self._finish(session, REASON_FAILED, notify=False)
            raise DirectRefused(REFUSED_UNAVAILABLE) from None
        except Exception:
            # Nunca o SDP nem o motivo da biblioteca: só que falhou (ou passou do prazo).
            _log.warning("oferta do canal direto recusada (a negociação falhou ou passou do prazo)")
            await self._finish(session, REASON_FAILED, notify=False)
            raise DirectRefused(REFUSED_FAILED) from None

    async def _open_screen(  # noqa: PLR0913, PLR0917 - os campos da oferta de tela
        self,
        session_id: str,
        sdp: str,
        token: str,
        ttl_seconds: int,
        lifetime_seconds: int | None,
        device_id: str | None,
        parent_session_id: str | None,
    ) -> str:
        factory = self._screen_factory
        if factory is None:
            raise DirectRefused(REFUSED_UNAVAILABLE, "screen_unsupported")
        disconnects = self._screen_disconnects
        async with self._screen_lifecycle:
            if disconnects != self._screen_disconnects:
                raise DirectRefused(REFUSED_CLOSED, "api_disconnected")
            parent = self._check_screen_offer(session_id, sdp, device_id, parent_session_id)
            if self._screen is not None and self._screen[0] == session_id:
                raise DirectRefused(REFUSED_UNAVAILABLE, "duplicate_session")
            self._stop_screen()
            if self._screen_exit is not None:
                await asyncio.shield(self._screen_exit)
                self._screen_exit = None
                if disconnects != self._screen_disconnects:
                    raise DirectRefused(REFUSED_CLOSED, "api_disconnected")
                parent = self._check_screen_offer(session_id, sdp, device_id, parent_session_id)
            # O processo nasce antes de a visualização ser retomada: se ele falhar, ela segue com o
            # prazo da renovação e o pedido de parar que guarda.
            peer = factory()
            viewing = self._screen_viewing(parent)
            screen = (session_id, peer)
            self._screen = screen
            lifetime = min(
                lifetime_seconds or SCREEN_MAX_LIFETIME_SECONDS, SCREEN_MAX_LIFETIME_SECONDS
            )
            answer = await self._negotiate_screen(
                screen, sdp, token, ttl_seconds, lifetime, disconnects, viewing
            )
            self._screen_parent = parent_session_id
            self._spawn(self._watch_screen(screen))
            return answer

    async def _negotiate_screen(  # noqa: PLR0913, PLR0917 - a oferta e o contexto da tela
        self,
        screen: tuple[str, ScreenPeer],
        sdp: str,
        token: str,
        ttl_seconds: int,
        lifetime: int,
        disconnects: int,
        viewing: ScreenViewing,
    ) -> str:
        """Faz o aperto de mão com o processo da tela; se falhar, para a tela."""
        peer = screen[1]
        deadline = asyncio.timeout(self._settings.accept_timeout_seconds)
        try:
            async with deadline:
                answer = await peer.accept_offer(sdp, token, ttl_seconds, lifetime, viewing=viewing)
            if self._screen is not screen:
                raise DirectRefused(REFUSED_CLOSED, self._interrupted_reason(disconnects))
        except (Exception, asyncio.CancelledError) as error:
            raise self._screen_offer_failure(screen, error, deadline, disconnects) from None
        return answer

    def _screen_offer_failure(
        self,
        screen: tuple[str, ScreenPeer],
        error: BaseException,
        deadline: asyncio.Timeout,
        disconnects: int,
    ) -> BaseException:
        """Traduz a falha da oferta de tela na recusa certa e para a tela. Devolve o que lançar."""
        session_id = screen[0]
        timed_out = isinstance(error, TimeoutError) and deadline.expired()
        # Conferido antes de parar a tela: se alguém a parou no meio da oferta, é a causa.
        interrupted = self._screen is not screen
        if timed_out:
            if interrupted:
                return DirectRefused(REFUSED_CLOSED, self._interrupted_reason(disconnects))
            self._record_screen_timeout()
        self._stop_screen(session_id)
        if isinstance(error, (DirectRefused, asyncio.CancelledError)):
            return error
        unavailable = isinstance(error, DirectUnavailable)
        if interrupted:
            reason = self._interrupted_reason(disconnects)
        else:
            reason = _peer_failure_reason(unavailable, timed_out)
        return DirectRefused(REFUSED_UNAVAILABLE if unavailable else REFUSED_FAILED, reason)

    def _screen_viewing(self, parent: _Session) -> ScreenViewing:
        """A visualização desta oferta: a mesma da sessão anterior quando é a renovação dela (mesmo
        canal e aparelho, logo depois do fim), senão uma nova."""
        current = self._viewing
        if (
            current is not None
            and current.parent == parent.id
            and current.device == parent.device_id
            and current.ended is not None
            and self._monotonic() <= self._renewal_deadline(current)
        ):
            if current.expiry is not None:
                current.expiry.cancel()
                current.expiry = None
            current.ended = None
        else:
            self._release_viewing()
            viewing_id = secrets.token_hex(16)
            try:
                hold = self._keep_screen_stop(viewing_id)
            except Exception:
                # Sem o pedido guardado, a parada ainda vale para o processo da tela em curso.
                _log.warning("não foi possível guardar o pedido de parar a tela", exc_info=True)
                hold = _keep_nothing(viewing_id)
            current = _ScreenViewing(viewing_id, parent.id, parent.device_id, hold)
            self._viewing = current
        return ScreenViewing(current.id, device_name=self._viewer_name(parent))

    def _viewer_name(self, parent: _Session) -> str | None:
        """O nome que o dono aprovou; o da oferta só vale sem registro de aprovação."""
        if self._devices is not None:
            approved = self._devices.approved_name(parent.device_id)
            if approved:
                return approved
        return parent.device_name

    def _renewal_deadline(self, viewing: _ScreenViewing) -> float:
        start = viewing.stop_reported_at
        if start is None:
            start = viewing.ended if viewing.ended is not None else self._monotonic()
        return start + self._settings.screen_renewal_seconds

    def _end_viewing(self, *, stop_reported: bool) -> None:
        """A sessão de tela acabou: a visualização espera a renovação por um instante e se solta."""
        current = self._viewing
        if current is None or current.ended is not None:
            return
        current.ended = self._monotonic()
        if stop_reported:
            self._count_stop_report(current)
        self._schedule_expiry(current)

    def _count_stop_report(self, current: _ScreenViewing) -> None:
        """O processo da tela entregou ao canal o aviso da parada do dono: o prazo da visualização
        passa a contar do fim desta sessão. O app pode não tê-lo ouvido, então o pedido fica."""
        try:
            if current.stop_reported_at is None and current.hold.asked():
                current.stop_reported_at = current.ended
        except Exception as error:
            _log.debug(
                "não foi possível consultar o pedido de parar a tela (%s)", type(error).__name__
            )

    def _schedule_expiry(self, current: _ScreenViewing) -> None:
        if current.expiry is not None:
            current.expiry.cancel()
            current.expiry = None
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        delay = max(0.0, self._renewal_deadline(current) - self._monotonic())
        current.expiry = loop.call_later(delay, self._expire_viewing, current)

    async def _reap_screen(
        self, peer: ScreenPeer, viewing: _ScreenViewing | None, *, counted: bool
    ) -> None:
        """Espera o processo da tela sair. O aviso `stopped` que só foi lido depois da parada (a API
        fechou antes da leitura) ainda conta, se a visualização segue à espera da renovação."""
        await peer.wait()
        if (
            not counted
            and peer.stop_reported()
            and viewing is not None
            and viewing is self._viewing
            and viewing.ended is not None
        ):
            self._count_stop_report(viewing)

    def _expire_viewing(self, viewing: _ScreenViewing) -> None:
        if self._viewing is viewing and viewing.ended is not None:
            self._release_viewing()

    def _release_viewing(self) -> None:
        current, self._viewing = self._viewing, None
        if current is None:
            return
        if current.expiry is not None:
            current.expiry.cancel()
        try:
            current.hold.release()
        except Exception:
            _log.warning("não foi possível soltar o pedido de parar a tela", exc_info=True)

    def _record_screen_timeout(self) -> None:
        """Anota no diagnóstico que a tela não abriu no prazo."""
        if self._record is not None:
            self._record("pc.screen_error", "warn", "ScreenWorkerError: init_timeout")

    def _interrupted_reason(self, disconnects: int) -> str:
        """Por que a tela parou no meio da oferta: caiu a conexão com a API ou foi fechada."""
        if disconnects != self._screen_disconnects:
            return "api_disconnected"
        return "closed_during_offer"

    def _check_device(
        self,
        sdp: str,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope = ApprovalScope.CONTROL,
    ) -> None:
        if self._devices is None:
            raise DirectRefused(REFUSED_UNAVAILABLE, "device_approvals_unavailable")
        decision = self._devices.check_peer(device_id, device_name, scope, proven_peer(sdp))
        if decision is not DeviceDecision.APPROVED:
            raise DirectRefused(
                {
                    DeviceDecision.DENIED: DEVICE_DENIED,
                    DeviceDecision.UNKNOWN: DEVICE_UNKNOWN,
                }.get(decision, DEVICE_PENDING)
            )

    def _check_screen_offer(
        self, session_id: str, sdp: str, device_id: str | None, parent_session_id: str | None
    ) -> _Session:
        if self._was_closed(session_id):
            raise DirectRefused(REFUSED_CLOSED, "session_closed")
        parent = self._current
        if parent is None or parent.closed:
            raise DirectRefused(REFUSED_UNAVAILABLE, "parent_missing")
        if not parent.authenticated:
            raise DirectRefused(REFUSED_UNAVAILABLE, "parent_unauthenticated")
        if SCOPE_PC not in parent.scopes:
            raise DirectRefused(REFUSED_UNAVAILABLE, "parent_without_pc")
        if parent.id != parent_session_id:
            raise DirectRefused(REFUSED_UNAVAILABLE, "parent_mismatch")
        if device_id is None:
            raise DirectRefused(REFUSED_UNAVAILABLE, "device_missing")
        if parent.device_id != device_id:
            raise DirectRefused(REFUSED_UNAVAILABLE, "device_mismatch")
        self._check_device(sdp, device_id, parent.device_name, ApprovalScope.SCREEN)
        return parent

    async def _watch_screen(self, screen: tuple[str, ScreenPeer]) -> None:
        session_id, peer = screen
        reason = REASON_REQUESTED
        try:
            await peer.wait()
        except Exception as error:
            # Quem viu a falha já a registrou; a tela ainda precisa ser encerrada e avisada.
            _log.warning("tela do PC encerrada com falha (%s)", type(error).__name__)
            reason = REASON_FAILED
        if self._screen is screen:
            self._stop_screen(session_id)
            with contextlib.suppress(Exception):
                await self._notify_closed(session_id, reason, None)

    def _stop_screen(self, session_id: str | None = None) -> None:
        screen = self._screen
        if screen is not None and (session_id is None or screen[0] == session_id):
            self._screen = None
            self._screen_parent = None
            session = self._current
            if session is not None and session.touch.held:
                session.touch.held = False
                # Canal fechando (`_halt`) já solta tudo o que o PC segurava.
                if not session.closed:
                    self._release_drag(session)
            self._remember_closed(screen[0])
            reported, viewing = screen[1].stop_reported(), self._viewing
            self._end_viewing(stop_reported=reported)
            screen[1].stop()
            self._screen_exit = asyncio.create_task(
                self._reap_screen(screen[1], viewing, counted=reported)
            )

    async def add_candidate(
        self, session_id: str, candidate: str, mid: str | None, index: int | None
    ) -> None:
        session = self._current
        if session is None or session.closed or session.id != session_id or session.peer is None:
            return
        # Só UDP de endereço da rede local (ou das faixas extras configuradas): nome (inclusive
        # `.local`, que não se resolve aqui), endereço público, TCP e `relay` ficam de fora. O
        # candidato nunca vai ao registro.
        if not candidate_is_lan(candidate, self._extra_ranges):
            _log.debug("candidato tardio recusado: não é UDP de endereço da rede local")
            return
        with contextlib.suppress(Exception):
            await session.peer.add_candidate(candidate, mid, index)

    async def close(self, session_id: str, reason: str = REASON_REQUESTED) -> None:
        """A API (ou o app) fechou o canal: solta o que o PC segurava, sem avisar de volta."""
        # Qualquer fechamento que a API manda vale também para uma oferta do mesmo id que ainda
        # venha (ela espera em tarefa própria e pode chegar depois dele).
        self._remember_closed(session_id)
        self._stop_screen(session_id)
        session = self._current
        if session is not None and session.id == session_id:
            # A API sabe que fechou e não é avisada de volta, exceto pela soma da TV: as teclas
            # que o canal levou só chegam à trilha da TV por este aviso.
            await self._finish(
                session,
                reason if reason in KNOWN_REASONS else REASON_REQUESTED,
                notify=self._has_tv_sum(session),
            )

    def api_disconnected(self) -> None:
        """A conexão com a API caiu: o canal segue por `api_grace_seconds` e fecha se não voltar.

        O canal direto existe para não depender da nuvem, e uma queda curta (publicação, troca de
        rede) não deve derrubar um arrasto. A vida máxima do canal (o que resta do token de acesso)
        continua valendo; a revogação chega pela API e fecha na hora quando ela está de volta.
        """
        self._screen_disconnects += 1
        self._stop_screen()
        # Uma reconciliação em curso perdeu a conexão que a confirmaria: a próxima conexão a refaz.
        self._cancel_reconcile()
        session = self._current
        # Um canal que ainda negocia não tem como renovar a tela: a parada não espera por ele.
        if session is None or session.closed or not session.opened:
            self._release_viewing()
        if session is None or session.closed:
            return
        # O canal segue: a visualização espera a renovação dele como num fim comum, com a parada
        # do dono ainda segura, e se solta no fim do prazo.
        self._cancel_grace()
        _log.info(
            "conexão com a API caiu; o canal direto segue por até %.0f s", self._grace_seconds()
        )
        self._grace = asyncio.ensure_future(self._grace_then_close(session))

    def api_reconnected(self, *, reconcile: bool = False) -> None:
        """A conexão com a API voltou: o canal que ficou aberto segue sem prazo extra.

        `reconcile` (a API listou `pc.rtc.reconcile.v1` e o agente a declarou): a API pode ter
        reiniciado e perdido o registro do canal, e uma revogação não o acharia. O agente conta o
        canal que segura e espera a confirmação por `reconcile_seconds`; sem ela, fecha. Um canal
        aberto sem o bilhete da API não pode ser reconhecido: fecha como `rescoped`
        (o app abre outro já, pela API, que o confere)."""
        if self._grace is not None:
            self._cancel_grace()
            _log.info("conexão com a API voltou; o canal direto seguiu aberto")
        if reconcile:
            self._begin_reconcile()

    def confirm_reconciled(self, session_id: str) -> None:
        """A API reconheceu o canal e o conferiu de novo: ele segue, sem prazo extra."""
        session = self._current
        if session is None or session.closed or session.id != session_id:
            return
        session.reconciled = True
        self._cancel_reconcile()
        _log.info("a API reconheceu o canal direto (sessão %s)", session.id[:8])

    def _begin_reconcile(self) -> None:
        session = self._current
        announce = self._announce_reconcile
        if session is None or session.closed or announce is None:
            return
        if session.ticket is None:
            _log.info("canal direto sem o bilhete da API; ela não o reconheceria")
            self._halt(session)
            self._spawn(self._dispose(session, REASON_RESCOPED, notify=True))
            return
        if SCOPE_PC in session.scopes and self._devices is not None:
            # O dono pode ter recusado o aparelho enquanto a API estava fora: o PC não segue
            # (a TV, se estava junto, é reaberta pelo app).
            decision = self._devices.check(session.device_id, session.device_name)
            if decision is not DeviceDecision.APPROVED:
                reason = REASON_RESCOPED if SCOPE_TV in session.scopes else REASON_REVOKED
                self._halt(session)
                self._spawn(self._dispose(session, reason, notify=True))
                return
        claim = ReconcileClaim(session_id=session.id, ticket=session.ticket)
        self._cancel_reconcile()
        session.reconciled = False
        self._reconcile = asyncio.ensure_future(self._reconcile_then_close(session))
        self._spawn(self._send_reconcile(announce, claim))

    @staticmethod
    async def _send_reconcile(announce: AnnounceReconcile, claim: ReconcileClaim) -> None:
        try:
            await announce(claim)
        except Exception:
            # O prazo já corre: sem a mensagem, a API não confirma e o canal fecha.
            _log.debug("canal direto não declarado à API", exc_info=True)

    def _cancel_reconcile(self) -> None:
        waiting, self._reconcile = self._reconcile, None
        if waiting is not None and waiting is not asyncio.current_task():
            waiting.cancel()

    async def _reconcile_then_close(self, session: _Session) -> None:
        await asyncio.sleep(self._settings.reconcile_seconds)
        if self._reconcile is asyncio.current_task():
            self._reconcile = None
        if not session.closed and not session.reconciled:
            _log.info("a API não reconheceu o canal direto a tempo; fechando")
            await self._finish(session, REASON_DISCONNECTED, notify=True)

    def _grace_seconds(self) -> float:
        return self._settings.api_grace_seconds

    def _cancel_grace(self) -> None:
        grace, self._grace = self._grace, None
        if grace is not None and grace is not asyncio.current_task():
            grace.cancel()

    async def _grace_then_close(self, session: _Session) -> None:
        await asyncio.sleep(self._grace_seconds())
        if self._grace is asyncio.current_task():
            self._grace = None
        if not session.closed:
            _log.info("a conexão com a API não voltou a tempo; fechando o canal direto")
            await self._finish(session, REASON_DISCONNECTED, notify=False)

    def cloud_input(
        self, message_type: str, seq: int | None = None, epoch: str | None = None
    ) -> None:
        """Chegou comando de entrada pela nuvem: o canal em uso fecha ANTES de ele ir à faixa.

        Síncrono de propósito: a sessão é dada como fechada e o que o PC segurava é solto já, então
        nada que ainda venha pelo canal (um aperto atrasado) cai depois do que a nuvem vai fazer. O
        resto (avisar o app, fechar o par) segue em tarefa. Um canal que nunca comandou nada fica.

        O movimento do mouse nunca fecha o canal. Um comando com `seq` até o último que o app
        declarou ao trocar de caminho é anterior à troca (a nuvem o entregou tarde): segue para a
        faixa como sempre, mas o canal fica.
        """
        if message_type not in CLOUD_INPUT_TYPES:
            return
        session = self._current
        # Um canal sem o escopo `pc` não segura nada do PC: o que a nuvem faz com o PC não o afeta.
        if session is None or session.closed or not session.used or SCOPE_PC not in session.scopes:
            return
        marker = session.cloud_marker
        same_page = epoch is not None and epoch == session.cloud_epoch
        if same_page and seq is not None and marker is not None and seq <= marker:
            return
        self._halt(session)
        self._spawn(self._dispose(session, REASON_CLOUD, notify=True))

    async def aclose(self) -> None:
        """O agente está encerrando."""
        session = self._current
        if session is not None:
            await self._finish(session, REASON_SHUTDOWN, notify=False)
        if self._screen_exit is not None:
            await asyncio.shield(self._screen_exit)
        self._release_viewing()
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    # ---- o canal ------------------------------------------------------------------------------

    def _on_peer_open(self, session: _Session) -> None:
        session.opened = True
        session.opened_at = self._monotonic()

    def _on_message(self, session: _Session, channel: str, text: str) -> None:
        if session.closed:
            return
        now = self._monotonic()
        session.last_rx = now
        session.messages += 1
        data = self._parse(session, text)
        if data is None:
            return
        if channel == INPUT_CHANNEL:
            self._on_input(session, data, now)
        elif channel == POINTER_CHANNEL:
            self._on_pointer(session, data, now)

    def _parse(self, session: _Session, text: str) -> dict[str, Any] | None:
        data: object = None
        if isinstance(text, str) and len(text) <= MAX_MESSAGE_CHARS:
            with contextlib.suppress(ValueError, RecursionError):
                data = json.loads(text)
        if isinstance(data, dict) and isinstance(data.get("k"), str):
            return data
        self._violation(session)
        return None

    def _violation(self, session: _Session) -> None:
        """Conta uma mensagem recusada (JSON ruim ou conteúdo inválido). Só uma aceita a zera."""
        session.violations += 1
        session.dropped += 1
        if session.violations >= MAX_VIOLATIONS:
            _log.warning("canal direto fechado: mensagens inválidas demais")
            self._halt(session)
            self._spawn(self._dispose(session, REASON_FAILED, notify=True))

    @staticmethod
    def _accepted(session: _Session) -> None:
        """Uma mensagem de conteúdo válido foi aceita: a sequência de recusas recomeça."""
        session.violations = 0
        session.used = True

    def _on_input(self, session: _Session, data: dict[str, Any], now: float) -> None:
        kind = data["k"]
        if kind == "bye":
            self._on_bye(session, data)
            return
        if not session.authenticated:
            # A primeira mensagem do canal de entrada TEM de ser o `auth` com o token da API.
            if kind == "auth" and self._token_ok(session, data.get("tok"), now):
                session.authenticated = True
                session.ready_at = now
                _log.info(
                    "canal direto aberto (sessão %s, escopos %s, negociação %.1f s)",
                    session.id[:8],
                    "+".join(sorted(session.scopes)),
                    now - session.created,
                )
                self._note_cloud_marker(session, data)
                remaining = max(1, int(session.lifetime - (now - session.created)))
                # `caps`: as mensagens v2 que este agente aceita no canal (e, com o escopo `tv`, as
                # da TV). Um agente anterior não manda o campo: o app não manda v2 pelo canal.
                # `sc`: os escopos que o canal tem, para o app saber de onde vem cada recusa.
                caps = set(CHANNEL_V2_TYPES) if SCOPE_PC in session.scopes else set()
                if self._absolute and SCOPE_PC in session.scopes:
                    caps |= ABSOLUTE_TYPES
                if SCOPE_TV in session.scopes:
                    caps |= TV_TYPES
                self._send(
                    session,
                    INPUT_CHANNEL,
                    {
                        "k": "ready",
                        "life": remaining,
                        "caps": sorted(caps),
                        "sc": sorted(session.scopes),
                    },
                )
            else:
                _log.warning("canal direto recusado: a primeira mensagem não trouxe o token válido")
                self._halt(session)
                self._spawn(self._dispose(session, REASON_FAILED, notify=True))
            return
        if kind != "cmd":
            self._violation(session)
            return
        self._on_command(session, data, now)

    def _on_bye(self, session: _Session, data: dict[str, Any]) -> None:
        """O app avisa por que vai fechar o canal (`bye`): fecha como a queda do par, com o motivo.

        Solta o que o PC segurava (`_halt`) e a API é avisada como antes (`failed`: o contrato do
        aviso não tem os motivos do app); só o registro leva `peer_<motivo>`. Quem manda o `bye` já
        está de saída, então nada é devolvido a ele. Vale também antes do `auth`: o app que desiste
        da negociação não tem token a provar, e quem alcança o canal sempre pôde fechá-lo com lixo.
        """
        reason = data.get("r")
        label = (
            f"peer_{reason}"
            if isinstance(reason, str) and reason in PEER_BYE_REASONS
            else "peer_other"
        )
        if self._halt(session):
            self._spawn(self._dispose(session, REASON_FAILED, notify=True, label=label))

    def _drop_detail(self, session: _Session) -> str:
        """Por que o par caiu sem `bye`: há quanto tempo calou, o evento e os estados."""
        silent = max(0.0, self._monotonic() - session.last_rx)
        info = ""
        if session.peer is not None:
            with contextlib.suppress(Exception):
                info = session.peer.close_info()
        return f"sem `bye`; último recebido há {silent:.1f} s" + (f"; {info}" if info else "")

    @staticmethod
    def _note_cloud_marker(session: _Session, data: dict[str, Any]) -> None:
        """Guarda o `cs` (último pedido de entrada da nuvem que o app emitiu); só cresce."""
        marker = _as_int(data.get("cs"))
        epoch = data.get("ce")
        if (
            marker is None
            or not 0 <= marker <= MAX_CLOUD_SEQ
            or not isinstance(epoch, str)
            or _EPOCH_PATTERN.fullmatch(epoch) is None
        ):
            return  # sem época e número válidos juntos não há marcador: todo comando da nuvem fecha
        if session.cloud_epoch is None:
            session.cloud_epoch = epoch
        elif session.cloud_epoch != epoch:
            return  # uma página só por canal: outra época não mexe no marcador
        current = session.cloud_marker
        session.cloud_marker = marker if current is None else max(current, marker)

    def _remember_closed(self, session_id: str) -> None:
        """Lembra que a sessão fechou, por um pouco mais que a vida máxima de um canal."""
        now = self._monotonic()
        keep = self._settings.max_lifetime_seconds + TOMBSTONE_MARGIN_SECONDS
        for old in [key for key, at in self._closed_ids.items() if now - at > keep]:
            del self._closed_ids[old]
        self._closed_ids.pop(session_id, None)
        self._closed_ids[session_id] = now
        while len(self._closed_ids) > MAX_TOMBSTONES:
            del self._closed_ids[next(iter(self._closed_ids))]

    def _was_closed(self, session_id: str) -> bool:
        at = self._closed_ids.get(session_id)
        keep = self._settings.max_lifetime_seconds + TOMBSTONE_MARGIN_SECONDS
        return at is not None and self._monotonic() - at <= keep

    @staticmethod
    def _token_ok(session: _Session, token: object, now: float) -> bool:
        if not isinstance(token, str) or now > session.token_deadline:
            return False
        return hmac.compare_digest(token.encode("utf-8"), session.token.encode("utf-8"))

    def _refuse_command(
        self, session: _Session, command_id: str, code: str, *, violation: bool = False
    ) -> None:
        session.dropped += 1
        self._send(session, INPUT_CHANNEL, {"k": "ack", "i": command_id, "ok": False, "c": code})
        if violation:
            self._violation(session)

    def _on_command(self, session: _Session, data: dict[str, Any], now: float) -> None:
        command_id = data.get("i")
        message_type = data.get("t")
        body = data.get("b")
        # O `i` vira a operação no registro: só letras, números, `_` e `-`, nunca um caractere de
        # controle que falsifique uma linha do registro.
        if not isinstance(command_id, str) or _COMMAND_ID_PATTERN.fullmatch(command_id) is None:
            self._violation(session)
            return
        self._note_cloud_marker(session, data)

        def refuse(code: str, *, violation: bool = False) -> None:
            self._refuse_command(session, command_id, code, violation=violation)

        if isinstance(message_type, str) and message_type in TV_TYPES and isinstance(body, dict):
            self._on_tv_command(session, data, command_id, message_type, body, now, refuse)
            return
        prepared = self._prepare_pc_command(
            session, data, message_type, body, now=now, refuse=refuse
        )
        if prepared is None:
            return
        charges, accepted, is_tap, valid_body = prepared
        self._dispatch_pc_command(
            session,
            data,
            command_id,
            valid_body,
            now=now,
            charges=charges,
            accepted=accepted,
            is_tap=is_tap,
        )

    def _prepare_pc_command(  # noqa: PLR0911, PLR0913 - uma recusa por regra, cada uma com código
        self,
        session: _Session,
        data: dict[str, Any],
        message_type: Any,
        body: Any,
        *,
        now: float,
        refuse: Callable[..., None],
    ) -> tuple[Any, Any, bool, dict[str, Any]] | None:
        is_tap = message_type == TAP_TYPE and self._absolute
        if (
            not isinstance(message_type, str)
            or (message_type not in INPUT_TYPES and not is_tap)
            or not isinstance(body, dict)
            # Um canal sem o escopo `pc` não leva comando do PC: a API não o concedeu.
            or SCOPE_PC not in session.scopes
        ):
            refuse("not_allowed", violation=True)
            return None
        release = _is_release(message_type, body)
        if is_tap and not release and not self._screen_open_for(session):
            # A tela fechou (ou nunca abriu) neste canal: o app pode não saber ainda, não é abuso.
            refuse("not_allowed")
            return None
        # Os tetos são conferidos já (a enxurrada é barrada antes de qualquer trabalho), mas só
        # são COBRADOS depois de o pedido passar na idade, na prontidão e no esquema: uma recusa
        # por `invalid_message`, `not_ready` ou `expired` não gasta vaga nem balde de ninguém.
        charges = self._rate_charges(session, message_type, body, release=release)
        if not all(rate.can(now, cost) for rate, cost in charges):
            refuse("rate_limited")
            return None
        # Todo comando de entrada traz o instante do app (`ts`); sem ele não há como medir a idade.
        sent_ms = _as_millis(data.get("ts"))
        if sent_ms is None:
            refuse("invalid_message", violation=True)
            return None
        age = self._age_of(session, sent_ms, release=release)
        if age is None:
            refuse("not_ready")  # a escala de relógio ainda não existe: só soltar passa
            return None
        if age > MAX_COMMAND_AGE_SECONDS:
            refuse("expired")
            return None
        # O movimento que antecedeu o comando entra antes dele, mesmo se o ponteiro atrasou.
        snapshot = data.get("p")
        if isinstance(snapshot, dict):
            self._apply_snapshot(session, snapshot, heartbeat=False)
        accepted = self._validate(message_type, body, age)
        if accepted is None:
            refuse("invalid_message", violation=True)
            return None
        return charges, accepted, is_tap, body

    def _dispatch_pc_command(  # noqa: PLR0913 - parâmetros diretos do comando já validado
        self,
        session: _Session,
        data: dict[str, Any],
        command_id: str,
        body: dict[str, Any],
        *,
        now: float,
        charges: Any,
        accepted: Any,
        is_tap: bool,
    ) -> None:
        for rate, cost in charges:
            rate.charge(now, cost)
        self._accepted(session)
        start_drag = self._track_tap(session, data, body) if is_tap else None

        def answered(result: CommandResult) -> None:
            ok = result.status.value == "ok"
            if ok and start_drag is not None:
                start_drag()
            payload: dict[str, Any] = {"k": "ack", "i": command_id, "ok": ok}
            if not ok:
                payload["c"] = result.code or result.status.value
            self._send(session, INPUT_CHANNEL, payload)

        # O código do comando do app é a operação dele no registro (nunca o corpo).
        self._submit(replace(accepted.command, operation_id=command_id), answered)

    def _track_tap(
        self, session: _Session, data: dict[str, Any], body: dict[str, Any]
    ) -> Callable[[], None] | None:
        """Registra o toque aceito e, para `DOWN`, prepara a abertura do arrasto após o sucesso."""
        # As posições que o app mandou antes deste toque já não valem: o toque leva o ponto.
        covered = _as_int(data.get("a"))
        if covered is not None and 0 < covered <= MAX_ABS_SEQ:
            session.abs_seq = max(session.abs_seq, covered)
        # Qualquer toque novo encerra o arrasto anterior; o `DOWN` só o abre quando executar.
        turn = session.touch.register(body)
        if turn is None:
            return None
        # A tela que aceitou o toque precisa continuar sendo a atual quando o `DOWN` executar.
        screen = self._screen

        def start_drag() -> None:
            self._drag_pressed(session, turn, screen)

        return start_drag

    def _drag_pressed(
        self, session: _Session, turn: int, screen: tuple[str, ScreenPeer] | None
    ) -> None:
        """O `DOWN` do toque executou: o botão está apertado no PC."""
        if not session.touch.is_current(turn, closed=session.closed):
            return  # há outro toque depois dele na faixa, ou o canal fechou (e soltou tudo)
        if self._screen is screen and self._screen_open_for(session):
            session.touch.held = True
        else:
            self._release_drag(session)  # a tela que o aceitou parou enquanto ele esperava

    def _release_drag(self, session: _Session) -> None:
        """Solta só o botão que o `DOWN` do toque apertou: um `UP` na faixa, depois do que já
        espera nela, sem mover o ponteiro (o ponto do `DOWN` desfaria o arrasto) e sem mexer no
        que mais estiver segurado."""
        accepted = self._validate("pc.click.v1", session.touch.release_body(), 0.0)
        if accepted is not None:
            self._submit(accepted.command, None)

    def _on_tv_command(  # noqa: PLR0913, PLR0917, PLR0911 - uma recusa por regra, cada uma com código
        self,
        session: _Session,
        data: dict[str, Any],
        command_id: str,
        message_type: str,
        body: dict[str, Any],
        now: float,
        refuse: Callable[..., None],
    ) -> None:
        """Uma tecla ou um texto da TV: validados aqui (esquema e tetos) e entregues à ponte, que os
        leva ao MESMO caminho das teclas da nuvem. A resposta (`ack`) volta quando a TV responde."""
        submit = self._tv
        if SCOPE_TV not in session.scopes or submit is None:
            refuse("not_allowed", violation=True)
            return
        is_key = message_type in TV_KEY_TYPES
        text = body.get("text")
        if is_key and body.get("key") == TV_BLOCKED_KEY:
            refuse("not_allowed", violation=True)
            return
        text_cost = len(text) if isinstance(text, str) else 0
        if not session.tv_rate.can(now) or (
            text_cost and not session.text_rate.can(now, text_cost)
        ):
            refuse("rate_limited")
            return
        age = 0.0
        if is_key:
            # A tecla atrasada no caminho (rede, retransmissão) seria uma ação fora de hora.
            sent_ms = _as_millis(data.get("ts"))
            if sent_ms is None:
                refuse("invalid_message", violation=True)
                return
            measured = self._age_of(session, sent_ms, release=False)
            if measured is None:
                refuse("not_ready")
                return
            if measured > KEY_MAX_AGE_SECONDS:
                refuse("expired")
                return
            age = measured
        accepted = self._validate(message_type, body, age)
        if accepted is None:
            refuse("invalid_message", violation=True)
            return
        session.tv_rate.charge(now)
        if text_cost:
            session.text_rate.charge(now, text_cost)
        # Mensagem de conteúdo válido: a sequência de recusas recomeça (sem marcar o PC como usado).
        session.violations = 0

        def answered(result: CommandResult) -> None:
            ok = result.status.value == "ok"
            payload: dict[str, Any] = {"k": "ack", "i": command_id, "ok": ok}
            # A soma da trilha da TV conta só o que a TV confirmou: o recusado (canal fechado, TV
            # fora, tecla velha) fica em `tv_refused`, que só vai ao registro do agente.
            if ok and is_key:
                session.tv_keys += 1
            elif ok:
                session.tv_texts += 1
            else:
                session.tv_refused += 1
                payload["c"] = result.code or result.status.value
            self._send(session, INPUT_CHANNEL, payload)

        # Lido no laço principal antes de a tecla chegar à TV: fechar o canal a invalida de uma vez.
        submit(accepted.command, now, answered, lambda: not session.closed)

    @staticmethod
    def _rate_charges(
        session: _Session, message_type: str, body: dict[str, Any], *, release: bool
    ) -> list[tuple[Rate | Bucket, int]]:
        """Os tetos que um pedido paga e quanto: soltar tem balde próprio; o resto paga mensagem,
        teclas e texto. Quem chama confere todos (`can`) e só cobra (`charge`) o que for aceito."""
        if release:
            return [(session.release_rate, 1)]
        text = body.get("text")
        charges: list[tuple[Rate | Bucket, int]] = [
            (session.input_rate, 1),
            (session.press_rate, _press_cost(message_type, body)),
        ]
        if isinstance(text, str):
            charges.append((session.text_rate, len(text)))
        return charges

    @staticmethod
    def _age_of(session: _Session, sent_ms: float, *, release: bool) -> float | None:
        """Idade do comando pelo relógio do app contra o monotônico daqui (como a nuvem faz).

        `None`: ainda não há escala de relógio (menos de dois sinais de vida que concordam), e
        o comando não é de soltar. Soltar sempre passa, com idade zero.
        """
        if release:
            return 0.0
        try:
            return session.clock.age(_iso(sent_ms))
        except OverflowError, OSError, ValueError:
            return None

    def _on_pointer(self, session: _Session, data: dict[str, Any], now: float) -> None:
        if not session.authenticated:
            session.dropped += 1  # nada passa antes do token
            return
        kind = data["k"]
        if kind == "ping":
            self._on_ping(session, data)
            return
        if kind == "abs" and self._absolute and SCOPE_PC in session.scopes:
            self._on_absolute(session, data, now)
            return
        if kind != "ptr" or SCOPE_PC not in session.scopes:
            self._violation(session)
            return
        if not session.pointer_rate.allow(now):
            session.dropped += 1
            return  # o total acumulado da próxima mensagem cobre o que ficou de fora
        self._apply_snapshot(session, data, heartbeat=data.get("hb") == 1)

    def _screen_open_for(self, session: _Session) -> bool:
        """A tela ao vivo está aberta e ligada a este canal de controle (o autenticado de agora)."""
        return (
            self._screen is not None
            and self._screen_parent is not None
            and self._screen_parent == session.id
            and self._current is session
            and session.authenticated
            and not session.closed
            and not self._viewing_stop_asked()
        )

    def _viewing_stop_asked(self) -> bool:
        """O dono já parou a visualização: a sessão em curso só entrega `stopped`, sem quadro."""
        current = self._viewing
        if current is None:
            return False
        try:
            return bool(current.hold.asked())
        except Exception:
            return True  # estado ilegível: tratar como parado, nunca liberar o toque

    def _on_absolute(self, session: _Session, data: dict[str, Any], now: float) -> None:
        """Uma posição absoluta do dedo sobre a imagem da tela (`s` crescente, sem resposta)."""
        if not self._screen_open_for(session):
            session.dropped += 1  # a tela fechou: o app para de mandar assim que souber
            return
        seq = _as_int(data.get("s"))
        if seq is None or not 0 < seq <= MAX_ABS_SEQ:
            self._violation(session)
            return
        if seq <= session.abs_seq:
            session.dropped += 1  # chegou depois de uma mais nova (ou de um toque): já não vale
            return
        if not session.pointer_rate.allow(now):
            session.dropped += 1  # a próxima posição corrige: absoluta não acumula erro
            return
        self._apply_drag_position(session, data, seq)

    def _apply_drag_position(self, session: _Session, data: dict[str, Any], seq: int) -> None:
        body: dict[str, Any] = {key: data.get(key) for key in ("m", "l", "u", "v", "w", "h")}
        body["seq"] = seq
        accepted = self._validate(ABS_POINTER_TYPE, body, 0.0)
        if accepted is None:
            self._violation(session)
            return
        if not session.touch.held:
            # Fora de um arrasto, ou antes de o `DOWN` que o abre ter executado: mover o ponteiro
            # agora o tiraria do ponto onde o botão vai ser apertado. A próxima posição (ou o `UP`,
            # que leva o ponto) corrige.
            session.dropped += 1
            return
        session.abs_seq = seq
        self._accepted(session)
        self._submit(accepted.command, None)

    def _on_ping(self, session: _Session, data: dict[str, Any]) -> None:
        sent = _as_millis(data.get("t"))
        if sent is not None:
            with contextlib.suppress(OverflowError, OSError, ValueError):
                session.clock.observe(_iso(sent))
        rtt = _as_int(data.get("r"))
        if rtt is not None and 0 <= rtt < 60_000:  # noqa: PLR2004
            session.rtts.append(rtt)
            del session.rtts[:-MAX_RTT_SAMPLES]
        # `c`: a escala de relógio já existe (o app só passa a usar o canal depois disto).
        self._send(
            session,
            POINTER_CHANNEL,
            {"k": "pong", "n": data.get("n"), "c": session.clock.offset is not None},
        )

    def _apply_snapshot(self, session: _Session, data: dict[str, Any], *, heartbeat: bool) -> None:
        """Aplica o que falta para chegar ao total do app (`s` número, `x y w h` totais)."""
        seq = _as_int(data.get("s"))
        values = [_as_int(data.get(key)) for key in ("x", "y", "w", "h")]
        totals = [value for value in values if value is not None]
        if seq is None or len(totals) != len(values):
            self._violation(session)
            return
        if seq <= session.pointer_seq:
            return  # repetida, ou chegou depois de uma mais nova: o total dela já foi aplicado
        if session.pointer_seq > 0:
            session.lost_pointers += seq - session.pointer_seq - 1
        session.pointer_seq = seq
        delta = [new - old for new, old in zip(totals, session.totals, strict=True)]
        session.totals = totals
        self._accepted(session)
        self._emit_pointer(session, delta, heartbeat=heartbeat)

    def _emit_pointer(self, session: _Session, delta: list[int], *, heartbeat: bool) -> None:
        limits = (MAX_POINTER_DELTA, MAX_POINTER_DELTA, MAX_SCROLL_DELTA, MAX_SCROLL_DELTA)
        if not any(delta):
            if heartbeat:
                self._submit_pointer(session, [0, 0, 0, 0])
            return
        remaining = list(delta)
        for _ in range(MAX_POINTER_CHUNKS):
            chunk = [
                max(-limit, min(limit, value))
                for value, limit in zip(remaining, limits, strict=True)
            ]
            remaining = [value - part for value, part in zip(remaining, chunk, strict=True)]
            self._submit_pointer(session, chunk)
            if not any(remaining):
                return
        session.dropped += 1  # um salto absurdo (acima de 8 comandos): o resto não é aplicado

    def _submit_pointer(self, session: _Session, chunk: list[int]) -> None:
        body: dict[str, Any] = {"dx": chunk[0], "dy": chunk[1]}
        if chunk[2]:
            body["scrollX"] = chunk[2]
        if chunk[3]:
            body["scrollY"] = chunk[3]
        accepted = self._validate(POINTER_TYPE, body, 0.0)
        if accepted is None:
            session.dropped += 1
            return
        self._submit(accepted.command, None)

    # ---- comandos -----------------------------------------------------------------------------

    def _validate(self, message_type: str, body: dict[str, Any], age: float) -> Accepted | None:
        """Passa pelo portão da nuvem; `None` se o contrato recusa (corpo fora do registro)."""
        envelope = {
            "v": 1,
            "id": str(uuid.uuid7()),
            "type": message_type,
            "source": "api",
            "target": f"agent:{self._agent_id}",
            "ts": self._stamp(age),
            "correlationId": None,
            "body": body,
        }
        outcome = self._gate.check_inbound(json.dumps(envelope))
        if isinstance(outcome, Accepted):
            return outcome
        _log.warning(
            "mensagem do canal direto recusada (type=%s, motivo=%s)", message_type, outcome.reason
        )
        return None

    def _stamp(self, age: float) -> str:
        """O `ts` de um comando com `age` segundos de idade, na escala de relógio da API.

        Os handlers conferem a idade como sempre (limite próprio de cada comando, `UP` isento): o
        `ts` carimbado aqui é "agora na escala da API" menos a idade medida neste canal. Sem
        escala da API ainda (sem batimentos), os handlers o valem como chegou, como na nuvem.
        """
        offset = self._api_clock.offset
        moment = (
            datetime.now(UTC)
            if offset is None
            else datetime.fromtimestamp(self._monotonic() - offset, UTC)
        )
        moment -= timedelta(seconds=max(0.0, age))
        return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")

    # ---- fim ----------------------------------------------------------------------------------

    async def _watch(self, session: _Session) -> None:
        settings = self._settings
        while not session.closed:
            await asyncio.sleep(settings.tick_seconds)
            now = self._monotonic()
            if now - session.created > session.lifetime:
                await self._finish(session, REASON_LIFETIME)
                return
            if not session.authenticated:
                limit = min(
                    settings.connect_timeout_seconds, session.token_deadline - session.created
                )
                if now - session.created > limit:
                    if not session.opened and self._record is not None:
                        self._record("pc.direct_unreachable", "warn", _UNREACHABLE_HINT)
                    await self._finish(session, REASON_CONNECT_TIMEOUT)
                    return
            elif now - session.last_rx > settings.idle_seconds:
                await self._finish(session, REASON_IDLE)
                return

    def _halt(self, session: _Session) -> bool:
        """A parte síncrona de fechar: a sessão deixa de valer e o que o PC segurava é solto.

        Fechar o canal é como a conexão cair. Um canal que nunca autenticou não comandou nada: não
        há o que soltar (nem por que mexer no que veio pela nuvem). `False` se já estava fechada.
        """
        if session.closed:
            return False
        session.closed = True
        # A mesma oferta, respondida ou não, se chegar de novo não abre outro canal nem troca o que
        # veio depois.
        self._remember_closed(session.id)
        if self._current is session:
            self._stop_screen()
            self._current = None
            self._cancel_grace()
            self._cancel_reconcile()
        watchdog = session.watchdog
        if watchdog is not None and watchdog is not asyncio.current_task():
            watchdog.cancel()
        if session.authenticated and SCOPE_PC in session.scopes:
            try:
                self._direct_lost()
            except Exception:
                _log.exception("falha ao soltar o que o PC segurava")
        return True

    async def _finish(
        self, session: _Session, reason: str, *, notify: bool = True, detail: str = ""
    ) -> None:
        if self._halt(session):
            await self._dispose(session, reason, notify=notify, detail=detail)

    async def _dispose(
        self, session: _Session, reason: str, *, notify: bool, label: str = "", detail: str = ""
    ) -> None:
        """O resto de fechar: avisa o app do motivo, fecha o par, registra e avisa a API."""
        peer = session.peer
        if peer is not None:
            if session.authenticated and reason not in (REASON_FAILED, REASON_DISCONNECTED):
                # O app precisa saber o porquê (trocado, sessão encerrada, vida máxima...) para não
                # insistir quando não deve; o aviso leva um instante para sair antes de fechar.
                with contextlib.suppress(Exception):
                    peer.send(INPUT_CHANNEL, json.dumps({"k": "bye", "r": reason}))
                    await asyncio.sleep(BYE_FLUSH_SECONDS)
            # Com prazo: fechamento que não termina não prende a próxima oferta nem o aviso à API.
            with contextlib.suppress(Exception):
                await asyncio.wait_for(peer.close(), PEER_CLOSE_TIMEOUT_SECONDS)
        self._summarize(session, label or reason, detail)
        if notify:
            try:
                await self._notify_closed(session.id, reason, self._tv_counts(session))
            except Exception:
                _log.debug("aviso de canal fechado não enviado", exc_info=True)

    @classmethod
    def _has_tv_sum(cls, session: _Session) -> bool:
        """O canal levou algo da TV: só então a API é avisada de um fechamento que ela pediu."""
        counts = cls._tv_counts(session)
        return counts is not None and (counts.keys > 0 or counts.texts > 0)

    @staticmethod
    def _tv_counts(session: _Session) -> TvCounts | None:
        """A soma da TV do canal: só de um canal com o escopo `tv` que chegou a autenticar."""
        if SCOPE_TV not in session.scopes or not session.authenticated:
            return None
        return TvCounts(session.tv_keys, session.tv_texts)

    def _summarize(self, session: _Session, reason: str, detail: str = "") -> None:
        """O ciclo do canal: uma linha no registro (INFO) e, se autenticou, uma no diagnóstico.

        Nenhuma das duas leva endereço, SDP, candidato nem token: só motivo, duração, RTT e perdas
        (e, se o par caiu sem `bye`, o `detail`: silêncio, evento e estados da conexão).
        """
        now = self._monotonic()
        median = statistics.median(session.rtts) if session.rtts else None
        if session.authenticated:
            _log.info(
                "canal direto fechado (sessão %s): motivo %s; escopos %s; aberto por %.0f s; "
                "RTT %s; movimentos perdidos %d; mensagens %d%s%s",
                session.id[:8],
                reason,
                "+".join(sorted(session.scopes)),
                now - (session.ready_at if session.ready_at is not None else session.created),
                _bucket(median, (10, 30, 100, 300)),
                session.lost_pointers,
                session.messages,
                (
                    f"; TV pelo canal: {session.tv_keys} teclas, {session.tv_texts} textos, "
                    f"{session.tv_refused} recusados pela TV"
                    if SCOPE_TV in session.scopes
                    else ""
                ),
                f"; {detail}" if detail else "",
            )
        else:
            _log.info(
                "canal direto fechado antes de autenticar (sessão %s): motivo %s; %.1f s depois "
                "da oferta; os canais de dados %s%s",
                session.id[:8],
                reason,
                now - session.created,
                "abriram" if session.opened else "não abriram",
                f"; {detail}" if detail else "",
            )
        if self._record is None or not session.authenticated:
            return
        lost = "sem perda" if session.lost_pointers == 0 else "com perda de movimentos"
        self._record(
            "pc.direct_closed",
            "info",
            f"canal direto fechado ({reason}); RTT {_bucket(median, (10, 30, 100, 300))}; {lost}",
        )

    def _send(self, session: _Session, channel: str, payload: dict[str, Any]) -> None:
        peer = session.peer
        if peer is None or session.closed:
            return
        with contextlib.suppress(Exception):
            peer.send(channel, json.dumps(payload, separators=(",", ":")))

    def _spawn(self, coroutine: Awaitable[None]) -> None:
        task = asyncio.ensure_future(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)


def _text_of(value: object) -> str | None:
    """Um campo de texto da oferta (o esquema já o fixou); ausente, `None`."""
    return value if isinstance(value, str) else None


def _scopes_of(value: object) -> list[str] | None:
    """Os escopos da oferta (o esquema já os fixou); sem o campo, `None`: só o PC, como sempre."""
    if not isinstance(value, list):
        return None
    return [item for item in value if isinstance(item, str)]


def _peer_failure_reason(unavailable: bool, timed_out: bool) -> str:
    """Por que o par da tela não respondeu à oferta, quando ninguém a parou no meio."""
    if timed_out:
        return "accept_timeout"
    return "peer_unavailable" if unavailable else "peer_failed"


def _log_screen_refusal(session_id: str, code: str, reason: str) -> None:
    """A linha da oferta de tela recusada: só o id curto da sessão e códigos fixos."""
    _log.warning(
        "oferta de tela recusada (sessão %s): código %s; motivo %s", session_id[:8], code, reason
    )


def _log_screen_interrupted(session_id: str) -> None:
    """A linha da oferta de tela cancelada antes de terminar."""
    _log.warning("oferta de tela interrompida (sessão %s): cancelled", session_id[:8])


async def _open_offer(
    service: PcDirectService, command: Command, screen: bool
) -> str | CommandResult:
    """Aplica a oferta no serviço: devolve a resposta SDP ou o resultado de recusa do comando."""
    body = command.body
    session_id = str(body["sessionId"])
    try:
        return await service.open(
            session_id,
            str(body["sdp"]),
            str(body["token"]),
            int(body["tokenTtlSeconds"]),
            int(body["maxLifetimeSeconds"]),
            device_id=command.device_id,
            device_name=command.device_name,
            scopes=_scopes_of(body.get("scopes")),
            ticket=_text_of(body.get("ticket")),
            parent_session_id=_text_of(body.get("parentSessionId")),
            sent_at=command.sent_at,
        )
    except DirectRefused as refused:
        if screen:
            _log_screen_refusal(session_id, refused.code, refused.reason)
        return CommandResult(
            command.id, ResultStatus.REJECTED, "canal direto indisponível", refused.code
        )
    except asyncio.CancelledError:
        if screen:
            _log_screen_interrupted(session_id)
        raise
    except Exception:
        if screen:
            # Sem a mensagem da exceção, que pode trazer o que veio na oferta.
            _log.warning(
                "oferta de tela com erro (sessão %s): motivo internal_error", session_id[:8]
            )
        raise


async def _send_answer(  # noqa: PLR0913 - o serviço, a via, a fábrica, o comando e a resposta
    service: PcDirectService,
    transport: Sender,
    envelopes: EnvelopeFactory,
    command: Command,
    answer: str,
    *,
    screen: bool,
) -> CommandResult:
    """Envia a resposta SDP; se não sair, fecha a sessão e devolve a falha do comando."""
    session_id = str(command.body["sessionId"])
    try:
        # A resposta sai antes do resultado do comando: a API a espera depois dele, com folga.
        await transport.send(envelopes.pc_rtc_answer(session_id, answer, command.id))
    except TransportError:
        if screen:
            _log_screen_refusal(session_id, REFUSED_FAILED, "answer_not_sent")
        await service.answer_not_sent(session_id)
        return CommandResult(
            command.id, ResultStatus.FAILED, "resposta não enviada", REFUSED_FAILED
        )
    except asyncio.CancelledError:
        if screen:
            _log_screen_interrupted(session_id)
            await service.close(session_id, REASON_FAILED)
        raise
    service.answer_sent(session_id)
    if screen:
        _log.info("oferta de tela aceita (sessão %s)", session_id[:8])
    return CommandResult(command.id, ResultStatus.OK)


def pc_rtc_handlers(
    service: PcDirectService, transport: Sender, envelopes: EnvelopeFactory
) -> dict[str, Handler]:
    """Os `pc.rtc.*` que a API manda: a oferta (com a resposta pelo `pc.rtc.answer.v1`), o candidato
    tardio e o fechamento. Não passam pela conferência de idade nem pela faixa do PC."""

    async def offer(command: Command) -> CommandResult:
        # Cada oferta de tela termina em uma linha no registro: aceita ou o motivo de não ter sido.
        screen = SCOPE_SCREEN in (_scopes_of(command.body.get("scopes")) or [])
        opened = await _open_offer(service, command, screen)
        if isinstance(opened, CommandResult):
            return opened
        return await _send_answer(service, transport, envelopes, command, opened, screen=screen)

    async def candidate(command: Command) -> CommandResult:
        body = command.body
        index = body.get("sdpMLineIndex")
        await service.add_candidate(
            str(body["sessionId"]),
            str(body["candidate"]),
            body.get("sdpMid"),
            int(index) if index is not None else None,
        )
        return CommandResult(command.id, ResultStatus.OK)

    async def close(command: Command) -> CommandResult:
        reason = command.body.get("reason")
        await service.close(
            str(command.body["sessionId"]), reason if isinstance(reason, str) else REASON_REQUESTED
        )
        return CommandResult(command.id, ResultStatus.OK)

    async def reconciled(command: Command) -> CommandResult:
        ids = command.body.get("sessionIds")
        for session_id in ids if isinstance(ids, list) else []:
            service.confirm_reconciled(str(session_id))
        return CommandResult(command.id, ResultStatus.OK)

    return {
        OFFER_TYPE: offer,
        CANDIDATE_TYPE: candidate,
        CLOSE_TYPE: close,
        RECONCILED_TYPE: reconciled,
    }
