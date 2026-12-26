"""Leitura do volume da TV Samsung pelo serviço UPnP RenderingControl.

O canal remoto da Samsung só envia teclas: ele não informa o volume. Os modelos que expõem um
renderizador UPnP (DLNA) deixam consultá-lo por SOAP, mas o caminho até o serviço varia, então a
leitura tenta alguns caminhos em cascata e guarda o que funcionou nesta TV:

1. a descrição do renderizador na porta 9197 (`/dmr`), que as TVs Tizen de 2016 em diante servem e
   que traz o `controlURL` certo, sem multicast;
2. o endereço de controle que essas mesmas TVs usam (porta 9197), direto, para firmware cuja
   descrição não responde mas o serviço sim;
3. SSDP (unicast e depois multicast), para o que fugir do padrão. Em PC com várias placas de rede,
   VPN ou firewall o multicast costuma falhar: por isso ele é o último, não o primeiro.

Há modelos sem esse serviço. Nesses a cascata roda poucas vezes sozinha (a espera entre as
tentativas cresce) e para. Depois disso só o uso a repete: abrir o controle ou apertar uma tecla de
volume, e nunca antes do descanso (`REST_STEPS_SECONDS`), que também cresce, porque a TV já travou
com excesso de consultas. O serviço de uma TV que acabou de ligar pode demorar a subir: uma primeira
falha não é veredito, uma TV que acordou recomeça a contagem (`woke`) e a que já informou o volume
nunca é dada como sem o serviço. Quem repete a leitura é o driver.

Com o som saindo por uma soundbar ou pelo HDMI, algumas TVs respondem sempre o mesmo número, que não
é o do som que se ouve: `StillLevel` percebe que as teclas não o movem e o número deixa de valer.
Toda falha aqui (rede, XML estranho, resposta vazia) vira "volume desconhecido"; nada disso pode
atrapalhar o controle remoto.
"""

import asyncio
import contextlib
import logging
import socket
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

import httpx

from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.adapters.tv_discovery import local_address_for
from uniover_agent.adapters.tv_roku import ROKU_MAX_BYTES, parse_untrusted_xml
from uniover_agent.adapters.tv_samsung_http import request_bounded

_log = logging.getLogger(__name__)

SSDP_ADDRESS = ("239.255.255.250", 1900)
SSDP_LISTEN_SECONDS = 1.5
CRLF = "\r\n"
UPNP_TIMEOUT_SECONDS = 3.0
# Prazo do pedido inteiro: o do cliente vale por passo e não para uma resposta que chega aos poucos.
UPNP_TOTAL_SECONDS = 4.0
UPNP_MAX_BYTES = ROKU_MAX_BYTES
# O que foi descoberto (com ou sem o serviço) vale por este tempo, mesmo com a sessão reabrindo.
REDISCOVER_SECONDS = 1800.0
# Porta e caminhos que as TVs Tizen servem para o renderizador UPnP (DLNA).
DMR_PORT = 9197
DMR_DESCRIPTION_PATH = "/dmr"
DMR_CONTROL_PATH = "/upnp/control/RenderingControl1"
# Espera antes de tentar a cascata de novo depois de cada falha seguida. Passados estes passos a TV
# é tratada como "sem o serviço" e nada mais pergunta sozinho.
RETRY_STEPS_SECONDS = (5.0, 15.0, 45.0, 120.0)
# Depois disso, o descanso mínimo entre as tentativas que o uso pede (abrir o controle, tecla de
# volume). Cresce a cada falha e fica no último.
REST_STEPS_SECONDS = (120.0, 300.0, 900.0, REDISCOVER_SECONDS)
# Quantas leituras seguidas, cada uma depois de teclas de volume, com o número parado provam que ele
# não acompanha o som.
STILL_READINGS = 3
# Uma TV que liga e desliga sem parar não recomeça a contagem mais vezes do que isto.
WOKE_GAP_SECONDS = 60.0
# Nomes estáveis dos caminhos: vão para o registro e para o diagnóstico (nunca o endereço da TV).
METHOD_DESCRIPTION = "descricao"
METHOD_DIRECT = "controle-fixo"
METHOD_SSDP = "ssdp"
RENDERING_CONTROL = "urn:schemas-upnp-org:service:RenderingControl:1"
SSDP_TARGETS = ("upnp:rootdevice", "urn:schemas-upnp-org:device:MediaRenderer:1")

