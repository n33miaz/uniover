"""Controle Samsung Tizen pelo WebSocket local e estado de energia pelo REST.

`samsungtvws` é síncrona; cada chamada fica numa thread para nunca parar o recebimento de comandos
da API. O token entra direto no cliente, pois a biblioteca só precisa do arquivo quando não recebe
o token explicitamente.
"""

import asyncio
import base64
import contextlib
import json
import logging
import socket
import ssl
import time
from collections.abc import Awaitable, Callable
from typing import Any, Literal, NoReturn, Protocol

import httpx
import websocket
from samsungtvws import SamsungTVWS
from samsungtvws import exceptions as samsung_exceptions
from samsungtvws import helper as samsung_helper
from samsungtvws.event import (
    ED_INSTALLED_APP_EVENT,
    IGNORE_EVENTS_AT_STARTUP,
    MS_CHANNEL_CLIENT_CONNECT_EVENT,
    MS_CHANNEL_CLIENT_DISCONNECT_EVENT,
    MS_CHANNEL_CONNECT_EVENT,
    MS_CHANNEL_UNAUTHORIZED,
    MS_ERROR_EVENT,
    parse_installed_app,
)
from samsungtvws.remote import ChannelEmitCommand

from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.adapters.tv_discovery import (
    get_json_bounded,
    samsung_identity,
    samsung_power_state,
)
from uniover_agent.adapters.tv_samsung_pin import (
    SamsungCertificateMismatch,
    SamsungPin,
    open_samsung_tls,
)
from uniover_agent.adapters.tv_samsung_reopen import (
    PERMISSION_MARKED,
    PERMISSION_RECOVERED,
    PermissionReason,
    SamsungReopen,
)
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume
from uniover_agent.core.domain import TvMode
from uniover_agent.core.tv.locator import TvIdentity
from uniover_agent.core.tv.prompt_lease import PromptGuard
from uniover_agent.core.tv.samsung_maintenance import SamsungAppStatus
from uniover_agent.core.tv.samsung_text import TEXT_FIELD_CLOSED, TEXT_UNCONFIRMED
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import TvNotPaired, TvPermissionNeeded, TvUnreachable
from uniover_agent.ports.diagnostics import Severity

_log = logging.getLogger(__name__)

SAMSUNG_PORT = 8002
# O nome com que o UniOver se apresenta à TV. A TV liga o token (e o "Permitir" que a pessoa deu) a
# este nome: mudá-lo, ou deixá-lo depender de configuração, faria a TV perguntar tudo de novo. O
# valor é o mesmo que sempre foi o padrão e não pode mudar.
SAMSUNG_CLIENT_NAME = "UniOver"
# Quanto o aviso "Permitir" fica à espera de alguém na frente da TV.
SAMSUNG_PERMISSION_TIMEOUT_SECONDS = 60.0
# Evento com que a TV desiste do aviso que ninguém respondeu.
MS_CHANNEL_TIMEOUT = "ms.channel.timeOut"
# De quanto em quanto tempo a espera do aceite confere se ainda interessa a alguém.
SAMSUNG_PERMISSION_SLICE_SECONDS = 1.0
# Por quanto tempo a conexão que a TV acabou de aceitar espera a sessão usá-la.
SAMSUNG_ACCEPTED_KEEP_SECONDS = 15.0
# O teclado da própria TV: ela avisa quem está conectado quando ele abre, muda e fecha.
MS_IME_START = "ms.remote.imeStart"
MS_IME_UPDATE = "ms.remote.imeUpdate"
MS_IME_END = "ms.remote.imeEnd"
# Avisos que podem chegar no meio de uma resposta esperada e não são ela.
PASSING_EVENTS = frozenset(
    {
        *IGNORE_EVENTS_AT_STARTUP,
        MS_CHANNEL_CLIENT_CONNECT_EVENT,
        MS_CHANNEL_CLIENT_DISCONNECT_EVENT,
        MS_IME_START,
        MS_IME_UPDATE,
        MS_IME_END,
    }
)
PASSING_EVENTS_MAX = 20
# Quanto se espera a TV dar sinal do campo quando não se sabe se o teclado dela está aberto.
SAMSUNG_TEXT_ANSWER_SECONDS = 1.0
SAMSUNG_TEXT_SLICE_SECONDS = 0.05
# Depois de abrir o controle: quando conferir se o volume já chegou. A TV que reabriu sozinha não
# passa pela leitura da sessão.
SAMSUNG_VOLUME_FOLLOW_UP_SECONDS = 5.0
VOLUME_UNKNOWN = "tv.volume_unknown"
SAMSUNG_REST_PORT = 8001
SAMSUNG_TIMEOUT_SECONDS = 5.0
SAMSUNG_APP_TIMEOUT_SECONDS = 3.0
SAMSUNG_APP_LIST_TIMEOUT_SECONDS = 5.0
SAMSUNG_APP_ICON_TIMEOUT_SECONDS = 1.0
SAMSUNG_APP_PROBE_CONCURRENCY = 8
# Ícones seguidos sem resposta que encerram o pedido de ícones (a TV está sem fôlego).
SAMSUNG_ICON_MAX_FAILURES = 3
# Estes identificadores são publicados só quando o endpoint da própria TV confirma que o app está
# instalado. A Samsung não disponibiliza uma lista confiável de apps em todos os modelos Tizen.
SAMSUNG_APP_IDS = (
    "111299001912",  # YouTube
    "3201907018807",  # Netflix
    "3201910019365",  # Prime Video
    "3201901017640",  # Disney+
    "3201606009684",  # Spotify
    "3201908019022",  # Globoplay
    "3201908019041",  # Apple Music
    "3202301029760",  # Max
    "3201601007230",  # HBO Max
    "3201611010983",  # YouTube Kids
    "3201807016597",  # Apple TV
    "3201808016802",  # Pluto TV
    "3201710014981",  # Paramount+
    "3201608010191",  # Deezer
    "3202203026841",  # Twitch
    "3202010022079",  # Internet
)

# Apps com ícone do próprio produto no app (`KNOWN_ICON_PATHS`), mesmo sem a imagem da TV.
SAMSUNG_DRAWN_APP_IDS = (*SAMSUNG_APP_IDS, "com.samsung.tv.tvPlusDeeplinker")

