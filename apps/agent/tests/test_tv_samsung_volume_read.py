"""Samsung Tizen: reading the volume from the UPnP renderer."""

import logging
from collections.abc import Callable

import httpx
import pytest

from uniover_agent.adapters import tv_samsung_volume as volume_module
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume, rendering_control_url

from .support_tv_samsung import DESCRIPTION, SOAP_VOLUME, upnp_tv


def discover(*locations: str) -> Callable[[str], list[str]]:
    return lambda _host: list(locations)


async def test_samsung_volume_is_read_from_the_description_on_the_renderer_port() -> None:
    requests: list[httpx.Request] = []
    searches: list[str] = []

    def never_searched(host: str) -> list[str]:
        searches.append(host)
        return []

    reader = SamsungVolume(
        "192.168.0.11", transport=upnp_tv(37, requests=requests), discover=never_searched
    )
    assert await reader.read() == 37
    assert reader.available is True
    assert reader.method == volume_module.METHOD_DESCRIPTION
    # Sem multicast: a descrição na porta do renderizador resolve, e o SSDP nem é perguntado.
    assert searches == []
    assert [(request.method, request.url.port, request.url.path) for request in requests] == [
        ("GET", 9197, "/dmr"),
        ("POST", 9197, "/upnp/control/RenderingControl1"),
    ]
    # O caminho que funcionou fica guardado: a leitura seguinte vai direto ao serviço.
    requests.clear()
    assert await reader.read() == 37
    assert [request.method for request in requests] == ["POST"]


async def test_samsung_volume_falls_back_to_the_fixed_control_address() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/upnp/control/RenderingControl1":
            return httpx.Response(200, text=SOAP_VOLUME.format(21))
        return httpx.Response(404)

    reader = SamsungVolume(
        "192.168.0.11", transport=httpx.MockTransport(respond), discover=discover()
    )
    assert await reader.read() == 21
    assert reader.method == volume_module.METHOD_DIRECT


async def test_samsung_volume_finds_a_renderer_that_only_ssdp_announces() -> None:
    description = DESCRIPTION.replace("/upnp/control/RenderingControl1", "/odd/control")
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.port == 9197:
            raise httpx.ConnectError("refused", request=request)
        if request.url.port == 9080:
            return httpx.Response(200, text="status=ok")
        if request.method == "GET":
            return httpx.Response(200, text=description)
        return httpx.Response(200, text=SOAP_VOLUME.format(44))

    reader = SamsungVolume(
        "192.168.0.11",
        transport=httpx.MockTransport(respond),
        # A TV anuncia vários dispositivos: o primeiro (texto puro) não é a descrição.
        discover=discover("http://192.168.0.11:9080", "http://192.168.0.11:7676/desc"),
    )
    assert await reader.read() == 44
    assert reader.method == volume_module.METHOD_SSDP
    posts = [(r.url.port, r.url.path) for r in requests if r.method == "POST"]
    assert posts[-1] == (7676, "/odd/control")


async def test_samsung_volume_without_the_service_backs_off_then_stops_asking() -> None:
    requests: list[httpx.Request] = []
    searches: list[str] = []

    def only_netflix(host: str) -> list[str]:
        searches.append(host)
        return ["http://192.168.0.11:9080", "http://192.168.0.11:9110/ip_control"]

    now = [100.0]
    reader = SamsungVolume(
        "192.168.0.11",
        transport=upnp_tv(None, requests=requests, renderer=False),
        discover=only_netflix,
        monotonic=lambda: now[0],
    )
    assert reader.available is None
    assert await reader.read() is None
    # Uma falha não é veredito (o serviço de uma TV que acabou de ligar pode demorar a subir).
    assert reader.available is None
    # Dentro da espera nada vai à rede.
    asked = len(requests)
    assert await reader.read() is None
    assert len(requests) == asked
    for wait in volume_module.RETRY_STEPS_SECONDS[:-1]:
        now[0] += wait
        assert await reader.read() is None
    assert reader.available is False
    assert len(searches) == len(volume_module.RETRY_STEPS_SECONDS)
    # Com o veredito dado, a TV não é perguntada antes do descanso, nem com a sessão reaberta.
    asked = len(requests)
    now[0] += volume_module.REST_STEPS_SECONDS[0] - 1
    assert await reader.read() is None
    reader.reset()
    assert await reader.read() is None
    assert len(requests) == asked
    # Passado o prazo longo, a TV pode ter mudado: pergunta de novo.
    now[0] += volume_module.REDISCOVER_SECONDS
    reader.reset()
    assert reader.available is None
    assert await reader.read() is None
    assert len(requests) > asked


async def test_samsung_volume_recovers_when_the_service_comes_up_after_the_session_opens() -> None:
    service_up = [False]

    def respond(request: httpx.Request) -> httpx.Response:
        if not service_up[0]:
            raise httpx.ConnectError("refused", request=request)
        if request.method == "GET":
            return httpx.Response(200, text=DESCRIPTION)
        return httpx.Response(200, text=SOAP_VOLUME.format(30))

    reader = SamsungVolume(
        "192.168.0.11", transport=httpx.MockTransport(respond), discover=discover()
    )
    assert await reader.read() is None
    service_up[0] = True
    # A sessão reabre: sem veredito ainda, a cascata roda de novo na hora.
    reader.reset()
    assert await reader.read() == 30
    assert reader.available is True


