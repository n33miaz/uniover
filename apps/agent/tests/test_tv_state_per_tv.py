"""What the agent remembers about a TV belongs to that TV: not to its address nor to the PC."""

import json
import logging
import os
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvAdb, FakeTvRemote
from uniover_agent.adapters.installation import installation_base
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition import tv_livre
from uniover_agent.composition.tv import TvSetup
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import Command, ResultStatus, TvCleanupScheduler
from uniover_agent.core.tv.livre import HOME_COMPONENT

from .support_livre import FACTORY, FACTORY_PACKAGE, FakeAndroid, FakeApkSource
from .support_tv import write_certificate
from .test_tv_adb_composition import enable_adb
from .test_tv_cleanup_composition import CONFIG_ALLOWING, CONFIG_ID, REQUEST_ID
from .test_tv_composition import TV_HOST, make_tv, pair_fake_tv
from .test_tv_moved_to_hotspot import CABLE_MAC, NEW_HOST, WIFI_MAC, House, relocator, steps

NEW_ADDRESS = "192.168.0.77"
MAC_A = "02:00:5E:10:00:01"
MAC_B = "02:00:5E:10:00:02"
SCALE = "window_animation_scale"
FACTORY_STATE = {"factory": FACTORY, "candidates": [FACTORY], "disabled": [FACTORY_PACKAGE]}


