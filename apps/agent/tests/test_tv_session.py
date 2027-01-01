"""Idle hibernation, reconnection and the state the TV session publishes."""

from uniover_agent.core import SessionState, TvState

from .support_tv_session import Rig, state_of


async def test_first_command_opens_the_session_and_sends_the_key() -> None:
    rig = Rig()
    assert state_of(rig.manager) is SessionState.HIBERNATING
    await rig.manager.send_key("HOME")
    assert state_of(rig.manager) is SessionState.HOT
    assert rig.remote.connects == 1
    assert rig.remote.sent == [("HOME", "SHORT")]


async def test_hibernates_at_300_seconds_and_not_before() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.clock.advance(299.9)
    assert await rig.manager.hibernate_if_idle() is False
    assert state_of(rig.manager) is SessionState.HOT
    assert rig.remote.connected

    rig.clock.advance(0.1)
    assert await rig.manager.hibernate_if_idle() is True
    assert state_of(rig.manager) is SessionState.HIBERNATING
    assert not rig.remote.connected
    assert rig.remote.disconnects == 1


async def test_kept_hot_session_does_not_hibernate_until_focus_releases_it() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.manager.set_keep_hot(True)
    rig.clock.advance(600)
    assert await rig.manager.hibernate_if_idle() is False

    rig.manager.set_keep_hot(False)
    assert await rig.manager.hibernate_if_idle() is True


async def test_default_hibernation_is_five_minutes() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.clock.advance(299)
    assert await rig.manager.hibernate_if_idle() is False


async def test_wake_renews_the_idle_clock() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.clock.advance(250)
    await rig.manager.wake()  # o app segue aberto: renova
    rig.clock.advance(250)
    assert await rig.manager.hibernate_if_idle() is False
    rig.clock.advance(50)
    assert await rig.manager.hibernate_if_idle() is True
    assert rig.remote.connects == 1


async def test_a_command_renews_the_idle_clock() -> None:
    rig = Rig()
    await rig.manager.send_key("UP")
    rig.clock.advance(200)
    await rig.manager.send_key("DOWN")
    rig.clock.advance(200)
    assert await rig.manager.hibernate_if_idle() is False


async def test_touch_renews_the_idle_clock() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.clock.advance(290)
    rig.manager.touch()
    rig.clock.advance(290)
    assert await rig.manager.hibernate_if_idle() is False


async def test_custom_hibernate_time_is_respected() -> None:
    rig = Rig(hibernate_seconds=30)
    await rig.manager.wake()
    rig.clock.advance(30)
    assert await rig.manager.hibernate_if_idle() is True


async def test_first_command_after_hibernation_reconnects() -> None:
    rig = Rig()
    await rig.manager.send_key("HOME")
    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()
    assert not rig.remote.connected

    await rig.manager.send_key("BACK")
    assert rig.remote.connects == 2
    assert state_of(rig.manager) is SessionState.HOT
    assert rig.remote.keys == ["HOME", "BACK"]


async def test_wake_prewarms_before_the_first_key() -> None:
    rig = Rig()
    await rig.manager.wake()
    assert rig.remote.connects == 1
    assert rig.remote.keys == []
    assert rig.manager.snapshot().connection == "hot"


async def test_hibernating_never_claims_the_tv_is_off() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.push_power(True)
    assert rig.manager.snapshot().power == "on"
    rig.remote.push_power(False)
    assert rig.manager.snapshot().power == "off"

    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()
    snapshot = rig.manager.snapshot()
    assert snapshot.connection == "hibernating"
    assert snapshot.power == "unknown"
    assert rig.states[-1] == snapshot


async def test_state_is_published_on_every_change_without_repeats() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.push_power(True)
    rig.remote.push_power(True)  # igual: não publica de novo
    rig.remote.push_volume(35)
    rig.remote.push_app("com.netflix.ninja")
    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()

    assert rig.states == [
        TvState("unknown", None, None, "hot"),
        TvState("on", None, None, "hot"),
        TvState("on", 35, None, "hot"),
        TvState("on", 35, "com.netflix.ninja", "hot"),
        # Dormindo: o poder volta a "unknown"; volume e app ficam como o último valor conhecido.
        TvState("unknown", 35, "com.netflix.ninja", "hibernating"),
    ]


async def test_pushed_values_are_clamped_and_empty_app_becomes_none() -> None:
    rig = Rig()
    await rig.manager.wake()
    rig.remote.push_volume(250)
    assert rig.manager.snapshot().volume == 100
    rig.remote.push_app("com.exemplo")
    rig.remote.push_app("")
    assert rig.manager.snapshot().app is None
