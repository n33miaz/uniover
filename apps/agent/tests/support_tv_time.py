"""Um laço de eventos com relógio virtual: o tempo pula para o próximo prazo quando nada mais roda.

Serve ao que o `FakeClock` não mostra: dois trabalhos ao mesmo tempo, cada um com a sua espera, na
ordem em que aconteceriam. Vale também para os prazos do próprio `asyncio` (`timeout`, `wait`).
"""

import asyncio
import selectors
from collections.abc import Callable, Coroutine
from concurrent.futures import Executor
from datetime import UTC, datetime
from typing import Any

from uniover_agent.adapters.fakes import FakeTvRemote
from uniover_agent.core import TvSessionManager
from uniover_agent.core.domain import TvState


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

    def run_in_executor[*Ts, T](
        self, executor: Executor | None, func: Callable[[*Ts], T], *args: *Ts
    ) -> asyncio.Future[T]:
        """Sem outra thread: o relógio pularia enquanto ela trabalha."""
        done: asyncio.Future[T] = self.create_future()
        try:
            done.set_result(func(*args))
        except Exception as exc:
            done.set_exception(exc)
        return done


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


DEAD_PORT_SECONDS = 3.0  # duas portas de 1,5 s que não respondem


class SlowTv(FakeTvRemote):
    """Uma TV com rede, energia e demoras próprias; anota o instante de tudo o que recebe."""

    def __init__(
        self, *, network: bool = True, on: bool = False, open_seconds: float = 0.3, **options: Any
    ) -> None:
        super().__init__()
        self.network = network
        self.on = on
        self.open_seconds = open_seconds
        self.rest_seconds = 0.05
        self.turns_on_after = 1.0
        self.mac = True
        self.log: list[tuple[str, float]] = []
        self.states: list[tuple[float, TvState]] = []
        self.reads: list[float] = []
        # A tecla chegou a uma TV ligada (ou ligando): ela a desligou.
        self.turned_off_by_key = False
        self.on_packet: Callable[[], None] = lambda: None
        self.manager = TvSessionManager(
            LoopClock(),
            self,
            liveness=self.alive,
            wake_on_lan=self.packet,
            power_reader=self.read,
            **options,
        )
        self.manager.subscribe(lambda state: self.states.append((self.now(), state)))

    @staticmethod
    def now() -> float:
        return round(asyncio.get_running_loop().time(), 3)

    def later(self, seconds: float, **changes: object) -> None:
        def change() -> None:
            for name, value in changes.items():
                setattr(self, name, value)

        asyncio.get_running_loop().call_later(seconds, change)

    async def alive(self) -> bool:
        await asyncio.sleep(0.01 if self.network else DEAD_PORT_SECONDS)
        return self.network

    async def packet(self) -> bool:
        if not self.mac:
            return False
        self.log.append(("pacote", self.now()))
        self.on_packet()
        return True

    async def read(self) -> bool | None:
        self.reads.append(self.now())
        await asyncio.sleep(self.rest_seconds if self.network else DEAD_PORT_SECONDS)
        return self.on if self.network else None

    async def connect(self) -> None:
        await asyncio.sleep(self.open_seconds)
        await super().connect()

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        self.log.append(("tecla", self.now()))
        self.turned_off_by_key = self.turned_off_by_key or self.on
        self.later(self.turns_on_after, on=not self.on)

    def times(self, kind: str) -> list[float]:
        return [at for name, at in self.log if name == kind]

    def published(self, power: str) -> float:
        return next(at for at, state in self.states if state.power == power)
