"""O que o agente faz quando a conexão com a API abre e quando ela cai."""

import asyncio
import logging
from collections.abc import Awaitable, Callable

from uniover_agent.adapters.absence_diary import AbsenceDiary
from uniover_agent.adapters.connection_marker import ConnectionMarker
from uniover_agent.adapters.pc_direct_aiortc import warm_up_aiortc
from uniover_agent.adapters.self_care_checks import ConnectionWatch
from uniover_agent.adapters.startup_trace import mark_session_started
from uniover_agent.adapters.transport_ws import POLICY_VIOLATION_CODE, WebSocketTransport
from uniover_agent.adapters.tray_status import TrayStatus
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.composition.pc import PcSetup
from uniover_agent.core import RECONCILE_CAPABILITY, ProcessMessage
from uniover_agent.core.api_features import ApiFeatures, LoopLagGate

_log = logging.getLogger("uniover_agent")


class ConnectionEvents:
    """Os ganchos `on_connected` e `on_disconnected` do supervisor da conexão.

    `owner` e `tv_ready` seguram o anúncio na passagem sem queda; o aquecimento do WebRTC entra
    em `background`, que o encerramento cancela."""

    def __init__(  # noqa: PLR0913 - tudo o que a conexão avisa, nomeado
        self,
        *,
        features: ApiFeatures,
        loop_lag_gate: LoopLagGate,
        transport: WebSocketTransport,
        process: ProcessMessage,
        pc: PcSetup | None,
        tray: TrayStatus,
        diary: AbsenceDiary,
        watch: ConnectionWatch,
        delivery: DiagnosticsDelivery,
        connection_mark: ConnectionMarker,
        owner: asyncio.Event,
        tv_ready: asyncio.Event,
        after_hello: list[Callable[[], Awaitable[None]]],
        background: list[asyncio.Task[None]],
        start_refresh: Callable[[Callable[[], None] | None], None],
        handover: bool,
    ) -> None:
        self.first_connection = asyncio.Event()
        self._features = features
        self._loop_lag_gate = loop_lag_gate
        self._transport = transport
        self._process = process
        self._pc = pc
        self._tray = tray
        self._diary = diary
        self._watch = watch
        self._delivery = delivery
        self._connection_mark = connection_mark
        self._owner = owner
        self._tv_ready = tv_ready
        self._after_hello = after_hello
        self._background = background
        self._start_refresh = start_refresh
        self._handover = handover
        self._deferred_announce: list[asyncio.Task[None]] = []
        self._webrtc_warmup: asyncio.Task[None] | None = None

    def on_disconnected(self) -> None:
        self._features.connection_lost()
        self._loop_lag_gate.connection_lost(
            refused=self._transport.last_close_code == POLICY_VIOLATION_CODE
        )
        self._process.connection_lost()
        pc = self._pc
        if pc is not None and pc.direct is not None:
            # O canal direto segue uns segundos sem a API (queda curta) e fecha se ela não volta.
            pc.on_lane(pc.direct.api_disconnected)
        self._tray.disconnected()
        self._diary.disconnected()
        self._watch.disconnected_now()
        # O anúncio que esperava a posse é desta sessão: a próxima conexão faz o dela.
        while self._deferred_announce:
            self._deferred_announce.pop().cancel()

    async def on_connected(self) -> None:
        self.first_connection.set()
        mark_session_started()  # daqui em diante, o que cair não é falha de partida
        if not self._handover:
            self._connection_mark.connected()
        # O primeiro hello já saiu. A oferta pode reutilizar a importação sem esperar neste laço.
        pc = self._pc
        if self._webrtc_warmup is None and pc is not None and pc.direct is not None:
            self._webrtc_warmup = asyncio.create_task(warm_up_aiortc())
            self._background.append(self._webrtc_warmup)
        if self._owner.is_set() and self._tv_ready.is_set():
            await self._announce_connected()
            return
        # Na passagem sem queda, anunciar a TV e enviar a fila de diagnóstico esperam esta execução
        # ser a dona (a antiga ainda os tem). A conexão não espera junto: a leitura precisa
        # rodar para receber a confirmação da API (ela marca "conectou") e o fechamento.
        self._deferred_announce.append(
            asyncio.create_task(self._announce_when_owner(), name="announce")
        )

    async def _announce_connected(self) -> None:
        pc = self._pc
        if pc is not None and pc.direct is not None:
            # Só quem é a dona do PC cuida do canal direto: ele volta a valer com a API.
            # Reconcilia o canal que ficou aberto só se a API a listou (e o `hello` a declara).
            direct = pc.direct
            reconcile = self._features.supports(RECONCILE_CAPABILITY)
            pc.on_lane(lambda: direct.api_reconnected(reconcile=reconcile))
        self._tray.connected()
        self._diary.connected()
        self._watch.connected_now()
        # A cada conexão, consulta já o que a API aceita, com prazo curto: na partida sem rede, para
        # não esperar o recuo de até 5 min (sem a capacidade, todo aparelho fica barrado); e porque
        # a API do outro lado pode ter mudado (deploy ou volta de versão): o atraso do laço só vai
        # no batimento depois de esta conexão confirmar que ela ainda o aceita (recusas seguidas do
        # batimento fechariam a conexão).
        self._start_refresh(self._loop_lag_gate.checking())
        for step in self._after_hello:
            await step()
        await self._delivery.after_hello()

    async def _announce_when_owner(self) -> None:
        await self._owner.wait()
        await self._tv_ready.wait()
        try:
            await self._announce_connected()
        except Exception:
            _log.exception("falha ao anunciar a conexão depois de virar a dona")
