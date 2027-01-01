"""Shared setup of the Samsung TV tests: fake client, driver factory and simulated renderer."""

from collections.abc import Callable, Collection
from typing import Any

import httpx

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_samsung import (
    SamsungClient,
    SamsungTvDriver,
    TextOutcome,
)
from uniover_agent.core import (
    TvSessionManager,
)


class FakeSamsungClient:
    """Cliente síncrono da biblioteca, sem rede e com o token que a TV devolve no aceite."""

    def __init__(self, token: str | None = None) -> None:
        self.token: str | None = token or "token-novo"
        self.opens = 0
        self.closes = 0
        self.keys: list[tuple[str, str]] = []
        self.apps: list[dict[str, Any]] | None = [
            {"appId": "111299001912", "name": "Vídeo"},
            {"appId": "org.tizen.browser", "name": "Internet"},
        ]
        self.icons: dict[str, str] = {}
        self.runs: list[tuple[str, str, str]] = []

    def open(self) -> object:
        self.opens += 1
        return object()

    def close(self) -> None:
        self.closes += 1

    def send_key(
        self,
        key: str,
        times: int = 1,
        key_press_delay: float | None = None,
        cmd: str = "Click",
    ) -> None:
        del times, key_press_delay
        self.keys.append((key, cmd))

    def app_list(self) -> list[dict[str, Any]] | None:
        return self.apps

    def send_text(self, text: str) -> TextOutcome:
        self.texts = [*getattr(self, "texts", []), text]
        return "sent"

    def app_icon(self, icon_path: str) -> str | None:
        return self.icons.get(icon_path)

    def icon_catalog(self, icon_paths: Collection[str]) -> None:
        self.catalogs = [*getattr(self, "catalogs", []), set(icon_paths)]

    def run_app(self, app_id: str, app_type: str = "DEEP_LINK", meta_tag: str = "") -> None:
        self.runs.append((app_id, app_type, meta_tag))


def factory(client: FakeSamsungClient) -> Callable[[str, str | None, str], SamsungClient]:
    def build(host: str, token: str | None, name: str) -> SamsungClient:
        del host, token, name
        return client

    return build


async def power_on(host: str) -> bool | None:
    del host
    return True


async def power_off(host: str) -> bool | None:
    del host
    return False


def manager_for(client: FakeSamsungClient) -> tuple[FakeClock, SamsungTvDriver, TvSessionManager]:
    clock = FakeClock()
    driver = SamsungTvDriver(
        "192.168.0.11", "token-anterior", "UniOver", factory=factory(client), fetch_power=power_on
    )
    return clock, driver, TvSessionManager(clock, driver, hibernate_seconds=10)


DESCRIPTION = """
    <root xmlns="urn:schemas-upnp-org:device-1-0"><device><serviceList><service>
    <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
    <controlURL>/upnp/control/RenderingControl1</controlURL>
    </service></serviceList></device></root>
"""
SOAP_VOLUME = (
    "<s:Envelope xmlns:s='http://schemas.xmlsoap.org/soap/envelope/'><s:Body>"
    "<u:GetVolumeResponse xmlns:u='urn:schemas-upnp-org:service:RenderingControl:1'>"
    "<CurrentVolume>{}</CurrentVolume></u:GetVolumeResponse>"
    "</s:Body></s:Envelope>"
)


def upnp_tv(
    volume: int | None = 37,
    *,
    requests: list[httpx.Request] | None = None,
    renderer: bool = True,
) -> httpx.MockTransport:
    """A TV simulada: o renderizador em `:9197/dmr`, o servidor da Netflix em `:9080`.

    Com `renderer=False` a TV não tem o serviço: tudo o que se pergunta é 404.
    """

    def respond(request: httpx.Request) -> httpx.Response:
        if requests is not None:
            requests.append(request)
        if not renderer:
            return httpx.Response(404)
        if request.url.port == 9080:
            return httpx.Response(200, text="status=ok")
        if request.method == "GET" and request.url.path == "/dmr":
            return httpx.Response(200, text=DESCRIPTION)
        if request.method == "POST" and request.url.path == "/upnp/control/RenderingControl1":
            assert request.headers["SOAPACTION"].endswith('#GetVolume"')
            if volume is None:
                return httpx.Response(500)
            return httpx.Response(200, text=SOAP_VOLUME.format(volume))
        return httpx.Response(404)

    return httpx.MockTransport(respond)
