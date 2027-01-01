import asyncio
import logging
from typing import (
    Any,
)

import pytest

from uniover_agent.adapters.fakes import (
    FakeTransport,
)
from uniover_agent.core.connection import (
    RECENT_CONNECTION_SECONDS,
)
from uniover_agent.ports import (
    ConnectionReplaced,
    CredentialRejected,
    ServerRestarting,
    ServerRestartNow,
    TransportError,
)

from .support_connection import (
    POLICY,
    Harness,
)


async def test_reconnects_with_growing_backoff_without_attempt_limit() -> None:
    transport = FakeTransport()
    transport.connect_error = TransportError("sem rede")
    harness = Harness(transport)
    # Nunca conectou: espera curta nos primeiros 10 min (a rede pode estar subindo), depois cresce.
    await harness.run_until(lambda: sum(harness.clock.sleeps) >= RECENT_CONNECTION_SECONDS + 90)
    assert harness.clock.sleeps[:8] == [1, 2, 4, 5, 5, 5, 5, 5]
    assert harness.clock.sleeps[-3:] == [30, 30, 30]


async def test_recent_connection_caps_reconnect_backoff_at_five_seconds() -> None:
    transport = FakeTransport([[TransportError("cai")]] * 8)
    harness = Harness(transport)

    await harness.run_until(lambda: len(harness.clock.sleeps) >= 8)

    assert harness.clock.sleeps[:8] == [1, 2, 4, 5, 5, 5, 5, 5]


async def test_connection_loss_log_includes_reason_and_session_duration(
    caplog: pytest.LogCaptureFixture,
) -> None:
    transport = FakeTransport([[TransportError("sem rede")]])
    harness = Harness(transport)

    with caplog.at_level(logging.INFO):
        await harness.run_until(lambda: len(harness.clock.sleeps) >= 1)

    assert "conexão perdida após 0.0 s: sem rede" in caplog.text


async def test_backoff_resets_after_stable_connection() -> None:
    clock_holder: dict[str, Harness] = {}

    class StableThenDrop(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            await super().send(message)
            # A terceira conexão dura 61 s antes de cair; as outras caem na hora.
            if self.connects == 3:
                clock_holder["h"].clock.advance(61)

    transport = StableThenDrop([[TransportError("cai")]] * 5)
    harness = Harness(transport)
    clock_holder["h"] = harness
    await harness.run_until(lambda: len(harness.clock.sleeps) >= 4)
    # 1, 2 (duas quedas rápidas); a terceira conexão foi estável: volta logo; depois, desde o 1.
    assert harness.clock.sleeps[:4] == pytest.approx([1, 2, 0.35, 1])


@pytest.mark.parametrize(("draw", "expected"), [(0.0, 0.2), (1.0, 0.5)])
async def test_a_stable_link_lost_without_notice_comes_back_at_once_only_the_first_time(
    draw: float, expected: float
) -> None:
    class LongFirstLink(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            await super().send(message)
            if self.connects == 1:
                harness.clock.advance(60)

    harness = Harness(LongFirstLink([[TransportError("cai")]] * 4))
    harness.supervisor._random = harness.supervisor._backoff._random = lambda: draw
    await harness.run_until(lambda: len(harness.clock.sleeps) >= 3)
    factor = 0.8 + 0.4 * draw
    assert harness.clock.sleeps[:3] == pytest.approx([expected, factor, 2 * factor])


async def test_credential_rejected_stops_without_loop_and_without_sleep() -> None:
    transport = FakeTransport()
    transport.connect_error = CredentialRejected("401")
    harness = Harness(transport)
    await asyncio.wait_for(harness.supervisor.run(), timeout=2)
    assert transport.connects == 1
    assert harness.clock.sleeps == []
    assert transport.closes == 1


async def test_revocation_during_session_stops() -> None:
    transport = FakeTransport([["x", CredentialRejected("revogado")]])
    harness = Harness(transport)
    await asyncio.wait_for(harness.supervisor.run(), timeout=2)
    assert transport.connects == 1
    assert harness.processed == ["x"]


async def test_replaced_waits_longer_than_backoff_cap() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")]])
    harness = Harness(transport)
    await harness.run_until(lambda: len(harness.clock.sleeps) >= 1)
    assert harness.clock.sleeps[0] == POLICY.replaced_wait
    assert POLICY.replaced_wait > POLICY.cap


async def test_server_restart_reconnects_fast_without_growing_the_backoff() -> None:
    restarting: list[str | bytes | Exception] = [ServerRestarting("código 1012")]
    scripts: list[list[str | bytes | Exception]] = [
        restarting,
        restarting,
        restarting,
        [TransportError("cai")],
    ]
    transport = FakeTransport(scripts)
    harness = Harness(transport)
    await harness.run_until(lambda: len(harness.clock.sleeps) >= 4)
    # Três avisos de reinício: espera curta e fixa; a primeira queda comum ainda começa em 1 s.
    assert harness.clock.sleeps[:4] == [POLICY.restart_wait] * 3 + [1]
    assert POLICY.restart_wait < 1


async def test_restart_now_notice_reconnects_fast_without_growing_the_backoff() -> None:
    notice: list[str | bytes | Exception] = [ServerRestartNow("4411")]
    transport = FakeTransport([notice, notice, [TransportError("cai")]])
    harness = Harness(transport)
    await harness.run_until(lambda: len(harness.clock.sleeps) >= 3)
    # Sem jitter (sorteio do meio): 0,35 s; a primeira queda comum ainda começa em 1 s.
    assert harness.clock.sleeps[:3] == [pytest.approx(0.35)] * 2 + [1]


@pytest.mark.parametrize(("draw", "expected"), [(0.0, 0.2), (1.0, 0.5)])
async def test_restart_now_wait_stays_between_the_limits(draw: float, expected: float) -> None:
    transport = FakeTransport([[ServerRestartNow("4411")], [TransportError("cai")]])
    harness = Harness(transport)
    harness.supervisor._random = lambda: draw
    await harness.run_until(lambda: len(harness.clock.sleeps) >= 1)
    assert harness.clock.sleeps[0] == pytest.approx(expected)
    assert POLICY.restart_now_min <= harness.clock.sleeps[0] <= POLICY.restart_now_max


async def test_unexpected_exception_in_the_loop_does_not_kill_the_agent() -> None:
    transport = FakeTransport([[RuntimeError("bug")], ["ok"]])
    harness = Harness(transport)
    await harness.run_until(lambda: transport.connects >= 2 and harness.processed == ["ok"])
    assert harness.processed == ["ok"]
    assert harness.clock.sleeps[0] == 1


async def test_exception_from_message_processing_reconnects() -> None:
    transport = FakeTransport([["ruim"], ["bom"]])
    harness = Harness(transport)
    original = harness._process

    async def explode_once(raw: str | bytes) -> None:
        if raw == "ruim":
            raise ValueError("falha ao processar")
        await original(raw)

    harness.supervisor._process = explode_once
    await harness.run_until(lambda: harness.processed == ["bom"])
    assert harness.processed == ["bom"]
