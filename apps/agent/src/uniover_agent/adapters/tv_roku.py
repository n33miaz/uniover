"""Roku pelo External Control Protocol (ECP): HTTP simples na porta 8060, sem pareamento.

Nos modos "Padrão" e "Permissivo" de "Controle por aplicativos móveis" o Roku aceita comandos da
rede local sem aceite na tela. Um Roku que não é TV (Express, Stick) só leva volume e energia à TV
pelo HDMI-CEC. Volume e energia são melhor esforço: uma resposta sem sucesso ao comando não vira
erro, salvo o 403; falta de resposta continua sendo erro.

O volume é recusado como `unsupported`, sem envio, quando o Roku informa que não é TV, algum dos
campos de volume (por HDMI-CEC ou o documentado) diz "não" e nenhum diz "sim". Campos ausentes, por
si sós, não recusam. `UNIOVER_TV_ROKU_REFUSE_VOLUME_WITHOUT_CEC=0` desliga a recusa.
"""

import asyncio
import logging
import re
import ssl
import xml.etree.ElementTree as ET
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any
from urllib.parse import quote
from xml.parsers import expat

import httpx

from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.core.tv.handlers import UNSUPPORTED
from uniover_agent.core.tv.locator import TvIdentity, normalize_mac
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import TvNotPaired, TvSendUncertain, TvUnreachable
from uniover_agent.ports.tv_inputs import (
    INPUT_NAME_MAX,
    MAX_INPUTS,
    TvInput,
    TvInputKind,
    TvInputs,
)

_log = logging.getLogger(__name__)

ROKU_PORT = 8060
ROKU_TIMEOUT_SECONDS = 3.0
# Só repete quando a conexão nem abriu: depois do envio, repetir apertaria a tecla duas vezes.
ROKU_CONNECT_RETRIES = 1
# Parte do prazo para abrir a conexão: menor que o prazo total, um aperto de mão travado acaba
# em `ConnectTimeout` (nada enviado) antes do prazo total, que significaria "pode ter chegado".
ROKU_CONNECT_SHARE = 0.5
ROKU_MAX_BYTES = 256 * 1024
ROKU_APP_PREFIX = "roku.app.id"
ROKU_BLOCKED_MODES = frozenset({"limited", "disabled"})
ROKU_BLOCKED_MESSAGE = (
    "O Roku não aceita controle pela rede. No Roku, abra Configurações > Sistema > "
    "Configurações avançadas do sistema > Controle por aplicativos móveis > Acesso à rede "
    "e escolha Padrão ou Permissivo."
)
# Tecla do contrato do agente = nome no ECP; as demais são recusadas como `unsupported`.
ROKU_KEYS: dict[str, str] = dict(
    pair.split("=")
    for pair in (
        "UP=Up DOWN=Down LEFT=Left RIGHT=Right OK=Select BACK=Back HOME=Home MENU=Info INFO=Info "
        "PLAY_PAUSE=Play REWIND=Rev FAST_FORWARD=Fwd MEDIA_PREVIOUS=InstantReplay "
        "VOLUME_UP=VolumeUp VOLUME_DOWN=VolumeDown MUTE=VolumeMute DEL=Backspace "
        "CHANNEL_UP=ChannelUp CHANNEL_DOWN=ChannelDown"
    ).split()
)
ROKU_OPTIONAL_KEYS: tuple[str, ...] = ("INFO", "REWIND", "FAST_FORWARD")
ROKU_CEC_KEYS = frozenset({"VolumeUp", "VolumeDown", "VolumeMute", "PowerOff", "PowerOn"})
ROKU_VOLUME_KEYS = frozenset({"VolumeUp", "VolumeDown", "VolumeMute"})
# Um Roku que não é TV e diz não ter volume (pelo HDMI-CEC ou no campo documentado) aceita a tecla
# (200) sem mudar nada: recusar deixa o app dizer isso, em vez de mostrar um toque que a TV nunca
# viu. A instalação desliga a recusa com `UNIOVER_TV_ROKU_REFUSE_VOLUME_WITHOUT_CEC=0`.
ROKU_REFUSE_VOLUME_WITHOUT_CEC = True
ROKU_NO_VOLUME_MESSAGE = "este Roku não muda o volume da TV (sem volume pelo HDMI-CEC)"
_ACTIONS = {"SHORT": "keypress", "START_LONG": "keydown", "END_LONG": "keyup"}
RokuCall = Callable[..., Awaitable[tuple[int, bytes]]]