# Teclas aceitas pelo contrato da API, traduzidas para o nome do controle Samsung.
SAMSUNG_KEYS: dict[str, str] = {
    "UP": "KEY_UP",
    "DOWN": "KEY_DOWN",
    "LEFT": "KEY_LEFT",
    "RIGHT": "KEY_RIGHT",
    "OK": "KEY_ENTER",
    "BACK": "KEY_RETURN",
    "HOME": "KEY_HOME",
    "MENU": "KEY_MENU",
    "VOLUME_UP": "KEY_VOLUP",
    "VOLUME_DOWN": "KEY_VOLDOWN",
    "MUTE": "KEY_MUTE",
    "CHANNEL_UP": "KEY_CHUP",
    "CHANNEL_DOWN": "KEY_CHDOWN",
    "PLAY_PAUSE": "KEY_PLAY_PAUSE",
    "PLAY": "KEY_PLAY",
    "PAUSE": "KEY_PAUSE",
    "STOP": "KEY_STOP",
    "REWIND": "KEY_REWIND",
    "FAST_FORWARD": "KEY_FF",
    "MEDIA_NEXT": "KEY_NEXT",
    "MEDIA_PREVIOUS": "KEY_PREVIOUS",
    "POWER": "KEY_POWER",
    "INFO": "KEY_INFO",
    "INPUT": "KEY_SOURCE",
    "GUIDE": "KEY_GUIDE",
    "TOOLS": "KEY_TOOLS",
    "CHANNEL_LIST": "KEY_CH_LIST",
    "PREVIOUS_CHANNEL": "KEY_PRECH",
    "EXIT": "KEY_EXIT",
    "RED": "KEY_RED",
    "GREEN": "KEY_GREEN",
    "YELLOW": "KEY_YELLOW",
    # No controle Samsung a tecla azul se chama CYAN.
    "BLUE": "KEY_CYAN",
    "SUBTITLE": "KEY_CAPTION",
    "ASPECT": "KEY_PICTURE_SIZE",
    "SLEEP": "KEY_SLEEP",
    "E_MANUAL": "KEY_EMANUAL",
    **{f"NUM_{number}": f"KEY_{number}" for number in range(10)},
}


# Teclas além das básicas que o app oferece como botões extras (o agente declara as que a TV tem).
SAMSUNG_OPTIONAL_KEYS: tuple[str, ...] = (
    "INPUT",
    "INFO",
    "GUIDE",
    "TOOLS",
    "CHANNEL_LIST",
    "PREVIOUS_CHANNEL",
    "EXIT",
    "PLAY",
    "PAUSE",
    "STOP",
    "REWIND",
    "FAST_FORWARD",
    "RED",
    "GREEN",
    "YELLOW",
    "BLUE",
    "SUBTITLE",
    "ASPECT",
    "SLEEP",
    "E_MANUAL",
)


# `closed`: o teclado da TV está fechado e nada foi enviado; `unconfirmed`: enviado sem sinal dela.
TextOutcome = Literal["sent", "closed", "unconfirmed", "refused"]


class SamsungClient(Protocol):
    token: str | None

    def open(self) -> object: ...

    def close(self) -> None: ...

    def send_key(
        self,
        key: str,
        times: int = 1,
        key_press_delay: float | None = None,
        cmd: str = "Click",
    ) -> None: ...

    def run_app(self, app_id: str, app_type: str = "DEEP_LINK", meta_tag: str = "") -> None: ...

    def app_list(self) -> list[dict[str, Any]] | None: ...

    def app_icon(self, icon_path: str) -> str | None: ...

    def send_text(self, text: str) -> TextOutcome: ...


SamsungFactory = Callable[[str, str | None, str], SamsungClient]
PowerFetcher = Callable[[str], Awaitable[bool | None]]
IdentitySink = Callable[[TvIdentity], None]
# Pede a permissão à TV (com o token guardado, se houver) e devolve o token que ela entregou.
TokenRequester = Callable[[str | None], Awaitable[str]]
# Para onde vão os eventos da permissão (tipo, gravidade, texto sem endereço nem token).
PermissionRecorder = Callable[[str, Severity, str], None]


class SamsungAwaitingPermission(Exception):  # noqa: N818
    """A TV atendeu o WebSocket mas não concluiu a conexão: espera alguém aceitar o aviso.

    Sem esta distinção a espera do aviso é indistinguível de uma TV lenta (as duas estouram o tempo
    do soquete), e a abertura seguinte faria a TV mostrar o aviso outra vez.

    `resume` segue esperando na MESMA conexão (a do aviso que está na tela) por tantos segundos:
    fechá-la jogaria fora o "Permitir" de quem demora mais que o tempo do soquete.
    """

    def __init__(self, resume: Callable[[float], None] | None = None) -> None:
        super().__init__()
        self.resume = resume


def is_permission_failure(exc: BaseException) -> bool:
    """A TV recusou ou deixou pendente a permissão do UniOver (e não: está fora do ar ou lenta)."""
    if isinstance(exc, SamsungAwaitingPermission | samsung_exceptions.UnauthorizedError):
        return True
    if isinstance(exc, samsung_exceptions.ConnectionFailure):
        payload = exc.args[0] if exc.args else None
        return isinstance(payload, dict) and payload.get("event") == MS_CHANNEL_TIMEOUT
    return False


def permission_reason(exc: BaseException) -> PermissionReason | None:
    """O que a TV disse: recusa explícita, silêncio ou a desistência dela; `None` se é da rede."""
    if not is_permission_failure(exc):
        return None
    if isinstance(exc, SamsungAwaitingPermission):
        return "timeout"
    if isinstance(exc, SamsungCertificateMismatch):
        return "certificate"
    if isinstance(exc, samsung_exceptions.UnauthorizedError):
        return "refused"
    return "ms.channel.timeOut"


