"""A connection loop stuck past its deadlines is reported as stalled."""

import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest

from uniover_agent.adapters.absence_diary import AbsenceDiary
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import BackoffPolicy, ConnectionSupervisor, EnvelopeFactory, EnvelopeGate

from .support import AGENT_ID
from .support_hang import ignore


async def defied(transport: DefiantClose | DefiantConnect) -> None:
    """Espera o passo preso receber (e ignorar) o cancelamento do prazo dele."""
    async with asyncio.timeout(10):
        await transport.defied.wait()


class DefiantClose(FakeTransport):
    """Fechamento que ignora o cancelamento (um bug de biblioteca) até o teste soltá-lo."""

    def __init__(self) -> None:
        super().__init__([[], []])
        self.entered = asyncio.Event()
        self.defied = asyncio.Event()
        self.release = asyncio.Event()

    async def close(self) -> None:
        self.entered.set()
        while True:
            try:
                await self.release.wait()
                return
            except asyncio.CancelledError:
                if self.release.is_set():
                    raise
                self.defied.set()


async def test_a_connection_loop_that_ignores_its_deadlines_is_reported_as_stalled() -> None:
    # O relógio é o do teste: o que se prova é a regra (prazo do passo mais a tolerância), e não
    # quanto tempo de parede a máquina levou para chegar lá.
    transport = DefiantClose()
    clock = FakeClock()
    supervisor = ConnectionSupervisor(
        transport,
        ignore,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=[],
        policy=BackoffPolicy(
            connect_timeout=0.05, send_timeout=0.05, close_timeout=0.05, stall_grace=0.1
        ),
        keepalive_interval=60.0,
    )
    task = asyncio.create_task(supervisor.run())
    try:
        # A sessão abre, a leitura acaba e o fechamento (que desobedece ao prazo) prende o laço.
        async with asyncio.timeout(10):
            await transport.entered.wait()
        assert not supervisor.is_stalled(), "um laço que anda não pode ser dado por parado"
        # O prazo do fechamento estourou de verdade e o fechamento o ignorou: o laço está preso.
        await defied(transport)
        clock.advance(0.05 + 0.1)
        assert not supervisor.is_stalled(), "dentro do prazo e da tolerância ainda não é parado"
        clock.advance(0.01)
        assert supervisor.is_stalled()
    finally:
        transport.release.set()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


def test_the_pulse_stops_while_the_connection_is_stalled_and_resumes_after(tmp_path: Path) -> None:
    clock = FakeClock(datetime(2026, 11, 5, 12, 0, tzinfo=UTC))
    path = tmp_path / "runtime" / "last-alive"
    diary = AbsenceDiary(path, clock)
    healthy = True
    diary.require_healthy(lambda: healthy)

    async def beats(count: int) -> None:
        task = asyncio.create_task(diary.run())
        for _ in range(count * 3):
            await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(beats(2))
    assert path.exists()
    path.unlink()
    healthy = False
    asyncio.run(beats(2))
    assert not path.exists(), "a conexão presa não pode manter o agente com cara de saudável"
    healthy = True
    asyncio.run(beats(2))
    assert path.exists()


class DefiantConnect(FakeTransport):
    """Abertura que ignora o cancelamento (um bug de biblioteca) até o teste soltá-la."""

    def __init__(self) -> None:
        super().__init__([[], []])
        self.entered = asyncio.Event()
        self.defied = asyncio.Event()
        self.release = asyncio.Event()

    async def connect(self) -> None:
        self.entered.set()
        while True:
            try:
                await self.release.wait()
                return
            except asyncio.CancelledError:
                if self.release.is_set():
                    raise
                self.defied.set()


async def test_an_open_that_ignores_its_deadline_makes_the_pulse_go_stale() -> None:
    transport = DefiantConnect()
    clock = FakeClock()
    supervisor = ConnectionSupervisor(
        transport,
        ignore,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=[],
        policy=BackoffPolicy(connect_timeout=0.05, stall_grace=0.1),
    )
    task = asyncio.create_task(supervisor.run())
    try:
        async with asyncio.timeout(10):
            await transport.entered.wait()
        assert not supervisor.is_stalled()
        await defied(transport)
        clock.advance(0.05 + 0.1)
        assert not supervisor.is_stalled()
        clock.advance(0.01)
        assert supervisor.is_stalled(), "a abertura passou do prazo e do atraso tolerado"
    finally:
        transport.release.set()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


def test_the_open_deadlines_favour_availability() -> None:
    from uniover_agent.adapters.transport_ws import OPEN_TIMEOUT_SECONDS  # noqa: PLC0415
    from uniover_agent.core.connection import CONNECT_TIMEOUT_SECONDS  # noqa: PLC0415

    # A API dormindo acorda em até ~1 min: 105 s para abrir, 120 s para o laço desistir.
    assert OPEN_TIMEOUT_SECONDS == 105.0
    assert CONNECT_TIMEOUT_SECONDS == 120.0
    assert OPEN_TIMEOUT_SECONDS < CONNECT_TIMEOUT_SECONDS


def test_the_stalled_connection_is_only_logged_from_the_second_unhealthy_beat(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Ao acordar de uma suspensão o prazo de um passo parece vencido por um instante: um alarme
    # falso viraria ocorrência de erro na tela do dono.
    diary = AbsenceDiary(tmp_path / "last-alive", FakeClock(datetime(2026, 11, 5, tzinfo=UTC)))
    seen: list[int] = []

    def unhealthy() -> bool:
        # Quantos alarmes já havia quando a leitura número N foi feita.
        seen.append(len([r for r in caplog.records if "conexão está parada" in r.getMessage()]))
        return False

    diary.require_healthy(unhealthy)

    async def beats() -> None:
        task = asyncio.create_task(diary.run())
        for _ in range(60):
            if len(seen) >= 4:
                break
            await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    with caplog.at_level("ERROR"):
        asyncio.run(beats())
    assert seen[:4] == [0, 0, 1, 1], "o alarme sai na segunda leitura ruim, uma vez só"
