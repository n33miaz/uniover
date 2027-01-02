"""Bordas e erros do módulo `tv_samsung_volume` que os testes de `test_tv_samsung_volume_read.py`
não cobrem: níveis fora da faixa, XML torto, descrições forjadas, espera entre
tentativas, diagnóstico com erro inesperado e as respostas estranhas do SSDP. Nada de rede:
transporte e soquete são dublês."""

import socket
import ssl
from collections.abc import Callable

import httpx
import pytest

from uniover_agent.adapters import tv_samsung_ssdp as ssdp_module
from uniover_agent.adapters import tv_samsung_volume as volume_module
from uniover_agent.adapters.tv_samsung_ssdp import ssdp_locations as real_ssdp_locations
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume, rendering_control_url

HOST = "192.168.0.11"
SERVICE = "urn:schemas-upnp-org:service:RenderingControl:1"
CONTROL = "/upnp/control/RenderingControl1"


def description_of(*services: tuple[str, str | None], base: str | None = None) -> str:
    """Descrição UPnP mínima com os serviços `(tipo, controlURL)` dados."""
    items = ""
    for kind, control in services:
        url = "" if control is None else f"<controlURL>{control}</controlURL>"
        items += f"<service><serviceType>{kind}</serviceType>{url}</service>"
    url_base = "" if base is None else f"<URLBase>{base}</URLBase>"
    return (
        f'<root xmlns="urn:schemas-upnp-org:device-1-0">{url_base}'
        f"<device><serviceList>{items}</serviceList></device></root>"
    )


def soap_of(inner: str) -> str:
    return (
        "<s:Envelope xmlns:s='http://schemas.xmlsoap.org/soap/envelope/'><s:Body>"
        f"<u:GetVolumeResponse xmlns:u='{SERVICE}'>{inner}</u:GetVolumeResponse>"
        "</s:Body></s:Envelope>"
    )


def fixed_control_tv(body: str, requests: list[httpx.Request] | None = None) -> httpx.MockTransport:
    """TV sem descrição (404) cujo endereço fixo de controle responde `body` ao POST."""

    def respond(request: httpx.Request) -> httpx.Response:
        if requests is not None:
            requests.append(request)
        if request.method == "POST" and request.url.path == CONTROL:
            return httpx.Response(200, text=body)
        return httpx.Response(404)

    return httpx.MockTransport(respond)


def no_discovery(_host: str) -> list[str]:
    return []


def reader_of(transport: httpx.MockTransport, **extra: object) -> SamsungVolume:
    return SamsungVolume(
        HOST,
        transport=transport,
        discover=extra.pop("discover", no_discovery),  # type: ignore[arg-type]
        **extra,  # type: ignore[arg-type]
    )


# --- nível devolvido pela TV ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("150", 100), ("-5", 0), ("0", 0), ("100", 100), ("  42\n", 42), ("+30", 30)],
)
async def test_the_level_is_clamped_to_zero_through_one_hundred(raw: str, expected: int) -> None:
    transport = fixed_control_tv(soap_of(f"<CurrentVolume>{raw}</CurrentVolume>"))
    assert await reader_of(transport).read() == expected


@pytest.mark.parametrize(
    "inner",
    [
        "<CurrentVolume>alto</CurrentVolume>",
        "<CurrentVolume>37.5</CurrentVolume>",
        "<CurrentVolume>1e2</CurrentVolume>",
        "<CurrentVolume></CurrentVolume>",
        "<CurrentVolume>   </CurrentVolume>",
        "<CurrentMute>0</CurrentMute>",
        "",
    ],
)
async def test_a_level_that_is_not_an_integer_is_unknown(inner: str) -> None:
    reader = reader_of(fixed_control_tv(soap_of(inner)))
    assert await reader.read() is None
    assert reader.available is None


async def test_the_first_level_with_text_wins_when_the_answer_repeats_the_element() -> None:
    inner = "<CurrentVolume></CurrentVolume><CurrentVolume>12</CurrentVolume>"
    assert await reader_of(fixed_control_tv(soap_of(inner))).read() == 12


async def test_a_soap_answer_that_is_not_xml_is_unknown_and_does_not_raise() -> None:
    assert await reader_of(fixed_control_tv("<html><body>erro")).read() is None


