"""A abertura do que é de uma execução só: o rastro da partida e a arrumação da pasta."""

import asyncio
import logging
from collections.abc import Callable
from pathlib import Path

from uniover_agent.adapters.crash_trace import install_crash_trace
from uniover_agent.adapters.run_state import PreviousRun
from uniover_agent.core.diagnostics import DiagnosticsRecorder

# O mesmo registro da composição da conexão: as linhas saem com o nome de sempre.
_log = logging.getLogger("uniover_agent")


class SharedStateOpener:
    """Abre o estado que a pasta da instalação guarda para uma execução por vez.

    Só a dona da instalação o abre: na partida, ou depois de tomar a trava na passagem sem queda.
    `announce` registra a partida e devolve como a execução anterior terminou."""

    def __init__(
        self,
        base: Callable[[], Path],
        recorder: DiagnosticsRecorder,
        announce: Callable[[], PreviousRun | None],
        tidy: Callable[[Path], object],
        tidy_timeout: float,
    ) -> None:
        self._base = base
        self._recorder = recorder
        self._announce = announce
        self._tidy = tidy
        self._tidy_timeout = tidy_timeout

    def begin(self) -> PreviousRun | None:
        install_crash_trace(self._base() / "logs", self._recorder)
        return self._announce()

    async def tidy_folder(self) -> None:
        # Arruma a pasta (restos de atualização, estrutura): só mexe no que tem nome conhecido.
        # Com prazo: uma pasta travada (disco cheio ou em disputa) não impede o agente de subir.
        try:
            async with asyncio.timeout(self._tidy_timeout):
                await asyncio.to_thread(self._tidy, self._base())
        except TimeoutError:
            _log.warning("a arrumação da pasta passou de %.0f s; sigo sem ela", self._tidy_timeout)

    async def start(self) -> None:
        self.begin()
        await self.tidy_folder()