@pytest.fixture(autouse=True)
def fake_tv(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    pair_fake_tv(monkeypatch, FakeTvRemote())
    enable_adb(monkeypatch, tmp_path, FakeTvAdb())
    monkeypatch.setattr(tv_livre, "ReleaseApkSource", lambda *_a, **_k: FakeApkSource(tmp_path))


def start(**settings: Any) -> TvSetup:
    """The agent starts with this TV configured."""
    write_certificate(tv_cert_dir(settings.get("tv_name", "tv")), "UniOver")
    setup = make_tv(Settings(**{"tv_host": TV_HOST, **settings}))
    assert setup is not None
    return setup


async def livre(android: FakeAndroid, action: dict[str, object], **settings: Any) -> ResultStatus:
    """One TV Livre action on `android`, by an agent that just started."""
    chosen = Settings(**{"tv_host": TV_HOST, **settings})
    setup = start(**settings)
    host = chosen.tv_host
    assert host is not None
    tv_module.compose_livre(setup, chosen, android, host, FakeClock())  # type: ignore[arg-type]
    command = Command(CONFIG_ID, "tv.livre.v1", {"requestId": REQUEST_ID, **action})
    return (await setup.handlers["tv.livre.v1"](command)).status


async def animations(
    monkeypatch: pytest.MonkeyPatch, adb: FakeTvAdb, short: bool, **settings: Any
) -> None:
    """The settings message of one TV, received by an agent that just started."""
    monkeypatch.setattr(tv_module, "AdbTv", lambda *_a, **_k: adb)
    setup = start(**settings)
    body = {**CONFIG_ALLOWING, "shortAnimationsEnabled": short}
    await setup.handlers["tv.cleanup.config.v1"](Command(CONFIG_ID, "tv.cleanup.config.v1", body))


def android_with_factory_disabled() -> FakeAndroid:
    android = FakeAndroid()
    android.installed = True
    android.home = HOME_COMPONENT
    android.disabled = {FACTORY_PACKAGE}
    return android


def adb_with(scale: str) -> FakeTvAdb:
    adb = FakeTvAdb()
    adb.global_values[SCALE] = scale
    return adb


def write(path: Path, data: dict[str, Any]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def read(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    return data


def old_livre(host: str = TV_HOST) -> Path:
    return installation_base() / f"tv-livre-{host}.json"


def old_light() -> Path:
    return installation_base() / "tv-light-settings.json"


def new_livre(name: str = "tv") -> Path:
    return tv_cert_dir(name) / "tv-livre.json"


def new_light(name: str = "tv") -> Path:
    return tv_cert_dir(name) / "light-settings.json"


def light_state(scale: str) -> dict[str, Any]:
    return {"animations": {SCALE: scale}, "background": {}}


def refuse_renames(monkeypatch: pytest.MonkeyPatch, *names: str) -> None:
    """Renaming one of these files fails, as when another program holds it open."""
    real = os.replace

    def replace(source: Any, target: Any) -> None:
        if Path(source).name in names:
            raise PermissionError(13, "in use")
        real(source, target)

    monkeypatch.setattr(os, "replace", replace)


# --- the rule ---------------------------------------------------------------------------------


async def test_livre_state_follows_the_tv_to_its_new_address() -> None:
    android = FakeAndroid()
    assert await livre(android, {"action": "install"}) is ResultStatus.OK
    done = await livre(android, {"action": "set-home", "disableFactory": True})
    assert done is ResultStatus.OK
    assert FACTORY_PACKAGE in android.disabled

    restored = await livre(android, {"action": "restore"}, tv_host=NEW_ADDRESS)

    assert restored is ResultStatus.OK
    assert android.disabled == set()
    assert android.home == FACTORY


async def test_originals_of_one_tv_are_never_applied_to_another(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = adb_with("1.25"), adb_with("0.75")
    await animations(monkeypatch, first, True, tv_name="tv-a")

    await animations(monkeypatch, second, False, tv_name="tv-b", tv_host=NEW_ADDRESS)
    assert second.global_values[SCALE] == "0.75"
    await animations(monkeypatch, second, True, tv_name="tv-b", tv_host=NEW_ADDRESS)
    await animations(monkeypatch, second, False, tv_name="tv-b", tv_host=NEW_ADDRESS)
    assert second.global_values[SCALE] == "0.75"

    await animations(monkeypatch, first, True, tv_name="tv-a")
    await animations(monkeypatch, first, False, tv_name="tv-a")
    assert first.global_values[SCALE] == "1.25"


def test_the_cleanup_day_of_one_tv_does_not_count_for_another() -> None:
    def day_store(name: str) -> Any:
        scheduler = start(tv_name=name).cleanup_scheduler
        assert isinstance(scheduler, TvCleanupScheduler)
        return scheduler._day_store

    day_store("tv-a").save(date(2026, 12, 23))

    assert day_store("tv-a").load() == date(2026, 12, 23)
    assert day_store("tv-b").load() is None


# --- files of the previous version ------------------------------------------------------------


async def test_the_old_livre_file_of_the_address_in_use_is_adopted_once() -> None:
    write(old_livre(), FACTORY_STATE)
    other = write(old_livre(NEW_ADDRESS), {"factory": "x/.Y"})
    android = android_with_factory_disabled()

    assert await livre(android, {"action": "restore"}, tv_mac=MAC_A) is ResultStatus.OK

    assert android.disabled == set()
    assert not old_livre().exists()
    assert read(new_livre())["mac"] == MAC_A
    assert read(other) == {"factory": "x/.Y"}


async def test_the_old_light_settings_go_to_the_tv_of_the_first_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write(old_light(), light_state("1.25"))
    first, second = adb_with("0.5"), adb_with("0.75")
    for step in start(tv_name="tv-a").prepare:  # started, and no settings message arrived yet
        await step()

    await animations(monkeypatch, second, False, tv_name="tv-b", tv_host=NEW_ADDRESS)
    assert second.global_values[SCALE] == "0.75"
    assert old_light().exists()

    await animations(monkeypatch, first, False, tv_name="tv-a")
    assert first.global_values[SCALE] == "1.25"
    assert sorted(path.name for path in installation_base().glob("tv-light*")) == []


async def test_old_light_settings_stay_when_the_first_start_was_with_a_tv_of_another_kind(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write(old_light(), light_state("1.25"))
    roku = make_tv(Settings(tv_host=NEW_ADDRESS, tv_kind="roku", tv_name="tv-roku"))
    assert roku is not None
    for step in roku.prepare:
        await step()
    adb = adb_with("0.75")

    await animations(monkeypatch, adb, False)

    assert adb.global_values[SCALE] == "0.75"
    assert read(old_light()) == light_state("1.25")


async def test_a_file_the_tv_already_has_wins_over_the_old_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write(new_light(), light_state("1.5"))
    write(old_light(), light_state("1.25"))
    adb = adb_with("0.5")

    await animations(monkeypatch, adb, False)

    assert adb.global_values[SCALE] == "1.5"
    assert read(old_light()) == light_state("1.25")


async def test_an_old_file_that_cannot_be_renamed_is_still_used(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    write(old_livre(), FACTORY_STATE)
    write(old_light(), light_state("1.25"))
    refuse_renames(monkeypatch, old_livre().name, old_light().name)
    android, adb = android_with_factory_disabled(), adb_with("0.5")

    with caplog.at_level(logging.WARNING):
        assert await livre(android, {"action": "restore"}) is ResultStatus.OK
        await animations(monkeypatch, adb, False)

    assert android.disabled == set()
    assert adb.global_values[SCALE] == "1.25"
    assert not new_livre().exists()
    assert "PermissionError" in caplog.text


# --- another TV under the same name -----------------------------------------------------------


async def test_a_state_recorded_for_another_mac_is_set_aside_until_that_tv_returns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = adb_with("1.25"), adb_with("0.75")
    await animations(monkeypatch, first, True, tv_mac=MAC_A)
    assert read(new_light())["mac"] == MAC_A

    await animations(monkeypatch, second, False, tv_mac=MAC_B)
    assert second.global_values[SCALE] == "0.75"
    await animations(monkeypatch, second, True, tv_mac=MAC_B)
    assert read(new_light())["mac"] == MAC_B

    await animations(monkeypatch, first, False, tv_mac=MAC_A)
    assert first.global_values[SCALE] == "1.25"
    await animations(monkeypatch, second, False, tv_mac=MAC_B)
    assert second.global_values[SCALE] == "0.75"


async def test_a_state_of_another_mac_that_cannot_be_moved_is_not_applied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kept = {**light_state("1.25"), "mac": MAC_A}
    write(new_light(), kept)
    refuse_renames(monkeypatch, new_light().name)
    adb = adb_with("0.75")

    await animations(monkeypatch, adb, True, tv_mac=MAC_B)
    await animations(monkeypatch, adb, False, tv_mac=MAC_B)

    assert adb.global_values[SCALE] == "0.75"
    assert read(new_light()) == kept


async def test_the_same_tv_on_another_network_card_keeps_its_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The paired certificate confirmed the TV on the Wi-Fi card: another MAC, the same TV."""
    adb = adb_with("1.25")
    await animations(monkeypatch, adb, True, tv_mac=CABLE_MAC)
    house = House()
    house.install(monkeypatch)
    house.move_to_hotspot()
    house.announced = [NEW_HOST]
    clock = FakeClock()
    assert await steps(relocator(clock, tv_mac=CABLE_MAC), clock, 6) == NEW_HOST

    await animations(monkeypatch, adb, False, tv_mac=WIFI_MAC, tv_host=NEW_HOST)

    assert adb.global_values[SCALE] == "1.25"
