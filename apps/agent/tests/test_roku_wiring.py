"""Roku wiring: tv-find, relocation by serial, tv-pair and the agent session composition."""

import tomllib
from collections.abc import Callable
from functools import partial
from pathlib import Path

import httpx
import pytest

from uniover_agent.adapters import tv_locate
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.tv_discovery import (
    ANDROID_REMOTE_PORT,
    SERVICE_PORTS,
    DiscoveredTv,
    same_tv,
    scan_hosts,
)
from uniover_agent.adapters.tv_nearby import controlled_hosts
from uniover_agent.adapters.tv_roku import ROKU_PORT, RokuDriver
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition import tv_pair_command
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.composition.tv import TvSetup, build_tv, tv_find, tv_pair
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.tv.locator import TvKnown
from uniover_agent.core.tv.samsung_apps import app_alias

from .support import AGENT_ID

INFO = {
    "serial-number": "X00400FY4JAY",
    "wifi-mac": "20:ef:bd:f6:8f:1d",
    "friendly-model-name": "Roku Express",
    "ecp-setting-mode": "permissive",
}
ROKU = DiscoveredTv("192.168.18.3", "roku", ("X00400FY4JAY", "20:EF:BD:F6:8F:1D"), "Roku Express")


async def scan(open_ports: dict[str, set[int]], info: dict[str, str] | None) -> list[DiscoveredTv]:
    async def connect(host: str, port: int) -> bool:
        return port in open_ports.get(host, set())

    async def fetch_json(_url: str) -> None:
        return None

    async def lookup_mac(_host: str) -> None:
        return None

    async def fetch_roku(_host: str) -> dict[str, str] | None:
        return info

    return await scan_hosts(
        list(open_ports),
        connect=connect,
        fetch_json=fetch_json,
        lookup_mac=lookup_mac,
        fetch_roku=fetch_roku,
    )


async def test_scan_finds_a_roku_on_port_8060_with_serial_mac_and_name() -> None:
    found = await scan({"192.168.18.3": {ROKU_PORT}, "192.168.18.9": set()}, INFO)
    assert found == [ROKU]
    assert found[0].id_hint == "X00400FY4JAY"
    assert found[0].mac == "20:EF:BD:F6:8F:1D"
    assert SERVICE_PORTS["roku"] == ROKU_PORT


async def test_scan_lists_a_roku_that_refuses_the_network_and_skips_silent_ports() -> None:
    assert await scan({"192.168.18.3": {ROKU_PORT}}, {"ecp-setting-mode": "limited"}) == [
        DiscoveredTv("192.168.18.3", "roku")
    ]
    assert await scan({"192.168.18.3": {ROKU_PORT}}, None) == []
    android = await scan({"192.168.18.4": {ANDROID_REMOTE_PORT, ROKU_PORT}}, INFO)
    assert [tv.kind for tv in android] == ["android"]


def test_the_same_roku_is_recognised_by_serial_after_the_address_changes() -> None:
    moved = DiscoveredTv("192.168.18.77", "roku", ROKU.ids, ROKU.name)
    assert same_tv(moved, "X00400FY4JAY")
    assert controlled_hosts([moved], "192.168.18.3", TvKnown("X00400FY4JAY", None))
    assert not same_tv(moved, "OTHER-SERIAL")


async def test_identify_and_probe_use_the_serial(monkeypatch: pytest.MonkeyPatch) -> None:
    answers: dict[str, dict[str, str] | None] = {"192.168.18.77": INFO, "192.168.18.8": None}

    async def fetch(host: str) -> dict[str, str] | None:
        return answers.get(host)

    monkeypatch.setattr(tv_locate, "fetch_roku_info", fetch)
    identity = await tv_locate.identify_tv("roku", "192.168.18.77")
    assert identity is not None
    assert TvKnown("X00400FY4JAY", None).matches(identity)
    assert not TvKnown("OTHER-SERIAL", None).matches(identity)
    assert await tv_locate.probe_roku("192.168.18.77", TvKnown("X00400FY4JAY", None)) == (
        "reachable"
    )
    assert await tv_locate.probe_roku("192.168.18.77", TvKnown("OTHER", None)) == "unreachable"
    assert await tv_locate.probe_roku("192.168.18.8", TvKnown("X00400FY4JAY", None)) == (
        "unreachable"
    )


async def test_tv_find_saves_kind_host_serial_and_mac(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    async def find(_kind: object) -> list[DiscoveredTv]:
        return [ROKU]

    assert await tv_find(find=find) == EXIT_OK
    assert tomllib.loads(isolated_env.read_text(encoding="utf-8")) == {  # noqa: ASYNC240
        "tv_kind": "roku",
        "tv_host": "192.168.18.3",
        "tv_id_hint": "X00400FY4JAY",
        "tv_mac": "20:EF:BD:F6:8F:1D",
    }
    assert "TV encontrada: Roku Roku Express em 192.168.18.3" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("info", "code", "message"),
    [
        (INFO, EXIT_OK, "Roku pronto"),
        ({**INFO, "ecp-setting-mode": "limited"}, EXIT_FAILURE, "Controle por aplicativos"),
        ({**INFO, "ecp-setting-mode": "disabled"}, EXIT_FAILURE, "Padrão ou Permissivo"),
        (None, EXIT_FAILURE, "não respondeu"),
    ],
)
async def test_tv_pair_needs_no_pairing_only_network_access(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    info: dict[str, str] | None,
    code: int,
    message: str,
) -> None:
    async def fetch(_host: str) -> dict[str, str] | None:
        return info

    monkeypatch.setattr(tv_pair_command, "fetch_roku_info", fetch)
    settings = Settings(tv_kind="roku", tv_host="192.168.18.3")
    assert await tv_pair(settings, None, None, if_needed=True) == code
    captured = capsys.readouterr()
    assert message in captured.out + captured.err


