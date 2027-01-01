"""O modo da TV (`off`, `standby`, `sleep`) e a presença que o agente observa."""

import logging
from typing import Literal

import pytest

from tests.support_tv_state_mode import Rig, StandbyRemote, failed_open
from uniover_agent.adapters.fakes import FakeTvRemote
from uniover_agent.core import (
    TvState,
)
from uniover_agent.ports import TvNotPaired, TvUnreachable


async def test_nothing_is_reported_before_the_first_probe() -> None:
    assert Rig().manager.presence is None


async def test_an_open_session_is_ready_without_a_mode() -> None:
    rig = Rig()
    await rig.manager.wake()
    assert rig.status() == "ready"
    assert rig.mode() is None
    assert rig.manager.presence is not None
    assert rig.manager.presence.at.tzinfo is not None
    assert rig.manager.presence.reason


async def test_a_tv_off_the_network_is_unreachable_and_has_no_mode() -> None:
    rig = Rig()
    rig.network = False
    await failed_open(rig)
    assert rig.status() == "unreachable"
    assert rig.manager.snapshot().connection == "disconnected"
    assert rig.mode() is None


async def test_a_tv_on_the_network_that_does_not_answer_is_unresponsive() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvUnreachable("sem resposta") for _ in range(4)]
    await failed_open(rig)
    assert rig.status() == "unresponsive"
    assert rig.mode() is None


async def test_a_failed_probe_cycle_that_changes_nothing_publishes_nothing() -> None:
    rig = Rig()
    rig.network = False
    await failed_open(rig)
    rig.states.clear()
    first = rig.manager.presence
    rig.clock.advance(120)
    await failed_open(rig)
    assert rig.states == []
    # A observação, porém, é anotada de novo: o instante dela avança.
    assert rig.manager.presence is not None
    assert first is not None
    assert rig.manager.presence.at > first.at
    assert rig.status() == "unreachable"
    rig.network = True
    rig.manager.note_probe("standby")
    assert [(state.connection, state.mode) for state in rig.states] == [("disconnected", "standby")]


async def test_a_tv_asking_to_pair_is_unresponsive() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvNotPaired("sem par")]
    await failed_open(rig)
    assert rig.status() == "unresponsive"
    assert rig.mode() is None

    rig.manager.note_probe("standby")
    assert rig.states[-1].connection == "not_paired"
    assert rig.states[-1].mode == "standby"
    assert rig.status() == "standby"
    rig.manager.note_probe("reachable")
    assert rig.mode() is None
    assert rig.status() == "unresponsive"


async def test_a_dropped_channel_is_unresponsive() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.drop()
    assert rig.status() == "unresponsive"
    assert rig.mode() is None
    await rig.manager.settle()


async def test_a_tv_that_says_it_is_off_reports_the_mode_and_back() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.push_power(False)
    assert rig.states[-1].mode == "off"
    assert rig.status() == "off"
    rig.remote.push_power(True)
    assert rig.states[-1].mode is None
    assert rig.status() == "ready"


async def test_the_driver_can_say_the_tv_is_in_standby() -> None:
    rig = Rig(StandbyRemote())
    await rig.manager.wake()
    rig.remote.push_power(False)
    assert rig.states[-1].mode == "standby"
    assert rig.status() == "standby"


@pytest.mark.parametrize(
    ("remote_class", "mode"), [(FakeTvRemote, "off"), (StandbyRemote, "standby")]
)
async def test_the_same_mode_logs_the_control_session_and_rest_probe_separately(
    remote_class: type[FakeTvRemote],
    mode: Literal["off", "standby"],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="uniover_agent.core.tv.presence")
    rig = Rig(remote_class(), hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    assert rig.states[-1].mode == mode

    rig.clock.advance(100)
    assert await rig.manager.hibernate_if_idle()
    kept = rig.manager.snapshot()
    assert kept == TvState("unknown", None, None, "hibernating", mode=mode)
    rig.states.clear()

    rig.manager.note_probe(mode)
    rig.manager.note_probe(mode)
    assert rig.manager.snapshot() == kept
    assert rig.states == []

    messages = [message for message in caplog.messages if f"presença da TV: {mode} (" in message]
    assert len(messages) == 2
    assert "Origem: leitura da sessão de controle" in messages[0]
    assert "Origem: sondagem REST" in messages[1]


async def test_network_loss_after_power_key_does_not_confirm_power_off() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.push_power(True)
    rig.clock.advance(1)
    await rig.manager.send_key("POWER")
    rig.network = False
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.status() == "unreachable"
    assert rig.manager.snapshot().connection == "disconnected"
    assert rig.mode() is None

    # A TV voltou e caiu de novo sem ninguém pedir: aí é só falta de alcance.
    rig.network = True
    rig.clock.advance(120)
    await rig.manager.wake()
    rig.network = False
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.status() == "unreachable"


async def test_leaving_the_network_after_a_power_key_without_a_power_reading_is_unreachable() -> (
    None
):
    rig = Rig()
    await rig.manager.wake()
    await rig.manager.send_key("POWER")
    rig.network = False
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.status() == "unreachable"
    assert rig.mode() is None