class _SamsungTvWs(SamsungTVWS):
    """Extensão da biblioteca: o evento EDEN de ícones e a abertura que separa o aviso pendente."""

    # Só o driver da sessão guarda a conexão do aviso; o pareamento já espera o tempo inteiro.
    keep_pending = False
    # The certificate the TV must show before the token is sent; `None` turns the check off.
    pin: SamsungPin | None = None
    # Pairing goes on without the token on a TV that shows another certificate: it asks "Allow".
    pair_without_token = False
    _certificate: str | None = None
    _opening: websocket.WebSocket | None = None
    _pending: websocket.WebSocket | None = None
    _abandoned = False
    # O teclado da TV nesta conexão: aberto, fechado ou (`None`) a TV ainda não disse.
    _ime_open: bool | None = None
    _refused = False
    # O aperto de mão do WebSocket passou: a partir daqui a TV pode ter mostrado o aviso.
    reached = False
    _text_announced = False

    def open(self) -> websocket.WebSocket:
        """Igual à da biblioteca (2.7.2), mas o tempo esgotado **depois** do aperto de mão do
        WebSocket vira `SamsungAwaitingPermission`: a TV está viva e espera o aceite."""
        if self.connection:
            return self.connection
        # No redirects on a checked connection: they would open another one, which nobody checked.
        checked: dict[str, Any] = (
            {"socket": self._checked_socket(self.pin), "redirect_limit": 0} if self.pin else {}
        )
        url = self._format_websocket_url(self.endpoint)
        sslopt = {"cert_reqs": ssl.CERT_NONE} if self._is_ssl_connection() else {}
        connection = websocket.create_connection(
            url, self.timeout, sslopt=sslopt, connection="Connection: Upgrade", **checked
        )
        if self._abandoned:
            # Quem abria desistiu antes do aperto de mão: a conexão não pode ficar com a TV.
            connection.close()
            raise ConnectionAbortedError("quem abria o canal desistiu")
        self.reached = True
        self._opening = connection
        try:
            self._await_connect(connection, time.monotonic() + float(self.timeout or 0))
            if self._abandoned:
                raise ConnectionAbortedError("quem abria o canal desistiu")
        except SamsungAwaitingPermission:
            if not self.keep_pending or self._abandoned:
                connection.close()
                raise
            self._pending = connection
            raise SamsungAwaitingPermission(self.resume) from None
        except BaseException:
            connection.close()
            raise
        finally:
            self._opening = None
        self.connection = connection
        return connection

    def _checked_socket(self, pin: SamsungPin) -> ssl.SSLSocket:
        """The connection the WebSocket starts on, once the token may go to who answered it."""
        secure, self._certificate = open_samsung_tls(self.host, self.port, self.timeout)
        try:
            if self.token and not pin.allows(self._certificate):
                if not self.pair_without_token:
                    raise SamsungCertificateMismatch
                self.token = None
        except BaseException:
            secure.close()
            raise
        return secure

    def resume(self, seconds: float) -> None:
        """Segue esperando o aceite na conexão do aviso; volta com ela aberta ou levanta."""
        connection, self._pending = self._pending, None
        if connection is None:
            raise SamsungAwaitingPermission
        deadline = time.monotonic() + seconds
        try:
            while True:
                # Fatias curtas: `close()` vem de outra thread e não interrompe um `recv`.
                remaining = deadline - time.monotonic()
                if self._abandoned or remaining <= 0:
                    raise SamsungAwaitingPermission
                slice_seconds = min(SAMSUNG_PERMISSION_SLICE_SECONDS, remaining)
                connection.settimeout(slice_seconds)
                with contextlib.suppress(SamsungAwaitingPermission):
                    self._await_connect(connection, time.monotonic() + slice_seconds)
                    break
        except BaseException:
            connection.close()
            raise
        # A sessão segue nesta conexão: o tempo dela volta a ser o do controle, não o da fatia.
        connection.settimeout(self.timeout)
        self.connection = connection

    def close(self) -> None:
        self._abandoned = True
        opening = getattr(self._opening, "sock", None)
        if opening is not None:
            # Acorda o `recv` da outra thread: sem isso ela seguraria o fim do processo.
            with contextlib.suppress(OSError):
                opening.shutdown(socket.SHUT_RDWR)
        pending, self._pending = self._pending, None
        if pending is not None:
            pending.close()
        super().close()

    def _await_connect(self, connection: websocket.WebSocket, deadline: float) -> None:
        """Lê até a TV aceitar o canal; outros avisos dela não esticam o prazo."""
        event: str | None = None
        response: dict[str, Any] = {}
        while event is None or event in IGNORE_EVENTS_AT_STARTUP:
            if event is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise SamsungAwaitingPermission
                connection.settimeout(remaining)
            try:
                data = connection.recv()
            except websocket.WebSocketTimeoutException:
                raise SamsungAwaitingPermission from None
            response = samsung_helper.process_api_response(data)
            event = response.get("event", "*")
            self._websocket_event(event, response)
        if event == MS_CHANNEL_UNAUTHORIZED:
            raise samsung_exceptions.UnauthorizedError(response)
        if event != MS_CHANNEL_CONNECT_EVENT:
            raise samsung_exceptions.ConnectionFailure(response)
        if self.pin is not None:
            self.pin.accepted = self._certificate
        self._check_for_token(response)

    def app_icon(self, icon_path: str) -> str | None:
        # A resposta vem no mesmo socket síncrono usado pelo `app_list`; não iniciamos o loop de
        # eventos porque o driver mantém a conexão quente e faz as chamadas numa thread.
        self._ws_send(
            {
                "method": "ms.channel.emit",
                "params": {
                    "event": "ed.apps.icon",
                    "to": "host",
                    "data": {"iconPath": icon_path},
                },
            }
        )
        if self.connection is None:
            return None
        try:
            response = self._answer()
        except Exception:
            return None
        if response.get("event") != "ed.apps.icon":
            return None
        data = response.get("data")
        if not isinstance(data, dict):
            return None
        image = data.get("imageBase64")
        return image if isinstance(image, str) and image else None

    def app_list(self) -> list[dict[str, Any]] | None:
        """Igual à da biblioteca, mas um aviso do teclado da TV na fila não vira "sem lista"."""
        self._ws_send(ChannelEmitCommand.get_installed_app())
        response = self._answer()
        if response.get("event") != ED_INSTALLED_APP_EVENT:
            return None
        return parse_installed_app(response)

    def send_text(self, text: str) -> TextOutcome:
        """O campo aberto no teclado da TV passa a ter este texto (vazio o limpa)."""
        if self.connection is None:
            raise ConnectionError("o canal da TV Samsung não está aberto")
        self._refused = False
        self._listen(0.0)
        if self._ime_open is False:
            return "closed"
        if not self._text_announced:
            # Alguns modelos só aceitam o texto depois deste aviso.
            self._send_private(
                "ms.channel.emit", {"event": "custom.remote.textReceived", "to": "broadcast"}
            )
            self._text_announced = True
        self._send_private(
            "ms.remote.control",
            {
                "Cmd": base64.b64encode(text.encode("utf-8")).decode("ascii"),
                "DataOfCmd": "base64",
                "TypeOfRemote": "SendInputString",
            },
        )
        # Teclado aberto antes desta conexão: nem todo modelo o anuncia, então a resposta decide.
        self._listen(0.0 if self._ime_open else SAMSUNG_TEXT_ANSWER_SECONDS)
        if self._refused:
            return "refused"
        return self._outcome()

    def _outcome(self) -> TextOutcome:
        if self._ime_open is None:
            return "unconfirmed"
        return "sent" if self._ime_open else "closed"

    def _send_private(self, method: str, params: dict[str, Any]) -> None:
        # Direto no soquete: o registro de depuração da biblioteca escreveria o que se digita.
        assert self.connection is not None  # noqa: S101 - conferido por `send_text`
        self.connection.send(json.dumps({"method": method, "params": params}))

    def _answer(self) -> dict[str, Any]:
        """A próxima mensagem da TV que não é só um aviso de passagem."""
        assert self.connection is not None  # noqa: S101 - quem chama acabou de enviar por ela
        response: dict[str, Any] = {}
        for _ in range(PASSING_EVENTS_MAX):
            response = samsung_helper.process_api_response(self.connection.recv())
            self._note_event(response)
            if response.get("event") not in PASSING_EVENTS:
                break
        return response

    def _listen(self, seconds: float) -> None:
        """Lê o que a TV já mandou e espera até `seconds` por notícia do teclado dela."""
        connection = self.connection
        assert connection is not None  # noqa: S101 - conferido por `send_text`
        deadline = time.monotonic() + seconds
        connection.settimeout(SAMSUNG_TEXT_SLICE_SECONDS)
        try:
            for _ in range(PASSING_EVENTS_MAX + int(seconds / SAMSUNG_TEXT_SLICE_SECONDS)):
                try:
                    data = connection.recv()
                except websocket.WebSocketTimeoutException:
                    if time.monotonic() >= deadline:
                        return
                    continue
                self._note_event(samsung_helper.process_api_response(data))
                if seconds and (self._ime_open is not None or self._refused):
                    return
        finally:
            connection.settimeout(self.timeout)

    def _note_event(self, response: dict[str, Any]) -> None:
        # O conteúdo do `imeUpdate` é o que está no campo: nunca é guardado nem registrado.
        event = response.get("event")
        if event in {MS_IME_START, MS_IME_UPDATE}:
            self._ime_open = True
        elif event == MS_IME_END:
            self._ime_open = False
        elif event == MS_ERROR_EVENT:
            self._refused = True


