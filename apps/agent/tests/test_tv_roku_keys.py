"""Roku channel and volume keys: what reaches the ECP depends on what the device says it can do."""

from collections.abc import Callable
from functools import partial
from pathlib import Path

import httpx
import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvRemote
from uniover_agent.adapters.tv_roku import RokuDriver
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import CONFIG_FILE_ENV, Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.tv.session import TvSessionError, TvSessionManager
from uniover_agent.ports import TvSendUncertain

from .support import AGENT_ID

# The owner's box (measured 2026-12-13): a Roku Express on HDMI that reports no CEC volume.
PLAYER_WITHOUT_CEC_VOLUME = (
    "<is-tv>false</is-tv>"
    "<supports-cec-power-control>true</supports-cec-power-control>"
    "<supports-cec-audio-volume-control>false</supports-cec-audio-volume-control>"
)
CEC_VOLUME = "<supports-cec-audio-volume-control>{}</supports-cec-audio-volume-control>"
ROKU_TV = "<is-tv>true</is-tv>" + CEC_VOLUME.format("false")
PLAYER_WITH_CEC_VOLUME = "<is-tv>false</is-tv>" + CEC_VOLUME.format("true")
OLD_FIRMWARE = "<is-tv>false</is-tv>"
# The field Roku documents for any device: a player without it says it cannot change the volume.
AUDIO_VOLUME = "<supports-audio-volume-control>{}</supports-audio-volume-control>"
PLAYER_WITHOUT_VOLUME = "<is-tv>false</is-tv>" + AUDIO_VOLUME.format("false")
PLAYER_WITH_CEC_BUT_NO_OWN_VOLUME = PLAYER_WITH_CEC_VOLUME + AUDIO_VOLUME.format("false")


class Ecp:
    """In-memory ECP: answers device-info with the given fields and records every POST path."""

    def __init__(self, fields: str) -> None:
        self.posts: list[str] = []
        self.lose_answers = False
        self.body = (
            "<device-info><serial-number>S1</serial-number><power-mode>PowerOn</power-mode>"
            f"<ecp-setting-mode>permissive</ecp-setting-mode>{fields}</device-info>"
        ).encode()

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            self.posts.append(request.url.path)
            if self.lose_answers:
                raise httpx.ReadTimeout("the key arrived, the answer did not", request=request)
            return httpx.Response(200)
        if request.url.path == "/query/device-info":
            return httpx.Response(200, content=self.body)
        return httpx.Response(404)

    async def driver(self) -> RokuDriver:
        driver = RokuDriver("roku", transport=httpx.MockTransport(self.handle))
        await driver.connect()
        return driver


async def test_channel_keys_reach_the_roku_as_channel_keys() -> None:
    ecp = Ecp(PLAYER_WITHOUT_CEC_VOLUME)
    driver = await ecp.driver()
    await driver.send_key("CHANNEL_UP")
    await driver.send_key("CHANNEL_DOWN")
    await driver.send_key("CHANNEL_UP", "START_LONG")
    await driver.send_key("CHANNEL_UP", "END_LONG")
    assert ecp.posts == [
        "/keypress/ChannelUp",
        "/keypress/ChannelDown",
        "/keydown/ChannelUp",
        "/keyup/ChannelUp",
    ]


@pytest.mark.parametrize("key", ["VOLUME_UP", "VOLUME_DOWN", "MUTE"])
async def test_volume_is_refused_on_a_player_without_cec_volume(key: str) -> None:
    ecp = Ecp(PLAYER_WITHOUT_CEC_VOLUME)
    driver = await ecp.driver()
    with pytest.raises(TvSessionError) as caught:
        await driver.send_key(key)
    assert caught.value.code == "unsupported"
    assert ecp.posts == []


@pytest.mark.parametrize(
    "fields", [ROKU_TV, PLAYER_WITH_CEC_VOLUME, OLD_FIRMWARE, PLAYER_WITH_CEC_BUT_NO_OWN_VOLUME]
)
async def test_volume_is_sent_when_the_roku_can_reach_the_tv_volume(fields: str) -> None:
    ecp = Ecp(fields)
    driver = await ecp.driver()
    await driver.send_key("VOLUME_UP")
    await driver.send_key("VOLUME_DOWN")
    assert ecp.posts == ["/keypress/VolumeUp", "/keypress/VolumeDown"]


