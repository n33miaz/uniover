"""O modo `sleep`, da tela do Modo Dormir."""

import asyncio
import logging
from pathlib import Path

import pytest

from tests.support_livre import FakeAndroid, FakeApkSource
from tests.support_tv_state_mode import Rig, failed_open
from uniover_agent.core.tv.livre import PACKAGE, LivreError, LivreStateFile, PhotoStaging, TvLivre
from uniover_agent.core.tv.session import SLEEP_SCREEN_UNBOUNDED_SECONDS

# --- Modo Dormir ---------------------------------------------------------------------------------


async def asleep(minutes: int | None = None) -> Rig:
    rig = Rig()
    await rig.manager.wake()
    rig.manager.sleep_screen_opened(PACKAGE, minutes)
    return rig


async def test_the_sleep_screen_is_reported_as_sleep() -> None:
    rig = await asleep()
    assert rig.states[-1].mode == "sleep"
    assert rig.status() == "sleep"
    rig.remote.push_app(PACKAGE)
    rig.remote.push_power(True)
    await rig.manager.send_key("VOLUME_UP")
    await rig.manager.send_key("PLAY_PAUSE")
    assert rig.mode() == "sleep"
    await rig.manager.settle()


async def test_the_sleep_screen_opened_by_adb_is_reported_while_the_remote_hibernates(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="uniover_agent.core.tv.presence")
    rig = Rig()
    rig.manager.sleep_screen_opened(PACKAGE, None)
    assert rig.states[-1].connection == "hibernating"
    assert rig.states[-1].mode == "sleep"
    assert rig.status() == "sleep"
    rig.manager.note_probe("reachable")
    await rig.manager.wake()
    assert rig.mode() == "sleep"
    messages = [message for message in caplog.messages if "presença da TV: sleep (" in message]
    assert len(messages) == 1
    assert "Origem: abertura via ADB" in messages[0]


async def test_sleep_confirmed_by_adb_preserves_a_failed_remote_connection() -> None:
    rig = Rig()
    rig.network = False
    await failed_open(rig)
    rig.manager.sleep_screen_opened(PACKAGE, None)
    assert rig.states[-1].connection == "disconnected"
    assert rig.states[-1].mode == "sleep"
    rig.manager.note_probe("unreachable")
    assert rig.states[-1].mode is None
    assert rig.status() == "unreachable"


@pytest.mark.parametrize("key", ["HOME", "OK", "BACK", "POWER"])
async def test_a_key_that_wakes_the_screen_ends_sleep(key: str) -> None:
    rig = await asleep()
    rig.clock.advance(1)
    await rig.manager.send_key(key)
    assert rig.mode() is None
    assert rig.states[-1].mode is None


async def test_text_and_links_end_sleep() -> None:
    rig = await asleep()
    await rig.manager.send_text("a")
    assert rig.states[-1].mode is None

    rig.manager.sleep_screen_opened(PACKAGE, None)
    await rig.manager.launch_link("https://example.com")
    assert rig.states[-1].mode is None


async def test_another_app_or_a_power_off_ends_sleep() -> None:
    rig = await asleep()
    rig.remote.push_app("com.netflix.ninja")
    assert rig.states[-1].mode is None

    rig.manager.sleep_screen_opened(PACKAGE, None)
    rig.remote.push_power(False)
    assert rig.states[-1].mode == "off"
    rig.remote.push_power(True)
    assert rig.states[-1].mode is None


async def test_hibernating_the_control_keeps_the_sleep_screen() -> None:
    rig = Rig(hibernate_seconds=60)
    await rig.manager.wake()
    rig.manager.sleep_screen_opened(PACKAGE, None)
    rig.clock.advance(60)
    await rig.manager.hibernate_if_idle()
    assert rig.states[-1].connection == "hibernating"
    assert rig.states[-1].mode == "sleep"
    await rig.manager.wake()
    assert rig.mode() == "sleep"


async def test_the_sleep_time_limit_is_published_by_the_watch_loop() -> None:
    rig = await asleep(minutes=1)
    rig.clock.advance(59)
    assert rig.mode() == "sleep"
    runner = asyncio.create_task(rig.manager.watch())
    for _ in range(5):
        await asyncio.sleep(0)
    runner.cancel()
    await asyncio.gather(runner, return_exceptions=True)
    assert rig.states[-1].mode is None
    assert rig.status() == "ready"