async def test_the_request_to_the_service_is_a_get_volume_for_the_master_channel() -> None:
    requests: list[httpx.Request] = []
    transport = fixed_control_tv(soap_of("<CurrentVolume>8</CurrentVolume>"), requests)
    assert await reader_of(transport).read() == 8
    post = next(request for request in requests if request.method == "POST")
    body = post.content.decode()
    assert "<u:GetVolume " in body
    assert f'xmlns:u="{SERVICE}"' in body
    assert "<InstanceID>0</InstanceID><Channel>Master</Channel>" in body
    assert post.headers["SOAPACTION"] == f'"{SERVICE}#GetVolume"'
    assert post.headers["Content-Type"].startswith("text/xml")


async def test_a_timeout_or_a_soap_fault_counts_as_no_answer() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            raise httpx.ReadTimeout("lento", request=request)
        return httpx.Response(404)

    assert await reader_of(httpx.MockTransport(respond)).read() is None

    fault = httpx.MockTransport(lambda request: httpx.Response(500, text=soap_of("")))
    assert await reader_of(fault).read() is None


# --- descrição UPnP --------------------------------------------------------------------------


def test_the_service_type_is_matched_ignoring_case() -> None:
    text = description_of((SERVICE.upper(), "/c"))
    assert rendering_control_url(text, "http://tv:9197/dmr") == "http://tv:9197/c"


def test_only_the_rendering_control_service_is_taken_among_several() -> None:
    text = description_of(
        ("urn:schemas-upnp-org:service:AVTransport:1", "/av"),
        (SERVICE, None),
        (SERVICE, "/rc"),
    )
    # O primeiro RenderingControl não traz `controlURL`: vale o seguinte.
    assert rendering_control_url(text, "http://tv:9197/dmr") == "http://tv:9197/rc"


def test_a_description_without_the_service_or_with_empty_fields_has_no_control() -> None:
    other = description_of(("urn:schemas-upnp-org:service:AVTransport:1", "/av"))
    assert rendering_control_url(other, "http://tv:9197/dmr") is None
    assert rendering_control_url(description_of((SERVICE, None)), "http://tv:9197/dmr") is None
    assert rendering_control_url(description_of((SERVICE, "  ")), "http://tv:9197/dmr") is None
    assert rendering_control_url("", "http://tv:9197/dmr") is None


def test_a_relative_control_is_resolved_against_the_address_of_the_description() -> None:
    text = description_of((SERVICE, "control"))
    assert rendering_control_url(text, "http://tv:7676/a/b/desc") == "http://tv:7676/a/b/control"


def test_an_absolute_control_url_is_kept_as_it_is() -> None:
    text = description_of((SERVICE, "http://tv:1234/ctl"))
    assert rendering_control_url(text, "http://tv:9197/dmr") == "http://tv:1234/ctl"


def test_the_url_base_of_the_description_wins_over_the_address_it_was_fetched_from() -> None:
    text = description_of((SERVICE, "ctl"), base="http://tv:5000/x/")
    assert rendering_control_url(text, "http://tv:9197/dmr") == "http://tv:5000/x/ctl"


def test_an_empty_url_base_falls_back_to_the_address_of_the_description() -> None:
    text = description_of((SERVICE, "/ctl"), base="")
    assert rendering_control_url(text, "http://tv:9197/dmr") == "http://tv:9197/ctl"


async def test_a_description_that_points_to_another_machine_is_not_followed() -> None:
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/dmr":
            forged = description_of((SERVICE, "/ctl"), base="http://10.0.0.9:80/")
            return httpx.Response(200, text=forged)
        return httpx.Response(404)

    assert await reader_of(httpx.MockTransport(respond)).read() is None
    # Nem a descrição forjada nem o seu `controlURL` receberam o SOAP: só a TV foi consultada.
    assert {request.url.host for request in requests} == {HOST}


