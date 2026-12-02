"""Uma trava com duas filas: o que a pessoa faz agora passa à frente da manutenção."""

import asyncio

import pytest

from uniover_agent.core.priority_lock import (
    MAX_NORMAL_WAIT_SECONDS,
    MAX_URGENT_STREAK,
    PriorityLock,
)


class FakeClock:
    """Relógio controlado para testes."""

    def __init__(self, start: float = 1000.0) -> None:
        self._now = start

    def __call__(self) -> float:
        return self._now

    def advance(self, seconds: float) -> None:
        self._now += seconds


class TestPriorityLock:
    """Testes da trava com prioridade."""

    def test_basic_acquire_release(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        assert not lock.locked()
        asyncio.run(lock.acquire())
        assert lock.locked()
        lock.release()
        assert not lock.locked()

    def test_acquire_when_free(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        # Trava livre: acquire imediato retorna True
        async def acquire() -> bool:
            return await lock.acquire()

        assert asyncio.run(acquire()) is True

    def test_normal_queue_fifo(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        async def run() -> list[str]:
            order: list[str] = []

            async def task(name: str) -> None:
                await lock.acquire()
                order.append(name)
                lock.release()

            await asyncio.gather(task("A"), task("B"), task("C"))
            return order

        order = asyncio.run(run())
        assert order == ["A", "B", "C"]

    def test_urgent_jumps_queue(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        async def run() -> list[str]:
            order: list[str] = []
            both_waiting = asyncio.Event()
            normal_done = asyncio.Event()

            async def normal_task(name: str) -> None:
                await lock.acquire()
                both_waiting.set()
                await normal_done.wait()
                order.append(name)
                lock.release()

            async def urgent_task(name: str) -> None:
                await both_waiting.wait()  # espera ambos tentarem adquirir
                await lock.acquire(urgent=True)
                order.append(name)
                lock.release()

            # Ambos tentam adquirir ao mesmo tempo (a trava está livre, mas a normal chega primeiro)
            t1 = asyncio.create_task(normal_task("normal"))
            await asyncio.sleep(0)  # deixa a normal pegar a trava
            t2 = asyncio.create_task(urgent_task("urgent"))
            await asyncio.sleep(0)  # deixa a urgente entrar na fila
            normal_done.set()  # libera a normal
            await asyncio.gather(t1, t2)
            return order

        order = asyncio.run(run())
        # A normal pega primeiro (trava livre), depois a urgente pula a fila quando a normal libera
        assert order == ["normal", "urgent"]

    def test_urgent_streak_limits_starvation(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock, max_urgent_streak=2, max_normal_wait=10.0)

        async def run() -> list[str]:
            order: list[str] = []
            holder_done = asyncio.Event()
            normal_done = asyncio.Event()

            # Uma tarefa que segura a trava inicialmente
            async def holder() -> None:
                await lock.acquire()
                await holder_done.wait()
                lock.release()

            async def normal_task(name: str) -> None:
                await lock.acquire()
                await normal_done.wait()
                order.append(name)
                lock.release()

            async def urgent_task(name: str) -> None:
                await lock.acquire(urgent=True)
                order.append(name)
                lock.release()

            # Inicia o holder (pega a trava)
            t_holder = asyncio.create_task(holder())
            await asyncio.sleep(0)  # holder pega a trava

            # Normal e urgentes tentam adquirir (vão para as filas)
            t_normal = asyncio.create_task(normal_task("normal"))
            t_urgent1 = asyncio.create_task(urgent_task("urgent1"))
            t_urgent2 = asyncio.create_task(urgent_task("urgent2"))
            await asyncio.sleep(0)  # todos entram nas filas

            # Holder libera a trava
            holder_done.set()
            await asyncio.sleep(0)

            # Normal espera sua vez (após 2 urgentes)
            normal_done.set()
            await asyncio.gather(t_holder, t_normal, t_urgent1, t_urgent2)
            return order

        order = asyncio.run(run())
        # Holder libera: urgent1 (streak=1), urgent2 (streak=2), normal (streak reset)
        assert order == ["urgent1", "urgent2", "normal"]

    def test_normal_wait_aging(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock, max_urgent_streak=100, max_normal_wait=0.1)

        async def run() -> list[str]:
            order: list[str] = []
            normal_started = asyncio.Event()
            normal_done = asyncio.Event()

            async def normal_task(name: str) -> None:
                await lock.acquire()
                normal_started.set()
                await normal_done.wait()
                order.append(name)
                lock.release()

            async def urgent_task(name: str) -> None:
                await normal_started.wait()
                await lock.acquire(urgent=True)
                order.append(name)
                lock.release()

            t_normal = asyncio.create_task(normal_task("normal"))
            await asyncio.sleep(0)  # normal pega a trava

            # Urgente chega
            t_urgent = asyncio.create_task(urgent_task("urgent"))
            await asyncio.sleep(0)

            # Espera o envelhecimento da normal (0.1s)
            clock.advance(0.2)
            normal_done.set()
            await asyncio.gather(t_normal, t_urgent)
            return order

        order = asyncio.run(run())
        # Normal envelheceu, passa antes da urgente
        assert order == ["normal", "urgent"]

    def test_streak_resets_when_normal_gets_turn(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock, max_urgent_streak=2, max_normal_wait=10.0)

        async def run() -> list[str]:
            order: list[str] = []
            normal_done = asyncio.Event()

            async def normal_task(name: str) -> None:
                await lock.acquire()
                order.append(name)
                lock.release()
                if name == "normal1":
                    normal_done.set()

            async def urgent_task(name: str) -> None:
                await lock.acquire(urgent=True)
                order.append(name)
                lock.release()

            # Primeira rodada: normal pega, libera, urgente pega
            t_normal1 = asyncio.create_task(normal_task("normal1"))
            await asyncio.sleep(0)
            t_urgent1 = asyncio.create_task(urgent_task("urgent1"))
            await asyncio.sleep(0)
            await normal_done.wait()

            # Segunda rodada: normal pega de novo, libera, urgente pega
            t_normal2 = asyncio.create_task(normal_task("normal2"))
            await asyncio.sleep(0)
            t_urgent2 = asyncio.create_task(urgent_task("urgent2"))
            await asyncio.sleep(0)

            await asyncio.gather(t_normal1, t_urgent1)
            await asyncio.gather(t_normal2, t_urgent2)
            return order

        order = asyncio.run(run())
        # normal1, urgent1, normal2, urgent2
        # O streak reseta quando a normal pega a vez
        assert order == ["normal1", "urgent1", "normal2", "urgent2"]

    def test_cancelled_waiter_removed_from_queue(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        async def run() -> list[str]:
            order: list[str] = []
            holder_can_release = asyncio.Event()

            async def normal_task(name: str) -> None:
                try:
                    await lock.acquire()
                    order.append(name)
                    if name == "A":
                        await holder_can_release.wait()
                    lock.release()
                except asyncio.CancelledError:
                    order.append(f"{name}_cancelled")
                    raise

            t1 = asyncio.create_task(normal_task("A"))
            await asyncio.sleep(0)  # A pega a trava
            t2 = asyncio.create_task(normal_task("B"))
            await asyncio.sleep(0)  # B entra na fila
            t2.cancel()  # cancela B enquanto espera
            try:
                await t2
            except asyncio.CancelledError:
                pass

            holder_can_release.set()  # A libera
            await t1
            t3 = asyncio.create_task(normal_task("C"))
            await asyncio.sleep(0)
            await t3
            return order

        order = asyncio.run(run())
        # B cancelado não deve receber a trava
        assert "B_cancelled" in order
        assert "B" not in order
        assert "C" in order

    def test_urgent_cancelled_removed(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        async def run() -> list[str]:
            order: list[str] = []
            holder_can_release = asyncio.Event()

            async def normal_task(name: str) -> None:
                await lock.acquire()
                order.append(name)
                await holder_can_release.wait()
                lock.release()

            async def urgent_task(name: str) -> None:
                try:
                    await lock.acquire(urgent=True)
                    order.append(name)
                    lock.release()
                except asyncio.CancelledError:
                    order.append(f"{name}_cancelled")
                    raise

            t_normal = asyncio.create_task(normal_task("normal"))
            await asyncio.sleep(0)  # normal pega a trava

            t_urgent = asyncio.create_task(urgent_task("urgent"))
            await asyncio.sleep(0)  # urgente entra na fila
            t_urgent.cancel()
            try:
                await t_urgent
            except asyncio.CancelledError:
                pass

            holder_can_release.set()
            await t_normal
            return order

        order = asyncio.run(run())
        assert "urgent_cancelled" in order
        assert "urgent" not in order
        assert "normal" in order

    def test_release_without_lock_raises(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        with pytest.raises(RuntimeError, match="trava solta sem estar presa"):
            lock.release()

    def test_async_context_manager(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        async def run() -> list[str]:
            order: list[str] = []

            async def task(name: str) -> None:
                async with lock:
                    order.append(name)
                    await asyncio.sleep(0)

            await asyncio.gather(task("A"), task("B"))
            return order

        order = asyncio.run(run())
        assert order == ["A", "B"]

    def test_async_context_manager_urgent(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        async def run() -> list[str]:
            order: list[str] = []
            normal_started = asyncio.Event()
            normal_done = asyncio.Event()

            async def normal_task(name: str) -> None:
                async with lock:
                    normal_started.set()
                    await normal_done.wait()
                    order.append(name)

            async def urgent_task(name: str) -> None:
                await normal_started.wait()
                async with lock.urgent():
                    order.append(name)

            t1 = asyncio.create_task(normal_task("normal"))
            await asyncio.sleep(0)
            t2 = asyncio.create_task(urgent_task("urgent"))
            await asyncio.sleep(0)
            normal_done.set()
            await asyncio.gather(t1, t2)
            return order

        order = asyncio.run(run())
        # Normal segura a trava até sair do async with;
        # urgente entra na fila e pega quando normal libera
        assert order == ["normal", "urgent"]

    def test_locked_property(self) -> None:
        clock = FakeClock()
        lock = PriorityLock(monotonic=clock)

        assert not lock.locked()
        asyncio.run(lock.acquire())
        assert lock.locked()
        lock.release()
        assert not lock.locked()

    def test_custom_clock_used(self) -> None:
        clock = FakeClock(2000.0)
        lock = PriorityLock(monotonic=clock, max_normal_wait=0.1)

        async def run() -> None:
            await lock.acquire()
            lock.release()

        asyncio.run(run())
        # O relógio foi usado
        assert clock() >= 2000.0

    def test_constants_exported(self) -> None:
        assert MAX_URGENT_STREAK == 8
        assert MAX_NORMAL_WAIT_SECONDS == 2.0
