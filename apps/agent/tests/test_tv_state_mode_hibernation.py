"""O modo da TV enquanto o controle hiberna ou cai."""

import pytest

from tests.support_tv_state_mode import Rig, StandbyRemote
from uniover_agent.adapters.fakes import FakeTvRemote
from uniover_agent.core.domain import TvMode


class PowerDuringClose(StandbyRemote):
    """Entrega uma leitura de energia enquanto o canal fecha (a hibernação está esperando)."""

    reading: bool | None = None

    async def disconnect(self) -> None:
        await super().disconnect()
        if self.reading is not None:
            self.push_power(self.reading)


async def test_a_reading_that_arrives_while_hibernating_replaces_the_captured_mode() -> None:
    remote = PowerDuringClose()
    rig = Rig(remote, hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    assert rig.mode() == "standby"
    # A TV ligou enquanto os canais fechavam: o `standby` capturado antes já não vale.
    remote.reading = True
    rig.clock.advance(100)
    assert await rig.manager.hibernate_if_idle()
    assert rig.manager.snapshot().connection == "hibernating"
    assert rig.mode() is None


class PowerWithoutDetailDuringClose(PowerDuringClose):
    """Ao fechar, o detalhe que o driver dá sobre a TV desligada muda (ou some)."""

    closing_mode: TvMode | None = None

    async def disconnect(self) -> None:
        self.power_mode = self.closing_mode
        await super().disconnect()


@pytest.mark.parametrize(("detail", "kept"), [(None, "standby"), ("off", "off")])
async def test_an_off_reading_without_detail_while_hibernating_keeps_standby(
    detail: TvMode | None, kept: TvMode
) -> None:
    remote = PowerWithoutDetailDuringClose()
    remote.closing_mode = detail
    rig = Rig(remote, hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    assert rig.mode() == "standby"
    remote.reading = False
    rig.clock.advance(100)
    assert await rig.manager.hibernate_if_idle()
    assert rig.manager.snapshot().connection == "hibernating"
    assert rig.mode() == kept


async def test_the_captured_mode_is_kept_when_no_reading_arrives_while_hibernating() -> None:
    rig = Rig(PowerDuringClose(), hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.clock.advance(100)
    assert await rig.manager.hibernate_if_idle()
    assert rig.mode() == "standby"


async def test_a_power_reading_from_an_earlier_connection_is_not_power() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.clock.advance(100_000)
    await rig.manager.hibernate_if_idle()
    # Hibernar não prova que a TV ligou: o modo fica, mas a energia da sessão antiga não.
    assert rig.mode() == "off"
    assert rig.manager.snapshot().power == "unknown"
    await rig.manager.wake()
    assert rig.mode() is None
    assert rig.manager.snapshot().power == "unknown"
    assert rig.status() == "ready"


@pytest.mark.parametrize("remote_class", [FakeTvRemote, StandbyRemote])
@pytest.mark.parametrize("recovery", ["probe", "open"])
async def test_hibernating_an_idle_session_keeps_off_and_standby_until_proven_otherwise(
    remote_class: type[FakeTvRemote], recovery: str
) -> None:
    rig = Rig(remote_class(), hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    expected = rig.mode()
    assert expected in {"off", "standby"}
    rig.clock.advance(100)
    assert await rig.manager.hibernate_if_idle()
    assert rig.states[-1].connection == "hibernating"
    assert rig.states[-1].mode == expected
    assert rig.status() == expected

    if recovery == "probe":
        rig.manager.note_probe("reachable")
    else:
        await rig.manager.wake()
    assert rig.mode() is None
    assert rig.status() == "ready"


async def test_hibernating_a_session_that_was_on_does_not_invent_a_mode() -> None:
    rig = Rig(hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.remote.push_power(True)
    rig.clock.advance(100)
    assert await rig.manager.hibernate_if_idle()
    assert rig.mode() is None
    assert rig.status() == "ready"


async def test_a_probe_that_finds_the_tv_gone_replaces_the_kept_mode() -> None:
    rig = Rig(hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.clock.advance(100)
    await rig.manager.hibernate_if_idle()
    rig.manager.note_probe("unreachable")
    assert rig.mode() is None
    assert rig.states[-1].connection == "disconnected"
    assert rig.status() == "unreachable"


@pytest.mark.parametrize("recovery", ["probe", "open"])
async def test_an_idle_session_that_drops_stays_unresponsive_until_proven_ready(
    recovery: str,
) -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.clock.advance(100_000)
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.manager.snapshot().connection == "hibernating"
    assert rig.status() == "unresponsive"

    if recovery == "probe":
        rig.manager.note_probe("reachable")
    else:
        await rig.manager.wake()
    assert rig.status() == "ready"