async def test_sleep_without_a_time_limit_does_not_outlive_its_proof() -> None:
    # Com o controle hibernando, a saída pelo controle físico para a tela inicial do mesmo pacote
    # não chega ao agente: a sondagem só diz que a TV atende.
    rig = Rig()
    rig.manager.sleep_screen_opened(PACKAGE, None)
    rig.clock.advance(SLEEP_SCREEN_UNBOUNDED_SECONDS - 1)
    rig.manager.note_probe("reachable")
    assert rig.states[-1].mode == "sleep"
    rig.clock.advance(1)
    rig.manager.note_probe("reachable")
    assert rig.states[-1].mode is None


async def test_tv_livre_tells_the_session_about_the_sleep_screen(tmp_path: Path) -> None:
    rig = Rig()
    livre = TvLivre(
        FakeAndroid(),
        FakeApkSource(tmp_path, None),
        LivreStateFile(tmp_path / "state" / "tv-livre.json"),
        PhotoStaging(rig.clock),
        rig.clock,
        remote_guard=rig.manager,
    )
    await rig.manager.wake()
    await livre.run({"action": "sleep"})
    assert rig.states[-1].mode == "sleep"
    await livre.run({"action": "set-home"})
    assert rig.states[-1].mode is None
    await rig.manager.settle()


@pytest.mark.parametrize(
    ("level", "configured", "expires_after"),
    [
        # Launcher antigo, sono ilimitado: o pedido de 1 minuto é ignorado e vale o teto da marca.
        (None, 0, int(SLEEP_SCREEN_UNBOUNDED_SECONDS)),
        (None, 5, 300),
        (2, 0, 60),
        (2, 5, 60),
    ],
)
async def test_the_reported_sleep_time_is_the_one_the_launcher_applies(
    tmp_path: Path, level: int | None, configured: int, expires_after: int
) -> None:
    rig = Rig()
    android = FakeAndroid()
    android.level = level
    livre = TvLivre(
        android,
        FakeApkSource(tmp_path, None),
        LivreStateFile(tmp_path / "tv-livre.json"),
        PhotoStaging(rig.clock),
        rig.clock,
        remote_guard=rig.manager,
    )
    await livre.run({"action": "install"})
    config = f'{{"sleep":{{"maxMinutes":{configured}}}}}'
    await livre.run({"action": "apply", "revision": 1, "configJson": config})
    await livre.run({"action": "sleep", "minutes": 1})
    rig.clock.advance(expires_after - 1)
    assert rig.mode() == "sleep"
    rig.clock.advance(1)
    assert rig.mode() is None
    await rig.manager.settle()


async def test_sleep_with_no_requested_time_uses_the_applied_launcher_config(
    tmp_path: Path,
) -> None:
    rig = Rig()
    android = FakeAndroid()
    state = LivreStateFile(tmp_path / "tv-livre.json")

    livre = TvLivre(
        android,
        FakeApkSource(tmp_path, None),
        state,
        PhotoStaging(rig.clock),
        rig.clock,
        remote_guard=rig.manager,
    )

    await livre.run({"action": "install"})
    await livre.run({"action": "apply", "revision": 1, "configJson": '{"sleep":{"maxMinutes":1}}'})
    # Uma nova instância continua usando o prazo que chegou à TV.
    livre = TvLivre(
        android,
        FakeApkSource(tmp_path),
        state,
        PhotoStaging(rig.clock),
        rig.clock,
        remote_guard=rig.manager,
    )
    android.fail.add("mv -f")
    with pytest.raises(LivreError):
        await livre.run(
            {"action": "apply", "revision": 2, "configJson": '{"sleep":{"maxMinutes":5}}'}
        )
    android.fail.clear()
    await livre.run({"action": "sleep"})
    rig.clock.advance(59)
    assert rig.mode() == "sleep"
    rig.clock.advance(1)
    assert rig.mode() is None

    await livre.run({"action": "sleep", "minutes": 0})
    rig.clock.advance(60)
    assert rig.mode() == "sleep"
