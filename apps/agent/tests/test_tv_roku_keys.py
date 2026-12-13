"""Roku channel and volume keys: what reaches the ECP depends on what the device says it can do."""

import httpx
import pytest

from uniover_agent.adapters.tv_roku import RokuDriver
from uniover_agent.core.tv.session import TvSessionError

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


class Ecp:
    """In-memory ECP: answers device-info with the given fields and records every POST path."""

    def __init__(self, fields: str) -> None:
        self.posts: list[str] = []
        self.body = (
            "<device-info><serial-number>S1</serial-number><power-mode>PowerOn</power-mode>"
            f"<ecp-setting-mode>permissive</ecp-setting-mode>{fields}</device-info>"
        ).encode()

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            self.posts.append(request.url.path)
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


@pytest.mark.parametrize("fields", [ROKU_TV, PLAYER_WITH_CEC_VOLUME, OLD_FIRMWARE])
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
    assert driver.tv_reach == {"is_tv": False, "cec_power": True, "cec_volume": False}
