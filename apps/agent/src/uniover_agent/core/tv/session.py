"""Sessão da TV: conexão quente, hibernação por inatividade e reconexão no primeiro comando.

Este gerenciador é o **único** ponto que abre e fecha os canais da TV (um dono da conexão por TV:
dois clientes disputando o mesmo canal derrubam um ao outro). Não tem rede nem biblioteca de TV:
recebe os canais pelas portas e o relógio por injeção, então os testes andam o tempo à mão.

Dois estados diferentes, de propósito:

* `SessionState` é a máquina interna (dormindo, aquecendo, quente, reparando);
* `TvState` é o que se publica (`tv.state.v1`). Dormir **nunca** vira "TV desligada": o agente que
  hiberna não é a TV em standby, então `power` fica `unknown` sempre que o canal não está aberto.

Gentileza com a TV: uma TV com a pilha de rede engasgada piora com cada tentativa. Por isso

* antes de abrir o WebSocket, um teste de vida barato (conexão TCP curta) diz se alguém atende;
* quando a TV não atende o agente entra em "offline" (`connection = disconnected`) e só tenta de
  novo depois de uma espera que cresce (5, 10, 20, 40, 60 s, com variação aleatória) e zera quando
  a TV volta. Dentro da espera os pedidos falham na hora, sem tocar na rede;
* o registro conta a queda uma vez, a volta uma vez e um resumo de tempos em tempos;
* `POWER` com a TV fora da rede vira Wake-on-LAN (e nunca a tecla, que é um interruptor);
* o volume é lido ao abrir a sessão e logo depois de uma tecla de volume (nunca em sondagem);
* `power_off` (desligar de verdade) só aperta `POWER` depois de ler que a TV está ligada, nunca
  usa o Wake-on-LAN e nunca repete a tecla: um interruptor repetido às cegas liga a TV.
"""

import asyncio
import contextlib
import logging
import random
from collections.abc import Awaitable, Callable, Coroutine
from functools import partial
from typing import Any, Literal, NoReturn, Protocol, TypeVar, runtime_checkable

from uniover_agent.core.domain import Connection, Power, TvMode, TvState
from uniover_agent.core.tv.power_timing import PowerTiming, PowerTimings, published_power
from uniover_agent.core.tv.presence import (
    SILENT_PROBES,
    SLEEP_PASS_THROUGH_KEYS,
    ModeSource,
    PresenceLog,
    ReopensItself,
    ReportsPowerMode,
    TvPowerRead,
    TvPresence,
    TvProbeResult,
    mode_presence,
)
from uniover_agent.core.tv.session_backoff import OfflineBackoff
from uniover_agent.core.tv.session_channels import SessionChannels
from uniover_agent.core.tv.session_defaults import (
    DEFAULT_BACKOFF,
    DEFAULT_CERTIFICATE_REFUSAL_GAP_SECONDS,
    DEFAULT_CERTIFICATE_REFUSALS_NEEDED,
    DEFAULT_DISCONNECT_TIMEOUT_SECONDS,
    DEFAULT_HIBERNATE_SECONDS,
    DEFAULT_JITTER,
    DEFAULT_POLL_SECONDS,
    DEFAULT_POWER_OFF_CONFIRMATION_TIMEOUT_SECONDS,
    DEFAULT_POWER_OFF_READ_TIMEOUT_SECONDS,
    DEFAULT_POWER_ON_SETTLE_SECONDS,
    DEFAULT_RETRY_STEPS,
    DEFAULT_WARM_TIMEOUT_SECONDS,
    KEY_RETRY_UNCERTAIN,
    OFFLINE_SUMMARY_SECONDS,
    POWER_KEY,
    POWER_OFF_GONE_CHECKS,
    POWER_OFF_GONE_PAUSE_SECONDS,
    POWER_OFF_POLL_SECONDS,
    POWER_OFF_READER_POLL_SECONDS,
    POWER_ON_FIRST_ANSWER_SECONDS,
    POWER_REPEAT_SECONDS,
    SLEEP_SCREEN_UNBOUNDED_SECONDS,
    VOLUME_KEYS,
    PowerPace,
)
from uniover_agent.core.tv.session_types import (
    TV_NOT_PAIRED,
    TV_PERMISSION_NEEDED,
    TV_UNREACHABLE,
    OpeningFailures,
    PowerOffResult,
    PowerOnResult,
    SessionState,
    TvSessionError,
    _SleepScreen,
)
from uniover_agent.core.tv.session_volume import VolumeReadback
from uniover_agent.core.tv.session_wake import NetworkWake
from uniover_agent.ports import (
    Clock,
    TvCertificateRefused,
    TvChannel,
    TvChannelError,
    TvDriver,
    TvNotPaired,
    TvPermissionNeeded,
    TvPortClosed,
    TvSendUncertain,
    TvUnreachable,
)

# Reexportados para manter a superfície pública do módulo.
__all__ = [
    "DEFAULT_POWER_OFF_CONFIRMATION_TIMEOUT_SECONDS",
    "DEFAULT_POWER_OFF_READ_TIMEOUT_SECONDS",
    "POWER_REPEAT_SECONDS",
    "SLEEP_SCREEN_UNBOUNDED_SECONDS",
    "TV_NOT_PAIRED",
    "TV_PERMISSION_NEEDED",
    "TV_UNREACHABLE",
    "PowerOffResult",
    "PowerOnResult",
    "SessionState",
    "TvSessionError",
]

_log = logging.getLogger(__name__)

_T = TypeVar("_T")


@runtime_checkable
class ReportsOpenSteps(Protocol):
    """Driver que mede cada passo da própria abertura (a Samsung), para o registro."""

    @property
    def open_steps(self) -> tuple[tuple[str, float], ...]:
        """Nome fixo e segundos de cada passo da última abertura; nunca endereço nem segredo."""
        ...


def _open_steps_text(
    elapsed: float,
    attempts: int,
    before: float,
    network: float,
    steps: tuple[tuple[str, float], ...],
) -> str:
    """Os passos em ms. `anteriores` são as tentativas sem resposta e as esperas entre elas, e
    `outros`, o que nenhum passo mediu: a soma dos tempos é o total da abertura."""
    timed = [("anteriores", before), ("rede", network), *steps]
    rest = max(0.0, elapsed - sum(seconds for _, seconds in timed))
    parts = [f"{name}={seconds * 1000:.0f}" for name, seconds in [*timed, ("outros", rest)]]
    return " ".join([f"tentativas={attempts}", *parts])


