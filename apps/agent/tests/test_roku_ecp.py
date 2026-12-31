"""Roku ECP adapter against a fake ECP HTTP server on localhost (no real device)."""

import asyncio
import gzip
import ssl
import threading
from collections.abc import AsyncIterator, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest

from uniover_agent.adapters.tv_roku import (
    ROKU_BLOCKED_MESSAGE,
    RokuDriver,
    fetch_roku_info,
    parse_xml,
    roku_blocked,
    roku_call,
    roku_identity,
)
from uniover_agent.core.tv.locator import TvIdentity
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import TvNotPaired, TvSendUncertain, TvUnreachable

DEVICE_INFO = b"""<?xml version="1.0" encoding="UTF-8" ?>
<device-info>
\t<serial-number>X00400FY4JAY</serial-number>
\t<model-name>Roku Express</model-name>
\t<wifi-mac>20:ef:bd:f6:8f:1d</wifi-mac>
\t<is-tv>false</is-tv>
\t<power-mode>PowerOn</power-mode>
\t<ecp-setting-mode>permissive</ecp-setting-mode>
</device-info>"""
APPS = b"""<?xml version="1.0" encoding="UTF-8" ?>
<apps>
\t<app id="12" type="appl" version="5.1">Netflix</app>
\t<app id="837" type="appl" version="2.23">YouTube</app>
</apps>"""
ACTIVE = b'<active-app><app id="837" type="appl">YouTube</app></active-app>'