# Descobre os endereços de descrição que a TV anuncia (bloqueante; roda fora do laço de eventos).
Discover = Callable[[str], list[str]]


def _udp_socket() -> socket.socket:
    return socket.socket(socket.AF_INET, socket.SOCK_DGRAM)


def ssdp_locations(host: str) -> list[str]:
    """Todos os `LOCATION` que o `host` anuncia por SSDP, sem repetição e na ordem de chegada.

    Pergunta primeiro direto à TV (um pacote, sem incomodar a rede); só sem resposta tenta o
    grupo multicast. Uma TV anuncia vários dispositivos (DIAL, IPControl, renderizador...): ficar
    com o primeiro que responde, como o resto do SSDP costuma fazer, erra o serviço de volume.
    """
    found: list[str] = []
    try:
        with _udp_socket() as client:
            client.settimeout(0.25)
            for destination in ((host, SSDP_ADDRESS[1]), SSDP_ADDRESS):
                if destination == SSDP_ADDRESS:
                    _multicast_towards(client, host)
                for target in SSDP_TARGETS:
                    client.sendto(_msearch(target).encode(), destination)
                _collect(client, host, found)
                if found:
                    break
    except OSError:
        _log.info("SSDP indisponível neste PC; o volume da TV Samsung fica desconhecido")
    return found


def _multicast_towards(client: socket.socket, host: str) -> None:
    """Com várias placas de rede (cabo, Wi-Fi, VPN), o grupo é perguntado pela que chega à TV."""
    local = local_address_for(host)
    if local is not None:
        with contextlib.suppress(OSError):
            client.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local))


def _msearch(target: str) -> str:
    return CRLF.join(
        (
            "M-SEARCH * HTTP/1.1",
            "HOST:239.255.255.250:1900",
            'MAN:"ssdp:discover"',
            "MX:1",
            f"ST:{target}",
            "",
            "",
        )
    )


def _collect(client: socket.socket, host: str, found: list[str]) -> None:
    deadline = time.monotonic() + SSDP_LISTEN_SECONDS
    while time.monotonic() < deadline:
        try:
            response, address = client.recvfrom(8_192)
        except TimeoutError:
            continue
        if address[0] != host:
            continue
        location = _header(response.decode("iso-8859-1", errors="replace"), "location")
        if location and location not in found:
            found.append(location)


def _header(text: str, name: str) -> str | None:
    for line in text.splitlines():
        key, separator, value = line.partition(":")
        if separator and key.strip().casefold() == name:
            return value.strip() or None
    return None


def _local_name(tag: str) -> str:
    return tag.rsplit("}", maxsplit=1)[-1]


def _child_text(element: ElementTree.Element, name: str) -> str | None:
    for child in element:
        if _local_name(child.tag) == name and child.text:
            return child.text.strip()
    return None


def rendering_control_url(description: bytes | str, base_url: str) -> str | None:
    """O `controlURL` do RenderingControl da descrição; `None` se não o tem ou não é XML aceito."""
    root = parse_untrusted_xml(description)
    if root is None:
        return None
    # A descrição pode trazer a base própria dos endereços relativos (libupnp costuma trazer).
    base = next(
        (
            element.text.strip()
            for element in root.iter()
            if _local_name(element.tag) == "URLBase" and element.text
        ),
        base_url,
    )
    for service in root.iter():
        if _local_name(service.tag) != "service":
            continue
        kind = _child_text(service, "serviceType")
        control = _child_text(service, "controlURL")
        if kind and kind.casefold() == RENDERING_CONTROL.casefold() and control:
            return urljoin(base, control)
    return None


def _soap(action: str) -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
        's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
        f'<s:Body><u:{action} xmlns:u="{RENDERING_CONTROL}">'
        "<InstanceID>0</InstanceID><Channel>Master</Channel>"
        f"</u:{action}></s:Body></s:Envelope>"
    )


def _value(document: bytes, name: str) -> str | None:
    root = parse_untrusted_xml(document)
    if root is None:
        raise ElementTree.ParseError("XML recusado")
    for element in root.iter():
        if _local_name(element.tag) == name and element.text:
            return element.text.strip()
    return None