async def test_an_absolute_control_to_a_stranger_in_the_description_is_skipped() -> None:
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/dmr":
            return httpx.Response(200, text=description_of((SERVICE, "http://evil.example/ctl")))
        return httpx.Response(404)

    reader = reader_of(httpx.MockTransport(respond))
    attempts = await reader.diagnose()
    assert attempts[0] == volume_module.VolumeAttempt(
        volume_module.METHOD_DESCRIPTION, False, "o serviço não devolveu o nível"
    )
    assert all(request.url.host == HOST for request in requests)


# --- cascata, espera e veredito ----------------------------------------------------------


def silent_tv(counter: list[int]) -> httpx.MockTransport:
    def respond(request: httpx.Request) -> httpx.Response:
        counter.append(1)
        return httpx.Response(404)

    return httpx.MockTransport(respond)


async def test_each_failed_cascade_waits_the_next_step_before_asking_again() -> None:
    counter: list[int] = []
    now = [1000.0]
    reader = reader_of(silent_tv(counter), monotonic=lambda: now[0])
    steps = volume_module.RETRY_STEPS_SECONDS

    assert await reader.read() is None
    per_cascade = len(counter)
    assert per_cascade > 0

    for index, wait in enumerate(steps[:-1], start=1):
        # Um instante antes do fim da espera nada vai à rede; no fim, a cascata roda de novo.
        now[0] += wait - 0.1
        before = len(counter)
        assert await reader.read() is None
        assert len(counter) == before
        now[0] += 0.1
        assert await reader.read() is None
        assert len(counter) == before + per_cascade, index

    assert reader.available is False
    # Depois do último passo só o uso pergunta, com um descanso que cresce até o mais longo.
    rests = volume_module.REST_STEPS_SECONDS
    for rest in (*rests, rests[-1]):
        assert reader.retry_in is None
        now[0] += rest - 0.1
        before = len(counter)
        assert await reader.read() is None
        assert len(counter) == before
        now[0] += 0.1
        assert await reader.read() is None
        assert len(counter) == before + per_cascade, rest


async def test_reset_forgets_the_verdict_exactly_at_the_rediscover_age() -> None:
    now = [0.0]
    reader = reader_of(silent_tv([]), monotonic=lambda: now[0])
    for wait in volume_module.RETRY_STEPS_SECONDS:
        now[0] += wait
        await reader.read()
    assert reader.available is False

    now[0] += volume_module.REDISCOVER_SECONDS - 1
    reader.reset()
    assert reader.available is False
    now[0] += 1
    reader.reset()
    assert reader.available is None


async def test_reset_keeps_a_path_that_worked_however_old_it_is() -> None:
    now = [0.0]
    transport = fixed_control_tv(soap_of("<CurrentVolume>25</CurrentVolume>"))
    reader = reader_of(transport, monotonic=lambda: now[0])
    assert await reader.read() == 25
    now[0] += volume_module.REDISCOVER_SECONDS * 10
    reader.reset()
    assert reader.available is True
    assert reader.method == volume_module.METHOD_DIRECT


async def test_a_new_session_before_any_read_is_harmless() -> None:
    reader = reader_of(fixed_control_tv(soap_of("<CurrentVolume>3</CurrentVolume>")))
    reader.reset()
    assert reader.available is None
    assert reader.method is None
    assert await reader.read() == 3


async def test_a_success_clears_the_failure_count_so_the_verdict_starts_over() -> None:
    up = [False]

    def respond(request: httpx.Request) -> httpx.Response:
        if up[0] and request.method == "POST":
            return httpx.Response(200, text=soap_of("<CurrentVolume>60</CurrentVolume>"))
        return httpx.Response(404)

    now = [0.0]
    reader = reader_of(httpx.MockTransport(respond), monotonic=lambda: now[0])
    for wait in volume_module.RETRY_STEPS_SECONDS[:-1]:
        now[0] += wait
        await reader.read()
    # Três falhas: a próxima, se falhasse, daria o veredito. O serviço sobe antes.
    up[0] = True
    now[0] += volume_module.RETRY_STEPS_SECONDS[-2]
    assert await reader.read() == 60
    assert reader.available is True


