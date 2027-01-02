"""Samsung Tizen: app list, icons and launch."""

import asyncio
import base64
from pathlib import Path

import httpx

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.tv_icon_files import TvIconFiles
from uniover_agent.adapters.tv_samsung import (
    SamsungTvDriver,
)
from uniover_agent.core import (
    EnvelopeFactory,
    EnvelopeGate,
    TvSessionManager,
)
from uniover_agent.core.tv.samsung_apps import SamsungTvApps

from .support import AGENT_ID
from .support_icons import png_bytes
from .support_tv_samsung import (
    FakeSamsungClient,
    factory,
    power_on,
)


async def test_samsung_apps_use_a_valid_alias_but_launch_the_original_app_id() -> None:
    client = FakeSamsungClient()
    client.apps = []  # Firmware sem EDEN: a lista vem do catálogo REST abaixo.

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path.endswith("/111299001912"):
            return httpx.Response(200, json={"id": "111299001912", "name": "Vídeo"})
        return httpx.Response(404)

    transport = httpx.MockTransport(respond)
    driver = SamsungTvDriver(
        "192.168.0.11",
        "token-anterior",
        "UniOver",
        factory=factory(client),
        fetch_power=power_on,
        rest_transport=transport,
    )
    manager = TvSessionManager(FakeClock(), driver, hibernate_seconds=10)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    apps = SamsungTvApps(manager, driver, FakeTransport(), envelopes)
    entries = await apps.refresh()
    assert [entry.package for entry in entries] == ["samsung.app.id111299001912"]
    await apps.launch_package(entries[0].package)
    assert client.runs == [("111299001912", "NATIVE_LAUNCH", "")]
    assert apps.last_opened_app_id == "111299001912"


def with_icons(
    manager: TvSessionManager,
    driver: SamsungTvDriver,
    transport: FakeTransport,
    envelopes: EnvelopeFactory,
    folder: Path,
) -> SamsungTvApps:
    files = TvIconFiles(folder, "samsung")
    return SamsungTvApps(
        manager, driver, transport, envelopes, icon_source=driver, icon_files=files
    )


async def icons_asked(apps: SamsungTvApps) -> None:
    """One pass of the background task that asks for the icons."""
    assert apps.icons is not None
    await apps.icons._pass()


async def test_samsung_ws_list_publishes_its_square_icon_in_the_v2_contract(
    tmp_path: Path,
) -> None:
    client = FakeSamsungClient()
    client.apps = [{"appId": "111299001912", "name": "YouTube", "icon": "/icons/youtube.png"}]
    png = (
        "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGN4yinyHxkzkC4A"
        "AD/YIBHrRBzaAAAAAElFTkSuQmCC"
    )
    client.icons["/icons/youtube.png"] = png
    driver = SamsungTvDriver(
        "192.168.0.11", "token-anterior", "UniOver", factory=factory(client), fetch_power=power_on
    )
    manager = TvSessionManager(FakeClock(), driver)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    transport = FakeTransport()
    apps = with_icons(manager, driver, transport, envelopes, tmp_path)

    listed = await apps.refresh()
    await apps.publish(listed)
    await icons_asked(apps)

    (_, message) = transport.sent
    assert message["type"] == "tv.apps.v2"
    icon = message["body"]["apps"][0]["icon"]
    assert icon == {"mime": "image/png", "data": png}


async def test_samsung_publishes_the_non_square_icon_the_tv_provides(
    tmp_path: Path,
) -> None:
    client = FakeSamsungClient()
    client.apps = [{"appId": "111299001912", "name": "YouTube", "icon": "/icons/youtube.png"}]
    wide = base64.b64encode(png_bytes(32, 18)).decode()
    client.icons["/icons/youtube.png"] = wide
    driver = SamsungTvDriver(
        "192.168.0.11", "token-anterior", "UniOver", factory=factory(client), fetch_power=power_on
    )
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
    transport = FakeTransport()
    manager = TvSessionManager(FakeClock(), driver)
    apps = with_icons(manager, driver, transport, envelopes, tmp_path)

    await apps.publish(await apps.refresh())
    await icons_asked(apps)

    (_, message) = transport.sent
    assert message["body"]["apps"][0]["icon"] == {"mime": "image/png", "data": wide}


async def test_samsung_catalog_probes_only_installed_apps_and_extra_ids() -> None:
    async def respond(request: httpx.Request) -> httpx.Response:
        app_id = request.url.path.rsplit("/", maxsplit=1)[-1]
        if app_id == "111299001912":
            return httpx.Response(200, json={"id": app_id, "name": "YouTube"})
        if app_id == "meu.app":
            return httpx.Response(200, json={"id": app_id, "name": "Meu app"})
        if app_id == "lento.app":
            await asyncio.sleep(0.1)
        return httpx.Response(404)

    driver = SamsungTvDriver(
        "192.168.0.11",
        None,
        "UniOver",
        app_ids=("meu.app", "lento.app"),
        rest_transport=httpx.MockTransport(respond),
        app_timeout_seconds=0.01,
        app_list_timeout_seconds=0.2,
    )
    assert await driver.app_list() == [
        {"appId": "111299001912", "name": "YouTube"},
        {"appId": "meu.app", "name": "Meu app"},
    ]


async def test_samsung_app_launch_uses_rest_before_the_websocket_and_falls_back() -> None:
    client = FakeSamsungClient()

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path.endswith("/111299001912"):
            return httpx.Response(200)
        return httpx.Response(500)

    driver = SamsungTvDriver(
        "192.168.0.11",
        "token-anterior",
        "UniOver",
        factory=factory(client),
        fetch_power=power_on,
        rest_transport=httpx.MockTransport(respond),
    )
    await driver.run_app("111299001912")
    assert client.runs == []
    await driver.connect()
    await driver.run_app("sem-rest")
    assert client.runs == [("sem-rest", "NATIVE_LAUNCH", "")]
