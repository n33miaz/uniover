"""Montagem dos ícones dos apps da TV: o `aapt2`, o cache e o publicador em tarefa de fundo."""

import logging
from collections.abc import Callable
from pathlib import Path

from uniover_agent.adapters.android_tools import aapt2_watch
from uniover_agent.adapters.apk_tools import (
    Aapt2Inspector,
    FileIconCache,
    TempApkScratch,
    default_icons_dir,
)
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_adb import AdbTv
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.config import Settings
from uniover_agent.core import AppIconPublisher, IconResolver
from uniover_agent.ports import Clock

_log = logging.getLogger("uniover_agent")


def icons_folder(settings: Settings) -> Path:
    """Where the icons of every TV are kept."""
    return Path(settings.icons_dir) if settings.icons_dir else default_icons_dir()


def compose_icons(
    setup: TvSetup,
    settings: Settings,
    adb: AdbTv,
    clock: Clock,
    is_paused: Callable[[], bool] = lambda: False,
) -> AppIconPublisher | None:
    """Liga os ícones dos apps (extraídos do APK na TV). Sem `aapt2` neste PC, segue sem ícones.

    O publicador roda em tarefa de fundo: a lista sem ícones sai como sempre e os ícones chegam
    depois, um APK por vez, sem passar pela trava dos comandos curtos do ADB.
    """
    watch = aapt2_watch(
        settings.aapt_path, installation_base(), download=settings.android_tools_download
    )
    found = watch.refresh()
    if found is None and not watch.can_provision:
        _log.info("aapt2 não encontrado (UNIOVER_AAPT_PATH ou Android SDK): sem ícones dos apps")
        return None
    scratch = TempApkScratch()
    scratch.purge()
    cache = FileIconCache(icons_folder(settings))
    aapt: Path | Callable[[], Path | None] = found if found is not None else watch.path
    resolver = IconResolver(adb, Aapt2Inspector(aapt), cache, scratch)
    manager = setup.manager

    def paused() -> bool:
        # Sem `aapt2` (ainda baixando) os ícones esperam como no modo foco: nenhum APK é copiado
        # da TV à toa; quando ele aparece, `resume` retoma o que ficou pela metade.
        return is_paused() or (found is None and watch.path() is None)

    publisher = AppIconPublisher(
        resolver,
        adb,
        setup.transport,
        setup.envelopes,
        lambda: manager.snapshot().connection == "hot",
        clock.sleep,
        monotonic=clock.monotonic,
        is_paused=paused,
    )
    manager.subscribe(publisher.on_state)
    setup.background.append(publisher.run)
    if found is None:
        _log.info("aapt2 não encontrado: %s", watch.status_line())
        watch.on_found(lambda _path: publisher.resume())
        setup.background.append(watch.run)
    return publisher