async def test_an_error_outside_the_http_layer_is_swallowed_by_read_without_backoff() -> None:
    calls: list[int] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise RuntimeError("falha do transporte")

    reader = reader_of(httpx.MockTransport(respond), monotonic=lambda: 0.0)
    assert await reader.read() is None
    assert await reader.read() is None
    # A cascata nem chegou a contar a falha: sem veredito e sem espera entre as leituras.
    assert reader.available is None
    assert len(calls) >= 2


# --- diagnóstico -----------------------------------------------------------------------------


async def test_the_diagnosis_turns_an_unexpected_error_into_one_error_line() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        raise RuntimeError("falha do transporte")

    attempts = await reader_of(httpx.MockTransport(respond)).diagnose()
    assert attempts[-1] == volume_module.VolumeAttempt("erro", False, "RuntimeError")
    assert all(HOST not in attempt.detail for attempt in attempts)


async def test_the_diagnosis_notes_a_discovery_that_raises_and_keeps_going() -> None:
    def broken(host: str) -> list[str]:
        raise OSError(host)

    attempts = await reader_of(fixed_control_tv(soap_of("")), discover=broken).diagnose()
    assert [attempt.method for attempt in attempts] == [
        volume_module.METHOD_DESCRIPTION,
        volume_module.METHOD_DIRECT,
        volume_module.METHOD_SSDP,
    ]
    assert attempts[-1].detail == "falhou (OSError)"
    assert attempts[0].detail == "sem serviço de volume neste caminho"
    assert attempts[1].detail == "o serviço não devolveu o nível"


async def test_the_diagnosis_marks_later_paths_as_not_tested_after_one_answers() -> None:
    transport = fixed_control_tv(soap_of("<CurrentVolume>70</CurrentVolume>"))
    attempts = await reader_of(transport).diagnose()
    assert [(a.method, a.ok) for a in attempts] == [
        (volume_module.METHOD_DESCRIPTION, False),
        (volume_module.METHOD_DIRECT, True),
        (volume_module.METHOD_SSDP, False),
    ]
    assert attempts[1].detail == "nível 70"
    assert attempts[2].detail.startswith("não testado")


async def test_the_diagnosis_drops_the_stored_path_and_asks_again() -> None:
    answers = iter([10, 20])

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(
                200, text=soap_of(f"<CurrentVolume>{next(answers)}</CurrentVolume>")
            )
        return httpx.Response(404)

    reader = reader_of(httpx.MockTransport(respond))
    assert await reader.read() == 10
    attempts = await reader.diagnose()
    assert any(attempt.ok and attempt.detail == "nível 20" for attempt in attempts)


async def test_the_diagnosis_of_a_dead_tv_clears_the_remembered_path() -> None:
    state = {"up": True}

    def respond(request: httpx.Request) -> httpx.Response:
        if state["up"] and request.method == "POST":
            return httpx.Response(200, text=soap_of("<CurrentVolume>5</CurrentVolume>"))
        return httpx.Response(404)

    reader = reader_of(httpx.MockTransport(respond))
    assert await reader.read() == 5
    state["up"] = False
    assert not any(attempt.ok for attempt in await reader.diagnose())
    assert reader.available is None


async def test_the_diagnosis_skips_an_announcement_that_belongs_to_another_machine() -> None:
    requests: list[httpx.Request] = []
    transport = fixed_control_tv("", requests)
    attempts = await reader_of(
        transport, discover=lambda _host: ["http://10.0.0.9:9197/dmr"]
    ).diagnose()
    assert attempts[-1].detail == "sem serviço de volume neste caminho"
    assert all(request.url.host == HOST for request in requests)


# --- cliente HTTP padrão ---------------------------------------------------------------------


async def test_without_a_transport_the_client_uses_the_verified_ssl_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    context = ssl.create_default_context()
    asked: list[bool] = []

    class FakeContexts:
        async def verified(self) -> ssl.SSLContext:
            asked.append(True)
            return context

    monkeypatch.setattr(volume_module, "ssl_contexts", FakeContexts())
    client = await SamsungVolume(HOST)._open_client()
    async with client:
        assert asked == [True]
        assert client.timeout.read == volume_module.UPNP_TIMEOUT_SECONDS


async def test_the_tv_is_never_asked_through_a_proxy_of_the_pc(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HTTP_PROXY", "http://proxy.invalid:3128")
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)
    async with await SamsungVolume(HOST)._open_client() as client:
        assert not client.trust_env