async def test_the_volume_check_can_be_turned_off() -> None:
    ecp = Ecp(PLAYER_WITHOUT_CEC_VOLUME)
    driver = RokuDriver(
        "roku", transport=httpx.MockTransport(ecp.handle), refuse_volume_without_cec=False
    )
    await driver.connect()
    await driver.send_key("VOLUME_UP")
    assert ecp.posts == ["/keypress/VolumeUp"]


async def test_the_reach_is_reported_for_the_capability_table() -> None:
    driver = await Ecp(PLAYER_WITHOUT_CEC_VOLUME).driver()
    assert driver.tv_reach == {
        "is_tv": False,
        "cec_power": True,
        "cec_volume": False,
        "audio_volume": None,
    }


@pytest.mark.parametrize("key", ["VOLUME_UP", "VOLUME_DOWN", "MUTE"])
async def test_volume_is_refused_on_a_player_that_says_it_has_no_volume_control(key: str) -> None:
    ecp = Ecp(PLAYER_WITHOUT_VOLUME)
    driver = await ecp.driver()
    with pytest.raises(TvSessionError) as caught:
        await driver.send_key(key)
    assert caught.value.code == "unsupported"
    assert ecp.posts == []


def roku_setup(monkeypatch: pytest.MonkeyPatch, ecp: Ecp) -> TvSetup:
    """The installed agent's Roku composition, talking to the in-memory ECP."""
    driver = partial(RokuDriver, transport=httpx.MockTransport(ecp.handle), connect_retries=0)
    monkeypatch.setattr(tv_module, "RokuDriver", driver)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(
        Settings(tv_kind="roku", tv_host="192.168.18.3"), clock, FakeTransport(), envelopes
    )
    assert setup is not None
    return setup


@pytest.mark.parametrize("key", ["CHANNEL_UP", "VOLUME_UP", "MUTE", "POWER"])
async def test_one_tap_never_sends_the_key_twice_when_the_answer_is_lost(
    monkeypatch: pytest.MonkeyPatch, key: str
) -> None:
    ecp = Ecp(ROKU_TV)
    setup = roku_setup(monkeypatch, ecp)
    ecp.lose_answers = True
    with pytest.raises(TvSessionError) as caught:
        await setup.manager.send_key(key)
    assert caught.value.may_have_sent
    assert len(ecp.posts) == 1


async def test_the_installed_config_can_let_volume_through_a_player_without_cec(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config = tmp_path / "agent.toml"
    config.write_text("tv_roku_refuse_volume_without_cec = false\n", encoding="utf-8")
    monkeypatch.setenv(CONFIG_FILE_ENV, str(config))
    ecp = Ecp(PLAYER_WITHOUT_CEC_VOLUME)
    setup = roku_setup(monkeypatch, ecp)
    await setup.manager.send_key("VOLUME_UP")
    assert ecp.posts == ["/keypress/VolumeUp"]


async def test_the_installed_config_refuses_volume_without_cec_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ecp = Ecp(PLAYER_WITHOUT_CEC_VOLUME)
    setup = roku_setup(monkeypatch, ecp)
    with pytest.raises(TvSessionError) as caught:
        await setup.manager.send_key("VOLUME_UP")
    assert caught.value.code == "unsupported"
    assert ecp.posts == []


class LosesTheFirstAnswer(FakeTvRemote):
    """The first key reaches the TV but its answer is lost; the next send works."""

    def __init__(self) -> None:
        super().__init__()
        self.attempts = 0

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        self.attempts += 1
        if self.attempts == 1:
            raise TvSendUncertain("answer lost")
        await super().send_key(key, direction, before_send=before_send)


async def test_other_tvs_still_repeat_a_key_whose_answer_was_lost() -> None:
    remote = LosesTheFirstAnswer()
    manager = TvSessionManager(FakeClock(), remote)
    assert await manager.send_key("MUTE")
    assert remote.attempts == 2


async def test_a_session_asked_not_to_repeat_keys_sends_one() -> None:
    remote = LosesTheFirstAnswer()
    manager = TvSessionManager(FakeClock(), remote, retry_uncertain_keys=False)
    with pytest.raises(TvSessionError) as caught:
        await manager.send_key("MUTE")
    assert caught.value.may_have_sent
    assert remote.attempts == 1
