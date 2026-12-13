"""Roku pelo External Control Protocol (ECP): HTTP simples na porta 8060, sem pareamento.

Nos modos "Padrão" e "Permissivo" de "Controle por aplicativos móveis" o Roku aceita comandos da
rede local sem aceite na tela. Um Roku que não é TV (Express, Stick) só leva volume e energia à TV
pelo HDMI-CEC: esses comandos valem como melhor esforço e nunca viram erro.
"""

import logging
import xml.etree.ElementTree as ET
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any
from urllib.parse import quote

import httpx

from uniover_agent.core.tv.handlers import UNSUPPORTED
from uniover_agent.core.tv.locator import TvIdentity, normalize_mac
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import TvNotPaired, TvUnreachable

_log = logging.getLogger(__name__)

ROKU_PORT = 8060
ROKU_TIMEOUT_SECONDS = 3.0
# Só repete quando a conexão nem abriu: depois do envio, repetir apertaria a tecla duas vezes.
ROKU_CONNECT_RETRIES = 1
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
        "VOLUME_UP=VolumeUp VOLUME_DOWN=VolumeDown MUTE=VolumeMute DEL=Backspace"
    ).split()
)
ROKU_OPTIONAL_KEYS: tuple[str, ...] = ("INFO", "REWIND", "FAST_FORWARD")
ROKU_CEC_KEYS = frozenset({"VolumeUp", "VolumeDown", "VolumeMute", "PowerOff", "PowerOn"})
_ACTIONS = {"SHORT": "keypress", "START_LONG": "keydown", "END_LONG": "keyup"}
RokuCall = Callable[..., Awaitable[tuple[int, bytes]]]


def parse_xml(body: bytes, root: str) -> ET.Element | None:
    """O XML do ECP com a raiz esperada; sem DTD (entidades nunca são expandidas)."""
    if b"<!DOCTYPE" in body or b"<!ENTITY" in body:
        return None
    try:
        element = ET.fromstring(body)  # noqa: S314 - sem DTD, conferido acima
    except ET.ParseError:
        return None
    return element if element.tag == root else None


async def roku_call(
    url: str,
    method: str = "GET",
    *,
    timeout_seconds: float = ROKU_TIMEOUT_SECONDS,
    connect_retries: int = ROKU_CONNECT_RETRIES,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[int, bytes]:
    """Um pedido ao ECP com prazo e corpo limitado; `TvUnreachable` se o Roku não respondeu."""
    for attempt in range(connect_retries + 1):
        try:
            async with (
                httpx.AsyncClient(transport=transport, timeout=timeout_seconds) as client,
                client.stream(method, url) as response,
            ):
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body += chunk
                    if len(body) > ROKU_MAX_BYTES:
                        break
                return response.status_code, bytes(body)
        except httpx.ConnectError:
            if attempt == connect_retries:
                break
        except httpx.HTTPError:
            break
    raise TvUnreachable("o Roku não respondeu")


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


def roku_identity(info: dict[str, str] | None) -> TvIdentity | None:
    """O número de série (estável, reencontra o Roku se o IP mudar) e o MAC da placa em uso."""
    info = info or {}
    raw = info.get("wifi-mac") or info.get("ethernet-mac")
    mac = normalize_mac(raw) if raw else None
    serial = info.get("serial-number")
    return TvIdentity((serial, mac) if mac else (serial,), mac) if serial else None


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
    ) -> None:
        self._host, self._port, self._base = host, port, f"http://{host}:{port}"
        self._http: RokuCall = partial(
            roku_call,
            timeout_seconds=timeout_seconds,
            connect_retries=connect_retries,
            transport=transport,
        )
        self._on_identity = on_identity
        self._connected = False
        self.hardware: tuple[str, str | None] = ("Roku", None)
        self._app: list[Callable[[str], None]] = []
        self._available: list[Callable[[bool], None]] = []

    @property
    def connected(self) -> bool:
        return self._connected

    async def connect(self) -> None:
        info = await fetch_roku_info(self._host, port=self._port, call=self._http)
        if info is None:
            raise TvUnreachable("o Roku não respondeu")
        if roku_blocked(info):
            raise TvNotPaired(ROKU_BLOCKED_MESSAGE)
        self.hardware = ("Roku", info.get("model-name") or None)
        identity = roku_identity(info)
        if identity is not None and self._on_identity is not None:
            self._on_identity(identity)
        self._connected = True
        root = parse_xml(await self._get("/query/active-app"), "active-app")
        app = root.find("app") if root is not None else None
        app_id = app.get("id") if app is not None else None
        for callback in self._app if app_id else ():
            callback(str(app_id))

    async def disconnect(self) -> None:
        self._connected = False

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        action = _ACTIONS.get(direction)
        if action is None:
            raise ValueError("direção desconhecida")
        name = ROKU_KEYS.get(key)
        if key == "POWER":
            # Interruptor: o modo do próprio Roku diz para que lado ir (pelo HDMI-CEC).
            info = await fetch_roku_info(self._host, port=self._port, call=self._http) or {}
            name = "PowerOff" if info.get("power-mode") == "PowerOn" else "PowerOn"
        if name is None:
            raise TvSessionError(UNSUPPORTED, f"o Roku não tem a tecla {key}")
        if before_send is not None:
            before_send()
        await self._post(f"/{action}/{name}", best_effort=name in ROKU_CEC_KEYS)

    async def send_text(self, text: str, *, before_send: Callable[[], None] | None = None) -> None:
        if not text:
            raise ValueError("texto vazio")
        if before_send is not None:
            before_send()
        for char in text:
            await self._post("/keypress/Lit_" + quote(char, safe=""))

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
