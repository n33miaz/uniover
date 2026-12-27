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
- sem mensagem por `idle_seconds`, sem autenticar a tempo ou além da vida máxima, o canal é fechado;
- a tela vai em conexão própria: se o canal cai sem ordem de fim, ela espera `screen_keep_seconds` e
  segue como filha do próximo canal que o MESMO aparelho autenticar. O agente não sabe de quem é a
  conta: quando outra conta (ou outra sessão de login) abre o canal, a API manda fechar a tela da
  anterior antes de entregar o token, sem o qual o canal não autentica. Uma ordem (fim pedido,
  revogação, permissão retirada, outro aparelho) a encerra na hora, e sem a API ela não espera.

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
import math
import re
import time
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any, Final

from uniover_agent.core.domain import Command, CommandResult
from uniover_agent.core.envelope_gate import Accepted, EnvelopeGate
from uniover_agent.core.pc import (
    direct_admission,
    direct_messages,
    direct_pointer,
    direct_protocol,
    direct_summary,
)
from uniover_agent.core.pc.absolute import MAX_ABS_SEQ, TAP_TYPE
from uniover_agent.core.pc.clock_offset import ClockOffset
from uniover_agent.core.pc.devices import (
    DEVICE_DENIED,
    DEVICE_PENDING,
    DEVICE_UNKNOWN,
    DeviceApprovals,
    DeviceDecision,
)
from uniover_agent.core.pc.direct_rate import Bucket, Rate
from uniover_agent.core.pc.direct_session import KeptScreen, ScreenLease
from uniover_agent.core.pc.direct_session import Session as _Session
from uniover_agent.core.pc.direct_session import keep_nothing as _keep_nothing
from uniover_agent.core.pc.direct_summary import Record
from uniover_agent.core.pc.direct_types import (
    DirectRefused,
    DirectSettings,
    ReconcileClaim,
    TvCounts,
)
from uniover_agent.core.pc.direct_viewing import ScreenViewings
from uniover_agent.core.pc.freshness import MAX_COMMAND_AGE_SECONDS
from uniover_agent.core.pc.lan import ExtraRanges, candidate_is_lan
from uniover_agent.core.pc.peer_proof import proven_peer
from uniover_agent.ports.pc_devices import ApprovalScope
from uniover_agent.ports.pc_direct import (
    INPUT_CHANNEL,
    POINTER_CHANNEL,
    SCREEN_MAX_LIFETIME_SECONDS,
    SCREEN_PROCESS_MAX_SECONDS,
    DirectPeerFactory,
    DirectUnavailable,
    PeerCallbacks,
    ScreenPeer,
    ScreenStopKeeper,
    ScreenViewing,
)

_log = logging.getLogger(__name__)

MAX_ERASE = direct_protocol.MAX_ERASE
MAX_KEY_REPEAT = direct_protocol.MAX_KEY_REPEAT
_as_int = direct_protocol.as_int
_as_millis = direct_protocol.as_millis
_iso = direct_protocol.iso
_is_release = direct_protocol.is_release

PC_RTC_CAPABILITY: Final = direct_messages.PC_RTC_CAPABILITY
TV_RTC_CAPABILITY: Final = direct_messages.TV_RTC_CAPABILITY
RECONCILE_CAPABILITY: Final = direct_messages.RECONCILE_CAPABILITY
SCOPE_PC: Final = direct_messages.SCOPE_PC
SCOPE_TV: Final = direct_messages.SCOPE_TV
SCOPE_SCREEN: Final = direct_messages.SCOPE_SCREEN
PC_SCREEN_CAPABILITY: Final = direct_messages.PC_SCREEN_CAPABILITY
KNOWN_SCOPES: Final = direct_messages.KNOWN_SCOPES
OFFER_TYPE: Final = direct_messages.OFFER_TYPE
CANDIDATE_TYPE: Final = direct_messages.CANDIDATE_TYPE
CLOSE_TYPE: Final = direct_messages.CLOSE_TYPE
EXTEND_TYPE: Final = direct_messages.EXTEND_TYPE
RECONCILED_TYPE: Final = direct_messages.RECONCILED_TYPE
RTC_TYPES: Final = direct_messages.RTC_TYPES
RTC_SILENT_TYPES: Final = direct_messages.RTC_SILENT_TYPES
INPUT_TYPES: Final = direct_messages.INPUT_TYPES
TV_KEY_TYPES: Final = direct_messages.TV_KEY_TYPES
TV_TEXT_TYPE: Final = direct_messages.TV_TEXT_TYPE
TV_TYPES: Final = direct_messages.TV_TYPES
TV_BLOCKED_KEY: Final = direct_messages.TV_BLOCKED_KEY
CHANNEL_V2_TYPES: Final = direct_messages.CHANNEL_V2_TYPES
ABSOLUTE_TYPES: Final = direct_messages.ABSOLUTE_TYPES
CLOUD_INPUT_TYPES: Final = direct_messages.CLOUD_INPUT_TYPES