async def test_session_declares_roku_keys_without_power_off_or_wake_on_lan() -> None:
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    settings = Settings(tv_kind="roku", tv_host="192.168.18.3")
    setup = build_tv(settings, clock, FakeTransport(), envelopes)
    assert setup is not None
    assert setup.capabilities[:2] == ["tv.remote", "tv.kind.roku"]
    assert {"tv.key.v3", "tv.key.INFO", "tv.key.REWIND"} <= set(setup.capabilities)
    assert "tv.power.off.v1" not in setup.capabilities
    assert {"tv.text.v1", "tv.app.launch.v1", "tv.apps.refresh.v1"} <= set(setup.handlers)
    assert setup.manager._wake_on_lan is None
    cleanup = await setup.handlers["tv.cleanup.v1"](Command("c1", "tv.cleanup.v1", {}))
    assert cleanup.status is ResultStatus.REJECTED
    assert setup.known.hint is None
    assert app_alias("12", "roku.app.id") == "roku.app.id12"
    assert app_alias("tvinput.hdmi1", "roku.app.id") == "tvinput.hdmi1"


DEVICE_INFO = (
    b"<device-info><serial-number>X00400FY4JAY</serial-number>"
    b"<power-mode>PowerOn</power-mode><ecp-setting-mode>permissive</ecp-setting-mode>"
    b"</device-info>"
)
APPS = b'<apps><app id="12">Netflix</app><app id="tvinput.hdmi1">HDMI 1</app></apps>'


def roku_setup(
    monkeypatch: pytest.MonkeyPatch, answer: Callable[[httpx.Request], httpx.Response]
) -> TvSetup:
    """The real Roku composition talking to a fake ECP through an in-memory transport."""
    driver = partial(RokuDriver, transport=httpx.MockTransport(answer), connect_retries=0)
    monkeypatch.setattr(tv_module, "RokuDriver", driver)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(
        Settings(tv_kind="roku", tv_host="192.168.18.3"), clock, FakeTransport(), envelopes
    )
    assert setup is not None
    return setup


def fake_ecp(
    posts: list[str], *, launch_status: int = 200
) -> Callable[[httpx.Request], httpx.Response]:
    def answer(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "POST":
            posts.append(path)
            return httpx.Response(launch_status if path.startswith("/launch/") else 200)
        bodies = {"/query/device-info": DEVICE_INFO, "/query/apps": APPS}
        return httpx.Response(200, content=bodies.get(path, b"<active-app/>"))

    return answer


async def test_text_keeps_working_after_the_session_closes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    posts: list[str] = []
    setup = roku_setup(monkeypatch, fake_ecp(posts))
    text = setup.handlers["tv.text.v1"]
    assert (await text(Command("t1", "tv.text.v1", {"text": "hi"}))).status is ResultStatus.OK
    await setup.manager.aclose()
    for index, word in enumerate(("bye", "again")):
        result = await text(Command(f"t{index + 2}", "tv.text.v1", {"text": word}))
        assert result.status is ResultStatus.OK, result
    assert posts[-5:] == [f"/keypress/Lit_{char}" for char in "again"]


async def test_a_saved_roku_shortcut_opens_before_the_app_list_is_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    posts: list[str] = []
    setup = roku_setup(monkeypatch, fake_ecp(posts))
    launch = setup.handlers["tv.app.launch.v1"]
    for package in ("roku.app.id12", "roku.app.idtvinput.hdmi1"):
        body = {"target": {"kind": "package", "value": package}}
        result = await launch(Command("l1", "tv.app.launch.v1", body))
        assert result.status is ResultStatus.OK, result
    assert posts == ["/launch/12", "/launch/tvinput.hdmi1"]


async def test_a_refused_roku_launch_is_a_structured_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    setup = roku_setup(monkeypatch, fake_ecp([], launch_status=404))
    body = {"target": {"kind": "package", "value": "roku.app.id12"}}
    result = await setup.handlers["tv.app.launch.v1"](Command("l1", "tv.app.launch.v1", body))
    assert result.status is ResultStatus.FAILED
    assert result.code == "tv_unreachable"


def test_every_roku_channel_gets_the_roku_prefix() -> None:
    assert app_alias("12", "roku.app.id", always=True) == "roku.app.id12"
    assert app_alias("tvinput.hdmi1", "roku.app.id", always=True) == "roku.app.idtvinput.hdmi1"
    assert app_alias("tvinput.1", "roku.app.id", always=True) == "roku.app.idtvinput_1"
    assert app_alias("org.tizen.browser") == "org.tizen.browser"


async def test_tv_volume_explains_that_a_roku_reports_no_volume(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def no_adb(_path: object) -> None:
        raise AssertionError("a Roku is never reached over adb")

    monkeypatch.setattr(tv_module, "locate_adb", no_adb)
    settings = Settings(tv_kind="roku", tv_host="192.168.18.3")
    assert await tv_module.tv_volume(settings) == EXIT_FAILURE
    assert "O Roku não informa o volume" in capsys.readouterr().out
