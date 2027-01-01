"""Retries, repair and recovery of a dropped TV session."""

import asyncio

import pytest

from uniover_agent.core import TV_UNREACHABLE, SessionState, TvSessionError
from uniover_agent.ports import TvPortClosed, TvUnreachable

from .support_tv_session import Rig, state_of


async def test_backoff_is_one_two_four_seconds_then_tv_unreachable_without_looping() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvUnreachable("sem resposta") for _ in range(4)]
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.send_key("HOME")
    assert caught.value.code == TV_UNREACHABLE
    assert rig.clock.sleeps == [1.0, 2.0, 4.0]
    assert rig.remote.connects == 4
    # Sem resposta nenhuma é a TV em standby (sem rede): não é serviço morto, então não pede reparo.
    assert rig.repairs == 0
    assert rig.remote.keys == []
    assert state_of(rig.manager) is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "disconnected"
    # Nada continua tentando sozinho depois de desistir.
    await asyncio.sleep(0)
    assert rig.remote.connects == 4


async def test_recovers_when_the_tv_answers_within_the_backoff() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvUnreachable("a"), TvUnreachable("b")]
    await rig.manager.send_key("HOME")
    assert rig.clock.sleeps == [1.0, 2.0]
    assert rig.remote.connects == 3
    assert rig.remote.keys == ["HOME"]


async def test_needs_repair_is_signaled_once_on_the_first_failed_attempt() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvPortClosed("a"), TvPortClosed("b"), TvPortClosed("c")]
    await rig.manager.wake()
    assert rig.repairs == 1  # três falhas, um só aviso: o vigia não é inundado

    rig.remote.connect_errors = [TvPortClosed("d") for _ in range(4)]
    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()
    with pytest.raises(TvSessionError):
        await rig.manager.wake()
    assert rig.repairs == 2


async def test_a_failing_repair_callback_does_not_break_the_command() -> None:
    rig = Rig()

    def broken() -> None:
        raise RuntimeError("falha do vigia")

    rig.manager.on_needs_repair(broken)
    rig.remote.connect_errors = [TvPortClosed("a")]
    await rig.manager.send_key("HOME")
    assert rig.remote.keys == ["HOME"]


async def test_repairing_state_refuses_commands_with_a_hint_and_opens_nothing() -> None:
    rig = Rig()
    rig.manager.mark_repairing()
    assert state_of(rig.manager) is SessionState.REPAIRING
    assert rig.manager.snapshot().connection == "disconnected"
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.send_key("HOME")
    assert caught.value.code == TV_UNREACHABLE
    assert "religando o controle" in caught.value.message
    with pytest.raises(TvSessionError):
        await rig.manager.wake()
    assert rig.remote.connects == 0


async def test_clear_repairing_goes_back_to_sleep_and_the_next_command_reopens() -> None:
    rig = Rig()
    rig.manager.mark_repairing()
    rig.manager.mark_repairing()  # repetir não muda nada
    rig.manager.clear_repairing()
    assert state_of(rig.manager) is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "hibernating"
    await rig.manager.send_key("HOME")
    assert state_of(rig.manager) is SessionState.HOT


async def test_clear_repairing_outside_repair_is_a_noop() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.manager.clear_repairing()
    assert state_of(rig.manager) is SessionState.HOT


async def test_repairing_taking_over_during_backoff_stops_the_attempts() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvPortClosed("a"), TvPortClosed("b")]
    rig.manager.on_needs_repair(rig.manager.mark_repairing)  # o vigia assume ao ser avisado
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.send_key("HOME")
    assert "religando" in caught.value.message
    assert rig.remote.connects == 1
    assert state_of(rig.manager) is SessionState.REPAIRING


async def test_only_one_owner_opens_the_connection() -> None:
    rig = Rig()
    await asyncio.gather(*(rig.manager.send_key("VOLUME_UP") for _ in range(6)))
    assert rig.remote.connects == 1
    assert len(rig.remote.keys) == 6


async def test_idle_session_that_drops_goes_back_to_sleep_without_reconnecting() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.clock.advance(400)
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.remote.connects == 1
    assert state_of(rig.manager) is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "hibernating"


async def test_active_session_that_drops_is_reopened_in_the_background() -> None:
    rig = Rig()
    await rig.manager.send_key("HOME")
    rig.remote.drop()
    assert rig.manager.snapshot().connection == "disconnected"
    await rig.manager.settle()
    assert rig.remote.connects == 2
    assert state_of(rig.manager) is SessionState.HOT
    assert rig.manager.snapshot().connection == "hot"


async def test_failed_background_recovery_gives_up_and_signals_repair() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.connect_errors = [TvPortClosed("x") for _ in range(4)]
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.remote.connects == 5
    assert rig.repairs == 1
    assert rig.manager.snapshot().connection == "disconnected"


async def test_available_true_is_ignored() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.manager._on_available(True)
    assert state_of(rig.manager) is SessionState.HOT