def _refuse_doctype(*_args: object) -> None:
    raise ET.ParseError("DTD recusado")


def parse_untrusted_xml(body: bytes | str) -> ET.Element | None:
    """O XML vindo da rede; sem DTD em qualquer codificação (UTF-8/16/32)."""
    guard = expat.ParserCreate()
    guard.StartDoctypeDeclHandler = _refuse_doctype
    guard.EntityDeclHandler = _refuse_doctype
    try:
        guard.Parse(body, True)
        return ET.fromstring(body)  # noqa: S314 - sem DTD, conferido pelo expat acima
    except ET.ParseError, expat.ExpatError, ValueError:
        # ValueError: o expat não lê codificações multibyte declaradas (Shift_JIS, UTF-16-LE).
        return None


def parse_xml(body: bytes, root: str) -> ET.Element | None:
    """O XML do ECP com a raiz esperada."""
    element = parse_untrusted_xml(body)
    return element if element is not None and element.tag == root else None


async def roku_call(  # noqa: PLR0913 - cada ajuste é injetável e tem padrão
    url: str,
    method: str = "GET",
    *,
    timeout_seconds: float = ROKU_TIMEOUT_SECONDS,
    connect_retries: int = ROKU_CONNECT_RETRIES,
    connect_share: float = ROKU_CONNECT_SHARE,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[int, bytes]:
    """Um pedido ao ECP com prazo total e corpo limitado; `TvUnreachable` se não respondeu.

    Falha de um POST depois de conectar vira `TvSendUncertain`: a tecla pode ter chegado.
    """
    verify = True if transport is not None else await ssl_contexts.verified()
    limits = httpx.Timeout(timeout_seconds, connect=timeout_seconds * connect_share)
    for attempt in range(connect_retries + 1):
        try:
            async with asyncio.timeout(timeout_seconds):
                return await _fetch(url, method, limits, transport, verify)
        except httpx.ConnectError:
            if attempt == connect_retries:
                break
        except (httpx.HTTPError, TimeoutError) as exc:
            connecting = isinstance(exc, httpx.ConnectTimeout)
            if method != "GET" and not connecting:
                raise TvSendUncertain("o Roku não confirmou o comando") from exc
            break
    raise TvUnreachable("o Roku não respondeu")


async def _fetch(
    url: str,
    method: str,
    limits: httpx.Timeout,
    transport: httpx.AsyncBaseTransport | None,
    verify: ssl.SSLContext | bool,
) -> tuple[int, bytes]:
    async with (
        # Rede local: um proxy configurado no PC não chega à TV.
        httpx.AsyncClient(
            transport=transport, timeout=limits, verify=verify, trust_env=False
        ) as client,
        client.stream(method, url, headers={"Accept-Encoding": "identity"}) as response,
    ):
        if response.headers.get("Content-Encoding", "identity").casefold() != "identity":
            raise TvUnreachable("o Roku respondeu comprimido")
        body = bytearray()
        async for chunk in response.aiter_bytes():
            body += chunk
            if len(body) > ROKU_MAX_BYTES:
                raise TvUnreachable("a resposta do Roku é grande demais")
        return response.status_code, bytes(body)


async def fetch_roku_info(
    host: str, *, port: int = ROKU_PORT, call: RokuCall = roku_call
) -> dict[str, str] | None:
    """Os campos de `/query/device-info`; um 403 vira o modo `limited` (o Roku recusa a rede)."""
    try:
        status, body = await call(f"http://{host}:{port}/query/device-info")
    except TvUnreachable:
        return None
    if status == httpx.codes.FORBIDDEN:
        return {"ecp-setting-mode": "limited"}
    root = parse_xml(body, "device-info") if status == httpx.codes.OK else None
    return None if root is None else {child.tag: (child.text or "").strip() for child in root}


def roku_blocked(info: dict[str, str]) -> bool:
    return info.get("ecp-setting-mode", "").casefold() in ROKU_BLOCKED_MODES


def roku_reach(info: dict[str, str]) -> dict[str, bool | None]:
    """O que o Roku alcança na TV: ser a própria TV, energia e volume pelo HDMI-CEC.

    `None` quando o campo não veio (sistema antigo): nada é recusado por um palpite.
    """

    def flag(name: str) -> bool | None:
        value = info.get(name, "").casefold()
        return {"true": True, "false": False}.get(value)

    return {
        "is_tv": flag("is-tv"),
        "cec_power": flag("supports-cec-power-control"),
        "cec_volume": flag("supports-cec-audio-volume-control"),
        # O campo documentado pela Roku: o aparelho muda o volume (o próprio ou o da TV).
        "audio_volume": flag("supports-audio-volume-control"),
    }


_MAC = re.compile(r"([0-9A-F]{2}:){5}[0-9A-F]{2}")


def _usable_mac(mac: str) -> bool:
    """Um MAC bem formado que não seja o zerado nem o de difusão (placa ausente)."""
    return bool(_MAC.fullmatch(mac)) and mac not in {"00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF"}


def roku_identity(info: dict[str, str] | None) -> TvIdentity | None:
    """O número de série (estável, reencontra o Roku se o IP mudar) e o MAC da placa em uso."""
    info = info or {}
    keys = ("wifi-mac", "ethernet-mac")
    if info.get("network-type", "").casefold() == "ethernet":
        keys = keys[::-1]
    macs = (normalize_mac(info.get(key, "")) for key in keys)
    mac = next((item for item in macs if _usable_mac(item)), None)
    serial = info.get("serial-number")
    return TvIdentity((serial, mac) if mac else (serial,), mac) if serial else None


# As entradas de um Roku que é TV vêm em `/query/apps` com o id `tvinput.*` e abrem por `/launch`.
_ROKU_INPUT = re.compile(r"tvinput\.([a-z]+)(\d{0,2})[A-Za-z0-9._-]{0,40}")
_ROKU_INPUT_KINDS: dict[str, TvInputKind] = {
    "hdmi": "hdmi",
    "cvbs": "av",
    "av": "av",
    "dtv": "antenna",
}


def _is_input(app: ET.Element) -> bool:
    return bool(_ROKU_INPUT.fullmatch(app.get("id") or ""))


def _input(app: ET.Element) -> TvInput:
    input_id = app.get("id") or ""
    parts = _ROKU_INPUT.fullmatch(input_id)
    kind, number = (parts[1], int(parts[2] or 0)) if parts else ("", 0)
    name = (app.text or "").strip()[:INPUT_NAME_MAX]
    return TvInput(input_id, _ROKU_INPUT_KINDS.get(kind, "other"), number or None, name or None)


class RokuDriver:
    """Controle do Roku: sem conexão contínua, cada comando é um pedido HTTP curto."""

    def __init__(  # noqa: PLR0913 - cada ajuste é injetável e tem padrão
        self,
        host: str,
        *,
        port: int = ROKU_PORT,
        timeout_seconds: float = ROKU_TIMEOUT_SECONDS,
        connect_retries: int = ROKU_CONNECT_RETRIES,
        transport: httpx.AsyncBaseTransport | None = None,
        on_identity: Callable[[TvIdentity], None] | None = None,
        refuse_volume_without_cec: bool = ROKU_REFUSE_VOLUME_WITHOUT_CEC,
    ) -> None:
        self._host, self._port, self._base = host, port, f"http://{host}:{port}"
        self._refuse_volume_without_cec = refuse_volume_without_cec
        self.tv_reach: dict[str, bool | None] = {}
        self._http: RokuCall = partial(
            roku_call,
            timeout_seconds=timeout_seconds,
            connect_retries=connect_retries,
            transport=transport,
        )
        self._on_identity = on_identity
        self._connected = False
        self._power_held: str | None = None  # a tecla de energia apertada num toque longo
        self.hardware: tuple[str, str | None] = ("Roku", None)
        self._app: list[Callable[[str], None]] = []
        self._available: list[Callable[[bool], None]] = []

    @property
    def connected(self) -> bool:
        return self._connected

    async def connect(self) -> None:
        # As duas perguntas juntas: a primeira tecla não espera uma resposta depois da outra.
        info, app_id = await asyncio.gather(
            fetch_roku_info(self._host, port=self._port, call=self._http), self._app_in_front()
        )
        if info is None:
            raise TvUnreachable("o Roku não respondeu")
        if roku_blocked(info):
            raise TvNotPaired(ROKU_BLOCKED_MESSAGE)
        self.hardware = ("Roku", info.get("model-name") or None)
        reach = roku_reach(info)
        if reach != self.tv_reach:
            _log.info(
                "Roku: é a TV %s, energia por CEC %s, volume por CEC %s, volume %s; o nível do "
                "volume não é mostrado porque o Roku não o informa",
                *reach.values(),
            )
        self.tv_reach = reach
        identity = roku_identity(info)
        if identity is not None and self._on_identity is not None:
            try:
                self._on_identity(identity)
            except Exception:
                _log.exception("falha ao registrar a identidade do Roku")
        self._connected = True
        for callback in self._app if app_id else ():
            callback(str(app_id))

    async def _app_in_front(self) -> str | None:
        """Um extra: sem ele o controle segue funcionando."""
        try:
            status, body = await self._http(self._base + "/query/active-app")
        except TvUnreachable:
            return None
        root = parse_xml(body, "active-app") if status == httpx.codes.OK else None
        app = root.find("app") if root is not None else None
        return app.get("id") if app is not None else None

    async def disconnect(self) -> None:
        self._connected = False

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        action = _ACTIONS.get(direction)
        if action is None:
            raise ValueError("direção desconhecida")
        name = ROKU_KEYS.get(key)
        if key == "POWER" and direction == "END_LONG" and self._power_held:
            # Solta a mesma tecla que apertou, mesmo que o modo tenha mudado no meio do toque.
            name, self._power_held = self._power_held, None
        elif key == "POWER":
            # Interruptor: o modo do próprio Roku diz para que lado ir (pelo HDMI-CEC).
            info = await fetch_roku_info(self._host, port=self._port, call=self._http)
            if info is None:  # sem saber o modo, um palpite poderia ligar o que se quis desligar
                raise TvUnreachable("o Roku não informou o modo de energia")
            name = "PowerOff" if info.get("power-mode") == "PowerOn" else "PowerOn"
            self._power_held = name if direction == "START_LONG" else None
        if name is None:
            raise TvSessionError(UNSUPPORTED, f"o Roku não tem a tecla {key}")
        if name in ROKU_VOLUME_KEYS and not self._reaches_volume():
            raise TvSessionError(UNSUPPORTED, ROKU_NO_VOLUME_MESSAGE)
        if before_send is not None:
            before_send()
        await self._post(f"/{action}/{name}", best_effort=name in ROKU_CEC_KEYS)

    async def send_text(self, text: str, *, before_send: Callable[[], None] | None = None) -> None:
        if not text:
            raise ValueError("texto vazio")
        if before_send is not None:
            before_send()
        for index, char in enumerate(text):
            try:
                await self._post("/keypress/Lit_" + quote(char, safe=""))
            except TvSendUncertain:
                raise
            except TvUnreachable as exc:
                if index:  # letras anteriores já chegaram: repetir duplicaria o texto
                    raise TvSendUncertain("o texto chegou pela metade") from exc
                raise

    async def launch_link(self, link: str) -> None:
        raise ValueError("links não são suportados pelo Roku")

    async def app_list(self) -> list[dict[str, Any]] | None:
        root = parse_xml(await self._get("/query/apps"), "apps")
        if root is None:
            return None
        return [
            {"appId": app.get("id"), "name": (app.text or "").strip()}
            for app in root.iter("app")
            if app.get("id")
        ]

    async def run_app(self, app_id: str) -> None:
        await self._post("/launch/" + quote(app_id, safe=""))

    async def list_inputs(self) -> TvInputs:
        apps = parse_xml(await self._get("/query/apps"), "apps")
        if apps is None:
            raise TvUnreachable("o Roku não informou as entradas")
        items = [_input(app) for app in apps.iter("app") if _is_input(app)][:MAX_INPUTS]
        front = parse_xml(await self._get("/query/active-app"), "active-app") if items else None
        app = front.find("app") if front is not None else None
        current = app.get("id") if app is not None else None
        return TvInputs(tuple(items), current if any(i.id == current for i in items) else None)

    async def select_input(self, input_id: str) -> None:
        if all(item.id != input_id for item in (await self.list_inputs()).items):
            raise ValueError("a TV não tem essa entrada")
        await self.run_app(input_id)

    def _reaches_volume(self) -> bool:
        """Só um "não" explícito do Roku que não é TV recusa, e nenhum campo de volume diz "sim":
        campo ausente segue como antes."""
        # is_tv  cec_volume  audio_volume -> recusa
        # False  False       False/ausente -> sim (nenhum "sim")
        # False  ausente     ausente       -> não (ausente não é "não")
        # False  False       True          -> não (o aparelho tem volume)
        # True/ausente  qualquer           -> não
        reach = self.tv_reach
        answers = {reach.get("cec_volume"), reach.get("audio_volume")}
        no_volume = reach.get("is_tv") is False and False in answers and True not in answers
        return not (self._refuse_volume_without_cec and no_volume)

    def on_power(self, callback: Callable[[bool], None]) -> None:
        """O ECP não informa a energia da TV (nem o volume, abaixo): nada a avisar."""

    def on_volume(self, callback: Callable[[int], None]) -> None:
        """Sem aviso de volume: o app mostra traços no lugar do número."""

    def on_app(self, callback: Callable[[str], None]) -> None:
        self._app.append(callback)

    def on_available(self, callback: Callable[[bool], None]) -> None:
        self._available.append(callback)

    async def _get(self, path: str) -> bytes:
        status, body = await self._call("GET", path)
        return body if status == httpx.codes.OK else b""

    async def _post(self, path: str, *, best_effort: bool = False) -> None:
        status, _ = await self._call("POST", path)
        if status == httpx.codes.FORBIDDEN:
            self._connected = False  # o acesso mudou: a próxima conexão relê o modo
            raise TvNotPaired(ROKU_BLOCKED_MESSAGE)
        if httpx.codes.is_success(status):
            return
        if not best_effort:
            raise TvUnreachable(f"o Roku recusou o comando ({status})")
        _log.info("o Roku não confirmou %s (HDMI-CEC, melhor esforço)", path.rsplit("/", 1)[-1])

    async def _call(self, method: str, path: str) -> tuple[int, bytes]:
        try:
            return await self._http(self._base + path, method)
        except TvUnreachable:
            if self._connected:
                self._connected = False
                for callback in self._available:
                    callback(False)
            raise