def _default_factory(host: str, token: str | None, name: str) -> SamsungClient:
    # A pausa padrão da biblioteca é um segundo por tecla, desnecessária para toques únicos.
    client = _SamsungTvWs(
        host,
        token=token,
        port=SAMSUNG_PORT,
        timeout=SAMSUNG_TIMEOUT_SECONDS,
        key_press_delay=0,
        name=name,
    )
    client.keep_pending = True
    return client


async def fetch_samsung_info(host: str) -> dict[str, Any] | None:
    """O REST da própria TV (`/api/v2/`): energia, `duid` e MAC Wi-Fi numa só leitura."""
    return await get_json_bounded(
        f"http://{host}:{SAMSUNG_REST_PORT}/api/v2/",
        step_seconds=SAMSUNG_TIMEOUT_SECONDS,
        total_seconds=SAMSUNG_TIMEOUT_SECONDS,
        require_ok=True,
    )


def power_from_info(info: dict[str, Any] | None) -> bool | None:
    state = samsung_power_state(info)
    return state == "on" if state is not None else None


def power_mode_from_info(info: dict[str, Any] | None) -> TvMode | None:
    """`standby` ou `off`, como a TV os separa em `PowerState`; ligada ou sem leitura, `None`."""
    state = samsung_power_state(info)
    return None if state == "on" else state


async def fetch_samsung_power(host: str) -> bool | None:
    """Lê `PowerState` sem tornar a abertura do controle dependente do REST."""
    return power_from_info(await fetch_samsung_info(host))


def _power_text(power: bool | None) -> str:
    return "sem leitura" if power is None else "ligada" if power else "desligada"


