import asyncio

import pytest

from uniover_agent.adapters.fakes import (
    FakeClock,
    FakeTransport,
)
from uniover_agent.core import (
    BackoffPolicy,
)
from uniover_agent.core.connection import (
    DUPLICATE_WINDOW_SECONDS,
    RECANDIDACY_LIMIT,
    STOP_CREDENTIAL_REJECTED,
    STOP_DUPLICATE,
    STOP_HANDOVER,
)
from uniover_agent.ports import (
    ConnectionReplaced,
    CredentialRejected,
    HandoverRequested,
)

from .support_connection import (
    POLICY,
    _ack,
    _run_until,
    _supervisor,
)


async def test_handover_requested_stops_without_reconnecting() -> None:
    transport = FakeTransport([["a", HandoverRequested("uma versão nova assumiu")]])
    clock = FakeClock()
    supervisor = _supervisor(transport, clock)
    await asyncio.wait_for(supervisor.run(), timeout=2)
    # Reconectar tiraria a versão nova do lugar: sem espera, sem segunda conexão.
    assert transport.connects == 1
    assert clock.sleeps == []
    assert supervisor.stop_reason == STOP_HANDOVER


async def test_the_stop_reason_tells_a_rejected_credential_apart() -> None:
    transport = FakeTransport()
    transport.connect_error = CredentialRejected("401")
    supervisor = _supervisor(transport, FakeClock())
    assert supervisor.stop_reason is None
    await asyncio.wait_for(supervisor.run(), timeout=2)
    assert supervisor.stop_reason == STOP_CREDENTIAL_REJECTED


async def test_a_second_replacement_in_ten_minutes_stops_as_a_duplicate() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")], [ConnectionReplaced("outra")]])
    clock = FakeClock()
    supervisor = _supervisor(transport, clock)
    await asyncio.wait_for(supervisor.run(), timeout=2)
    # A primeira substituição espera os 60 s de sempre; a segunda, em menos de 10 min, é disputa.
    assert clock.sleeps == [POLICY.replaced_wait]
    assert transport.connects == 2
    assert supervisor.stop_reason == STOP_DUPLICATE


async def test_replacements_far_apart_are_not_a_duplicate() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")] for _ in range(3)])
    clock = FakeClock()
    # Cada espera passa da janela de 10 minutos: as substituições não se acumulam.
    supervisor = _supervisor(
        transport, clock, policy=BackoffPolicy(replaced_wait=DUPLICATE_WINDOW_SECONDS + 1)
    )
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if transport.connects >= 3:
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert transport.connects >= 3
    assert supervisor.stop_reason is None


# ---- 4409 antes de virar dona: a candidata volta já ----


async def test_a_candidate_replaced_before_it_owns_the_installation_comes_back_at_once() -> None:
    candidate_flags: list[bool] = []

    class Recording(FakeTransport):
        async def connect(self) -> None:
            candidate_flags.append(supervisor.handover_pending)
            await super().connect()

    transport = Recording()
    clock = FakeClock()
    supervisor = _supervisor(transport, clock, handover=True, is_owner=lambda: False)
    assert supervisor.instance_id is not None
    # A API a promoveu (confirmação) e, logo depois, um deploy a tirou do lugar com 4409.
    transport.sessions = [[_ack(supervisor.instance_id), ConnectionReplaced("outra")], []]
    await _run_until(supervisor, lambda: transport.connects >= 2)
    assert transport.connects >= 2
    # A 2ª conexão é de candidata de novo, com o mesmo `instanceId`, e sem os 60 s do `replaced`.
    assert candidate_flags[:2] == [True, True]
    hellos = [m["body"] for m in transport.sent if m["type"] == "agent.hello.v1"]
    assert [h.get("handover") for h in hellos[:2]] == [True, True]
    assert hellos[0]["instanceId"] == hellos[1]["instanceId"] == supervisor.instance_id
    assert POLICY.replaced_wait not in clock.sleeps
    assert clock.sleeps[0] <= POLICY.restart_now_max
    assert supervisor.stop_reason is None


async def test_a_run_that_already_owns_the_installation_keeps_the_replaced_wait() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")], []])
    clock = FakeClock()
    supervisor = _supervisor(transport, clock, handover=True, is_owner=lambda: True)
    await _run_until(supervisor, lambda: len(clock.sleeps) >= 1)
    assert clock.sleeps[0] == POLICY.replaced_wait
    assert supervisor.handover_pending is True  # sem confirmação, segue candidata como antes


async def test_a_plain_run_never_becomes_a_candidate_when_replaced() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")], []])
    clock = FakeClock()
    supervisor = _supervisor(transport, clock, is_owner=lambda: False)
    await _run_until(supervisor, lambda: len(clock.sleeps) >= 1)
    assert clock.sleeps[0] == POLICY.replaced_wait
    assert supervisor.handover_pending is False


async def test_a_candidate_that_keeps_being_replaced_falls_back_to_the_usual_wait() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")] for _ in range(8)])
    clock = FakeClock()
    supervisor = _supervisor(transport, clock, handover=True, is_owner=lambda: False)
    await _run_until(supervisor, lambda: len(clock.sleeps) >= RECANDIDACY_LIMIT + 1)
    # As primeiras voltam já; passado o limite, a disputa vale a espera de sempre.
    assert all(wait <= POLICY.restart_now_max for wait in clock.sleeps[:RECANDIDACY_LIMIT])
    assert clock.sleeps[RECANDIDACY_LIMIT] == POLICY.replaced_wait