@dataclass(frozen=True, slots=True)
class VolumeAttempt:
    """Um caminho tentado: `ok` é "devolveu um nível"; `detail` nunca traz endereço da TV."""

    method: str
    ok: bool
    detail: str


Candidates = Callable[[], Awaitable[list[str]]]


class StillLevel:
    """Diz se o número que a TV informa ficou parado apesar das teclas de volume.

    Só vale como prova a leitura feita depois de a tecla assentar, com teclas para um lado só (subir
    e descer se anulam) e longe do fim da escala. Qualquer mudança do número o torna válido de novo.
    """

    def __init__(self) -> None:
        self.still = False
        self._level: int | None = None
        self._before: int | None = None
        self._ways: set[int] = set()
        self._readings = 0

    def pressed(self, way: int) -> None:
        """Uma tecla de volume vai sair: `way` é 1 para aumentar e -1 para diminuir."""
        if not self._ways:
            self._before = self._level
        self._ways.add(way)

    def forget_keys(self) -> None:
        self._ways.clear()

    def seen(self, level: int, *, settled: bool) -> None:
        """Um nível lido; `settled` é a leitura que segue as teclas, depois de a TV assentar."""
        moved = self._level is not None and level != self._level
        self._level = level
        if settled and self._ways:
            moved = moved or level != self._before
            end = 100 if 1 in self._ways else 0
            if not moved and len(self._ways) == 1 and level != end:
                self._readings += 1
            self._ways.clear()
        if moved:
            self._readings = 0
        self.still = self._readings >= STILL_READINGS