class SamsungTvDriver:
    """Driver Samsung com conexão quente; o gerente decide quando abrir e hibernar."""

    def __init__(  # noqa: PLR0913 - cada dependência é injetada para testar o protocolo isolado
        self,
        host: str,
        token: str | None,
        name: str,
        *,
        factory: SamsungFactory = _default_factory,
        pin: SamsungPin | None = None,
        fetch_power: PowerFetcher | None = None,
        volume: SamsungVolume | None = None,
        on_identity: IdentitySink | None = None,
        save_token: Callable[[str], None] | None = None,
        permission_needed: bool = False,
        request_token: TokenRequester | None = None,
        app_ids: tuple[str, ...] = (),
        rest_transport: httpx.AsyncBaseTransport | None = None,
        ws_timeout_seconds: float = SAMSUNG_TIMEOUT_SECONDS,
        app_timeout_seconds: float = SAMSUNG_APP_TIMEOUT_SECONDS,
        app_list_timeout_seconds: float = SAMSUNG_APP_LIST_TIMEOUT_SECONDS,
        permission_wait_seconds: float = SAMSUNG_PERMISSION_TIMEOUT_SECONDS,
        guard: PromptGuard | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._sleep = sleep
        # A TV foi vista desligada ou acordando desde a última abertura boa.
        self._slept = False
        self._volume_seen = False
        self._volume_reported = False
        self._volume_task: asyncio.Task[None] | None = None
        self._reopen = SamsungReopen(monotonic)
        self._mark_reason: PermissionReason = "saved"
        self._record: PermissionRecorder | None = None
        self._permission_wait_seconds = permission_wait_seconds
        # A conexão que fez a TV mostrar o aviso e a tarefa que espera o aceite nela.
        self._prompted: SamsungClient | None = None
        self._prompt_task: asyncio.Task[None] | None = None
        # A conexão que a TV aceitou nessa espera, e quando: a próxima abertura a usa.
        self._accepted: tuple[SamsungClient, float] | None = None
        self._monotonic = monotonic
        # Sem guarda nenhum pedido chega à TV: só a concessão do celular abre o aviso.
        self._guard = guard
        self._host = host
        self._token = token
        self._name = name
        self._factory = factory
        self._pin = pin
        self._fetch_power = fetch_power
        self._upnp = volume or SamsungVolume(host, transport=rest_transport)
        self._on_identity = on_identity
        self._save_token = save_token
        self._permission_needed = permission_needed
        self._request_token = request_token
        self._permission_lock = asyncio.Lock()
        self._permission: list[Callable[[bool], None]] = []
        self._app_ids = tuple(dict.fromkeys((*SAMSUNG_APP_IDS, *app_ids)))
        self._rest_transport = rest_transport
        self._ws_timeout_seconds = ws_timeout_seconds
        self._app_timeout_seconds = app_timeout_seconds
        self._app_list_timeout_seconds = app_list_timeout_seconds
        self._app_icon_timeout_seconds = SAMSUNG_APP_ICON_TIMEOUT_SECONDS
        self._client: SamsungClient | None = None
        self._connected = False
        # O token que a TV aceitou na última abertura concluída (até uma abertura ser cortada).
        self._proven_token: str | None = None
        self._power_mode: TvMode | None = None
        self.hardware: tuple[str, str | None] = ("Samsung", None)
        self._power: list[Callable[[bool], None]] = []
        self._app: list[Callable[[str], None]] = []
        self._volume: list[Callable[[int], None]] = []
        self._available: list[Callable[[bool], None]] = []

    @property
    def connected(self) -> bool:
        return self._connected

    @property
    def permission_needed(self) -> bool:
        """A TV não reconhece mais o UniOver: só o pedido feito com o celular na tela de espera
        volta a falar com ela."""
        return self._permission_needed

    @property
    def permission_granted(self) -> bool:
        """Há um token guardado e a TV não pediu o aceite de novo? Só então a manutenção age."""
        return bool(self._token) and not self._permission_needed and self._prompted is None

    def reopen_due(self, *, returned: bool) -> bool:
        """A TV respondeu à sondagem: cabe a única abertura sozinha? Só para a TV sem marca cuja
        abertura o standby cortou, e só quando ela volta."""
        self._slept = self._slept or returned
        if not self._token or self._permission_needed:
            return False
        return self._reopen.due(returned=returned)

    def record_with(self, recorder: PermissionRecorder) -> None:
        """Liga os eventos da permissão ao diagnóstico do agente."""
        self._record = recorder

    def _event(self, kind: str, severity: Severity, parts: list[str]) -> None:
        since = self._reopen.seconds_since_good
        good = "desconhecida" if since is None else f"há {since:.0f} s"
        detail = "; ".join([*parts, f"última sessão boa {good}"])
        _log.warning("permissão da TV Samsung (%s): %s", kind, detail)
        if self._record is not None:
            self._record(kind, severity, detail)

    def _mark(self, reason: PermissionReason, power: bool | None) -> None:
        if not self._permission_needed:
            self._event(
                PERMISSION_MARKED,
                "warn",
                [f"motivo {reason}", f"energia {_power_text(power)}"],
            )
            self._mark_reason = reason
            self._reopen.clear()
        self._set_permission_needed(True)

    def _recover_permission(self, how: str, power: bool | None) -> None:
        """O token abriu (ou a pessoa permitiu): a marca, se havia, sai e o evento é registrado."""
        if self._permission_needed:
            self._event(
                PERMISSION_RECOVERED,
                "info",
                [
                    f"motivo {self._mark_reason}",
                    f"por {how}",
                    f"energia {_power_text(power)}",
                ],
            )
        self._set_permission_needed(False)

    def on_permission(self, callback: Callable[[bool], None]) -> None:
        """Avisa quando a permissão passa a ser necessária (`True`) ou volta a valer (`False`)."""
        self._permission.append(callback)

    def _set_permission_needed(self, needed: bool) -> None:
        if self._permission_needed == needed:
            return
        self._permission_needed = needed
        self._tell_permission(needed)

    def _tell_permission(self, needed: bool) -> None:
        for callback in self._permission:
            try:
                callback(needed)
            except Exception:
                _log.exception("falha no aviso de permissão da TV Samsung")

    async def reachable(self) -> bool:
        """A TV responde ao REST? Leitura passiva, que nunca dispara o aviso de permissão."""
        return await fetch_samsung_info(self._host) is not None

    async def request_permission(self) -> bool:
        """Pede o aviso "Permitir" na TV e espera o aceite; `True` se a TV o concedeu.

        É o único caminho que fala com a TV enquanto a permissão é necessária, e só roda quando a
        pessoa pede com o celular na tela de espera (a concessão): sem ela nada é aberto e a marca
        fica. O fim da concessão fecha a conexão pendente. O token novo, se houver, vai para o
        cofre.
        """
        if self._request_token is None or self._guard is None or not self._guard.live:
            return False
        async with self._permission_lock:
            # Um pedido novo substitui a espera anterior: a TV não deve ver duas conexões.
            await self._drop_prompt()
            if self._accepted_is_fresh():
                return True  # o aceite chegou pela espera anterior
            await self._drop_accepted()
            await self.disconnect()
            try:
                token = await self._request_token(self._token)
            except Exception:
                return False
            if token != self._token:
                self._token = token
                if self._save_token is not None:
                    self._save_token(token)
            self._recover_permission("pedido da pessoa", None)
            self._reopen.clear()
            return True

    def _follow_prompt(self, client: SamsungClient, resume: Callable[[float], None]) -> None:
        """O aviso está na TV por causa desta conexão: espera nela o aceite, sem abrir outra."""
        self._prompted = client
        self._prompt_task = asyncio.get_running_loop().create_task(
            self._await_late_accept(client, resume)
        )

    async def _await_late_accept(
        self, client: SamsungClient, resume: Callable[[float], None]
    ) -> None:
        try:
            await asyncio.to_thread(resume, self._permission_wait_seconds)
        except Exception as exc:
            _log.info("o aviso na TV Samsung ficou sem aceite (%s)", type(exc).__name__)
            await self._close_quietly(client)
            self._prompted = None
            # A espera acabou sem aceite: a TV pode ter mostrado o aviso, e só a pessoa pede outro.
            self._mark(permission_reason(exc) or "timeout", None)
            return
        _log.info("a TV Samsung aceitou o UniOver depois da espera curta")
        if client.token and client.token != self._token:
            self._token = client.token
            if self._save_token is not None:
                self._save_token(client.token)
        # Fechá-la e abrir outra faria a TV perguntar de novo: a sessão continua nesta.
        self._accepted = (client, self._monotonic())
        self._prompted = None
        # Sem marca não há mudança de estado, mas a sessão precisa saber que já pode abrir.
        self._tell_permission(False)

    async def _drop_prompt(self) -> None:
        """Encerra a espera do aceite; sem aceite, ela termina com a marca."""
        client, task = self._prompted, self._prompt_task
        if client is None or task is None:
            return
        await self._close_quietly(client)
        await asyncio.gather(task, return_exceptions=True)

    def _accepted_is_fresh(self) -> bool:
        if self._accepted is None:
            return False
        return self._monotonic() - self._accepted[1] <= SAMSUNG_ACCEPTED_KEEP_SECONDS

    async def _drop_accepted(self) -> None:
        accepted, self._accepted = self._accepted, None
        if accepted is not None:
            await self._close_quietly(accepted[0])

    async def aclose(self) -> None:
        """Encerra a espera do aceite (a sessão em si é fechada por quem a abriu)."""
        await self._drop_prompt()
        await self._drop_accepted()

    async def _close_quietly(self, client: SamsungClient) -> None:
        try:
            await self._call_client(client.close)
        except Exception:
            _log.warning("falha ao fechar o canal Samsung")

    async def connect(self) -> None:
        if self._connected:
            return
        if self._permission_needed:
            # Sem tocar na rede, nunca: cada tentativa faria a TV mostrar o aviso sem ninguém ter
            # pedido. Só o pedido com o celular na tela de espera (`request_permission`) a abre.
            self._not_asked(f"marked:{self._mark_reason}")
            raise TvPermissionNeeded("a TV Samsung pediu a permissão do UniOver de novo")
        if not self._token:
            raise TvNotPaired("a TV Samsung ainda não foi pareada")
        if self._prompted is not None:
            # A TV ainda não respondeu à abertura anterior: a espera segue nela, sem abrir outra.
            self._not_asked("pending")
            raise TvPermissionNeeded("a TV Samsung ainda não respondeu ao pedido do UniOver")
        client = await self._accepted_client()
        if client is None:
            client = self._factory(self._host, self._token, self._name)
            if isinstance(client, _SamsungTvWs):
                client.pin = self._pin
            try:
                # Além do tempo do soquete para conectar e para o aceite: o aviso pendente precisa
                # chegar como tal (e não como um tempo esgotado daqui).
                await self._call_client(client.open, wait_seconds=self._ws_timeout_seconds * 2.2)
            except asyncio.CancelledError:
                self._cancelled_open(client)
                raise
            except Exception as exc:
                reason = permission_reason(exc)
                # Tempo esgotado antes do aperto de mão é a rede (a TV subindo): não houve pedido.
                if reason is not None or getattr(client, "reached", False):
                    await self._not_opened(client, exc, reason or "timeout")
                refused = "unauthorized" in str(exc).lower() or "token" in str(exc).lower()
                _log.warning(
                    "a TV Samsung não abriu o controle remoto (%s)%s",
                    type(exc).__name__,
                    "; parece que ela recusou o token" if refused else "",
                )
                self._reopen.clear()
                await self._close_quietly(client)
                raise TvUnreachable("a TV Samsung não respondeu ao controle remoto") from None
        await self._start_session(client)

    async def _start_session(self, client: SamsungClient) -> None:
        self._client = client
        self._connected = True
        # A TV pode renovar o token no aceite do canal; guardar a versão nova evita novo aviso.
        if client.token and client.token != self._token:
            self._token = client.token
            if self._save_token is not None:
                self._save_token(client.token)
        self._proven_token = self._token
        # A TV pode ter mudado de endereço de serviço desde a conexão anterior: descobre de novo.
        if self._slept:
            self._upnp.woke()
        self._slept = False
        self._upnp.reset()
        self._volume_seen = False
        self._follow_volume()
        power = await self._read_power_and_identity()
        self._recover_permission("conferência do token guardado", power)
        self._reopen.opened()
        if power is not None:
            for callback in self._power:
                callback(power)

    def _not_asked(self, reason: str) -> None:
        """Separa no registro a abertura que nem saiu do PC da que a TV recusou."""
        _log.info("abertura da TV Samsung não feita: motivo %s", reason)

    async def _accepted_client(self) -> SamsungClient | None:
        """A conexão que a TV acabou de aceitar; a que ficou sem uso é fechada."""
        if self._accepted is not None and self._accepted_is_fresh():
            client, self._accepted = self._accepted[0], None
            return client
        await self._drop_accepted()
        return None

    def _cancelled_open(self, client: SamsungClient) -> None:
        """Quem abria desistiu (o agente parou, a sessão foi trocada) no meio da abertura.

        Se o aperto de mão já passou, a TV pode estar com o aviso na tela, e o aviso conta como a
        abertura única: marca. Exceção: este token já abriu desde a última abertura cortada, e a
        TV que o conhece não mostra aviso. Vale uma vez só: a segunda abertura cortada seguida,
        sem uma abertura boa no meio, marca.
        """
        if getattr(client, "reached", True):
            if self._proven_token is not None and self._proven_token == self._token:
                self._proven_token = None
                _log.info("abertura da TV Samsung cortada com um token que já abriu; sem marca")
            else:
                self._mark("timeout", None)
        with contextlib.suppress(Exception):
            client.close()

    async def _not_opened(
        self, client: SamsungClient, exc: Exception, reason: PermissionReason
    ) -> NoReturn:
        """A TV atendeu o soquete e não abriu o canal: standby, ou o aviso está (ou estará) na tela.

        Em standby a TV atende e fica muda sem ter perguntado nada: sem marca, e a abertura se
        repete uma vez quando ela volta. Uma TV só calada ainda não recusou nada: a conexão segue
        escutando (até a espera do aceite), sem marca e sem outra abertura, e o aceite que chega
        nela vira a sessão. Em qualquer outro caso a abertura única já valeu: marca na hora.
        """
        power = await self.read_power()
        if reason not in {"refused", "certificate"} and power is False:
            self._reopen.cut_by_standby()
            await self._close_quietly(client)
            raise TvUnreachable("a TV Samsung está em standby") from None
        if isinstance(exc, SamsungAwaitingPermission) and exc.resume is not None:
            _log.info("a TV Samsung ainda não respondeu à abertura; sigo na mesma conexão")
            self._reopen.clear()
            self._follow_prompt(client, exc.resume)
        else:
            self._mark(reason, power)
            await self._close_quietly(client)
        raise TvPermissionNeeded("a TV Samsung pediu a permissão do UniOver de novo") from None

    async def _read_power_and_identity(self) -> bool | None:
        """Uma só leitura do REST por abertura: energia agora e quem a TV diz ser (para gravar o
        `duid` e o MAC, que reencontram a TV se o IP mudar)."""
        if self._fetch_power is not None:
            return await self._fetch_power(self._host)
        info = await fetch_samsung_info(self._host)
        identity = samsung_identity(info)
        if info and identity is not None:
            model = info["device"].get("modelName") or info["device"].get("model")
            if isinstance(model, str):
                self.hardware = ("Samsung", model)
        if identity is not None and self._on_identity is not None:
            try:
                self._on_identity(identity)
            except Exception:
                _log.exception("falha ao guardar a identidade da TV")
        self._power_mode = power_mode_from_info(info)
        return power_from_info(info)

    async def read_power(self) -> bool | None:
        """Energia agora, pelo REST da TV (não o valor lido ao abrir a sessão, que pode ser velho).

        `PowerState` `standby` conta como desligada; sem resposta devolve `None`.
        """
        if self._fetch_power is not None:
            power = await self._fetch_power(self._host)
        else:
            info = await fetch_samsung_info(self._host)
            self._power_mode = power_mode_from_info(info)
            power = power_from_info(info)
        self._slept = self._slept or power is False
        return power

    @property
    def power_mode(self) -> TvMode | None:
        """O da última leitura pelo REST da TV."""
        return self._power_mode

    async def read_volume(self) -> int | None:
        """Volume atual pelo serviço UPnP que a própria TV descreve; `None` se ela não o tem.

        A sessão o chama ao abrir e logo depois de uma tecla de volume: não há sondagem. Enquanto o
        número falta, `_await_volume` repete a leitura poucas vezes, com a espera crescendo.
        """
        level = await self._upnp.read()
        if level is not None:
            self._volume_seen = True
            self._volume_reported = False
            return level
        self._volume_seen = False
        self._report_unknown_volume()
        self._follow_volume()
        return None

    def _report_unknown_volume(self) -> None:
        """Um evento por sumiço do número, com o que cada caminho respondeu e sem endereço."""
        if not self._upnp.exhausted or self._volume_reported:
            return
        self._volume_reported = True
        _log.info("volume da TV Samsung desconhecido: %s", self._upnp.reason)
        if self._record is not None:
            self._record(VOLUME_UNKNOWN, "info", self._upnp.reason)

    def _follow_volume(self) -> None:
        if self._connected and (self._volume_task is None or self._volume_task.done()):
            self._volume_task = asyncio.get_running_loop().create_task(self._await_volume())

    async def _await_volume(self) -> None:
        """Repete a leitura até o número chegar, as tentativas acabarem ou o canal fechar."""
        wait: float | None = SAMSUNG_VOLUME_FOLLOW_UP_SECONDS
        while wait is not None:
            await self._sleep(wait)
            if self._volume_seen or not self._connected:
                return
            level = await self.read_volume()
            if level is not None:
                for callback in self._volume:
                    callback(level)
                return
            wait = self._upnp.retry_in

    async def disconnect(self) -> None:
        task, self._volume_task = self._volume_task, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        client, self._client = self._client, None
        self._connected = False
        if client is not None:
            try:
                await self._call_client(client.close)
            except Exception:
                _log.warning("falha ao fechar o canal Samsung")

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if before_send is not None:
            raise ValueError("edição de texto não é suportada pela TV Samsung")
        mapped = SAMSUNG_KEYS.get(key)
        if mapped is None:
            raise ValueError("tecla desconhecida")
        command = {"SHORT": "Click", "START_LONG": "Press", "END_LONG": "Release"}.get(direction)
        if command is None:
            raise ValueError("direção desconhecida")
        client = self._require_client()
        try:
            await self._call_client(client.send_key, mapped, 1, 0, command)
        except Exception:
            self._lost()
            raise TvUnreachable("o canal da TV Samsung foi fechado") from None

    async def launch_link(self, link: str) -> None:
        # A biblioteca só expõe abertura de app por id; links não têm contrato Samsung confiável.
        del link
        raise ValueError("links não são suportados pela TV Samsung")

    async def send_text(self, text: str, *, before_send: Callable[[], None] | None = None) -> None:
        """O campo aberto no teclado da TV passa a ter `text` (o canal troca o campo inteiro)."""
        client = self._require_client()
        if before_send is not None:
            before_send()
        try:
            outcome = await self._call_client(
                client.send_text, text, wait_seconds=self._ws_timeout_seconds * 2
            )
        except Exception:
            # Repetir é seguro: o mesmo texto de novo não duplica nada.
            self._lost()
            raise TvUnreachable("o canal da TV Samsung foi fechado") from None
        if outcome == "refused":
            raise TvSessionError("unsupported", "esta TV Samsung não aceita texto pelo controle")
        if outcome == "closed":
            raise TvSessionError(TEXT_FIELD_CLOSED, "o teclado da TV está fechado")
        if outcome == "unconfirmed":
            raise TvSessionError(TEXT_UNCONFIRMED, "a TV não confirmou um campo de texto aberto")

    async def app_list(self) -> list[dict[str, Any]] | None:
        """Pede a lista detalhada pelo WS e usa o catálogo REST nos firmwares que não respondem."""
        client = self._client
        if client is not None and self._connected:
            try:
                listed = await self._call_client(client.app_list)
            except Exception:
                listed = None
            if listed:
                return await self._with_icons(client, listed)
        return await self._rest_app_list()

    async def _rest_app_list(self) -> list[dict[str, Any]]:
        async with await self._rest_client() as client:
            semaphore = asyncio.Semaphore(SAMSUNG_APP_PROBE_CONCURRENCY)
            tasks = [
                asyncio.create_task(self._probe_app(client, semaphore, app_id))
                for app_id in self._app_ids
            ]
            done, pending = await asyncio.wait(tasks, timeout=self._app_list_timeout_seconds)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            results = [task.result() for task in tasks if task in done]
        return [result for result in results if result is not None]

    async def _with_icons(
        self, client: SamsungClient, listed: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        """Acrescenta a imagem base64 que o EDEN devolve para cada caminho de ícone da lista."""
        enriched: list[dict[str, Any]] = []
        failures = 0
        for item in listed:
            copy = dict(item)
            icon_path = item.get("icon")
            # TV que não responde aos ícones: depois de algumas falhas seguidas, para de pedir.
            if isinstance(icon_path, str) and icon_path and failures < SAMSUNG_ICON_MAX_FAILURES:
                try:
                    image = await self._call_client(
                        client.app_icon, icon_path, wait_seconds=self._app_icon_timeout_seconds
                    )
                except Exception:
                    image = None
                if isinstance(image, str) and image:
                    copy["imageBase64"] = image
                    failures = 0
                else:
                    failures += 1
            enriched.append(copy)
        return enriched

    async def run_app(self, app_id: str) -> None:
        if await self._launch_app_rest(app_id):
            return
        client = self._require_client()
        try:
            await self._call_client(client.run_app, app_id, "NATIVE_LAUNCH", "")
        except Exception:
            self._lost()
            raise TvUnreachable("não consegui abrir o app na TV Samsung") from None

    async def app_statuses(self) -> list[SamsungAppStatus]:
        """Estado (`running`, `visible`) dos apps conhecidos, só pelo REST da TV.

        Nunca abre o canal do controle: o aviso "Permitir" só aparece quando alguém o abre. Apps
        que não responderam (ou não estão instalados) ficam de fora da lista.
        """
        async with await self._rest_client() as client:
            semaphore = asyncio.Semaphore(SAMSUNG_APP_PROBE_CONCURRENCY)
            results = await asyncio.gather(
                *(self._fetch_status(client, semaphore, app_id) for app_id in self._app_ids)
            )
        return [status for status in results if status is not None]

    async def app_status(self, app_id: str) -> SamsungAppStatus | None:
        """O estado de um app agora, pelo REST; `None` se a TV não respondeu."""
        async with await self._rest_client() as client:
            return await self._fetch_status(client, asyncio.Semaphore(1), app_id)

    async def close_app(self, app_id: str) -> bool:
        """Fecha um app pelo REST (`DELETE`); `True` só se a TV respondeu com sucesso."""
        try:
            async with await self._rest_client() as client:
                response = await asyncio.wait_for(
                    client.delete(self._application_url(app_id)),
                    timeout=self._app_timeout_seconds,
                )
        except httpx.HTTPError, TimeoutError:
            return False
        return response.is_success

    async def _fetch_status(
        self, client: httpx.AsyncClient, semaphore: asyncio.Semaphore, app_id: str
    ) -> SamsungAppStatus | None:
        async with semaphore:
            try:
                response = await asyncio.wait_for(
                    client.get(self._application_url(app_id)), timeout=self._app_timeout_seconds
                )
            except httpx.HTTPError, TimeoutError:
                return None
        if response.status_code != httpx.codes.OK:
            return None
        try:
            data = response.json()
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return SamsungAppStatus(app_id, None, None)
        # Só booleano de verdade é prova; texto como "true" ou número valem como "não sei".
        running, visible = data.get("running"), data.get("visible")
        return SamsungAppStatus(
            app_id,
            running if isinstance(running, bool) else None,
            visible if isinstance(visible, bool) else None,
        )

    def on_power(self, callback: Callable[[bool], None]) -> None:
        self._power.append(callback)

    def on_app(self, callback: Callable[[str], None]) -> None:
        self._app.append(callback)

    def on_volume(self, callback: Callable[[int], None]) -> None:
        self._volume.append(callback)

    def on_available(self, callback: Callable[[bool], None]) -> None:
        self._available.append(callback)

    def _require_client(self) -> SamsungClient:
        if self._client is None or not self._connected:
            raise TvUnreachable("o canal da TV Samsung não está aberto")
        return self._client

    def _lost(self) -> None:
        if not self._connected:
            return
        self._connected = False
        for callback in self._available:
            callback(False)

    async def _call_client(
        self, operation: Callable[..., Any], *args: Any, wait_seconds: float | None = None
    ) -> Any:
        """Limita a espera pelo cliente síncrono, que pode travar em uma resposta ausente da TV."""
        return await asyncio.wait_for(
            asyncio.to_thread(operation, *args),
            timeout=self._ws_timeout_seconds if wait_seconds is None else wait_seconds,
        )

    async def _probe_app(
        self, client: httpx.AsyncClient, semaphore: asyncio.Semaphore, app_id: str
    ) -> dict[str, str] | None:
        async with semaphore:
            try:
                response = await asyncio.wait_for(
                    client.get(self._application_url(app_id)), timeout=self._app_timeout_seconds
                )
            except httpx.HTTPError, TimeoutError:
                return None
        if response.status_code != httpx.codes.OK:
            return None
        try:
            name = response.json().get("name")
        except ValueError, TypeError:
            return None
        return {"appId": app_id, "name": name} if isinstance(name, str) and name else None

    async def _launch_app_rest(self, app_id: str) -> bool:
        try:
            async with await self._rest_client() as client:
                response = await asyncio.wait_for(
                    client.post(self._application_url(app_id)), timeout=self._app_timeout_seconds
                )
        except httpx.HTTPError, TimeoutError:
            return False
        return response.is_success

    async def _rest_client(self) -> httpx.AsyncClient:
        if self._rest_transport is not None:
            return httpx.AsyncClient(transport=self._rest_transport)
        return httpx.AsyncClient(verify=await ssl_contexts.verified())

    def _application_url(self, app_id: str) -> str:
        return f"http://{self._host}:{SAMSUNG_REST_PORT}/api/v2/applications/{app_id}"
