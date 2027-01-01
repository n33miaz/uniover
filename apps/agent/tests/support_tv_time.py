"""Um laço de eventos com relógio virtual: o tempo pula para o próximo prazo quando nada mais roda.

Serve ao que o `FakeClock` não mostra: dois trabalhos ao mesmo tempo, cada um com a sua espera, na
ordem em que aconteceriam. Vale também para os prazos do próprio `asyncio` (`timeout`, `wait`).
"""

import asyncio
import selectors
from collections.abc import Coroutine
from datetime import UTC, datetime
from typing import Any


class _JumpingSelector(selectors.SelectSelector):
    """Não espera de verdade: soma ao relógio o tempo que o laço pediria para dormir."""

    def __init__(self) -> None:
        super().__init__()
        self.now = 0.0

    def select(self, timeout: float | None = None) -> list[tuple[selectors.SelectorKey, int]]:
        ready = super().select(0)
        if not ready:
            assert timeout is not None, "o teste parou: ninguém mais tem o que fazer"
            self.now += max(timeout, 0.0)
        return ready


class VirtualLoop(asyncio.SelectorEventLoop):
    def __init__(self) -> None:
        self._jumping = _JumpingSelector()
        super().__init__(self._jumping)

    def time(self) -> float:
        return self._jumping.now


class LoopClock:
    """O relógio do agente sobre o laço virtual."""

    def now(self) -> datetime:
        return datetime.now(UTC)

    def monotonic(self) -> float:
        return asyncio.get_running_loop().time()

    async def sleep(self, seconds: float) -> None:
        await asyncio.sleep(seconds)


def run_virtual[T](scenario: Coroutine[Any, Any, T]) -> T:
    with asyncio.Runner(loop_factory=VirtualLoop) as runner:
        return runner.run(scenario)