class SamsungVolume:
    """Lê o nível (0 a 100) pelo UPnP, escolhendo o caminho que funciona nesta TV."""

    def __init__(
        self,
        host: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        discover: Discover | None = None,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._host = host
        self._transport = transport
        # Resolvida na hora da chamada: os testes trocam `ssdp_locations` sem abrir a rede.
        self._discover = discover
        self._monotonic = monotonic
        self._control: str | None = None
        self._method: str | None = None
        # Falhas seguidas da cascata inteira e quando ela pode rodar de novo.
        self._failures = 0
        self._retry_at = 0.0
        self._resolved_at: float | None = None
        # Esta TV já informou o volume alguma vez: o serviço existe, só não está respondendo.
        self._worked = False
        self._woke_at = float("-inf")
        self._answer = ""
        self._reasons: dict[str, str] = {}
        self._level = StillLevel()
        self._reading = asyncio.Lock()
        # O que o registro já contou desta TV: uma linha por mudança, não por leitura.
        self._told: str | None = None

    @property
    def available(self) -> bool | None:
        """`True` se há um caminho que funciona; `False` se a TV foi dada como sem o serviço.

        `None` enquanto não há veredito."""
        if self._control is not None:
            return True
        return False if self.exhausted and not self._worked else None

    @property
    def exhausted(self) -> bool:
        """As tentativas desta contagem acabaram sem um nível."""
        return self._control is None and self._failures >= len(RETRY_STEPS_SECONDS)

    @property
    def retry_in(self) -> float | None:
        """Segundos até ler de novo sozinho; `None` sem falha ou sem mais tentativas."""
        if self._control is not None or self._failures == 0 or self.exhausted:
            return None
        return max(0.0, self._retry_at - self._monotonic())

    @property
    def reason(self) -> str:
        """O que cada caminho respondeu na última tentativa, sem endereço da TV."""
        return "; ".join(f"{method}: {why}" for method, why in self._reasons.items())

    @property
    def method(self) -> str | None:
        """O nome do caminho que funcionou nesta TV, ou `None`."""
        return self._method

    def reset(self) -> None:
        """Nova conexão: o serviço pode ter subido depois do canal remoto, então tenta de novo.

        Só vale enquanto ainda não há veredito: uma TV dada como sem o serviço não é perguntada a
        cada abertura (só depois do descanso). Um caminho que funcionou segue valendo.
        """
        self._level.forget_keys()
        if self._control is None and self._worked:
            self._failures = 0
        if self._control is None and self._failures < len(RETRY_STEPS_SECONDS):
            self._retry_at = 0.0
        if self._control is None and self._age() >= REDISCOVER_SECONDS:
            self._forget()

    def woke(self) -> None:
        """A TV voltou do desligado: o que se concluiu com ela dormindo não vale mais."""
        now = self._monotonic()
        if self._control is None and now - self._woke_at >= WOKE_GAP_SECONDS:
            self._woke_at = now
            self._forget()

    def pressed(self, way: int) -> None:
        """Uma tecla de volume vai sair: 1 para aumentar, -1 para diminuir."""
        self._level.pressed(way)

    def follows_keys(self, level: int, *, settled: bool) -> bool:
        """Se o nível lido é o do som que se ouve (ver `StillLevel`)."""
        self._level.seen(level, settled=settled)
        if self._level.still:
            self._tell("não mostrado: o número da TV não acompanha as teclas (saída externa?)")
        elif self._method is not None:
            self._tell(f"lido pelo caminho {self._method}")
        return not self._level.still

    def _tell(self, now: str) -> None:
        if now != self._told:
            self._told = now
            _log.info("volume da TV Samsung %s", now)

    async def read(self) -> int | None:
        """O nível atual, ou `None`. Nunca levanta: qualquer falha deixa o volume desconhecido."""
        # Uma leitura por vez: a segunda usa o que a primeira descobriu, sem repetir a cascata.
        async with self._reading:
            return await self._read()

    async def _read(self) -> int | None:
        try:
            if self._control is not None:
                level = await self._get_volume(self._control)
                if level is not None:
                    return level
                # O caminho guardado parou de responder (firmware, IP): refaz a cascata agora.
                self._control = None
                self._retry_at = 0.0
            if self._monotonic() < self._retry_at:
                return None
            return await self._cascade(None)
        except Exception as exc:
            _log.info("volume da TV Samsung não lido (%s)", type(exc).__name__)
            return None

    async def diagnose(self) -> list[VolumeAttempt]:
        """Roda a cascata inteira, sem pular nenhum caminho, e conta o que cada um respondeu.

        Só lê (nenhuma tecla é enviada). Um caminho que funciona aqui passa a valer na sessão.
        """
        attempts: list[VolumeAttempt] = []
        self._control = None
        self._retry_at = 0.0
        try:
            await self._cascade(attempts)
        except Exception as exc:
            attempts.append(VolumeAttempt("erro", False, type(exc).__name__))
        return attempts

    async def _cascade(self, attempts: list[VolumeAttempt] | None) -> int | None:
        """Tenta cada caminho na ordem; o primeiro que devolve um nível vira o caminho desta TV.

        Com `attempts` (diagnóstico) anota o que cada caminho respondeu e segue até o fim.
        """
        found: int | None = None
        self._reasons = {}
        steps: list[tuple[str, Candidates]] = [
            (METHOD_DESCRIPTION, self._from_description),
            (METHOD_DIRECT, self._from_fixed_control),
            (METHOD_SSDP, self._from_ssdp),
        ]
        for method, candidates in steps:
            if found is not None and attempts is None:
                break
            if found is not None:
                attempts_note(
                    attempts, method, False, "não testado: um caminho anterior já respondeu"
                )
                continue
            found = await self._try_method(method, candidates, attempts)
        if found is None:
            self._failed()
            pause = "; espero o próximo uso" if self.exhausted else "; tento de novo"
            self._tell(f"sem leitura ({self.reason}){pause}")
        else:
            self._failures = 0
            self._worked = True
            self._resolved_at = self._monotonic()
            if not self._level.still:
                self._tell(f"lido pelo caminho {self._method}")
        return found

    async def _try_method(
        self, method: str, candidates: Candidates, attempts: list[VolumeAttempt] | None
    ) -> int | None:
        self._answer = ""
        try:
            controls = await candidates()
        except Exception as exc:
            self._reasons[method] = type(exc).__name__
            attempts_note(attempts, method, False, f"falhou ({type(exc).__name__})")
            return None
        if not controls:
            self._reasons[method] = self._answer or "sem serviço de volume"
            attempts_note(attempts, method, False, "sem serviço de volume neste caminho")
            return None
        for control in controls:
            # O endereço de controle tem de ser da própria TV: descrição forjada não leva adiante.
            if urlsplit(control).hostname != self._host:
                continue
            level = await self._get_volume(control)
            if level is not None:
                self._control = control
                self._method = method
                attempts_note(attempts, method, True, f"nível {level}")
                return level
        self._reasons[method] = self._answer or "endereço de outro aparelho"
        attempts_note(attempts, method, False, "o serviço não devolveu o nível")
        return None

    def _failed(self) -> None:
        self._failures += 1
        self._resolved_at = self._monotonic()
        rested = self._failures - len(RETRY_STEPS_SECONDS)
        if rested >= 0:
            step = 0 if self._worked else min(rested, len(REST_STEPS_SECONDS) - 1)
            self._retry_at = self._monotonic() + REST_STEPS_SECONDS[step]
        else:
            self._retry_at = self._monotonic() + RETRY_STEPS_SECONDS[self._failures - 1]

    async def _get_volume(self, control: str) -> int | None:
        try:
            async with asyncio.timeout(UPNP_TOTAL_SECONDS), await self._open_client() as client:
                response, body = await request_bounded(
                    client,
                    "POST",
                    control,
                    max_bytes=UPNP_MAX_BYTES,
                    content=_soap("GetVolume"),
                    headers={
                        "Content-Type": 'text/xml; charset="utf-8"',
                        "SOAPACTION": f'"{RENDERING_CONTROL}#GetVolume"',
                    },
                )
                response.raise_for_status()
            level = _value(body, "CurrentVolume")
            self._answer = "resposta sem o nível"
            return None if level is None else max(0, min(100, int(level)))
        except (httpx.HTTPError, ElementTree.ParseError, ValueError, TimeoutError) as exc:
            self._answer = _answer_of(exc)
            return None

    def _age(self) -> float:
        return float("inf") if self._resolved_at is None else self._monotonic() - self._resolved_at

    def _forget(self) -> None:
        self._control = None
        self._method = None
        self._resolved_at = None
        self._failures = 0
        self._retry_at = 0.0

    async def _from_description(self) -> list[str]:
        control = await self._control_of(f"http://{self._host}:{DMR_PORT}{DMR_DESCRIPTION_PATH}")
        return [] if control is None else [control]

    async def _from_fixed_control(self) -> list[str]:
        return [f"http://{self._host}:{DMR_PORT}{DMR_CONTROL_PATH}"]

    async def _from_ssdp(self) -> list[str]:
        controls: list[str] = []
        locations = await asyncio.to_thread(self._discover or ssdp_locations, self._host)
        for location in locations:
            # A descrição tem de vir da própria TV: um anúncio forjado não leva a outro endereço.
            if urlsplit(location).hostname != self._host:
                continue
            control = await self._control_of(location)
            if control is not None:
                controls.append(control)
        return controls

    async def _control_of(self, location: str) -> str | None:
        try:
            async with asyncio.timeout(UPNP_TOTAL_SECONDS), await self._open_client() as client:
                response, body = await request_bounded(
                    client, "GET", location, max_bytes=UPNP_MAX_BYTES
                )
                response.raise_for_status()
        except (httpx.HTTPError, TimeoutError) as exc:
            self._answer = _answer_of(exc)
            return None
        return rendering_control_url(body, str(response.url))

    async def _open_client(self) -> httpx.AsyncClient:
        client = self._client()
        return client if isinstance(client, httpx.AsyncClient) else await client

    def _client(self) -> httpx.AsyncClient | Awaitable[httpx.AsyncClient]:
        if self._transport is not None:
            return httpx.AsyncClient(transport=self._transport, timeout=UPNP_TIMEOUT_SECONDS)
        return self._default_client()

    async def _default_client(self) -> httpx.AsyncClient:
        # A TV está na rede local: um proxy configurado no PC não chega a ela.
        return httpx.AsyncClient(
            timeout=UPNP_TIMEOUT_SECONDS, verify=await ssl_contexts.verified(), trust_env=False
        )


def _answer_of(exc: Exception) -> str:
    """A falha em poucas palavras; o texto da exceção fica de fora porque traz o endereço da TV."""
    if isinstance(exc, httpx.HTTPStatusError):
        return f"HTTP {exc.response.status_code}"
    return type(exc).__name__


def attempts_note(attempts: list[VolumeAttempt] | None, method: str, ok: bool, detail: str) -> None:
    if attempts is not None:
        attempts.append(VolumeAttempt(method, ok, detail))
