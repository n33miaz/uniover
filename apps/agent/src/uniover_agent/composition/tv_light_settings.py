"""Ajustes leves da TV e o fechamento de apps de fundo do Modo Foco, montados sobre o canal ADB."""

import logging
import uuid
from collections.abc import Callable, Collection

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_adb import AdbTv
from uniover_agent.adapters.tv_state_files import light_state_path
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import FocusBackgroundCloser, TvLightSettings
from uniover_agent.ports import Clock, TransportError

_log = logging.getLogger("uniover_agent")


def compose_focus_closer(
    setup: TvSetup,
    adb: AdbTv,
    clock: Clock,
    keep: Collection[str],
    is_busy: Callable[[], bool],
) -> FocusBackgroundCloser:
    """Fechamento de apps de fundo do Modo Foco; o relatório entra nas limpezas como `focus`."""

    async def report(packages: tuple[str, ...], duration_ms: int) -> None:
        request_id = str(uuid.uuid4())
        try:
            await setup.transport.send(
                setup.envelopes.tv_cleanup_result(
                    request_id,
                    request_id,
                    closed_apps=len(packages),
                    closed_packages=packages,
                    memory_before_mb=None,
                    memory_after_mb=None,
                    freed_mb=None,
                    failed_steps=(),
                    kind="light",
                    trigger="focus",
                    result="completed",
                    duration_ms=duration_ms,
                )
            )
        except TransportError:
            _log.info("não consegui enviar o relatório do Modo Foco")

    return FocusBackgroundCloser(
        adb, clock, lambda: setup.manager.snapshot().app, report, keep, is_busy
    )


def compose_light_settings(  # noqa: PLR0913, PLR0917 - todos são configuração independente
    setup: TvSetup,
    settings: Settings,
    adb: AdbTv,
    clock: Clock,
    keep: Collection[str],
    is_busy: Callable[[], bool],
) -> tuple[FocusBackgroundCloser, TvLightSettings]:
    """Ajustes leves da TV, já ligados ao fechamento de apps de fundo do Modo Foco."""
    manager = setup.manager
    closer = compose_focus_closer(setup, adb, clock, keep, is_busy)
    light_settings = TvLightSettings(
        adb,
        clock,
        manager.set_keep_hot,
        lambda: manager.snapshot().app,
        wake=manager.wake,
        on_focus=closer.on_focus,
        on_focus_end=closer.reset,
        locate_state=lambda: light_state_path(
            installation_base(),
            tv_cert_dir(settings.tv_name),
            settings.tv_name,
            setup.known.macs,
        ),
        tv_mac=lambda: next(iter(setup.known.macs), None),
    )
    return closer, light_settings