class TvSessionManager:
    def __init__(  # noqa: PLR0913, PLR0915 - limites, injeções e estado da sessão ficam juntos
        self,
        clock: Clock,
        remote: TvDriver,
        *,
        hibernate_seconds: float = DEFAULT_HIBERNATE_SECONDS,
        backoff: tuple[float, ...] = DEFAULT_BACKOFF,
        poll_seconds: float = DEFAULT_POLL_SECONDS,
        liveness: Callable[[], Awaitable[bool]] | None = None,
        retry_steps: tuple[float, ...] = DEFAULT_RETRY_STEPS,
        jitter: float = DEFAULT_JITTER,
        rng: Callable[[], float] = random.random,
        wake_on_lan: Callable[[], Awaitable[bool]] | None = None,
        volume_reader: Callable[[], Awaitable[int | None]] | None = None,
        offline_summary_seconds: float = OFFLINE_SUMMARY_SECONDS,
        power_reader: Callable[[], Awaitable[bool | None]] | None = None,
        standby_key: str | None = None,
        power_off_read_timeout_seconds: float = DEFAULT_POWER_OFF_READ_TIMEOUT_SECONDS,
        power_off_confirmation_timeout_seconds: float = (
            DEFAULT_POWER_OFF_CONFIRMATION_TIMEOUT_SECONDS
        ),
        power_on_settle_seconds: float = DEFAULT_POWER_ON_SETTLE_SECONDS,
        warm_timeout_seconds: float = DEFAULT_WARM_TIMEOUT_SECONDS,
        disconnect_timeout_seconds: float = DEFAULT_DISCONNECT_TIMEOUT_SECONDS,
        certificate_refusals_needed: int = DEFAULT_CERTIFICATE_REFUSALS_NEEDED,
        certificate_refusal_gap_seconds: float = DEFAULT_CERTIFICATE_REFUSAL_GAP_SECONDS,
        paired: bool = True,
        retry_uncertain_keys: bool = KEY_RETRY_UNCERTAIN,
        opening: OpeningFailures | None = None,
        pace: PowerPace | None = None,
    ) -> None:
        self._retry_uncertain_keys = retry_uncertain_keys
        self._clock = clock
        self._remote = remote
        self._hibernate_seconds = hibernate_seconds
        self._backoff = backoff
        self._poll_seconds = poll_seconds
        self._pace = pace or PowerPace()
        self._timings = PowerTimings(clock.monotonic)
        self._power_commands: list[Callable[[], None]] = []
        self._liveness = None if liveness is None else self._noting_network(liveness)
        self._wake_on_lan = wake_on_lan
        # Consulta de energia na hora, para o driver que só informa o estado ao abrir a sessão (a
        # Samsung). Sem ela vale o aviso que a TV empurra na conexão atual (a Android).
        self._power_reader = power_reader
        # A tecla do driver que põe a TV em espera sem ser interruptor (Android: `KEYCODE_SLEEP`).
        # Sem ela (Samsung) o desligamento só tem o `POWER`.
        self._standby_key = standby_key
        self._power_off_read_timeout_seconds = power_off_read_timeout_seconds
        self._power_off_confirmation_timeout_seconds = power_off_confirmation_timeout_seconds
        self._power_on_settle_seconds = power_on_settle_seconds
        self._certificate_refusals_needed = certificate_refusals_needed
        self._certificate_refusal_gap_seconds = certificate_refusal_gap_seconds
        self._remote_drop_expected = 0
        self._opening = opening or OpeningFailures()
        self._offline_backoff = OfflineBackoff(
            clock,
            self._opening,
            retry_steps=retry_steps,
            jitter=jitter,
            rng=rng,
            offline_summary_seconds=offline_summary_seconds,
        )
        self._warm_timeout_seconds = warm_timeout_seconds
        # O aviso de energia só vale na conexão que o recebeu: o contador sobe a cada abertura e
        # um aviso de sessão antiga nunca autoriza uma tecla que pode religar a TV.
        self._connection_generation = 0
        self._power_generation: int | None = None
        self._power_sequence = 0
        self._volume_readback = VolumeReadback(
            clock, volume_reader, is_hot=self._is_hot, on_level=self._on_volume, spawn=self._spawn
        )
        self._channels = SessionChannels(
            remote, disconnect_timeout_seconds=disconnect_timeout_seconds
        )
        self._state = SessionState.HIBERNATING
        # Sem pareamento nenhum não há sessão dormindo: o app já nasce oferecendo parear.
        self._connection: Connection = "hibernating" if paired else "not_paired"
        # A TV não respondeu à primeira tentativa de uma abertura que um comando espera (ele a
        # pediu ou aguarda a que outro, como o `wake`, já começou): é o "TV ligando" que a tela
        # mostra no lugar de um erro. Ver `_warm` e `_ensure_hot`.
        self._waking = False
        # A abertura em curso já teve uma tentativa sem resposta; quantos comandos esperam por ela.
        self._open_failed_once = False
        # A única reabertura sozinha, quando a TV volta (ver `_reconnect`).
        self._reconnect_task: asyncio.Task[None] | None = None
        self._last_probe: TvProbeResult | None = None
        # Conferências e leituras de energia seguidas sem resposta da TV.
        self._silent_reads = 0
        self._interactive_waiters = 0
        self._power: bool | None = None
        self._volume: int | None = None
        self._remote_volume_seen = False
        self._app: str | None = None
        self._last_activity = clock.monotonic()
        # O último uso de verdade (comando, toque na tela do controle): ao contrário de
        # `_last_activity`, não nasce com a sessão e não é renovado pela reabertura sozinha.
        self._last_use_at: float | None = None
        # O modo foco só segura a sessão enquanto a mídia está comprovadamente tocando. Não renova
        # atividade: ao sair, a sessão volta a obedecer o mesmo relógio de antes.
        self._keep_hot = False
        # Serializa abrir e fechar: dois comandos chegando juntos esperam o mesmo aquecimento.
        self._lock = asyncio.Lock()
        # `aclose` em curso: nada abre a sessão, e o canal que cai já estava sendo fechado.
        self._closing = False
        # Quando o último `POWER` chegou à TV (relógio monotônico) e a fila de quem o repete.
        self._power_sent_at: float | None = None
        self._network_wake = NetworkWake(clock)
        # Mandei `POWER` com a TV ligada: a próxima queda de rede é ela desligada, não rede lenta.
        self._expect_off = False
        self._power_lock = asyncio.Lock()
        self._presence = PresenceLog(clock)
        self._observed_power_mode: TvMode | None = None
        self._sleep_screen: _SleepScreen | None = None
        self._network_answered: bool | None = None
        self._probe: TvProbeResult | None = None
        # O `off` ou `standby` que a sessão aberta mostrava quando hibernou por ociosidade: hibernar
        # não prova que a TV ligou. Vale até uma sondagem ou uma abertura de sessão bem-sucedida.
        self._kept_mode: TvMode | None = None
        # Sobe a cada abertura de sessão e a cada mudança de conexão: uma sondagem começada antes
        # de a época mudar é anterior à sessão mais nova e não pode sobrescrevê-la.
        self._epoch = 0
        # A recuperação em segundo plano já reabriu a sessão e ninguém usou o controle desde então.
        self._reopened_unattended = False
        self._listeners: list[Callable[[TvState], None]] = []
        self._session_opening: list[Callable[[], None]] = []
        self._session_opened: list[Callable[[float], None]] = []
        self._wanted_unreachable: list[Callable[[], None]] = []
        self._repair_callbacks: list[tuple[Callable[[], None], Callable[[], None]]] = []
        self._last_emitted: TvState | None = None
        self._tasks: set[asyncio.Task[None]] = set()
        remote.on_power(self._on_power)
        remote.on_app(self._on_app)
        remote.on_volume(self._on_remote_volume)
        remote.on_available(self._on_available)

    # --- interface pública -------------------------------------------------------------------

    @property
    def state(self) -> SessionState:
        return self._state

    @property
    def epoch(self) -> int:
        """A época da sessão (ver `_epoch`); quem sonda a compara antes e depois da conferência."""
        return self._epoch

    @property
    def offline(self) -> bool:
        """A TV não atendeu à última abertura e o agente está esperando para tentar de novo."""
        return self._opening.offline_since is not None

    def snapshot(self) -> TvState:
        """O que se publica agora. `power` exige uma leitura da sessão quente atual."""
        state, _ = self._snapshot_with_mode_source()
        return state

    def _snapshot_with_mode_source(self) -> tuple[TvState, ModeSource | None]:
        power: Power = "unknown"
        if (
            self._connection == "hot"
            and self._power_generation == self._connection_generation
            and self._power is not None
        ):
            power = "on" if self._power else "off"
        # "Ligando" só enquanto a abertura que alguém pediu segue sem resposta da TV. Pareamento
        # pendente tem a vez: uma TV sem par não está ligando.
        opening = self._waking and self._state is SessionState.WARMING
        waking = opening and self._connection not in {"not_paired", "hot"}
        connection = self._connection
        mode, source = self._mode_with_source(power)
        if connection == "hibernating" and self._probe in {"unreachable", "unresponsive"}:
            connection = "disconnected"
        elif self._state is SessionState.HIBERNATING:
            match self._probe:
                case "off" | "standby" as reported:
                    # O REST da própria TV respondeu depois da última tentativa de controle. A
                    # conexão fica como está: o publicador só a mostra hibernando quando o `mode`
                    # também vai junto (sem ele, a API leria uma TV pronta).
                    mode = reported
                    source = ModeSource.REST_PROBE
                case None if connection == "hibernating" and self._kept_mode is not None:
                    mode = self._kept_mode
                    source = ModeSource.CONTROL_SESSION
        return TvState(power, self._volume, self._app, connection, waking, mode), source

    def note_probe(self, result: TvProbeResult | None, epoch: int | None = None) -> None:
        """Publica cada conferência do endereço. Uma sessão aberta já confirma a presença.

        `epoch`: a época da sessão quando a sondagem começou; se a sessão mudou até aqui (a
        aplicação roda depois, na thread da TV), a sondagem é antiga e não se aplica."""
        if epoch is not None and epoch != self._epoch:
            return
        if result in SILENT_PROBES and not self._silence_counts():
            return
        if result not in SILENT_PROBES:
            self._silent_reads = 0
        if self._connection != "hot" and result is not None:
            self._probe = result
            self._kept_mode = None
            if result != "reachable":
                self._sleep_screen = None
            if result == "unreachable":
                self._presence.note("unreachable", "a TV não atende no endereço configurado")
            elif result == "unresponsive":
                self._presence.note("unresponsive", "o controle da TV não respondeu à sondagem")
            elif result == "reachable" and self._connection in {"disconnected", "not_paired"}:
                self._presence.note("unresponsive", "a TV atende, mas o controle está indisponível")
            self._reopen_if_due(result)
        self._emit(probed=True)

    def _silence_counts(self) -> bool:
        """Uma resposta perdida não é a TV fora da rede, e a que está ligando se cala um tempo."""
        if self._network_wake.guarding(self._clock.monotonic()):
            return False
        self._silent_reads += 1
        return self._silent_reads >= self._pace.silent_reads

    def note_power_read(self, read: TvPowerRead, epoch: int) -> None:
        """O que o vigia da energia leu (`PowerWatch`), com a sessão aberta ou não.

        Nunca manda tecla nem renova a hibernação. `epoch`: a da sessão quando a leitura saiu; se
        ela mudou (outra leitura, uma tecla de energia, outra sessão), a resposta é velha.
        """
        if epoch != self._epoch or self._closing:
            return
        if read == "on":
            self._timings.mark("leu_ligada")
        elif read in {"off", "standby"}:
            self._timings.mark("leu_desligada")
        if self._connection == "hot":
            self._note_hot_read(read)
            return
        if read in SILENT_PROBES and self._state is not SessionState.HIBERNATING:
            return  # a abertura em curso diz por si se a TV atende
        returned = self._last_probe not in {None, "reachable"}
        self.note_probe("reachable" if read == "on" else read)
        lost = self._connection == "disconnected" and self._state is SessionState.HIBERNATING
        guarding = self._network_wake.guarding(self._clock.monotonic())
        if read == "on" and returned and lost and not guarding and not self._reopened_unattended:
            # Ligada pelo controle dela depois de sumir: sem a sessão o estado não a mostra ligada.
            self._start_reconnect(unattended=True)

    def _note_hot_read(self, read: TvPowerRead) -> None:
        if self._power_lock.locked():
            return  # o comando de energia em curso faz as próprias leituras
        if read in SILENT_PROBES:
            if self._silence_counts():
                self._spawn(self._drop_if_gone(self._epoch))
            return
        self._silent_reads = 0
        match read:
            case "on" if self.snapshot().power != "on":
                self._on_power(True)
            case "off" | "standby" as mode:
                self._spawn(self._close_turned_off(mode, self._epoch))

    async def _drop_if_gone(self, epoch: int) -> None:
        """A energia não se lê, com a sessão aberta: só a rede calada também prova que ela caiu."""
        if self._liveness is None or await self._liveness() or epoch != self._epoch:
            return
        self._channel_lost()

    async def _close_turned_off(self, mode: Literal["off", "standby"], epoch: int) -> None:
        """A TV foi desligada por fora: fecha a sessão já, e nada aqui a reabre.

        O estado sai uma vez, antes de fechar: o canal que cai com a sessão já dormindo não conta
        como queda, então a recuperação não entra.
        """
        async with self._lock:
            if epoch != self._epoch or not self._is_hot() or self._power_lock.locked():
                return
            self._state = SessionState.HIBERNATING
            self._last_probe = mode
            self._kept_mode = mode
            self._set_connection("hibernating")
            await self._channels.close()
        _log.info("a TV foi desligada; fechei a sessão")

    def _reopen_if_due(self, result: TvProbeResult) -> None:
        """A TV respondeu: o driver diz se falta reabrir (voltou, ou venceu uma conferência)."""
        returned = self._last_probe not in {None, "reachable"}
        self._last_probe = result
        remote = self._remote
        if (
            result == "reachable"
            and isinstance(remote, ReopensItself)
            and remote.reopen_due(returned=returned)
        ):
            self._start_reconnect(unattended=True)

    @property
    def presence(self) -> TvPresence | None:
        """A última observação da TV, com o instante e o motivo; `None` antes da primeira."""
        return self._presence.current

    def sleep_screen_opened(self, package: str, minutes: int | None) -> None:
        """O Modo Dormir abriu pelo ADB, inclusive enquanto o controle está hibernando.

        `minutes` é o prazo do pedido; sem ele (ou zero) vale até algo mostrar que a tela saiu,
        limitado a `SLEEP_SCREEN_UNBOUNDED_SECONDS`.
        """
        now = self._clock.monotonic()
        self._probe = None
        self._kept_mode = None
        self._epoch += 1
        until = now + (minutes * 60 if minutes else SLEEP_SCREEN_UNBOUNDED_SECONDS)
        self._sleep_screen = _SleepScreen(package, self._power_sent_at, until)
        self._emit()

    def sleep_screen_closed(self) -> None:
        if self._sleep_screen is not None:
            self._sleep_screen = None
            self._emit()

    @property
    def remote_volume_seen(self) -> bool:
        """O canal remoto informou um nível nesta conexão; leitura de reserva não conta."""
        return self._remote_volume_seen

    def subscribe(self, listener: Callable[[TvState], None]) -> None:
        """Avisa a cada mudança de estado publicável (chamada síncrona, no laço de eventos)."""
        self._listeners.append(listener)

    def on_session_opened(self, callback: Callable[[float], None]) -> None:
        """Avisa quando a TV acabou de responder e a sessão Remote v2 ficou pronta."""
        self._session_opened.append(callback)

    def on_session_opening(self, callback: Callable[[], None]) -> None:
        """Avisa antes de abrir os canais, quando os relatos da sessão anterior vencem."""
        self._session_opening.append(callback)

    def on_wanted_unreachable(self, callback: Callable[[], None]) -> None:
        """Avisa quando alguém pediu a TV (tecla, ou o app aberto pedindo para aquecer) e ela não
        atendeu: quem vigia o endereço da TV pode conferir e procurar já, sem esperar a cadência.
        A reabertura sozinha (`unattended`) não avisa: é o próprio vigia que a pede."""
        self._wanted_unreachable.append(callback)

    def on_power_command(self, callback: Callable[[], None]) -> None:
        """Avisa a cada pedido de ligar, desligar ou `POWER`: a energia da TV está para mudar."""
        self._power_commands.append(callback)

    def on_wake_failed(self, callback: Callable[[], None]) -> None:
        """Avisa quando o Wake-on-LAN saiu e a TV não respondeu dentro da espera."""
        self._network_wake.on_failed(callback)

    def on_needs_repair(
        self, callback: Callable[[], None], *, on_command: Callable[[], None] | None = None
    ) -> None:
        """Sinal para o vigia: a TV recusou a conexão (o serviço do controle pode ter morrido).

        Dispara uma vez por aquecimento, já na primeira recusa; o vigia confere as portas. Uma TV
        que simplesmente não responde (standby, sem rede) não dispara o sinal. Quando o aquecimento
        foi pedido por um comando do dono, `on_command` (se houver) é chamado no lugar de
        `callback`: só ele pode encurtar o descanso do vigia.
        """
        self._repair_callbacks.append((callback, on_command or callback))

    def add_channel(
        self, channel: TvChannel, *, required: bool = False, connect_on_warm: bool = True
    ) -> None:
        """Registra outro canal (ADB) para acompanhar a sessão.

        Canal opcional que falha ao abrir só vai para o log: o controle por teclas segue. Um canal
        adiado é fechado junto com a sessão, mas sua própria operação o abre quando precisar.
        """
        self._channels.add(channel, required=required, connect_on_warm=connect_on_warm)

    def set_volume_reader(self, reader: Callable[[], Awaitable[int | None]] | None) -> None:
        """Liga a leitura de volume depois da criação (a Android a lê pelo ADB em segundo plano)."""
        self._volume_readback.set_reader(reader)

    def touch(self, *, use: bool = True) -> None:
        """Renova o relógio de hibernação; com `use`, anota também que a TV foi usada de verdade."""
        self._last_activity = self._clock.monotonic()
        if use:
            self._last_use_at = self._last_activity

    def seconds_since_use(self) -> float | None:
        """Há quantos segundos a TV está em uso por aqui (0 enquanto o modo foco a segura aberta).

        Quem lê é a atualização do agente, que reinicia o processo e derruba o controle por alguns
        segundos: ela espera a TV ficar parada. O que conta como uso:

        - sim: comando de verdade (tecla, texto, app, desligar, ligar), e o modo foco, que só
          segura a sessão aberta enquanto a mídia comprovadamente toca;
        - não: a tela do controle aberta no app (o `wake` periódico só pré-aquece a sessão e nunca
          envia tecla, então uma tela esquecida aberta não pode adiar a atualização), a reabertura
          sozinha (`unattended`) e a recuperação em segundo plano quando a TV volta.

        `None`: nada a usou desde que o agente subiu."""
        if self._keep_hot:
            return 0.0
        if self._last_use_at is None:
            return None
        return max(0.0, self._clock.monotonic() - self._last_use_at)

    def mark_repairing(self) -> None:
        """O vigia assumiu: novos comandos devolvem `tv_unreachable` até `clear_repairing`."""
        if self._state is SessionState.REPAIRING:
            return
        self._state = SessionState.REPAIRING
        self._set_connection("disconnected")
        self._presence.note("unresponsive", "religando o controle da TV")

    def clear_repairing(self) -> None:
        """O vigia terminou: volta a dormir; o próximo comando abre a sessão do zero."""
        if self._state is not SessionState.REPAIRING:
            return
        self._state = SessionState.HIBERNATING
        self._set_connection("hibernating")

    async def send_key(
        self,
        key: str,
        direction: str = "SHORT",
        *,
        validate: Callable[[], None] | None = None,
        retry_uncertain: bool | None = None,
    ) -> bool:
        """Envia a tecla. `False` só para um `POWER` ignorado por repetir o anterior (ver
        `_send_power`): nada foi enviado, de propósito.

        `retry_uncertain=False`: se a queda foi já dentro do envio (`TvSendUncertain`), a tecla não
        é repetida e a incerteza sobe (`may_have_sent`): quem chama decide, porque a repetição de
        um `DEL` que já chegou apagaria um caractere a mais. Sem o argumento vale o padrão da
        sessão (`retry_uncertain_keys`): o Roku a desliga, pois um toque é uma tecla só."""
        if retry_uncertain is None:
            retry_uncertain = self._retry_uncertain_keys
        if key == POWER_KEY and direction == "SHORT":
            sent = await self._send_power(retry_uncertain)
            if sent:
                self._expire_sleep_screen()
            return sent
        if key in VOLUME_KEYS and direction in {"SHORT", "START_LONG"}:
            # O nível empurrado ao abrir a sessão não prova que a TV continuará avisando
            # depois das teclas. Faça isso antes do envio: o callback pode vir durante ele.
            self._remote_volume_seen = False
        await self._run(
            lambda remote: remote.send_key(key, direction),
            validate=validate,
            retry_uncertain=retry_uncertain,
        )
        if key in VOLUME_KEYS and direction in {"SHORT", "END_LONG"}:
            self._volume_readback.schedule()
        if key not in SLEEP_PASS_THROUGH_KEYS:
            self.sleep_screen_closed()
        return True

    async def send_edit_key(
        self, key: str, *, validate: Callable[[], None], retry_uncertain: bool = True
    ) -> None:
        """Entrega uma tecla de edição com a checagem de validade no próprio transporte."""
        await self._run(
            lambda remote: remote.send_key(key, before_send=validate),
            validate=validate,
            retry_uncertain=retry_uncertain,
        )
        self.sleep_screen_closed()

    async def power_off(self) -> PowerOffResult:
        """Desliga a TV só depois de ler que ela está ligada; nunca a liga.

        `POWER` é um interruptor. Por isso, aqui:

        * sem leitura fresca de "ligada" (ausente, velha, de outra conexão) a tecla não é enviada;
        * a tecla sai uma vez só, direto no driver: nem a repetição de `_run` depois de uma queda
          do canal nem outro pedido logo em seguida a reenviam;
        * a TV fora da rede é `offline` e nada é enviado: o Wake-on-LAN da tecla `POWER` comum
          aqui ligaria a TV, que é o contrário do pedido;
        * sem confirmação depois da tecla o resultado é `uncertain`, e a tecla não é repetida.
        """
        timing = self._begin_power("desligar a TV", goal=False)
        outcome = "erro"
        try:
            async with self._power_lock:
                result = await self._turn_off()
            outcome = result.value
            return result
        finally:
            self._timings.end(timing, outcome)

    async def _turn_off(self) -> PowerOffResult:
        """`power_off`, com a fila da energia já ganha."""
        self.touch()
        self._reopened_unattended = False
        now = self._clock.monotonic()
        if (early := await self._power_off_precheck(now)) is not None:
            return early
        sent_at = self._power_sent_at
        repeated = sent_at is not None and now - sent_at < POWER_REPEAT_SECONDS
        generation = self._connection_generation
        power = await self._read_power(generation)
        if power is None:
            return PowerOffResult.UNCERTAIN
        if not power:
            return PowerOffResult.ALREADY_OFF
        if repeated or generation != self._connection_generation or not self._is_hot():
            return PowerOffResult.UNCERTAIN
        return await self._press_power_once(generation)

    async def _power_off_precheck(self, now: float) -> PowerOffResult | None:
        """O que impede desligar antes de qualquer leitura; `None` quando a sessão está pronta."""
        if self._state is SessionState.REPAIRING or self._closing:
            return PowerOffResult.UNCERTAIN
        if self._network_wake.guarding(now):
            _log.info("a TV está ligando (Wake-on-LAN); desligar não enviou tecla nenhuma")
            return PowerOffResult.UNCERTAIN
        try:
            await self._ensure_hot()
        except TvSessionError as exc:
            blocked = exc.code in {TV_NOT_PAIRED, TV_PERMISSION_NEEDED}
            return PowerOffResult.FAILED if blocked else PowerOffResult.OFFLINE
        return None

    async def power_on(self) -> PowerOnResult:
        """Liga a TV a pedido de uma pessoa, pela rede ou com uma tecla.

        `POWER` é um interruptor em muitas TVs, então a tecla só sai com a TV lida como desligada na
        conexão atual, uma vez, e respeita as mesmas guardas de `_send_power`. Uma TV calada recebe
        o Wake-on-LAN já; a que se diz desligada, só se a sessão demora a abrir. Com o pacote fora a
        resposta não espera a TV: o resto segue em `_turn_on_after_wake`, e tecla e pacote nunca
        saem juntos. Nada no agente chama isto sozinho: só `tv.power.on.v1`.
        """
        timing = self._begin_power("ligar a TV", goal=True)
        outcome = "erro"
        try:
            async with self._power_lock:
                result = await self._turn_on(timing)
            outcome = result.value
            return result
        finally:
            # Com o pacote deste pedido fora, a linha sai quando a espera pela TV acabar.
            if not timing.following:
                self._timings.end(timing, outcome)

    async def _turn_on(self, timing: PowerTiming) -> PowerOnResult:
        """`power_on`, com a fila da energia já ganha."""
        self._raise_if_closing()
        self.touch()
        self._reopened_unattended = False
        if self._network_wake.guarding(self._clock.monotonic()):
            on = self.snapshot().power == "on"
            return PowerOnResult.ALREADY_ON if on else PowerOnResult.WAKING
        # Uma pessoa pediu: a espera entre as aberturas de uma TV calada não vale para ela.
        self._offline_backoff.end_wait()
        if not await self._open_to_turn_on(timing):
            return PowerOnResult.WAKING
        generation = self._connection_generation
        power = await self._read_power(generation)
        if power:
            return PowerOnResult.ALREADY_ON
        if power is None or not self._may_press_on(generation):
            return PowerOnResult.UNCERTAIN
        return await self._press_on_once()

    async def _open_to_turn_on(self, timing: PowerTiming) -> bool:
        """Abre a sessão para a tecla (`True`) ou manda o pacote no lugar dela (`False`)."""
        if self._is_hot() or self._wake_on_lan is None or self._liveness is None:
            await self._ensure_hot()
            return True
        answered, power = await self._first_answer(self._liveness)
        if not answered:
            try:
                await self._power_by_wake_on_lan(timing)
                return False
            except TvSessionError:
                # Sem pacote resta a sessão, se a TV só demorou a responder.
                if await self._network_wake.off_the_network(self._liveness):
                    raise
        # Em tarefa própria: cortar uma abertura no meio pode deixar um aviso na tela da TV.
        opening = self._spawn(self._ensure_hot())
        opening.add_done_callback(lambda task: task.cancelled() or task.exception())
        if self._power_reader is not None:
            await asyncio.wait({opening}, timeout=self._pace.open_before_packet_seconds)
        if self._wants_packet(opening) and await self._says_off(power):
            with contextlib.suppress(TvSessionError):
                await self._power_by_wake_on_lan(timing)
                return False
        await asyncio.wait({opening})
        self._raise_if_closing()
        opening.result()
        return True

    async def _first_answer(
        self, liveness: Callable[[], Awaitable[bool]]
    ) -> tuple[bool, bool | None]:
        """A TV dá algum sinal agora? `(respondeu, energia lida)`; o silêncio custa pouco tempo."""
        known_off = published_power(self.snapshot()) is False
        # A TV em standby há pouco ganha mais tempo: nela a tecla é mais rápida que o pacote.
        limit = self._pace.open_before_packet_seconds if known_off else 0.0
        limit = max(limit, POWER_ON_FIRST_ANSWER_SECONDS)
        alive = asyncio.ensure_future(liveness())
        power: bool | None = None
        try:
            async with asyncio.timeout(limit):
                if self._power_reader is not None:
                    power = await self._query_power(self._clock.monotonic() + limit)
                return power is not None or await asyncio.shield(alive), power
        except TimeoutError:
            return alive.done() and alive.result(), power
        finally:
            alive.cancel()
            await asyncio.gather(alive, return_exceptions=True)

    def _wants_packet(self, opening: asyncio.Task[None]) -> bool:
        """A sessão não abriu a tempo, ou não abriu porque a TV não a aceitou agora."""
        if self._power_reader is None or self._closing or opening.cancelled():
            return False
        if not opening.done():
            return True
        failed = opening.exception()
        return isinstance(failed, TvSessionError) and failed.code == TV_UNREACHABLE

    async def _says_off(self, before: bool | None) -> bool:
        """A TV se diz desligada agora; sem resposta nova, vale a leitura do começo do pedido."""
        now = await self._query_power(
            self._clock.monotonic() + self._power_off_read_timeout_seconds
        )
        return (before if now is None else now) is False

    def _may_press_on(self, generation: int) -> bool:
        """A leitura é da conexão atual, ainda aberta, e nenhum `POWER` saiu há pouco."""
        sent_at = self._power_sent_at
        repeated = sent_at is not None and self._clock.monotonic() - sent_at < POWER_REPEAT_SECONDS
        return not repeated and generation == self._connection_generation and self._is_hot()

    async def _press_on_once(self) -> PowerOnResult:
        """`POWER` uma vez, com a TV recém-lida como desligada, e a espera pela confirmação."""
        before = self._power_sequence
        if await self._tap_power() is False:
            raise TvSessionError(TV_UNREACHABLE, "o agente não conseguiu ligar a TV")
        self._expect_off = False
        if await self._confirm_on(before):
            return PowerOnResult.ON
        _log.info("POWER enviado, mas a TV não confirmou que ligou; não repito a tecla")
        return PowerOnResult.UNCERTAIN

    async def _turn_on_after_wake(self, first: bool) -> bool:
        """A TV voltou à rede: abre a sessão e, se ela segue desligada, aperta `POWER` uma vez.

        Há TV que sobe só a rede e deixa a tela apagada. O desfecho sai no estado publicado, que só
        diz "ligada" com a TV confirmando. `False`: a sessão não abriu ou caiu antes da tecla.
        """
        try:
            await self._open_after_wake(first)
        except TvSessionError as exc:
            return exc.code != TV_UNREACHABLE
        async with self._power_lock:
            generation = self._connection_generation
            until = self._clock.monotonic() + self._power_on_settle_seconds
            while (power := await self._read_power(generation)) is False:
                if self._clock.monotonic() >= until:
                    break
                await self._clock.sleep(
                    min(self._pace.settle_poll_seconds, until - self._clock.monotonic())
                )
            if power is False:
                if not self._may_press_on(generation):
                    return False
                try:
                    power = await self._press_on_once() is PowerOnResult.ON
                except TvSessionError as exc:
                    _log.warning("a TV voltou à rede desligada: %s", exc.message)
            elif power is None:
                _log.info("a TV voltou à rede sem dizer se ligou; nenhuma tecla foi enviada")
                return generation == self._connection_generation and self._is_hot()
            if power:
                _log.info("a TV confirmou que ligou depois do Wake-on-LAN")
            self._network_wake.finished()
            return True

    async def _confirm_on(self, sent_sequence: int) -> bool:
        """Depois da tecla: a TV avisou (ou respondeu) que está ligada, também numa sessão reaberta
        (há TV que derruba o canal enquanto liga)."""
        deadline = self._clock.monotonic() + self._power_off_confirmation_timeout_seconds
        step = self._confirm_step()
        while True:
            if self._power_reader is not None:
                if await self._query_power(deadline):
                    return True
            elif self._power and self._power_sequence > sent_sequence:
                return True
            remaining = deadline - self._clock.monotonic()
            if remaining <= 0:
                return False
            await self._clock.sleep(min(step, remaining))

    def _confirm_step(self) -> float:
        return self._pace.confirm_poll_seconds if self._power_reader else POWER_OFF_POLL_SECONDS

    async def _tap_power(self) -> bool | None:
        """Um `POWER` direto no driver, sem repetição. `None`: o canal caiu e ele pode ter chegado;
        `False`: o envio falhou."""
        # A leitura de antes da tecla já não vale: sem aviso novo da TV um pedido seguinte não pode
        # tomá-la por atual (a TV pode ter mudado sem avisar, e outra tecla desfaria a mudança).
        self._power_generation = None
        # Marcado antes do envio: se a tecla chegou mas a resposta se perdeu, um segundo pedido
        # logo depois também é tratado como repetição.
        self._power_sent_at = self._clock.monotonic()
        self._timings.mark("tecla")
        # Uma leitura que saiu antes da tecla não diz nada sobre depois dela.
        self._epoch += 1
        try:
            await self._remote.send_key(POWER_KEY, "SHORT")
        except TvChannelError:
            self._channel_lost()
            return None
        except Exception:
            _log.exception("falha ao enviar POWER")
            return False
        self._power_sent_at = self._clock.monotonic()
        return True

    async def _press_power_once(self, generation: int) -> PowerOffResult:
        before = self._power_sequence
        if not (sent := await self._tap_power()):
            return PowerOffResult.UNCERTAIN if sent is None else PowerOffResult.FAILED
        self._expect_off = True
        if await self._confirm_off(generation, before):
            return PowerOffResult.OFF
        if await self._standby_once(generation):
            return PowerOffResult.OFF
        _log.info("POWER enviado, mas a TV não confirmou o desligamento; não repito a tecla")
        return PowerOffResult.UNCERTAIN

    async def _standby_once(self, generation: int) -> bool:
        """Depois de um `POWER` sem efeito visível: a tecla de dormir, uma vez, na mesma conexão.

        Há TV que deixa de atender o `POWER` (nem o do controle físico) e segue ligada, avisando
        "ligada" pela sessão. A tecla de dormir não é interruptor: se o `POWER` chegou tarde e a
        TV já está desligando, ela não faz nada; por isso enviá-la não arrisca religar a TV. Só vale
        com a sessão desta mesma conexão ainda aberta (a TV seguiu ligada e na rede).
        """
        key = self._standby_key
        if key is None or generation != self._connection_generation or not self._is_hot():
            return False
        before = self._power_sequence
        _log.info("a TV não confirmou o POWER; envio a tecla de dormir (não liga a TV) uma vez")
        try:
            await self._remote.send_key(key, "SHORT")
        except TvChannelError:
            self._channel_lost()
            return False
        except Exception:
            _log.exception("falha ao enviar a tecla de dormir para desligar a TV")
            return False
        if await self._confirm_off(generation, before):
            _log.info("a TV dormiu com a tecla de dormir depois do POWER sem efeito")
            return True
        return False

    async def _read_power(self, generation: int) -> bool | None:
        """Energia agora, na conexão `generation`; `None` (nunca evidência) se não deu a tempo."""
        deadline = self._clock.monotonic() + self._power_off_read_timeout_seconds
        step = POWER_OFF_READER_POLL_SECONDS if self._power_reader else POWER_OFF_POLL_SECONDS
        while True:
            if self._power_reader is not None:
                reading = await self._query_power(deadline)
                if reading is not None:
                    return reading
            elif self._power_generation == generation and self._power is not None:
                return self._power
            remaining = deadline - self._clock.monotonic()
            if remaining <= 0 or generation != self._connection_generation or not self._is_hot():
                return None
            await self._clock.sleep(min(step, remaining))

    async def _confirm_off(self, generation: int, sent_sequence: int) -> bool:
        """Depois da tecla: a TV avisou (ou respondeu) que está desligada, ou saiu da rede."""
        deadline = self._clock.monotonic() + self._power_off_confirmation_timeout_seconds
        step = self._confirm_step()
        while True:
            if self._power_reader is not None:
                if await self._query_power(deadline) is False:
                    return True
            elif (
                self._power_generation == generation
                and self._power_sequence > sent_sequence
                and self._power is False
            ):
                return True
            if generation != self._connection_generation or not self._is_hot():
                return await self._tv_left_the_network()
            remaining = deadline - self._clock.monotonic()
            if remaining <= 0:
                return False
            await self._clock.sleep(min(step, remaining))

    async def _query_power(self, deadline: float) -> bool | None:
        """Uma consulta ao driver, limitada pelo tempo que resta; erro ou demora viram `None`."""
        assert self._power_reader is not None  # noqa: S101 - garantido pelos chamadores
        remaining = max(deadline - self._clock.monotonic(), POWER_OFF_POLL_SECONDS)
        try:
            reading = await asyncio.wait_for(self._power_reader(), remaining)
        except Exception as exc:
            _log.debug("energia da TV não lida (%s)", type(exc).__name__)
            return None
        if reading is not None:
            self._on_power(reading)
        return reading

    async def _tv_left_the_network(self) -> bool:
        """A sessão caiu depois da tecla: desligada se a rede também não atende (repetido)."""
        if self._liveness is None:
            return False
        for check in range(POWER_OFF_GONE_CHECKS):
            if await self._liveness():
                return False
            if check < POWER_OFF_GONE_CHECKS - 1:
                await self._clock.sleep(POWER_OFF_GONE_PAUSE_SECONDS)
        return True

    async def _send_power(self, retry_uncertain: bool = True) -> bool:
        """`POWER` com um toque só: repetido em `POWER_REPEAT_SECONDS` do anterior, não é enviado.

        O tempo conta da chegada à TV (e não do pedido): o pedido pode ter esperado a sessão abrir
        por quase meio minuto. Se o envio falha, nada é marcado e o dono pode tentar de novo.
        Pressão longa (`START_LONG` e `END_LONG`) é um gesto só em dois envios: não passa por aqui.

        Com a TV fora da rede e a última notícia dela sendo "desligada" (ou nenhuma), o pedido vira
        Wake-on-LAN, e por `WAKE_ON_LAN_GUARD_SECONDS` a tecla é recusada: a TV está ligando e a
        tecla, que é um interruptor, a desligaria.
        """
        before = published_power(self.snapshot())
        timing = self._begin_power("apertar POWER", goal=None if before is None else not before)
        outcome = "erro"
        try:
            sent = await self._send_power_once(timing, retry_uncertain)
            outcome = "enviado" if sent else "ignorado"
            return sent
        finally:
            if outcome != "enviado":
                self._timings.end(timing, outcome)
            elif not timing.following:
                self._timings.end_when_published(timing, outcome)

    async def _send_power_once(self, timing: PowerTiming, retry_uncertain: bool) -> bool:
        async with self._power_lock:
            now = self._clock.monotonic()
            sent_at = self._power_sent_at
            if sent_at is not None and now - sent_at < POWER_REPEAT_SECONDS:
                _log.info("POWER repetido logo após o anterior; não enviado para não religar a TV")
                return False
            if self._network_wake.guarding(now):
                _log.info("a TV está ligando (Wake-on-LAN); POWER não enviado para não desligá-la")
                return False
            if await self._should_wake_on_lan():
                await self._power_by_wake_on_lan(timing, turn_on=False)
            else:

                async def press(remote: TvDriver) -> None:
                    self._timings.mark("tecla")
                    self._epoch += 1
                    await remote.send_key(POWER_KEY, "SHORT")

                await self._run(press, retry_uncertain=retry_uncertain)
                self._expect_off = self._power is not False
            self._power_sent_at = self._clock.monotonic()
            return True

    def _may_be_off(self) -> bool:
        """A última notícia da TV não a dá por ligada (desligada, nenhuma, ou já está offline)."""
        return self._power is not True or self._expect_off or self.offline

    async def _should_wake_on_lan(self) -> bool:
        """`POWER` com a TV fora da rede: não há canal para a tecla, só o pacote de despertar.

        Só quando a TV pode mesmo estar desligada, e depois de repetir o teste de vida: uma rede
        lenta não pode virar "fora da rede" (a TV ligada seria atendida com um pacote e a tecla de
        desligar nunca sairia).
        """
        return self._may_be_off() and await self._off_the_network()

    async def _off_the_network(self) -> bool:
        """Sem sessão e sem resposta na rede, numa TV que o agente sabe acordar por ela."""
        if self._wake_on_lan is None or self._liveness is None or self._is_hot():
            return False
        return await self._network_wake.off_the_network(self._liveness)

    async def _power_by_wake_on_lan(self, timing: PowerTiming, *, turn_on: bool = True) -> None:
        """Manda o pacote mágico e devolve na hora; em segundo plano ele se repete até ela atender.

        Esperar a TV subir aqui seguraria a fila de comandos (a execução é em série) por até
        `WAKE_ON_LAN_WAIT_SECONDS`. Só `turn_on` (o pedido de ligar) pode apertar `POWER` depois, e
        com a TV lida como desligada; a tecla `POWER` que virou pacote só abre a sessão.
        """
        assert self._wake_on_lan is not None  # noqa: S101 - garantido pelos chamadores
        assert self._liveness is not None  # noqa: S101 - garantido pelos chamadores
        self.touch()
        await self._network_wake.send(self._wake_on_lan)
        self._timings.mark("pacote")
        self._expect_off = False
        answered = self._turn_on_after_wake if turn_on else self._warm_after_wake
        timing.following = True
        follow = partial(
            self._network_wake.follow,
            self._wake_on_lan,
            self._liveness,
            answered,
            check_now=turn_on,
        )
        self._spawn(self._follow_wake(follow, timing))

    async def _follow_wake(
        self, follow: Callable[[], Awaitable[None]], timing: PowerTiming
    ) -> None:
        try:
            await follow()
        finally:
            on = published_power(self.snapshot())
            self._timings.end(timing, "on" if on else "sem_confirmar")

    def _begin_power(self, action: str, *, goal: bool | None) -> PowerTiming:
        timing = self._timings.begin(action, goal)
        if self._is_hot():
            self._timings.mark("sessao")
        for callback in self._power_commands:
            try:
                callback()
            except Exception:
                _log.exception("falha no aviso de comando de energia da TV")
        return timing

    def _noting_network(
        self, liveness: Callable[[], Awaitable[bool]]
    ) -> Callable[[], Awaitable[bool]]:
        async def alive() -> bool:
            answered = await liveness()
            if answered:
                self._timings.mark("rede")
            return answered

        return alive

    async def _open_after_wake(self, first: bool) -> None:
        if first:
            # A espera crescente era da TV calada; daqui em diante ela dita o ritmo das aberturas.
            self._offline_backoff.reset()
        await self._ensure_hot(interactive=False)

    async def _warm_after_wake(self, first: bool) -> bool:
        try:
            await self._open_after_wake(first)
        except TvSessionError:
            # A TV ligou; abrir a sessão fica para o próximo comando.
            _log.debug("a TV ligou, mas a sessão ainda não abriu")
        return True

    async def launch_link(self, link: str) -> None:
        await self._run(lambda remote: remote.launch_link(link))
        self.sleep_screen_closed()

    async def send_text(self, text: str, *, validate: Callable[[], None] | None = None) -> None:
        """Insere o trecho no campo em foco da TV; não substitui o conteúdo."""
        await self._run(
            lambda remote: remote.send_text(text, before_send=validate),
            validate=validate,
            retry_uncertain=False,
        )
        self.sleep_screen_closed()

    async def wake(self) -> None:
        """Pré-aquece: abre a sessão (se preciso) e renova o relógio.

        Nunca envia tecla (nem `POWER`, nem a que acorda a TV): o app pede isto de tempos em tempos
        enquanto a tela do controle está aberta, inclusive com a TV recém-desligada, e uma tecla
        aqui a ligaria de volta. Abrir a sessão só troca a configuração do protocolo com a TV.
        """
        # Mantém a sessão aberta (relógio de hibernação), mas não conta como uso da TV.
        self.touch(use=False)
        self._reopened_unattended = False
        await self._ensure_hot(interactive=False)

    async def reopen_unattended(self) -> None:
        """A TV voltou (porta atendendo, controle religado): reabre a sessão para mostrar o estado.

        Nunca envia tecla e não conta como uso: não renova a hibernação, não zera a guarda de
        reabertura sozinha nem dispara a limpeza e a leitura de volume de uma abertura de verdade.
        Se a TV já derrubou uma sessão reaberta sozinha sem ninguém usá-la, não insiste.
        """
        if self._reopened_unattended:
            return
        self._offline_backoff.reset()
        was_hot = self._is_hot()
        await self._ensure_hot(interactive=False, unattended=True)
        if not was_hot:
            self._reopened_unattended = True

    def expect_remote_drop(self) -> None:
        """Uma operação pesada pelo ADB vai começar e pode derrubar o serviço do controle."""
        self._remote_drop_expected += 1

    def settle_remote_drop(self) -> None:
        """A operação acabou: se o controle não está de pé, arma o vigia sem esperar um comando.

        Só avisa; quem confere as portas e religa é o vigia (sem tecla), e ele não age se o serviço
        está de pé ou a TV nem está na rede.
        """
        if not self._remote_drop_expected:
            return
        # Contador, não marca: com duas operações em andamento só a última a terminar confere.
        self._remote_drop_expected -= 1
        if self._remote_drop_expected:
            return
        if self._state is SessionState.HOT and self._remote.connected:
            return
        self._signal_needs_repair()

    async def while_closed(self, action: Callable[[], Awaitable[_T]]) -> _T:
        """Roda `action` com a sessão fechada e sem que outro comando a reabra enquanto isso.

        O gerenciador é o único dono do canal da TV: quem precisa falar com ela fora da sessão (o
        pedido de permissão) passa por aqui. A sessão fica dormindo; o próximo comando a reabre.
        """
        async with self._lock:
            # Antes de fechar, como em `hibernate_if_idle`: o canal que cai aqui não dispara a
            # recuperação e um comando espera o lock em vez de usar um canal meio fechado.
            if self._state is not SessionState.REPAIRING:
                self._state = SessionState.HIBERNATING
            try:
                await self._channels.close()
            finally:
                if self._state is not SessionState.REPAIRING:
                    self._set_connection("hibernating")
            return await action()

    async def permission_granted(self) -> None:
        """A TV aceitou o UniOver: reabre a sessão sem tecla, para o controle voltar sozinho."""
        self._reopened_unattended = False
        try:
            await self.reopen_unattended()
        except TvSessionError as exc:
            _log.info("a TV aceitou o UniOver; a sessão não abriu (%s)", exc.code)

    async def pairing_done(self) -> None:
        """O pareamento pedido pelo app deu certo: reabre a sessão para ver se a TV aceita.

        Só uma sessão aberta de verdade (ou um pareamento que a TV aceitou) tira o estado
        `not_paired`. Logo depois de a TV aceitar o par, uma recusa do certificado vale na hora
        (não espera três): o pareamento não pegou e o estado continua `not_paired`. TV sem
        resposta (desligada, rede lenta) não desfaz o pareamento: o estado vira `disconnected`.
        A abertura é sem ninguém usando o controle (não conta como uso: não renova a hibernação
        nem dispara a limpeza ou a leitura de volume) e nunca envia tecla. Levanta
        `TvSessionError` quando a sessão não abriu; com `TV_NOT_PAIRED` o par foi recusado.
        """
        self._offline_backoff.reset()
        # A próxima recusa conta como confirmada: a TV acabou de aceitar o par, não está só ocupada.
        self._opening.certificate_refusals = self._certificate_refusals_needed - 1
        self._opening.last_certificate_refusal_at = None
        try:
            await self._ensure_hot(interactive=False, unattended=True)
        except TvSessionError as exc:
            if exc.code != TV_NOT_PAIRED and self._connection == "not_paired":
                # O pareamento pegou; a TV só não respondeu agora.
                self._connection = "disconnected"
                self._emit()
            raise

    async def hibernate_if_idle(self) -> bool:
        """Fecha os canais se passou o tempo sem comando; devolve se hibernou."""
        if self._state is not SessionState.HOT or not self._is_idle() or self._keep_hot:
            return False
        async with self._lock:
            # Reconfere dentro do lock: um comando pode ter chegado enquanto se esperava.
            if self._state is not SessionState.HOT or not self._is_idle() or self._keep_hot:
                return False
            # A leitura de energia desta conexão, inclusive a que chegar enquanto os canais
            # fecham, é a última prova: sem ela, o `off` e o `standby` se perderiam ao hibernar.
            generation = self._connection_generation
            self._state = SessionState.HIBERNATING
            try:
                await self._channels.close()
            finally:
                if self._state is not SessionState.REPAIRING:
                    self._kept_mode = self._session_power_mode(generation)
                    self._set_connection("hibernating")
            _log.info("TV hibernada depois de %.0f s sem uso", self._hibernate_seconds)
            return True

    def set_keep_hot(self, keep_hot: bool) -> None:
        """Impede temporariamente a hibernação, sem abrir sessão nem enviar tecla."""
        self._keep_hot = keep_hot

    async def watch(self) -> None:
        """Laço de fundo: confere a inatividade até ser cancelado."""
        while True:
            await self._clock.sleep(self._poll_seconds)
            try:
                await self.hibernate_if_idle()
                self._expire_sleep_screen()
                self._timings.expire()
            except Exception:
                # Sem este `try`, a falha matava o laço em silêncio e a TV nunca mais hibernava.
                _log.exception("falha ao conferir a hibernação da sessão com a TV; sigo vigiando")

    async def aclose(self) -> None:
        """Encerramento do agente: cancela o que estiver em segundo plano e fecha os canais."""
        self._closing = True
        try:
            tasks = list(self._tasks)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            async with self._lock:
                try:
                    await self._channels.close()
                finally:
                    # Também no cancelamento: um canal meio fechado não pode seguir como quente.
                    if self._state is not SessionState.REPAIRING:
                        self._state = SessionState.HIBERNATING
                        self._set_connection("hibernating")
        finally:
            self._closing = False

    async def settle(self) -> None:
        """Espera as recuperações em segundo plano terminarem (testes e encerramento)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)
            # Cede a vez: o `discard` de quem já terminou roda como callback do laço.
            await asyncio.sleep(0)

    # --- comandos ----------------------------------------------------------------------------

    async def _run(
        self,
        action: Callable[[TvDriver], Awaitable[None]],
        *,
        validate: Callable[[], None] | None = None,
        retry_uncertain: bool = True,
    ) -> None:
        self.touch()
        self._reopened_unattended = False
        if validate is not None:
            validate()
        try:
            await self._ensure_hot()
        except TvSessionError:
            if validate is not None:
                validate()
            raise
        try:
            if validate is not None:
                validate()
            await action(self._remote)
        except TvChannelError as exc:
            self._channel_lost()
            # Se a primeira tentativa pode ter chegado à TV, a falha final diz isso a quem chamou.
            sent = isinstance(exc, TvSendUncertain)
            if sent and not retry_uncertain:
                raise TvSessionError(TV_UNREACHABLE, str(exc), may_have_sent=True) from None
            _log.info("canal da TV caiu durante o comando (%s); reabrindo", exc)
            try:
                try:
                    await self._ensure_hot()
                except TvSessionError:
                    if validate is not None:
                        validate()
                    raise
                try:
                    if validate is not None:
                        validate()
                    await action(self._remote)
                except TvChannelError as again:
                    sent = sent or isinstance(again, TvSendUncertain)
                    raise TvSessionError(TV_UNREACHABLE, str(again), may_have_sent=sent) from None
            except TvSessionError as failed:
                failed.may_have_sent = failed.may_have_sent or sent
                raise

    def _is_idle(self) -> bool:
        return self._clock.monotonic() - self._last_activity >= self._hibernate_seconds

    def _is_hot(self) -> bool:
        return self._state is SessionState.HOT and self._channels.connected

    def _raise_if_repairing(self) -> None:
        if self._state is SessionState.REPAIRING:
            raise TvSessionError(TV_UNREACHABLE, "religando o controle da TV; tente em instantes")

    def _raise_if_closing(self) -> None:
        if self._closing:
            raise TvSessionError(TV_UNREACHABLE, "encerrando o controle da TV; tente em instantes")

    # --- abertura e fechamento ---------------------------------------------------------------

    async def _ensure_hot(
        self, *, interactive: bool = True, unattended: bool = False, reconnect: bool = False
    ) -> None:
        """Garante a sessão aberta.

        `interactive`: há alguém esperando (uma tecla, não o pré-aquecimento nem a recuperação em
        segundo plano), então a espera da TV offline pode ser furada, mas nunca antes de
        `COMMAND_RETRY_FLOOR_SECONDS` da última tentativa. `reconnect`: é a própria reabertura em
        segundo plano, cujo ritmo é o do driver.
        """
        self._raise_if_repairing()
        self._raise_if_closing()
        if self._is_hot():
            return
        # Outra abertura em curso (o `wake` do app, por exemplo): este comando espera por ela, e se
        # a TV já não respondeu à primeira tentativa, quem espera vê "TV ligando".
        waiting = interactive and self._lock.locked()
        if waiting:
            self._interactive_waiters += 1
            if self._open_failed_once and self._state is SessionState.WARMING:
                self._begin_waking()
        try:
            await self._open_locked(
                interactive=interactive, unattended=unattended, reconnect=reconnect
            )
        except TvSessionError as exc:
            if exc.code == TV_UNREACHABLE and not unattended:
                self._signal_wanted_unreachable()
            raise
        finally:
            if waiting:
                self._interactive_waiters -= 1

    async def _open_locked(self, *, interactive: bool, unattended: bool, reconnect: bool) -> None:
        async with self._lock:
            self._raise_if_repairing()
            if self._is_hot():
                return
            if not reconnect:
                self._offline_backoff.raise_if_cooling_down(interactive=interactive)
            self._open_failed_once = False
            timed_out = False
            try:
                try:
                    async with asyncio.timeout(self._warm_timeout_seconds):
                        await self._warm(
                            interactive=interactive, unattended=unattended, reconnect=reconnect
                        )
                except TimeoutError:
                    timed_out = True
                    # Conta como TV sem resposta: entra na espera crescente em vez de a próxima
                    # tentativa vir logo em seguida.
                    self._offline_backoff.note_unreachable("o controle da TV não respondeu a tempo")
                    self._report_no_answer()
                    raise TvSessionError(
                        TV_UNREACHABLE, "a TV demorou para responder ao controle"
                    ) from None
            except BaseException:
                # Cancelamento ou erro inesperado no meio do aquecimento: não deixa `WARMING` preso.
                if self._state is SessionState.WARMING:
                    await asyncio.shield(self._channels.close())
                    self._state = SessionState.HIBERNATING
                    self._set_connection("disconnected", probed=timed_out)
                raise
            finally:
                # Abriu, desistiu ou foi cortada: a TV deixou de estar "ligando".
                self._open_failed_once = False
                self._end_waking()

    def _begin_waking(self) -> None:
        if not self._waking:
            self._waking = True
            self._emit()

    def _end_waking(self) -> None:
        if self._waking:
            self._waking = False
            self._emit()

    async def _warm(
        self, *, interactive: bool = False, unattended: bool = False, reconnect: bool = False
    ) -> None:
        """Abre os canais; chamada com o lock.

        Com a TV até agora bem, tenta algumas vezes com espera curta (1, 2 e 4 s): ela pode estar só
        acordando. Já offline, uma única tentativa por passo da espera crescente.
        """
        self._state = SessionState.WARMING
        started = self._clock.monotonic()
        quick = self._opening.offline_since is None and not reconnect
        delays: list[float | None] = [*self._backoff, None] if quick else [None]
        signaled = False
        for attempt, step in enumerate(delays, start=1):
            before = self._clock.monotonic() - started
            try:
                network = await self._attempt()
            except TvPermissionNeeded as exc:
                await self._give_up(TV_PERMISSION_NEEDED, str(exc))
            except TvNotPaired as exc:
                await self._give_up(TV_NOT_PAIRED, str(exc))
            except TvUnreachable as exc:
                self._report_no_answer()
                if not signaled and isinstance(exc, TvPortClosed):
                    # Porta recusada (serviço morto) já na primeira falha: o vigia ganha a janela
                    # das esperas para agir. Sem resposta nenhuma é a TV em standby: não é reparo.
                    signaled = True
                    self._signal_needs_repair(from_command=interactive)
                delay = step
                if delay is None:
                    await self._give_up(TV_UNREACHABLE, str(exc))
                _log.debug("TV não respondeu (tentativa %d): %s", attempt, exc)
                self._open_failed_once = True
                if interactive or self._interactive_waiters:
                    # Um comando espera por esta abertura e a TV ainda não atendeu: está ligando.
                    # Só agora, e não ao começar: a volta da hibernação leva menos de um segundo e
                    # piscaria "TV ligando" a cada toque.
                    self._begin_waking()
                await self._clock.sleep(delay)
                self._raise_if_repairing()
            else:
                break
        if self._state is SessionState.REPAIRING:
            # O vigia assumiu durante a abertura: não se mantém uma sessão que ele vai refazer.
            await self._channels.close()
            self._raise_if_repairing()
        elapsed = self._clock.monotonic() - started
        self._log_opened(elapsed, attempt, before, network)
        self._offline_backoff.note_online()
        self._state = SessionState.HOT
        self._timings.mark("sessao")
        self._set_connection("hot")
        if unattended:
            # Reabertura sem ninguém ter pedido: só mostra o estado. Não conta como uso (a sessão
            # hiberna no prazo de sempre), nem como abertura para a limpeza e a leitura de volume.
            return
        # Aberta por um comando conta como uso; a abertura do `wake` e a recuperação em segundo
        # plano (`interactive` falso) só renovam a hibernação.
        self.touch(use=interactive)
        for callback in self._session_opened:
            try:
                callback(elapsed)
            except Exception:
                _log.exception("falha no aviso de sessão da TV")
        # Uma leitura ao abrir a sessão: o contador já aparece antes de qualquer tecla de volume.
        self._volume_readback.schedule()

    def _log_opened(self, elapsed: float, attempts: int, before: float, network: float) -> None:
        _log.info("sessão da TV aberta em %.2f s", elapsed)
        if isinstance(self._remote, ReportsOpenSteps):
            _log.info(
                "etapas da abertura da TV em ms: %s",
                _open_steps_text(elapsed, attempts, before, network, self._remote.open_steps),
            )

    async def _attempt(self) -> float:
        """Uma tentativa: o teste de vida primeiro e o WebSocket só se alguém atende.

        Devolve quantos segundos o teste de vida levou."""
        started = self._clock.monotonic()
        self._opening.last_attempt_at = started
        self._network_answered = None
        if self._liveness is not None:
            self._network_answered = await self._liveness()
            if not self._network_answered:
                raise TvUnreachable("a TV não atende na rede")
        network = self._clock.monotonic() - started
        try:
            await self._open_channels()
        except TvCertificateRefused as exc:
            if self._certificate_refusal_confirmed():
                raise
            # Ainda pode ser passageiro: segue como TV sem resposta, com a espera crescente.
            raise TvUnreachable(
                "a TV recusou o certificado; confirmo antes de pedir pareamento"
            ) from exc
        except TvUnreachable:
            self._opening.certificate_refusals = 0
            raise
        self._opening.certificate_refusals = 0
        return network

    def _certificate_refusal_confirmed(self) -> bool:
        """Conta a recusa (se passou o intervalo da anterior); diz se já se repetiu o bastante."""
        now = self._clock.monotonic()
        last = self._opening.last_certificate_refusal_at
        if last is None or now - last >= self._certificate_refusal_gap_seconds:
            self._opening.certificate_refusals += 1
            self._opening.last_certificate_refusal_at = now
        return self._opening.certificate_refusals >= self._certificate_refusals_needed

    async def _open_channels(self) -> None:
        self._connection_generation += 1
        self._epoch += 1
        self._remote_volume_seen = False
        for callback in self._session_opening:
            try:
                callback()
            except Exception:
                _log.exception("falha no aviso de abertura da sessão da TV")
        await self._channels.open()

    async def _give_up(self, code: str, message: str) -> NoReturn:
        await self._channels.close()
        if self._state is not SessionState.REPAIRING:
            self._state = SessionState.HIBERNATING
            self._set_connection(
                "not_paired" if code == TV_NOT_PAIRED else "disconnected", probed=True
            )
        self._raise_if_repairing()
        if code == TV_UNREACHABLE:
            self._offline_backoff.note_unreachable(message)
        else:
            _log.warning("sessão da TV não abriu (%s): %s", code, message)
            blocked = "pareamento" if code == TV_NOT_PAIRED else "permissão"
            self._presence.note("unresponsive", f"a TV pede {blocked}")
        hints = {
            TV_NOT_PAIRED: "a TV ainda não foi pareada; rode `uniover-agent tv-pair`",
            TV_PERMISSION_NEEDED: "a TV pediu a permissão do UniOver de novo; peça-a pelo app",
        }
        hint = hints.get(code, "a TV não respondeu ao controle remoto")
        raise TvSessionError(code, hint)

    def _signal_wanted_unreachable(self) -> None:
        for callback in self._wanted_unreachable:
            try:
                callback()
            except Exception:
                _log.exception("falha no aviso de TV sem resposta")

    def _signal_needs_repair(self, *, from_command: bool = False) -> None:
        for automatic, command in self._repair_callbacks:
            try:
                (command if from_command else automatic)()
            except Exception:
                _log.exception("falha no aviso de reparo da TV")

    # --- queda do canal e recuperação em segundo plano ----------------------------------------

    def _channel_lost(self) -> None:
        """O canal fechou sem o agente pedir (a TV derrubou o serviço, a rede piscou)."""
        if self._state is not SessionState.HOT or self._closing:
            return
        self._state = SessionState.HIBERNATING
        self._set_connection("disconnected")
        self._presence.note("unresponsive", "o canal com a TV caiu")
        self._spawn(self._recover())

    async def _recover(self) -> None:
        # Também é o caminho de uma TV recém-desligada (o standby derruba a sessão): reabre, com a
        # espera de sempre, e nunca envia tecla. Se a TV não responde, desiste.
        if self._state is not SessionState.HIBERNATING:
            return
        if self._is_idle():
            # Ninguém usa há tempo demais: dormir sai mais barato do que reabrir para nada.
            async with self._lock:
                if self._state is SessionState.HIBERNATING:
                    await self._channels.close()
                    self._set_connection("hibernating")
            return
        if self._reopened_unattended:
            # A TV aceitou a sessão que reabri sozinho e a derrubou de novo, sem ninguém ter usado o
            # controle: insistir viraria um laço de aberturas (uma TV em standby pode fazer isso).
            # A sessão fica fechada e o próximo comando ou aquecimento a reabre.
            _log.info("a TV derrubou de novo a sessão reaberta sozinha; espero o próximo uso")
            async with self._lock:
                if self._state is SessionState.HIBERNATING:
                    await self._channels.close()
            return
        try:
            await self._ensure_hot(interactive=False)
        except TvSessionError as exc:
            _log.info("TV não voltou sozinha: %s", exc.message)
        else:
            self._reopened_unattended = True

    def _start_reconnect(self, *, unattended: bool) -> None:
        if self._reconnect_task is None or self._reconnect_task.done():
            self._reconnect_task = self._spawn(self._reconnect(unattended=unattended))

    async def _reconnect(self, *, unattended: bool) -> None:
        """Reabre a sessão uma vez, quando a TV volta: nunca envia tecla nem repete por conta
        própria (cada abertura pode ser a que faz a TV perguntar)."""
        try:
            await self._ensure_hot(interactive=False, unattended=unattended, reconnect=True)
        except TvSessionError as exc:
            _log.info("a TV ainda não reabriu: %s", exc.message)

    def _spawn(self, coroutine: Coroutine[Any, Any, None]) -> asyncio.Task[None]:
        task = asyncio.get_running_loop().create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    # --- presença e modo da TV ----------------------------------------------------------------

    def _session_power_mode(self, generation: int) -> TvMode | None:
        """`off` ou `standby` lido na conexão `generation`; `None` se ligada ou sem leitura."""
        if self._power_generation != generation or self._power is not False:
            return None
        return self._observed_power_mode or "off"

    def _mode_with_source(self, power: Power) -> tuple[TvMode | None, ModeSource | None]:
        """Energia da sessão atual ou a tela que o ADB abriu."""
        if power == "off":
            return self._observed_power_mode or "off", ModeSource.CONTROL_SESSION
        if self._sleep_screen_active():
            return "sleep", ModeSource.ADB_OPEN
        return None, None

    def _sleep_screen_active(self) -> bool:
        screen = self._sleep_screen
        if screen is None:
            return False
        if screen.until is not None and self._clock.monotonic() >= screen.until:
            return False
        # Uma tecla de energia depois da abertura fecha a tela preta.
        return self._power_sent_at == screen.power_sent_at

    def _expire_sleep_screen(self) -> None:
        if not self._sleep_screen_active():
            self.sleep_screen_closed()

    def _report_no_answer(self) -> None:
        """Uma abertura falhou. Só uma leitura da TV confirma o modo de energia."""
        if self._network_answered is not False:
            self._presence.note("unresponsive", "o controle da TV não respondeu")
        else:
            self._presence.note("unreachable", "a TV não atende na rede")

    # --- estado empurrado pela TV -------------------------------------------------------------

    def _on_power(self, is_on: bool) -> None:
        same_off = self._power is False and self._power_generation == self._connection_generation
        if not is_on or same_off:
            self._sleep_screen = None
        remote = self._remote
        if is_on or not isinstance(remote, ReportsPowerMode):
            self._observed_power_mode = None
        elif remote.power_mode is not None:
            self._observed_power_mode = remote.power_mode
        elif not same_off:
            # Um desligado sem detalhe na mesma sequência não desfaz o `standby` já informado.
            self._observed_power_mode = None
        self._power = is_on
        self._power_generation = self._connection_generation
        self._power_sequence += 1
        # Uma leitura que já tinha saído é mais velha do que esta.
        self._epoch += 1
        self._timings.mark("leu_ligada" if is_on else "leu_desligada")
        if is_on:
            self._expect_off = False
        self._emit()

    def _on_app(self, app: str) -> None:
        self._app = app or None
        if self._sleep_screen is not None and self._app != self._sleep_screen.package:
            self._sleep_screen = None
        self._emit()

    def _on_volume(self, level: int) -> None:
        self._volume = max(0, min(100, level))
        self._emit()

    def _on_remote_volume(self, level: int) -> None:
        self._remote_volume_seen = True
        self._on_volume(level)

    def _on_available(self, available: bool) -> None:
        if not available:
            self._channel_lost()

    def _set_connection(self, connection: Connection, *, probed: bool = False) -> None:
        self._probe = None
        self._epoch += 1
        if connection != "hibernating":
            # Sessão aberta ou falha de abertura são provas novas: o modo guardado não vale mais.
            self._kept_mode = None
        if connection in {"disconnected", "not_paired"}:
            self._sleep_screen = None
        # `not_paired` só sai quando algo prova o pareamento: uma sessão aberta ("hot") ou um
        # pareamento novo (`pairing_done`). Reparo, hibernação, TV em standby e rede caída não
        # provam nada, e sobrescrevê-lo mostraria "conectada" para uma TV que ainda vai recusar a
        # tecla.
        if self._connection == "not_paired" and connection != "hot":
            if probed:
                self._emit(probed=True)
            return
        self._connection = connection
        self._emit(probed=probed)

    def _emit(self, *, probed: bool = False) -> None:
        """Publica o estado se mudou. `probed`: uma conferência da TV acabou de acontecer, então
        a presença é anotada de novo (o instante da observação), mas sem estado novo nada sai."""
        snapshot, source = self._snapshot_with_mode_source()
        changed = snapshot != self._last_emitted
        if not probed and not changed:
            return
        self._last_emitted = snapshot
        if snapshot.mode is not None and source is not None:
            self._presence.note(*mode_presence(snapshot.mode, source))
        elif snapshot.connection == "hot":
            self._presence.note("ready", "a sessão com a TV está aberta")
        elif snapshot.connection == "hibernating" and self._state is SessionState.HIBERNATING:
            # Hibernar não prova nada: sem observação, ou depois de uma falha, só uma sondagem ou
            # abertura que dê certo mostra a TV pronta.
            seen = self._presence.current
            if self._probe == "reachable" or (
                seen is not None and seen.status not in {"unreachable", "unresponsive"}
            ):
                # A última notícia foi boa; a reabertura só se confirma no próximo uso.
                self._presence.note("ready", "o controle da TV está hibernando; reabre ao usar")
        if not changed:
            return
        for listener in self._listeners:
            try:
                listener(snapshot)
            except Exception:
                _log.exception("falha ao publicar o estado da TV")
        self._timings.published(snapshot)