class FakeEcp:
    """Answers like a Roku; records every POST path."""

    def __init__(self) -> None:
        self.posts: list[str] = []
        self.device_info = DEVICE_INFO
        self.status = 200
        self.delay = 0.0
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: object) -> None:
                return

            def _reply(self, body: bytes) -> None:
                if outer.delay:
                    threading.Event().wait(outer.delay)
                self.send_response(outer.status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                pages = {
                    "/query/device-info": outer.device_info,
                    "/query/apps": APPS,
                    "/query/active-app": ACTIVE,
                }
                self._reply(pages.get(self.path, b""))

            def do_POST(self) -> None:
                outer.posts.append(self.path)
                self._reply(b"")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.handle_error = lambda *_args: None  # type: ignore[method-assign]
        self.port = self.server.server_address[1]

    def driver(self, **kwargs: object) -> RokuDriver:
        return RokuDriver("127.0.0.1", port=self.port, **kwargs)  # type: ignore[arg-type]


@pytest.fixture
def ecp() -> Iterator[FakeEcp]:
    fake = FakeEcp()
    thread = threading.Thread(target=fake.server.serve_forever, daemon=True)
    thread.start()
    try:
        yield fake
    finally:
        fake.server.shutdown()
        fake.server.server_close()


async def test_connect_reads_identity_model_and_active_app(ecp: FakeEcp) -> None:
    identities: list[TvIdentity] = []
    apps: list[str] = []
    driver = ecp.driver(on_identity=identities.append)
    driver.on_app(apps.append)
    await driver.connect()
    assert driver.connected
    assert driver.hardware == ("Roku", "Roku Express")
    assert identities[0].ids == ("X00400FY4JAY", "20:EF:BD:F6:8F:1D")
    assert identities[0].mac == "20:EF:BD:F6:8F:1D"
    assert apps == ["837"]


async def test_keys_map_to_ecp_names_and_long_press_uses_down_and_up(ecp: FakeEcp) -> None:
    driver = ecp.driver()
    for key in ("UP", "OK", "BACK", "HOME", "PLAY_PAUSE", "REWIND", "FAST_FORWARD", "INFO"):
        await driver.send_key(key)
    await driver.send_key("RIGHT", "START_LONG")
    await driver.send_key("RIGHT", "END_LONG")
    assert ecp.posts == [
        "/keypress/Up",
        "/keypress/Select",
        "/keypress/Back",
        "/keypress/Home",
        "/keypress/Play",
        "/keypress/Rev",
        "/keypress/Fwd",
        "/keypress/Info",
        "/keydown/Right",
        "/keyup/Right",
    ]


async def test_unknown_keys_are_reported_unsupported_and_nothing_is_sent(ecp: FakeEcp) -> None:
    driver = ecp.driver()
    for key in ("NUM_1", "RED", "INPUT"):
        with pytest.raises(TvSessionError) as caught:
            await driver.send_key(key)
        assert caught.value.code == "unsupported"
    assert ecp.posts == []


async def test_power_follows_the_roku_power_mode(ecp: FakeEcp) -> None:
    driver = ecp.driver()
    await driver.send_key("POWER")
    ecp.device_info = DEVICE_INFO.replace(b"PowerOn", b"DisplayOff")
    await driver.send_key("POWER")
    assert ecp.posts == ["/keypress/PowerOff", "/keypress/PowerOn"]


async def test_volume_and_power_are_best_effort_when_cec_fails(ecp: FakeEcp) -> None:
    driver = ecp.driver()
    ecp.status = 500
    await driver.send_key("VOLUME_UP")
    await driver.send_key("MUTE")
    with pytest.raises(TvUnreachable):
        await driver.send_key("HOME")
    assert ecp.posts == ["/keypress/VolumeUp", "/keypress/VolumeMute", "/keypress/Home"]


async def test_text_is_sent_letter_by_letter_url_encoded(ecp: FakeEcp) -> None:
    driver = ecp.driver()
    checked: list[bool] = []
    await driver.send_text("a ç/", before_send=lambda: checked.append(True))
    assert checked == [True]
    assert ecp.posts == [
        "/keypress/Lit_a",
        "/keypress/Lit_%20",
        "/keypress/Lit_%C3%A7",
        "/keypress/Lit_%2F",
    ]
    await driver.send_key("DEL")
    assert ecp.posts[-1] == "/keypress/Backspace"
    with pytest.raises(ValueError, match="texto vazio"):
        await driver.send_text("")


async def test_apps_are_listed_and_launched_by_id(ecp: FakeEcp) -> None:
    driver = ecp.driver()
    assert await driver.app_list() == [
        {"appId": "12", "name": "Netflix"},
        {"appId": "837", "name": "YouTube"},
    ]
    await driver.run_app("12")
    assert ecp.posts == ["/launch/12"]
    with pytest.raises(ValueError, match="links"):
        await driver.launch_link("https://example.com")


@pytest.mark.parametrize("mode", [b"limited", b"disabled"])
async def test_limited_or_disabled_mode_fails_with_the_settings_path(
    ecp: FakeEcp, mode: bytes
) -> None:
    ecp.device_info = DEVICE_INFO.replace(b"permissive", mode)
    driver = ecp.driver()
    with pytest.raises(TvNotPaired, match="Controle por aplicativos móveis"):
        await driver.connect()
    assert not driver.connected
    info = await fetch_roku_info("127.0.0.1", port=ecp.port)
    assert info is not None
    assert roku_blocked(info)


async def test_forbidden_answer_counts_as_limited_mode(ecp: FakeEcp) -> None:
    ecp.status = 403
    assert await fetch_roku_info("127.0.0.1", port=ecp.port) == {"ecp-setting-mode": "limited"}
    with pytest.raises(TvNotPaired) as caught:
        await ecp.driver().send_key("HOME")
    assert str(caught.value) == ROKU_BLOCKED_MESSAGE


async def test_timeout_is_unreachable_and_marks_the_channel_lost(ecp: FakeEcp) -> None:
    driver = ecp.driver(timeout_seconds=0.2)
    await driver.connect()
    lost: list[bool] = []
    driver.on_available(lost.append)
    ecp.delay = 0.6
    with pytest.raises(TvUnreachable):
        await driver.send_key("HOME")
    assert lost == [False]
    assert not driver.connected


async def test_connect_error_is_retried_then_reported() -> None:
    calls: list[str] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        raise httpx.ConnectError("recusado", request=request)

    with pytest.raises(TvUnreachable):
        await roku_call(
            "http://roku/keypress/Home",
            "POST",
            connect_retries=2,
            transport=httpx.MockTransport(refuse),
        )
    assert calls == ["/keypress/Home"] * 3
    assert await fetch_roku_info("roku", call=lambda _url: asyncio.sleep(0, (500, b""))) is None


def test_xml_with_entities_or_wrong_root_is_refused() -> None:
    assert parse_xml(b"<!DOCTYPE x [<!ENTITY a 'b'>]><apps/>", "apps") is None
    assert parse_xml(b"<apps/>", "device-info") is None
    assert parse_xml(b"not xml", "apps") is None
    assert roku_identity({"model-name": "Roku Express"}) is None
    assert roku_identity({"serial-number": "S1"}) is not None


def test_xml_dtd_is_refused_in_any_encoding() -> None:
    xml = '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE x [<!ENTITY a "E">]><apps>&a;</apps>'
    assert parse_xml(xml.encode("utf-16"), "apps") is None
    assert parse_xml(xml.encode("utf-16-be"), "apps") is None
    assert parse_xml(b"<apps/>", "apps") is not None


async def test_compressed_or_oversized_answers_are_refused() -> None:
    packed = gzip.compress(b"a" * 5_000_000)

    def gz(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=packed, headers={"Content-Encoding": "gzip"})

    def big(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"a" * 300_000)

    for handler in (gz, big):
        with pytest.raises(TvUnreachable):
            await roku_call("http://roku/query/apps", transport=httpx.MockTransport(handler))


async def test_answer_of_exactly_the_size_limit_is_kept_and_one_byte_more_is_refused() -> None:
    limit = 256 * 1024

    async def answer(size: int) -> tuple[int, bytes]:
        transport = httpx.MockTransport(lambda _r: httpx.Response(200, content=b"a" * size))
        return await roku_call("http://roku/query/apps", transport=transport)

    assert await answer(limit) == (200, b"a" * limit)
    with pytest.raises(TvUnreachable, match="grande demais"):
        await answer(limit + 1)


async def test_a_slow_trickle_hits_the_total_deadline() -> None:
    class Slow(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(20):
                await asyncio.sleep(0.1)
                yield b"x"

    def slow(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=Slow())

    with pytest.raises(TvUnreachable):
        await roku_call(
            "http://roku/query/apps", timeout_seconds=0.3, transport=httpx.MockTransport(slow)
        )


async def test_client_uses_the_shared_ssl_context(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[object] = []
    real = httpx.AsyncClient

    def spy(*args: object, **kwargs: object) -> httpx.AsyncClient:
        seen.append(kwargs.get("verify"))
        kwargs["transport"] = httpx.MockTransport(lambda _r: httpx.Response(200))
        return real(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr("uniover_agent.adapters.tv_roku.httpx.AsyncClient", spy)
    await roku_call("http://roku/query/apps")
    assert isinstance(seen[0], ssl.SSLContext)


async def test_post_failure_after_connecting_is_uncertain_and_text_is_not_resent(
    ecp: FakeEcp,
) -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("lento", request=request)

    with pytest.raises(TvSendUncertain):
        await roku_call("http://roku/keypress/Home", "POST", transport=httpx.MockTransport(timeout))
    with pytest.raises(TvUnreachable) as plain:
        await roku_call("http://roku/query/apps", transport=httpx.MockTransport(timeout))
    assert not isinstance(plain.value, TvSendUncertain)

    calls: list[str] = []

    def second_char_fails(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if len(calls) == 2:
            raise httpx.ConnectError("recusado", request=request)
        return httpx.Response(200)

    driver = RokuDriver("roku", transport=httpx.MockTransport(second_char_fails), connect_retries=0)
    with pytest.raises(TvSendUncertain):
        await driver.send_text("ab")


def test_zeroed_mac_is_skipped_for_the_ethernet_mac() -> None:
    info = {
        "serial-number": "A",
        "wifi-mac": "00:00:00:00:00:00",
        "ethernet-mac": "aa:bb:cc:dd:ee:01",
    }
    identity = roku_identity(info)
    assert identity is not None
    assert identity.mac == "AA:BB:CC:DD:EE:01"
    bad = roku_identity({"serial-number": "A", "wifi-mac": "00:00:00:00:00:00"})
    assert bad == TvIdentity(("A",), None)
    assert roku_identity({"serial-number": "A", "wifi-mac": "nope"}) == TvIdentity(("A",), None)


async def test_a_hung_connect_is_unreachable_not_uncertain() -> None:
    """Like httpcore: the handshake gives up after the connect timeout with ConnectTimeout."""

    async def hung(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(request.extensions["timeout"]["connect"])
        raise httpx.ConnectTimeout("sem resposta", request=request)

    with pytest.raises(TvUnreachable) as caught:
        await roku_call(
            "http://roku/keypress/Home",
            "POST",
            timeout_seconds=0.2,
            connect_retries=0,
            transport=httpx.MockTransport(hung),
        )
    assert not isinstance(caught.value, TvSendUncertain)


@pytest.mark.parametrize("encoding", ["SHIFT_JIS", "UTF-16-LE", "GBK"])
def test_multi_byte_encoding_declarations_are_refused(encoding: str) -> None:
    xml = f'<?xml version="1.0" encoding="{encoding}"?><device-info/>'
    raw = xml.encode("utf-16-le") if encoding == "UTF-16-LE" else xml.encode()
    assert parse_xml(raw, "device-info") is None


async def test_connect_with_a_multi_byte_answer_is_unreachable() -> None:
    body = b'<?xml version="1.0" encoding="SHIFT_JIS"?><device-info/>'
    transport = httpx.MockTransport(lambda _r: httpx.Response(200, content=body))
    with pytest.raises(TvUnreachable):
        await RokuDriver("roku", transport=transport).connect()


async def test_power_without_device_info_sends_nothing() -> None:
    posts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            posts.append(request.url.path)
        return httpx.Response(500 if request.method == "GET" else 200)

    driver = RokuDriver("roku", transport=httpx.MockTransport(handler))
    with pytest.raises(TvUnreachable):
        await driver.send_key("POWER")
    assert posts == []


async def test_connect_survives_identity_errors_and_a_missing_active_app() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/query/active-app":
            raise httpx.ReadTimeout("lento", request=request)
        return httpx.Response(200, content=DEVICE_INFO)

    def broken(_identity: TvIdentity) -> None:
        raise OSError("disco cheio")

    lost: list[bool] = []
    driver = RokuDriver("roku", transport=httpx.MockTransport(handler), on_identity=broken)
    driver.on_available(lost.append)
    await driver.connect()
    assert driver.connected
    assert lost == []


async def test_forbidden_command_drops_the_connection() -> None:
    status = {"code": 200}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(status["code"])
        body = DEVICE_INFO if request.url.path == "/query/device-info" else ACTIVE
        return httpx.Response(200, content=body)

    driver = RokuDriver("roku", transport=httpx.MockTransport(handler))
    await driver.connect()
    status["code"] = 403
    with pytest.raises(TvNotPaired):
        await driver.send_key("HOME")
    assert not driver.connected


def test_an_ethernet_roku_is_identified_by_its_ethernet_mac() -> None:
    info = {
        "serial-number": "S1",
        "network-type": "ethernet",
        "wifi-mac": "11:22:33:44:55:66",
        "ethernet-mac": "aa:bb:cc:dd:ee:ff",
    }
    identity = roku_identity(info)
    assert identity is not None
    assert identity.mac == "AA:BB:CC:DD:EE:FF"
    wifi = roku_identity({**info, "network-type": "wifi"})
    assert wifi is not None
    assert wifi.mac == "11:22:33:44:55:66"


async def test_a_long_power_press_releases_the_key_it_pressed() -> None:
    posts: list[str] = []
    mode = {"power": b"PowerOn"}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            posts.append(request.url.path)
            return httpx.Response(200)
        return httpx.Response(
            200, content=b"<device-info><power-mode>%s</power-mode></device-info>" % mode["power"]
        )

    driver = RokuDriver("roku", transport=httpx.MockTransport(handler))
    await driver.send_key("POWER", "START_LONG")
    mode["power"] = b"DisplayOff"
    await driver.send_key("POWER", "END_LONG")
    assert posts == ["/keydown/PowerOff", "/keyup/PowerOff"]


async def test_the_log_says_once_why_the_level_of_the_volume_is_not_shown(
    ecp: FakeEcp, caplog: pytest.LogCaptureFixture
) -> None:
    roku = ecp.driver()
    with caplog.at_level("INFO", logger="uniover_agent.adapters.tv_roku"):
        await roku.connect()
        await roku.disconnect()
        await roku.connect()
    lines = [r.getMessage() for r in caplog.records if "nível do volume" in r.getMessage()]
    assert len(lines) == 1
    assert "127.0.0.1" not in lines[0]