# Nenhuma mensagem legítima chega perto disto (o texto vai até 200 caracteres).
MAX_MESSAGE_CHARS: Final = 4096
# Mensagens inválidas (JSON ruim ou JSON bom com conteúdo recusado) sem nenhuma aceita no meio.
MAX_VIOLATIONS: Final = 30
# Peças em que um deslocamento acumulado grande é dividido (os limites do contrato são por comando).
MAX_POINTER_CHUNKS: Final = direct_pointer.MAX_POINTER_CHUNKS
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
# Destes, os que contam uma queda, e não um pedido de fim: a tela aberta espera o próximo canal.
PEER_DROP_REASONS: Final = frozenset({"stalled", "closed", "renew", "failed"})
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
_DEVICE_REFUSALS: Final = frozenset({DEVICE_DENIED, DEVICE_PENDING, DEVICE_UNKNOWN})

# Quantas sessões fechadas o agente lembra, e por quanto tempo além da vida máxima de um canal.
MAX_TOMBSTONES: Final = 64
TOMBSTONE_MARGIN_SECONDS: Final = 60.0


AnnounceReconcile = Callable[[ReconcileClaim], Awaitable[None]]
Submit = Callable[[Command, Callable[[CommandResult], None] | None], None]
TvSubmit = direct_admission.TvSubmit
# O motivo e, de um canal com escopo `tv`, quantas teclas e textos da TV ele levou.
NotifyClosed = Callable[[str, str, TvCounts | None], Awaitable[None]]

_UNREACHABLE_HINT: Final = (
    "o app negociou o canal direto mas nenhum pacote dele chegou a este PC: confira o Firewall do "
    "Windows (rede em perfil Público sem regra de entrada para o Python) e se a rede isola os "
    "aparelhos entre si; o app seguiu pela nuvem"
)


def _unbound_submit(command: Command, on_result: Callable[[CommandResult], None] | None) -> None:
    raise RuntimeError("o canal direto não foi ligado à faixa do PC")


