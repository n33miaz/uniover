"""Session rules around probes, unattended reopening, text and idle hibernation."""

import pytest

from uniover_agent.core import TvSessionError
from uniover_agent.core.tv.session_defaults import PowerPace
from uniover_agent.ports import TvUnreachable

from .support_tv_session import Rig


async def test_one_lost_probe_does_not_publish_the_tv_as_gone() -> None:
    silent = 3
    rig = Rig(pace=PowerPace(silent_reads=silent))  # type: ignore[arg-type]
    for _ in range(silent - 1):
        rig.manager.note_probe("unreachable")
    assert rig.states == []
    rig.manager.note_probe("unreachable")
    assert len(rig.states) == 1
    rig.manager.note_probe("reachable")
    rig.manager.note_probe("unreachable")
    assert len(rig.states) == 2


async def test_an_unattended_reopen_does_not_insist_after_the_session_is_dropped() -> None:
    rig = Rig()
    await rig.manager.reopen_unattended()
    rig.clock.advance(100_000)
    assert await rig.manager.hibernate_if_idle()
    assert not await rig.manager.hibernate_if_idle()
    await rig.manager.reopen_unattended()
    assert rig.remote.connects == 1


async def test_a_session_in_use_is_not_hibernated() -> None:
    rig = Rig()
    await rig.manager.wake()
    assert not await rig.manager.hibernate_if_idle()


async def test_text_is_validated_and_sent_as_typed() -> None:
    rig = Rig()
    checks: list[bool] = []
    await rig.manager.send_text("abc", validate=lambda: checks.append(True))
    assert rig.remote.texts == ["abc"]
    assert checks


async def test_a_pairing_answered_by_silence_is_no_longer_unpaired() -> None:
    rig = Rig()
    rig.manager._connection = "not_paired"
    rig.remote.connect_errors = [TvUnreachable("sem resposta") for _ in range(20)]
    with pytest.raises(TvSessionError):
        await rig.manager.pairing_done()
    assert rig.manager.snapshot().connection == "disconnected"