async def test_samsung_volume_goes_through_the_cascade_again_when_the_remembered_path_dies() -> (
    None
):
    state = {"description": True}
    description = DESCRIPTION.replace("/upnp/control/RenderingControl1", "/custom/control")
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.method == "GET":
            return httpx.Response(200 if state["description"] else 404, text=description)
        if request.url.path == "/custom/control":
            return (
                httpx.Response(200, text=SOAP_VOLUME.format(9))
                if state["description"]
                else httpx.Response(404)
            )
        if request.url.path == "/upnp/control/RenderingControl1":
            return httpx.Response(200, text=SOAP_VOLUME.format(12))
        return httpx.Response(404)

    reader = SamsungVolume(
        "192.168.0.11", transport=httpx.MockTransport(respond), discover=discover()
    )
    assert await reader.read() == 9
    assert reader.method == volume_module.METHOD_DESCRIPTION
    state["description"] = False
    requests.clear()
    assert await reader.read() == 12
    assert reader.method == volume_module.METHOD_DIRECT
    assert [(r.method, r.url.path) for r in requests] == [
        ("POST", "/custom/control"),
        ("GET", "/dmr"),
        ("POST", "/upnp/control/RenderingControl1"),
    ]


async def test_samsung_volume_follows_the_url_base_of_the_description() -> None:
    description = (
        '<root xmlns="urn:schemas-upnp-org:device-1-0">'
        "<URLBase>http://192.168.0.11:7676/</URLBase><device><deviceList><device><serviceList>"
        "<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>"
        "<controlURL>upnp/control/RenderingControl1</controlURL></service>"
        "</serviceList></device></deviceList></device></root>"
    )
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.method == "GET":
            return httpx.Response(200, text=description)
        return httpx.Response(200, text=SOAP_VOLUME.format(12))

    reader = SamsungVolume(
        "192.168.0.11", transport=httpx.MockTransport(respond), discover=discover()
    )
    assert await reader.read() == 12
    assert [(r.method, r.url.port, r.url.path) for r in requests] == [
        ("GET", 9197, "/dmr"),
        ("POST", 7676, "/upnp/control/RenderingControl1"),
    ]


async def test_samsung_volume_never_raises_whatever_goes_wrong() -> None:
    def broken(host: str) -> list[str]:
        raise RuntimeError(host)

    nothing = upnp_tv(None, renderer=False)
    assert await SamsungVolume("192.168.0.11", discover=broken, transport=nothing).read() is None

    garbage = httpx.MockTransport(
        lambda request: httpx.Response(200, content=bytes([255, 254, 60]))
    )
    reader = SamsungVolume(
        "192.168.0.11", transport=garbage, discover=discover("http://192.168.0.11:9080")
    )
    assert await reader.read() is None
    assert await reader.read() is None


async def test_samsung_volume_ignores_announcements_that_point_to_another_machine() -> None:
    requests: list[httpx.Request] = []
    reader = SamsungVolume(
        "192.168.0.11",
        transport=upnp_tv(None, requests=requests, renderer=False),
        discover=discover("http://10.0.0.9:9197/dmr"),
    )
    assert await reader.read() is None
    assert all(request.url.host == "192.168.0.11" for request in requests)


async def test_samsung_volume_reads_nothing_when_the_service_fails() -> None:
    reader = SamsungVolume("192.168.0.11", transport=upnp_tv(None), discover=discover())
    assert await reader.read() is None
    # Uma falha de leitura não é veredito: a TV tem o serviço, mas ele não devolveu o nível.
    assert reader.available is None


async def test_samsung_volume_diagnosis_reports_every_path_without_sending_keys() -> None:
    reader = SamsungVolume(
        "192.168.0.11", transport=upnp_tv(55), discover=discover("http://192.168.0.11:9197/dmr")
    )
    attempts = await reader.diagnose()
    assert [(a.method, a.ok) for a in attempts] == [
        (volume_module.METHOD_DESCRIPTION, True),
        (volume_module.METHOD_DIRECT, False),
        (volume_module.METHOD_SSDP, False),
    ]
    assert "55" in attempts[0].detail
    assert all("192.168" not in a.detail for a in attempts)

    dead = SamsungVolume(
        "192.168.0.11", transport=upnp_tv(None, renderer=False), discover=discover()
    )
    assert not any(a.ok for a in await dead.diagnose())


async def test_the_log_never_carries_the_internal_address_of_the_tv(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # O registro sai do PC pela manutenção remota: nem host, nem porta, nem caminho do serviço.
    reader = SamsungVolume(
        "192.168.0.11",
        transport=upnp_tv(37),
        discover=discover("http://192.168.0.11:9080", "http://192.168.0.11:9197/dmr"),
    )
    failing = SamsungVolume(
        "192.168.0.11", transport=upnp_tv(None, renderer=False), discover=discover()
    )
    with caplog.at_level(logging.DEBUG, logger=volume_module.__name__):
        assert await reader.read() == 37
        assert await failing.read() is None
    messages = [record.getMessage() for record in caplog.records]
    assert any("lido pelo caminho" in message for message in messages)
    for leaked in ("192.168", "9197", "9080", "/dmr", "RenderingControl1", "http"):
        assert not any(leaked in message for message in messages), leaked


def test_samsung_rendering_control_url_needs_xml_with_the_service() -> None:
    assert rendering_control_url("status=ok", "http://tv:9080/") is None
    assert rendering_control_url("<root/>", "http://tv:9080/") is None
    assert (
        rendering_control_url(DESCRIPTION, "http://tv:9197/dmr")
        == "http://tv:9197/upnp/control/RenderingControl1"
    )