def _unbound_lost() -> None:
    raise RuntimeError("o canal direto não foi ligado à faixa do PC")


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
        self._extra_ranges = extra_ranges
        # O toque na tela (`pc.tap.v1`, `pc.pointer.abs.v1`): só com a tela ao vivo neste agente.
        self._absolute = absolute and screen_factory is not None
        self._screen: tuple[str, ScreenPeer] | None = None
        # O canal de controle ao qual a tela aberta está ligada; só depois de a tela responder à
        # oferta (antes disso, ou fechada, nenhum toque passa).
        self._screen_parent: str | None = None
        # Até quando a tela aberta vale sem outra confirmação da API (`extend_screen` o troca).
        self._screen_lease: ScreenLease | None = None
        # A tela sem canal de controle, à espera do próximo do mesmo aparelho.
        self._kept: KeptScreen | None = None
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
        self._viewings = ScreenViewings(
            # Lidos a cada uso, do que o serviço tem no momento.
            keeper=lambda viewing: self._keep_screen_stop(viewing),  # noqa: PLW0108
            renewal_seconds=lambda: self._settings.screen_renewal_seconds,
            monotonic=lambda: self._monotonic(),  # noqa: PLW0108
        )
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
        self._moves = direct_pointer.PointerMoves(
            validate=self._validate,
            # `bind` troca a faixa depois: ela é lida a cada comando.
            submit=lambda command: self._submit(command, None),
            accepted=self._accepted,
            violation=self._violation,
            screen_open_for=self._screen_open_for,
        )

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
        offer_deadline = self._check_offer_age(sent_at, ttl_seconds)
        granted = frozenset(scopes) if scopes is not None else frozenset({SCOPE_PC})
        if granted == {SCOPE_SCREEN}:
            return await self._open_screen(
                session_id,
                sdp,
                token,
                offer_deadline,
                max_lifetime_seconds,
                device_id,
                parent_session_id,
            )
        try:
            self._check_offer_scopes(granted, sdp, device_id, device_name)
        except DirectRefused as refused:
            # O dono deixou de aprovar o aparelho: a tela dele não espera mais.
            kept = self._kept
            if (
                kept is not None
                and kept.device_id == device_id
                and refused.code in _DEVICE_REFUSALS
            ):
                self._end_kept(REASON_REVOKED)
            raise
        lifetime = self._offer_lifetime(max_lifetime_seconds)
        async with self._lifecycle:
            if self._was_closed(session_id):
                raise DirectRefused(REFUSED_CLOSED)
            if self._current is not None and self._current.id == session_id:
                return self._repeated_answer(self._current, sdp, token)
            # De novo: a espera pela vez pode ter passado do prazo da oferta.
            self._check_offer_age(sent_at, ttl_seconds)
            same_device = device_id is not None and SCOPE_PC in granted
            if self._kept is not None and not (same_device and self._kept.device_id == device_id):
                self._end_kept(REASON_REPLACED)
            if self._current is not None:
                keep = same_device and self._current.device_id == device_id
                await self._replace(self._current, keep=keep)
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
                        self._finish(
                            session,
                            REASON_FAILED,
                            detail=direct_summary.drop_detail(session, self._monotonic()),
                            keep=True,
                        )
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

    async def _replace(self, session: _Session, *, keep: bool) -> None:
        """Outra oferta toma o lugar deste canal: ele deixa de valer e solta o que segurava AGORA.
        `keep`: é do mesmo aparelho, e a tela aberta espera o canal novo autenticar.

        Fechar o par (o tempo do `bye` e o aperto de mão do fim) segue em tarefa: a oferta nova não
        depende disso."""
        notify = direct_summary.has_tv_sum(session)
        if self._halt(session, keep=keep):
            self._spawn(self._dispose(session, REASON_REPLACED, notify=notify))
            await asyncio.sleep(0)  # o `bye` sai antes de o par novo nascer

    def _check_offer_age(self, sent_at: str | None, ttl_seconds: int) -> float:
        """Recusa a oferta que passou do próprio prazo; de idade desconhecida, conta da chegada.
        Devolve até quando ela vale, no relógio monotônico do serviço."""
        age = self._api_clock.age(sent_at)
        if age is not None and age > ttl_seconds:
            raise DirectRefused(REFUSED_CLOSED, "offer_expired")
        return self._monotonic() + ttl_seconds - max(0.0, age or 0.0)

    def _offer_time_left(self, deadline: float) -> int:
        """Os segundos que restam à oferta depois de uma espera; vencida, a recusa."""
        left = deadline - self._monotonic()
        if left <= 0:
            raise DirectRefused(REFUSED_CLOSED, "offer_expired")
        return math.ceil(left)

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
            await self._finish(session, REASON_FAILED, notify=False, keep=True)
            raise DirectRefused(REFUSED_UNAVAILABLE) from None
        except Exception:
            # Nunca o SDP nem o motivo da biblioteca: só que falhou (ou passou do prazo).
            _log.warning("oferta do canal direto recusada (a negociação falhou ou passou do prazo)")
            await self._finish(session, REASON_FAILED, notify=False, keep=True)
            raise DirectRefused(REFUSED_FAILED) from None

    async def _open_screen(  # noqa: PLR0913, PLR0917 - os campos da oferta de tela
        self,
        session_id: str,
        sdp: str,
        token: str,
        offer_deadline: float,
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
            self._offer_time_left(offer_deadline)
            parent = self._check_screen_offer(session_id, sdp, device_id, parent_session_id)
            if self._screen is not None and self._screen[0] == session_id:
                raise DirectRefused(REFUSED_UNAVAILABLE, "duplicate_session")
            self._stop_screen()
            if self._screen_exit is not None:
                await asyncio.shield(self._screen_exit)
                self._screen_exit = None
                if disconnects != self._screen_disconnects:
                    raise DirectRefused(REFUSED_CLOSED, "api_disconnected")
                self._offer_time_left(offer_deadline)
                parent = self._check_screen_offer(session_id, sdp, device_id, parent_session_id)
            # O processo nasce antes de a visualização ser retomada: se ele falhar, ela segue com o
            # prazo da renovação e o pedido de parar que guarda.
            peer = factory()
            viewing = self._viewings.begin(parent.id, parent.device_id, self._viewer_name(parent))
            started = self._monotonic()
            screen = (session_id, peer)
            self._screen = screen
            lifetime = min(
                lifetime_seconds or SCREEN_MAX_LIFETIME_SECONDS, SCREEN_MAX_LIFETIME_SECONDS
            )
            # O processo pode viver mais que este canal de controle (a tela segue no próximo depois
            # de uma queda): quem encerra cada período é o vigia (`_watch`), e a extensão não
            # precisa trocar de processo.
            answer = await self._negotiate_screen(
                screen, sdp, token, offer_deadline, SCREEN_PROCESS_MAX_SECONDS, disconnects, viewing
            )
            self._screen_lease = ScreenLease(started + lifetime, proven_peer(sdp))
            self._screen_parent = parent_session_id
            self._spawn(self._watch_screen(screen))
            return answer

    def extend_screen(
        self,
        session_id: str,
        parent_session_id: str | None,
        lifetime_seconds: int,
        *,
        device_id: str | None,
        sent_at: str | None = None,
    ) -> None:
        """A API conferiu a permissão de novo: a tela aberta segue por mais um período.

        O processo, o par e o que o PC segura ficam como estão; só o prazo muda, contado do envio da
        confirmação. Vale para a tela aberta agora, deste canal de controle e deste aparelho, ainda
        aprovado e que o dono não parou. A recusa não mexe nela, salvo a do aparelho que deixou de
        ser aprovado, que a encerra."""
        parent, lease = self._current, self._screen_lease
        if (
            self._screen is None
            or self._screen[0] != session_id
            or lease is None
            or parent is None
            or parent.id != parent_session_id
            or self._screen_parent != parent_session_id
            or device_id is None
            or parent.device_id != device_id
        ):
            raise DirectRefused(REFUSED_CLOSED, "screen_mismatch")
        if not self._screen_open_for(parent):
            raise DirectRefused(REFUSED_CLOSED, "screen_stopped")
        try:
            self._require_approval(
                parent.device_id, parent.device_name, ApprovalScope.SCREEN, lease.peer_key
            )
        except DirectRefused:
            self._stop_screen(session_id)
            self._spawn(self._notify_screen_closed(session_id, REASON_REVOKED))
            raise
        now = self._monotonic()
        age = max(0.0, self._api_clock.age(sent_at) or 0.0)
        period = min(lifetime_seconds, SCREEN_MAX_LIFETIME_SECONDS) - age
        if period <= 0 or now >= lease.deadline:
            raise DirectRefused(REFUSED_CLOSED, "extension_expired")
        lease.deadline = now + period
        lease.known = True

    def _end_expired_screen(self, now: float) -> None:
        """O período da tela acabou sem outra confirmação da API: ela termina, o controle segue."""
        screen, lease = self._screen, self._screen_lease
        if screen is None or lease is None or now < lease.deadline:
            return
        self._stop_screen(screen[0])
        self._spawn(self._notify_screen_closed(screen[0], REASON_LIFETIME))

    async def _notify_screen_closed(self, session_id: str, reason: str) -> None:
        with contextlib.suppress(Exception):
            await self._notify_closed(session_id, reason, None)

    async def _negotiate_screen(  # noqa: PLR0913, PLR0917 - a oferta e o contexto da tela
        self,
        screen: tuple[str, ScreenPeer],
        sdp: str,
        token: str,
        offer_deadline: float,
        lifetime: int,
        disconnects: int,
        viewing: ScreenViewing,
    ) -> str:
        """Faz o aperto de mão com o processo da tela; se falhar, para a tela."""
        peer = screen[1]
        deadline = asyncio.timeout(self._settings.accept_timeout_seconds)
        try:
            left = self._offer_time_left(offer_deadline)
            async with deadline:
                answer = await peer.accept_offer(sdp, token, left, lifetime, viewing=viewing)
            if self._screen is not screen:
                raise DirectRefused(REFUSED_CLOSED, self._interrupted_reason(disconnects))
            self._offer_time_left(offer_deadline)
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

    def _viewer_name(self, parent: _Session) -> str | None:
        """O nome que o dono aprovou; o da oferta só vale sem registro de aprovação."""
        if self._devices is not None:
            approved = self._devices.approved_name(parent.device_id)
            if approved:
                return approved
        return parent.device_name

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
        self._require_approval(device_id, device_name, scope, proven_peer(sdp))

    def _require_approval(
        self,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope,
        peer_key: str | None,
    ) -> None:
        if self._devices is None:
            raise DirectRefused(REFUSED_UNAVAILABLE, "device_approvals_unavailable")
        decision = self._devices.check_peer(device_id, device_name, scope, peer_key)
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
            await self._notify_screen_closed(session_id, reason)

    def _stop_screen(self, session_id: str | None = None) -> None:
        screen = self._screen
        if screen is not None and (session_id is None or screen[0] == session_id):
            self._screen = None
            self._forget_kept()
            self._screen_parent = None
            self._screen_lease = None
            session = self._current
            if session is not None and session.touch.held:
                session.touch.held = False
                # Canal fechando (`_halt`) já solta tudo o que o PC segurava.
                if not session.closed:
                    self._release_drag(session)
            self._remember_closed(screen[0])
            reported, viewing = screen[1].stop_reported(), self._viewings.current
            self._viewings.end(stop_reported=reported)
            screen[1].stop()
            self._screen_exit = asyncio.create_task(
                self._viewings.reap(screen[1], viewing, counted=reported)
            )

    # ---- a tela que espera o próximo canal ----------------------------------------------------

    @property
    def _keeps_screens(self) -> bool:
        return self._screen_factory is not None and self._settings.screen_keep_seconds > 0

    @property
    def _api_knows_screen(self) -> bool:
        return self._screen_lease is not None and self._screen_lease.known

    def _keep_or_stop_screen(self, session: _Session, *, keep: bool) -> None:
        """O canal em uso acabou: a tela dele espera o próximo só numa queda (`keep`) de um canal
        autenticado, com a API ao alcance e sabendo dela (senão nenhuma revogação a acharia) e sem
        uma parada pedida pelo dono. Um canal que não chegou a autenticar não mexe na espera de
        antes."""
        if keep and self._kept is not None:
            return
        device_id = session.device_id
        if (
            not keep
            or not self._keeps_screens
            or self._screen is None
            or not self._api_knows_screen
            or self._screen_parent != session.id
            or device_id is None
            or self._grace is not None
            or self._viewings.stop_asked()
        ):
            self._stop_screen()
            return
        deadline = self._monotonic() + self._settings.screen_keep_seconds
        kept = KeptScreen(session.id, device_id, session.device_name, deadline)
        self._kept = kept
        kept.watch = asyncio.ensure_future(self._watch_kept(kept))
        _log.info("canal direto caiu; a tela espera o próximo (sessão %s)", session.id[:8])

    async def _watch_kept(self, kept: KeptScreen) -> None:
        while self._kept is kept:
            await asyncio.sleep(self._settings.tick_seconds)
            if self._kept is not kept:
                return
            now = self._monotonic()
            self._end_expired_screen(now)
            if self._kept is kept and now >= kept.deadline:
                self._end_kept(REASON_DISCONNECTED)

    def _forget_kept(self) -> None:
        kept, self._kept = self._kept, None
        if kept is None or kept.watch is None or kept.watch is asyncio.current_task():
            return
        kept.watch.cancel()

    def _end_kept(self, reason: str) -> None:
        """A espera acabou sem um canal que possa ficar com a tela: ela termina e a API sabe."""
        screen = self._screen
        if self._kept is None or screen is None:
            return
        self._stop_screen(screen[0])
        self._spawn(self._notify_screen_closed(screen[0], reason))

    def _adopt_screen(self, session: _Session) -> None:
        """O canal seguinte autenticou: a tela que esperava passa a ser filha dele, se é do mesmo
        aparelho, assinado pela mesma chave da tela, e o dono ainda o aprova."""
        # O vigia só olha os prazos de tempos em tempos: o que venceu desde então não segue.
        now = self._monotonic()
        self._end_expired_screen(now)
        kept, lease = self._kept, self._screen_lease
        if kept is None:
            return
        if now >= kept.deadline:
            self._end_kept(REASON_DISCONNECTED)
            return
        if (
            lease is None
            or SCOPE_PC not in session.scopes
            or session.device_id != kept.device_id
            # The offer states the `device_id`; only the proven key says who sent it.
            or proven_peer(session.offer) != lease.peer_key
        ):
            self._end_kept(REASON_REPLACED)
            return
        try:
            self._require_approval(
                session.device_id, session.device_name, ApprovalScope.SCREEN, lease.peer_key
            )
        except DirectRefused:
            self._end_kept(REASON_REVOKED)
            return
        self._forget_kept()
        self._screen_parent = session.id
        self._viewings.follow(session.id)
        _log.info("a tela segue no canal direto novo (sessão %s)", session.id[:8])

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
        # A API fecha como `replaced` o canal que o seguinte substituiu; o resto é ordem de fim.
        if self._kept is not None and self._kept.parent == session_id and reason != REASON_REPLACED:
            self._stop_screen()
        session = self._current
        if session is not None and session.id == session_id:
            # A API sabe que fechou e não é avisada de volta, exceto pela soma da TV: as teclas
            # que o canal levou só chegam à trilha da TV por este aviso.
            await self._finish(
                session,
                reason if reason in KNOWN_REASONS else REASON_REQUESTED,
                notify=direct_summary.has_tv_sum(session),
            )

    def api_disconnected(self) -> None:
        """A conexão com a API caiu: o canal segue por `api_grace_seconds` e fecha se não voltar.

        O canal direto existe para não depender da nuvem, e uma queda curta (publicação, troca de
        rede) não deve derrubar um arrasto. A vida máxima do canal (o que resta do token de acesso)
        continua valendo; a revogação chega pela API e fecha na hora quando ela está de volta.

        A tela aberta segue com ele, até o fim do período que a API já confirmou. A que ainda
        negocia para (a resposta dela não teria como sair), e a que espera outro canal também.
        """
        self._screen_disconnects += 1
        if self._screen_lease is None or self._kept is not None:
            self._stop_screen()
        else:
            self._screen_lease.known = False
        # Uma reconciliação em curso perdeu a conexão que a confirmaria: a próxima conexão a refaz.
        self._cancel_reconcile()
        session = self._current
        # Um canal que ainda negocia não tem como renovar a tela: a parada não espera por ele.
        if session is None or session.closed or not session.opened:
            self._viewings.release()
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
        self._reconcile_screen()

    def _reconcile_screen(self) -> None:
        """A restarted API may not know the open screen: the owner's approval is checked again,
        and without an extension within `screen_reconfirm_seconds` the screen ends."""
        screen, lease, parent = self._screen, self._screen_lease, self._current
        if screen is None or lease is None or lease.known or parent is None:
            return
        try:
            self._require_approval(
                parent.device_id, parent.device_name, ApprovalScope.SCREEN, lease.peer_key
            )
        except DirectRefused:
            self._stop_screen(screen[0])
            self._spawn(self._notify_screen_closed(screen[0], REASON_REVOKED))
            return
        limit = self._monotonic() + self._settings.screen_reconfirm_seconds
        lease.deadline = min(lease.deadline, limit)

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
        self,
        message_type: str,
        seq: int | None = None,
        epoch: str | None = None,
        device_id: str | None = None,
    ) -> None:
        """Chegou comando de entrada pela nuvem: o canal em uso fecha ANTES de ele ir à faixa.

        Síncrono de propósito: a sessão é dada como fechada e o que o PC segurava é solto já, então
        nada que ainda venha pelo canal (um aperto atrasado) cai depois do que a nuvem vai fazer. O
        resto (avisar o app, fechar o par) segue em tarefa. Um canal que nunca comandou nada fica.

        O movimento do mouse nunca fecha o canal. Um comando com `seq` até o último que o app
        declarou ao trocar de caminho é anterior à troca (a nuvem o entregou tarde): segue para a
        faixa como sempre, mas o canal fica.

        Só o próprio aparelho do canal o fecha ao trocar de caminho: a entrada de outro aparelho não
        derruba quem está usando.
        Sem o aparelho de um dos lados, vale o fechamento.
        """
        if message_type not in CLOUD_INPUT_TYPES:
            return
        session = self._current
        # Um canal sem o escopo `pc` não segura nada do PC: o que a nuvem faz com o PC não o afeta.
        if session is None or session.closed or not session.used or SCOPE_PC not in session.scopes:
            return
        if device_id and session.device_id and device_id != session.device_id:
            return
        marker = session.cloud_marker
        same_page = epoch is not None and epoch == session.cloud_epoch
        if same_page and seq is not None and marker is not None and seq <= marker:
            return
        self._halt(session, keep=True)
        self._spawn(self._dispose(session, REASON_CLOUD, notify=True))

    async def aclose(self) -> None:
        """O agente está encerrando."""
        session = self._current
        if session is not None:
            await self._finish(session, REASON_SHUTDOWN, notify=False)
        self._stop_screen()
        if self._screen_exit is not None:
            await asyncio.shield(self._screen_exit)
        self._viewings.release()
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    # ---- o canal ------------------------------------------------------------------------------

    def _on_peer_open(self, session: _Session) -> None:
        session.opened = True

    def _on_message(self, session: _Session, channel: str, text: str) -> None:
        if session.closed:
            return
        now = self._monotonic()
        if now - session.created > session.lifetime:
            # O vigia só olha de tempos em tempos: o que chega depois do prazo já não vale.
            self._halt(session)
            self._spawn(self._dispose(session, REASON_LIFETIME, notify=True))
            return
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
                self._adopt_screen(session)
                remaining = max(1, int(session.lifetime - (now - session.created)))
                # `caps`: as mensagens v2 que este agente aceita no canal (e, com o escopo `tv`, as
                # da TV). Um agente anterior não manda o campo: o app não manda v2 pelo canal.
                # `sc`: os escopos que o canal tem, para o app saber de onde vem cada recusa.
                caps = set(CHANNEL_V2_TYPES) if SCOPE_PC in session.scopes else set()
                if self._absolute and SCOPE_PC in session.scopes:
                    caps |= ABSOLUTE_TYPES
                if SCOPE_TV in session.scopes:
                    caps |= TV_TYPES
                if SCOPE_PC in session.scopes:
                    caps.add(direct_messages.DROP_REPORT_CAPABILITY)
                    if self._keeps_screens:
                        caps.add(direct_messages.SCREEN_KEEP_CAPABILITY)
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
        if kind == "drop" and not session.drop_told:
            session.drop_told = True
            direct_summary.log_drop_report(session, data)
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
        # Só os motivos que contam uma queda deixam a tela esperar; os demais pedem o fim.
        if self._halt(session, keep=label.removeprefix("peer_") in PEER_DROP_REASONS):
            self._spawn(self._dispose(session, REASON_FAILED, notify=True, label=label))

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
        if command_id in session.answers:
            # O mesmo comando de novo: só a resposta se repete; em curso, a do primeiro serve.
            answer = session.answers[command_id]
            if answer is not None:
                self._send(session, INPUT_CHANNEL, answer)
            return

        def refuse(code: str, *, violation: bool = False) -> None:
            self._refuse_command(session, command_id, code, violation=violation)

        if isinstance(message_type, str) and message_type in TV_TYPES and isinstance(body, dict):
            direct_admission.on_tv_command(
                session,
                data,
                command_id,
                message_type,
                body,
                now=now,
                refuse=refuse,
                submit=self._tv,
                validate=self._validate,
                send=self._send,
            )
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
        charges = direct_admission.rate_charges(session, message_type, body, release=release)
        if not all(rate.can(now, cost) for rate, cost in charges):
            refuse("rate_limited")
            return None
        # Todo comando de entrada traz o instante do app (`ts`); sem ele não há como medir a idade.
        sent_ms = _as_millis(data.get("ts"))
        if sent_ms is None:
            refuse("invalid_message", violation=True)
            return None
        age = direct_admission.age_of(session, sent_ms, release=release)
        if age is None:
            refuse("not_ready")  # a escala de relógio ainda não existe: só soltar passa
            return None
        if age > MAX_COMMAND_AGE_SECONDS:
            refuse("expired")
            return None
        # O movimento que antecedeu o comando entra antes dele, mesmo se o ponteiro atrasou.
        snapshot = data.get("p")
        if isinstance(snapshot, dict):
            self._moves.apply_snapshot(session, snapshot, heartbeat=False)
            if session.closed:
                return None  # a recusa do instantâneo estourou o limite: nada mais é despachado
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
        session.remember(command_id)
        start_drag = self._track_tap(session, data, body) if is_tap else None

        def answered(result: CommandResult) -> None:
            ok = result.status.value == "ok"
            if ok and start_drag is not None:
                start_drag()
            payload: dict[str, Any] = {"k": "ack", "i": command_id, "ok": ok}
            if not ok:
                payload["c"] = result.code or result.status.value
            session.answers[command_id] = payload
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

    def _on_pointer(self, session: _Session, data: dict[str, Any], now: float) -> None:
        if not session.authenticated:
            session.dropped += 1  # nada passa antes do token
            return
        kind = data["k"]
        if kind == "ping":
            self._on_ping(session, data)
            return
        if kind == "abs" and self._absolute and SCOPE_PC in session.scopes:
            self._moves.on_absolute(session, data, now)
            return
        if kind != "ptr" or SCOPE_PC not in session.scopes:
            self._violation(session)
            return
        if not session.pointer_rate.allow(now):
            session.dropped += 1
            return  # o total acumulado da próxima mensagem cobre o que ficou de fora
        self._moves.apply_snapshot(session, data, heartbeat=data.get("hb") == 1)

    def _screen_open_for(self, session: _Session) -> bool:
        """A tela ao vivo está aberta e ligada a este canal de controle (o autenticado de agora)."""
        return (
            self._screen is not None
            and self._screen_parent is not None
            and self._screen_parent == session.id
            and self._current is session
            and session.authenticated
            and not session.closed
            and not self._viewings.stop_asked()
        )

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
            if self._current is session:
                self._end_expired_screen(now)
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
                    await self._finish(session, REASON_CONNECT_TIMEOUT, keep=True)
                    return
            elif now - session.last_rx > settings.idle_seconds:
                await self._finish(session, REASON_IDLE, keep=True)
                return

    def _halt(self, session: _Session, *, keep: bool = False) -> bool:
        """A parte síncrona de fechar: a sessão deixa de valer e o que o PC segurava é solto.

        Fechar o canal é como a conexão cair. Um canal que nunca autenticou não comandou nada: não
        há o que soltar (nem por que mexer no que veio pela nuvem). `False` se já estava fechada.
        `keep`: é uma queda, não uma ordem de fim; a tela aberta espera o próximo canal.
        """
        if session.closed:
            return False
        session.closed = True
        # A mesma oferta, respondida ou não, se chegar de novo não abre outro canal nem troca o que
        # veio depois.
        self._remember_closed(session.id)
        if self._current is session:
            self._keep_or_stop_screen(session, keep=keep)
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
        self,
        session: _Session,
        reason: str,
        *,
        notify: bool = True,
        detail: str = "",
        keep: bool = False,
    ) -> None:
        if self._halt(session, keep=keep):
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
        direct_summary.summarize(
            session, label or reason, detail, now=self._monotonic(), record=self._record
        )
        if notify:
            try:
                await self._notify_closed(session.id, reason, direct_summary.tv_counts(session))
            except Exception:
                _log.debug("aviso de canal fechado não enviado", exc_info=True)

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


def _peer_failure_reason(unavailable: bool, timed_out: bool) -> str:
    """Por que o par da tela não respondeu à oferta, quando ninguém a parou no meio."""
    if timed_out:
        return "accept_timeout"
    return "peer_unavailable" if unavailable else "peer_failed"