# --- número que não acompanha as teclas --------------------------------------------------------


def test_a_level_the_keys_do_not_move_stops_counting_until_it_moves() -> None:
    level = volume_module.StillLevel()
    level.seen(30, settled=True)
    for reading in range(1, volume_module.STILL_READINGS + 1):
        level.pressed(1)
        # A leitura de acompanhamento, com a TV ainda assentando, não é prova.
        level.seen(30, settled=False)
        level.seen(30, settled=True)
        assert level.still is (reading == volume_module.STILL_READINGS)
    level.seen(31, settled=False)
    assert not level.still


@pytest.mark.parametrize(("ways", "at"), [((1, -1), 30), ((1,), 100), ((-1,), 0), ((), 30)])
def test_a_level_that_had_no_reason_to_move_keeps_counting(ways: tuple[int, ...], at: int) -> None:
    level = volume_module.StillLevel()
    for _ in range(volume_module.STILL_READINGS * 2):
        for way in ways:
            level.pressed(way)
        level.seen(at, settled=True)
    assert not level.still


def test_a_change_seen_before_the_settled_reading_counts_as_moved() -> None:
    level = volume_module.StillLevel()
    level.seen(30, settled=True)
    for now in range(31, 31 + volume_module.STILL_READINGS * 2):
        level.pressed(1)
        level.seen(now, settled=False)
        level.seen(now, settled=True)
    assert not level.still


# --- SSDP ------------------------------------------------------------------------------------


class ScriptedSocket:
    """Soquete UDP de mentira: entrega as respostas em `replies` e anota os envios."""

    def __init__(
        self,
        replies: list[tuple[bytes, tuple[str, int]]],
        *,
        fail_send_at: int | None = None,
    ) -> None:
        self.replies = replies
        self.sent: list[tuple[bytes, tuple[str, int]]] = []
        self.options: list[tuple[int, int, bytes]] = []
        self.fail_send_at = fail_send_at

    def __enter__(self) -> ScriptedSocket:
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def settimeout(self, seconds: float) -> None:
        del seconds

    def setsockopt(self, level: int, option: int, value: bytes) -> None:
        self.options.append((level, option, value))

    def sendto(self, data: bytes, address: tuple[str, int]) -> None:
        if self.fail_send_at is not None and len(self.sent) == self.fail_send_at:
            raise OSError("rede inacessível")
        self.sent.append((data, address))

    def recvfrom(self, size: int) -> tuple[bytes, tuple[str, int]]:
        del size
        if not self.replies:
            raise TimeoutError
        return self.replies.pop(0)


def use_socket(monkeypatch: pytest.MonkeyPatch, sock: ScriptedSocket) -> None:
    monkeypatch.setattr(ssdp_module, "_udp_socket", lambda: sock)
    monkeypatch.setattr(ssdp_module, "SSDP_LISTEN_SECONDS", 0.02)


