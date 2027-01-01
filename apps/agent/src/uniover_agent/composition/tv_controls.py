"""Teclas, volume e entradas: o que a montagem de toda TV usa, seja qual for o driver."""

from collections.abc import Awaitable, Callable, Sequence

from uniover_agent.adapters.tv_adb import AdbTv
from uniover_agent.adapters.wol import send_wake_on_lan
from uniover_agent.composition.system import agent_version
from uniover_agent.config import Settings
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    TvKnown,
    TvSessionManager,
    tv_key_handler,
    tv_wake_handler,
)
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.loop_progress import LeastElapsed, LoopProgress
from uniover_agent.core.tv.handlers import LoopElapsed, tv_power_on_handler
from uniover_agent.core.tv.inputs import tv_input_select_handler, tv_inputs_refresh_handler
from uniover_agent.core.tv.key_timing import KeyTimings
from uniover_agent.core.tv.power_watch import PowerWatch, WatchPace
from uniover_agent.core.tv.presence import TvPowerRead
from uniover_agent.core.tv.session_defaults import PowerPace
from uniover_agent.ports import Clock, Transport
from uniover_agent.ports.tv_inputs import TvInputDriver


async def wake_known(known: TvKnown, host: str) -> bool:
    # O MAC vem do arquivo ou é aprendido na primeira conexão; sem ele não há pacote mágico.
    return known.mac is not None and await send_wake_on_lan(known.mac, host)


def timed_keys(
    manager: TvSessionManager, driver: str, arrival_progress: LoopProgress | None
) -> tuple[dict[str, Handler], KeyTimings, LoopProgress]:
    """As teclas e o "ligar", iguais para toda TV, com os tempos das teclas e o relógio do laço."""
    timings = KeyTimings(version=agent_version(), driver=driver)
    # A parada do laço do próprio agente não envelhece a tecla (até o teto da idade inteira).
    loop_progress = LoopProgress()
    keys = tv_key_handler(
        manager,
        timings=timings,
        loop_elapsed=key_elapsed(loop_progress, arrival_progress),
        direct_elapsed=loop_progress.elapsed_since,
    )
    handlers = dict.fromkeys(("tv.key.v1", "tv.key.v2", "tv.key.v3"), keys)
    handlers["tv.wake.v1"] = tv_wake_handler(manager)
    handlers["tv.power.on.v1"] = tv_power_on_handler(manager)
    return handlers, timings, loop_progress


def power_pace(settings: Settings, *, silent_reads: int = 1) -> PowerPace:
    return PowerPace(
        open_before_packet_seconds=settings.tv_power_open_before_packet_seconds,
        settle_poll_seconds=settings.tv_power_on_settle_poll_seconds,
        confirm_poll_seconds=settings.tv_power_confirm_poll_seconds,
        silent_reads=silent_reads,
    )


def watch_power(
    settings: Settings,
    clock: Clock,
    manager: TvSessionManager,
    handlers: dict[str, Handler],
    read: Callable[[], Awaitable[TvPowerRead]],
) -> PowerWatch:
    """O vigia da energia, avisado do controle aberto no app e de cada comando de energia."""
    watch = PowerWatch(
        clock,
        read,
        manager.note_power_read,
        epoch=lambda: manager.epoch,
        pace=WatchPace(
            watch_seconds=settings.tv_power_watch_seconds,
            watch_ttl_seconds=settings.tv_power_watch_ttl_seconds,
            after_tap_seconds=settings.tv_power_watch_after_tap_seconds,
            idle_seconds=settings.tv_power_idle_seconds,
            silent_limit=settings.tv_power_watch_silent_limit,
        ),
    )
    manager.on_power_command(watch.power_commanded)
    warm = handlers["tv.wake.v1"]

    async def wake(command: Command) -> CommandResult:
        watch.control_opened()
        return await warm(command)

    handlers["tv.wake.v1"] = wake
    return watch


def key_elapsed(loop_progress: LoopProgress, arrival_progress: LoopProgress | None) -> LoopElapsed:
    """O relógio da idade das teclas: o do laço da TV e, se for outro, o do laço que as recebe."""
    if arrival_progress is None:
        return loop_progress.elapsed_since
    return LeastElapsed(loop_progress, arrival_progress)


def volume_reader_when_push_is_silent(
    manager: TvSessionManager, adb: AdbTv
) -> Callable[[], Awaitable[int | None]]:
    """Reserva do volume da Android TV: lê pelo shell se não houve push após a última tecla.

    O canal remoto da Android TV avisa o volume sozinho (de graça); ler pelo `adb` a cada tecla
    seria carga a mais numa TV que já engasgou com ela. Por isso o `adb` só entra enquanto o estado
    não atualizou o nível após a tecla, como em algumas soundbars por HDMI-ARC/CEC.
    """

    async def read() -> int | None:
        if manager.remote_volume_seen:
            return None
        level = await adb.read_volume()
        # Um push durante a consulta é mais recente que a resposta do shell.
        return None if manager.remote_volume_seen else level

    return read


def input_handlers(
    manager: TvSessionManager,
    driver: TvInputDriver,
    transport: Transport,
    envelopes: EnvelopeFactory,
) -> dict[str, Handler]:
    """A lista de entradas e a troca, iguais para toda TV que as lista."""
    return {
        "tv.inputs.refresh.v1": tv_inputs_refresh_handler(manager, driver, transport, envelopes),
        "tv.input.select.v1": tv_input_select_handler(manager, driver),
    }


def key_capabilities(keys: Sequence[str]) -> list[str]:
    """Capacidades de teclas: a versão da mensagem e uma por tecla opcional que a TV tem.

    O app usa esta lista para oferecer os botões extras; tecla que a TV não tem não é declarada.
    """
    return ["tv.key.v3", *(f"tv.key.{key}" for key in keys)]
