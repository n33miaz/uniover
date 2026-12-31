"""Leitura de volume da sessão da TV: ao abrir a sessão e depois de uma tecla de volume."""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from typing import Any

from uniover_agent.core.tv.session_defaults import VOLUME_SETTLE_SECONDS
from uniover_agent.ports import Clock

# O nome do registro é o da sessão: é por ele que o diagnóstico agrupa as ocorrências.
_log = logging.getLogger("uniover_agent.core.tv.session")


class VolumeReadback:
    """Lê o volume em segundo plano. A sessão diz se segue quente e recebe o nível lido."""

    def __init__(
        self,
        clock: Clock,
        reader: Callable[[], Awaitable[int | None]] | None,
        *,
        is_hot: Callable[[], bool],
        on_level: Callable[[int], None],
        spawn: Callable[[Coroutine[Any, Any, None]], asyncio.Task[None]],
    ) -> None:
        self._clock = clock
        self._reader = reader
        self._is_hot = is_hot
        self._on_level = on_level
        self._spawn = spawn
        self._dirty = False
        self._task: asyncio.Task[None] | None = None

    def set_reader(self, reader: Callable[[], Awaitable[int | None]] | None) -> None:
        self._reader = reader

    def schedule(self) -> None:
        if self._reader is None:
            return
        self._dirty = True
        if self._task is None or self._task.done():
            self._task = self._spawn(self._read())

    async def _read(self) -> None:
        """Uma leitura por rajada de teclas, depois de o volume assentar na TV."""
        assert self._reader is not None  # noqa: S101 - garantido por `schedule`
        while self._dirty:
            self._dirty = False
            await self._clock.sleep(VOLUME_SETTLE_SECONDS)
            if not self._is_hot():
                return
            try:
                level = await self._reader()
            except Exception as exc:
                _log.debug("volume da TV não lido (%s)", type(exc).__name__)
                return
            if level is not None:
                self._on_level(level)