def test_ssdp_returns_nothing_after_asking_the_tv_and_the_multicast_group(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = ScriptedSocket([])
    use_socket(monkeypatch, sock)
    assert real_ssdp_locations(HOST) == []
    destinations = [address for _, address in sock.sent]
    targets = len(ssdp_module.SSDP_TARGETS)
    assert destinations == [(HOST, 1900)] * targets + [ssdp_module.SSDP_ADDRESS] * targets


def test_ssdp_asks_the_group_by_the_network_card_that_reaches_the_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = ScriptedSocket([])
    use_socket(monkeypatch, sock)
    asked: list[str] = []

    def card_of(host: str) -> str:
        asked.append(host)
        return "192.168.0.7"

    monkeypatch.setattr(ssdp_module, "local_address_for", card_of, raising=False)
    assert real_ssdp_locations(HOST) == []
    card = socket.inet_aton("192.168.0.7")
    assert asked == [HOST]
    assert sock.options == [(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, card)]


def test_ssdp_sends_one_search_per_target_with_the_discover_headers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = ScriptedSocket([])
    use_socket(monkeypatch, sock)
    real_ssdp_locations(HOST)
    texts = [data.decode() for data, _ in sock.sent[: len(ssdp_module.SSDP_TARGETS)]]
    for text, target in zip(texts, ssdp_module.SSDP_TARGETS, strict=True):
        lines = text.split("\r\n")
        assert lines[0] == "M-SEARCH * HTTP/1.1"
        assert 'MAN:"ssdp:discover"' in lines
        assert f"ST:{target}" in lines
        assert text.endswith("\r\n\r\n")


def test_ssdp_ignores_replies_without_a_location_or_with_an_empty_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    head = b"HTTP/1.1 200 OK\r\n"
    sock = ScriptedSocket(
        [
            (head + b"LOCATION:\r\n\r\n", (HOST, 1900)),
            (head + b"LOCATION:    \r\n\r\n", (HOST, 1900)),
            (head + b"sem dois pontos aqui\r\n\r\n", (HOST, 1900)),
            (head + b"  location :  http://192.168.0.11:9197/dmr  \r\n\r\n", (HOST, 1900)),
        ]
    )
    use_socket(monkeypatch, sock)
    assert real_ssdp_locations(HOST) == ["http://192.168.0.11:9197/dmr"]


def test_ssdp_survives_a_reply_with_bytes_that_are_not_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = (
        b"HTTP/1.1 200 OK\r\nSERVER: \xff\xfe\x80\r\nLOCATION: http://192.168.0.11:9080/d\r\n\r\n"
    )
    use_socket(monkeypatch, ScriptedSocket([(reply, (HOST, 1900))]))
    assert real_ssdp_locations(HOST) == ["http://192.168.0.11:9080/d"]


def test_ssdp_discards_a_reply_from_another_machine_even_with_a_valid_location(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = b"HTTP/1.1 200 OK\r\nLOCATION: http://192.168.0.11:9197/dmr\r\n\r\n"
    use_socket(monkeypatch, ScriptedSocket([(reply, ("192.168.0.50", 1900))]))
    # O anúncio cita a TV, mas quem o enviou foi outro PC: não vale.
    assert real_ssdp_locations(HOST) == []


def test_ssdp_gives_back_what_it_found_when_the_network_fails_midway(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = b"HTTP/1.1 200 OK\r\nLOCATION: http://192.168.0.11:9080/d\r\n\r\n"
    sock = ScriptedSocket([(reply, (HOST, 1900))], fail_send_at=len(ssdp_module.SSDP_TARGETS))
    use_socket(monkeypatch, sock)
    # A TV respondeu à pergunta direta, então o grupo multicast (que falharia) nem é usado.
    assert real_ssdp_locations(HOST) == ["http://192.168.0.11:9080/d"]


def test_ssdp_fails_quietly_when_the_multicast_send_fails_after_a_silent_tv(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    sock = ScriptedSocket([], fail_send_at=len(ssdp_module.SSDP_TARGETS))
    use_socket(monkeypatch, sock)
    with caplog.at_level("INFO", logger=ssdp_module.__name__):
        assert real_ssdp_locations(HOST) == []
    assert any("SSDP indisponível" in record.getMessage() for record in caplog.records)
    assert all(HOST not in record.getMessage() for record in caplog.records)


async def test_the_default_discovery_is_the_module_function_resolved_at_call_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str] = []

    def fake(host: str) -> list[str]:
        seen.append(host)
        return []

    monkeypatch.setattr(volume_module, "ssdp_locations", fake)
    reader = SamsungVolume(HOST, transport=fixed_control_tv(""))
    assert await reader.read() is None
    assert seen == [HOST]


def test_the_header_lookup_is_case_insensitive_and_keeps_colons_in_the_value() -> None:
    text = "HTTP/1.1 200 OK\r\nLocation: http://h:1/x\r\nUSN: uuid:abc::upnp:rootdevice\r\n"
    assert ssdp_module._header(text, "location") == "http://h:1/x"
    assert ssdp_module._header(text, "usn") == "uuid:abc::upnp:rootdevice"
    assert ssdp_module._header(text, "st") is None
    assert ssdp_module._header("", "location") is None


def test_the_helpers_are_typed_for_the_callers() -> None:
    discover: Callable[[str], list[str]] = real_ssdp_locations
    assert callable(discover)
