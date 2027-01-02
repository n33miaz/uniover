"""Controle Samsung Tizen pelo WebSocket local e estado de energia pelo REST.

`samsungtvws` é síncrona; cada chamada fica numa thread para nunca parar o recebimento de comandos
da API. O token entra direto no cliente, pois a biblioteca só precisa do arquivo quando não recebe
o token explicitamente.
"""

import asyncio
import contextlib
import logging
import time
from collections.abc import Awaitable, Callable, Collection
from dataclasses import replace
from typing import Any, NoReturn, Protocol, TypeGuard

import httpx

from uniover_agent.adapters.tv_discovery import (
    get_json_bounded,
    samsung_identity,
    samsung_power_state,
)
from uniover_agent.adapters.tv_samsung_apps import SAMSUNG_REST_PORT, SamsungRestApps
from uniover_agent.adapters.tv_samsung_catalog import (
    SAMSUNG_APP_IDS,
    SAMSUNG_DRAWN_APP_IDS,
    SAMSUNG_KEYS,
    SAMSUNG_OPTIONAL_KEYS,
)
from uniover_agent.adapters.tv_samsung_channel import SamsungAwaitingPermission
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.adapters.tv_samsung_refusal import is_permission_failure, permission_reason
from uniover_agent.adapters.tv_samsung_reopen import (
    PERMISSION_MARKED,
    PERMISSION_RECOVERED,
    PermissionReason,
    SamsungReopen,
)
from uniover_agent.adapters.tv_samsung_steps import OpenSteps
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume
from uniover_agent.adapters.tv_samsung_volume_follow import SamsungVolumeFollow
from uniover_agent.adapters.tv_samsung_ws import TextOutcome, _SamsungTvWs
from uniover_agent.core.domain import TvMode
from uniover_agent.core.tv.access import phone_token_fits
from uniover_agent.core.tv.locator import TvIdentity
from uniover_agent.core.tv.pairing import PAIR_TIMEOUT, TV_UNREACHABLE_CODE
from uniover_agent.core.tv.permission import (
    PERMISSION_REFUSED,
    TV_STANDBY_CODE,
    PermissionMark,
    SamsungAccess,
)
from uniover_agent.core.tv.prompt_lease import PermissionScreenRequired, PromptGuard
from uniover_agent.core.tv.samsung_text import TEXT_FIELD_CLOSED, TEXT_UNCONFIRMED
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import (
    TvNotPaired,
    TvPairingFailed,
    TvPermissionNeeded,
    TvUnreachable,
    is_user_initiated,
)
from uniover_agent.ports.diagnostics import Severity

__all__ = [
    "SAMSUNG_APP_IDS",
    "SAMSUNG_CLIENT_NAME",
    "SAMSUNG_DRAWN_APP_IDS",
    "SAMSUNG_KEYS",
    "SAMSUNG_OPTIONAL_KEYS",
    "SAMSUNG_PERMISSION_TIMEOUT_SECONDS",
    "SAMSUNG_PORT",
    "VOLUME_UNKNOWN",
    "PermissionRecorder",
    "SamsungAwaitingPermission",
    "SamsungClient",
    "SamsungFactory",
    "SamsungTvDriver",
    "TextOutcome",
    "is_permission_failure",
    "power_mode_from_info",
]

_log = logging.getLogger(__name__)

SAMSUNG_PORT = 8002
# O nome com que o UniOver se apresenta à TV. A TV liga o token (e o "Permitir" que a pessoa deu) a
# este nome: mudá-lo, ou deixá-lo depender de configuração, faria a TV perguntar tudo de novo. O
# valor é o mesmo que sempre foi o padrão e não pode mudar.
SAMSUNG_CLIENT_NAME = "UniOver"
# Quanto o aviso "Permitir" fica à espera de alguém na frente da TV.
SAMSUNG_PERMISSION_TIMEOUT_SECONDS = 60.0
# Por quanto tempo a conexão que a TV acabou de aceitar espera a sessão usá-la.
SAMSUNG_ACCEPTED_KEEP_SECONDS = 15.0
# How long a marked TV rests before a person's command tries it once, and how many refusals of the
# TV itself end the tries.
SAMSUNG_PERMISSION_REST_SECONDS = 1800.0
SAMSUNG_PERMISSION_REFUSALS_NEEDED = 2
_VOLUME_WAYS = {"VOLUME_UP": 1, "VOLUME_DOWN": -1}
VOLUME_UNKNOWN = "tv.volume_unknown"
SAMSUNG_TIMEOUT_SECONDS = 5.0
SAMSUNG_APP_TIMEOUT_SECONDS = 3.0
SAMSUNG_APP_LIST_TIMEOUT_SECONDS = 5.0
# The client ends its own wait for an icon well before this.
SAMSUNG_APP_ICON_TIMEOUT_SECONDS = 10.0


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

    def icon_catalog(self, icon_paths: Collection[str]) -> None: ...

    def send_text(self, text: str) -> TextOutcome: ...


SamsungFactory = Callable[[str, str | None, str], SamsungClient]
PowerFetcher = Callable[[str], Awaitable[bool | None]]
IdentitySink = Callable[[TvIdentity], None]
# Pede a permissão à TV (com o token guardado, se houver) e devolve o token que ela entregou; chama
# o segundo argumento quando a TV recebe o pedido.
TokenRequester = Callable[[str | None, Callable[[], None]], Awaitable[str]]
# Para onde vão os eventos da permissão (tipo, gravidade, texto sem endereço nem token).
PermissionRecorder = Callable[[str, Severity, str], None]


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


def brief_client(host: str, token: str | None, name: str) -> SamsungClient:
    """A client that closes at once when the TV does not accept it, so that no question stays."""
    client = _default_factory(host, token, name)
    if isinstance(client, _SamsungTvWs):
        client.keep_pending = False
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


def _power_text(power: bool | None) -> str:
    return "sem leitura" if power is None else "ligada" if power else "desligada"


class SamsungTvDriver(SamsungRestApps):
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
        access: SamsungAccess | None = None,
        request_token: TokenRequester | None = None,
        app_ids: tuple[str, ...] = (),
        rest_transport: httpx.AsyncBaseTransport | None = None,
        ws_timeout_seconds: float = SAMSUNG_TIMEOUT_SECONDS,
        app_timeout_seconds: float = SAMSUNG_APP_TIMEOUT_SECONDS,
        app_list_timeout_seconds: float = SAMSUNG_APP_LIST_TIMEOUT_SECONDS,
        permission_wait_seconds: float = SAMSUNG_PERMISSION_TIMEOUT_SECONDS,
        guard: PromptGuard | None = None,
        now: Callable[[], float] = time.time,
        permission_rest_seconds: float = SAMSUNG_PERMISSION_REST_SECONDS,
        permission_refusals_needed: int = SAMSUNG_PERMISSION_REFUSALS_NEEDED,
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        # A TV foi vista desligada ou acordando desde a última abertura boa.
        self._slept = False
        self._volume_task: asyncio.Task[None] | None = None
        # The permission in use is the one the TV gave to the phone (ADR 0062).
        self._lent = False
        self._reopen = SamsungReopen(monotonic)
        self._record: PermissionRecorder | None = None
        self._permission_wait_seconds = permission_wait_seconds
        self._now = now
        self._permission_rest_seconds = permission_rest_seconds
        self._permission_refusals_needed = permission_refusals_needed
        # A conexão que fez a TV mostrar o aviso e a tarefa que espera o aceite nela.
        self._prompted: SamsungClient | None = None
        self._prompt_task: asyncio.Task[None] | None = None
        # A conexão que a TV aceitou nessa espera, e quando: a próxima abertura a usa.
        self._accepted: tuple[SamsungClient, float] | None = None
        self._monotonic = monotonic
        self._steps = OpenSteps(monotonic)
        # Sem guarda nenhum pedido chega à TV: só a concessão do celular abre o aviso.
        self._guard = guard
        self._host = host
        self._token = token
        self._name = name
        self._factory = factory
        self._pin = pin
        self._fetch_power = fetch_power
        self._upnp = volume or SamsungVolume(host, transport=rest_transport)
        self._follow = SamsungVolumeFollow(
            self._upnp, sleep, connected=lambda: self._connected, on_unknown=self._volume_unknown
        )
        self._on_identity = on_identity
        self._save_token = save_token
        # The vault did not take the token in use: the next session saves it.
        self._unsaved = False
        self._access = access or SamsungAccess(needed=permission_needed)
        self._request_token = request_token
        self._permission_lock = asyncio.Lock()
        self._permission: list[Callable[[bool], None]] = []
        self._app_ids = tuple(dict.fromkeys((*SAMSUNG_APP_IDS, *app_ids)))
        self._rest_transport = rest_transport
        self._ws_timeout_seconds = ws_timeout_seconds
        self._app_timeout_seconds = app_timeout_seconds
        self._app_list_timeout_seconds = app_list_timeout_seconds
        # The last list came by REST, which has no icons.
        self.apps_by_rest = False
        self._client: SamsungClient | None = None
        # Canais perdidos que ainda estão fechando.
        self._closing: set[asyncio.Task[None]] = set()
        self._connected = False
        # O token que a TV aceitou na última abertura concluída (até uma abertura ser cortada).
        self._proven_token: str | None = None
        self._power_mode: TvMode | None = None
        self.hardware: tuple[str, str | None] = ("Samsung", None)
        self._power: list[Callable[[bool], None]] = []
        self._app: list[Callable[[str], None]] = []
        self._available: list[Callable[[bool], None]] = []

    @property
    def connected(self) -> bool:
        return self._connected

    @property
    def open_steps(self) -> tuple[tuple[str, float], ...]:
        """Os passos da última abertura e os segundos de cada um; vazio se ela não deu certo."""
        return self._steps.taken if self._connected else ()

    @property
    def permission_needed(self) -> bool:
        """A TV não reconhece mais o UniOver: só o pedido feito com o celular na tela de espera
        volta a falar com ela."""
        return self._access.needed

    @property
    def permission_granted(self) -> bool:
        """Há um token guardado e a TV não pediu o aceite de novo? Só então a manutenção age."""
        return bool(self._token) and not self._access.needed and self._prompted is None

    def reopen_due(self, *, returned: bool) -> bool:
        """A TV respondeu à sondagem: cabe a única abertura sozinha? Só para a TV sem marca cuja
        abertura o standby cortou, e só quando ela volta."""
        self._slept = self._slept or returned
        if not self._token or self._access.needed:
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
        before = self._access.mark
        refusals = (before.refusals if before is not None else 0) + (reason == "refused")
        self._event(
            PERMISSION_MARKED,
            "warn",
            [f"motivo {reason}", f"recusas {refusals}", f"energia {_power_text(power)}"],
        )
        self._access.mark = PermissionMark(reason, refusals, self._now())
        self._reopen.clear()
        # Also when it was needed already: the vault keeps the new count and the new time.
        self._access.needed = True
        self._tell_permission(True)

    def _may_try_again(self) -> bool:
        """One opening of a marked TV: rested, not refused for good, and only for a person who is
        there now (`is_user_initiated`), so that no question appears with nobody there."""
        mark = self._access.mark
        return (
            mark is not None
            and bool(self._token)
            and self._prompted is None
            and mark.refusals < self._permission_refusals_needed
            and is_user_initiated()
            and mark.rested(self._now(), self._permission_rest_seconds)
        )

    def _rest(self, since: float | None) -> None:
        if self._access.mark is not None:
            self._access.mark = replace(self._access.mark, at=since)

    def _recover_permission(self, how: str, power: bool | None) -> None:
        """O token abriu (ou a pessoa permitiu): a marca, se havia, sai e o evento é registrado."""
        if self._access.needed:
            self._event(
                PERMISSION_RECOVERED,
                "info",
                [
                    f"motivo {self._access.reason}",
                    f"por {how}",
                    f"energia {_power_text(power)}",
                ],
            )
        self._access.mark = None
        self._set_permission_needed(False)

    def on_permission(self, callback: Callable[[bool], None]) -> None:
        """Avisa quando a permissão passa a ser necessária (`True`) ou volta a valer (`False`)."""
        self._permission.append(callback)

    def lend(self, name: str, pin: SamsungPin) -> None:
        """The token is the phone's: it goes with the name and the certificate that came with it."""
        self._name, self._pin, self._lent = name, pin, True

    def use_phone(self, token: str, name: str, pin: SamsungPin) -> None:
        """The TV just accepted the phone's token from this PC: the mark ends and it is used now."""
        self.lend(name, pin)
        self._token = self._access.token = token
        self._proven_token = None
        self._recover_permission("permissão do celular", None)

    def use_own(self, token: str | None, name: str, pin: SamsungPin | None) -> None:
        """The phone's permission is over: this PC's own is back, and waits for an accept."""
        self._token = self._access.token = token
        self._name, self._pin, self._lent = name, pin, False
        self._proven_token = None
        self._access.needed = True

    def _takes(self, token: str | None) -> TypeGuard[str]:
        """A new token of the TV to keep; one lent by the phone has the limit of the contract."""
        if not token or token == self._token:
            return False
        return not self._lent or phone_token_fits(token)

    def _keep_token(self, token: str) -> None:
        """The TV accepted this token: it works from now on, even if the vault does not save it."""
        self._token = token
        if self._save_token is None:
            return
        try:
            self._save_token(token)
            self._unsaved = False
        except Exception as exc:
            self._unsaved = True
            _log.warning("não guardei o token da TV Samsung (%s)", type(exc).__name__)

    def tell_permission(self) -> None:
        self._tell_permission(self._access.needed)

    def _set_permission_needed(self, needed: bool) -> None:
        if self._access.needed == needed:
            return
        self._access.needed = needed
        self._tell_permission(needed)

    def _tell_permission(self, needed: bool) -> None:
        for callback in self._permission:
            try:
                callback(needed)
            except Exception:
                _log.exception("falha no aviso de permissão da TV Samsung")

    async def unavailable(self) -> str | None:
        """Why no question can appear on the TV now, as a code; `None` when one can.

        A passive read, which never makes the TV ask. In standby the TV answers it all the same.
        """
        info = await fetch_samsung_info(self._host)
        if info is None:
            return TV_UNREACHABLE_CODE
        return TV_STANDBY_CODE if power_mode_from_info(info) is not None else None

    async def request_permission(self, asked: Callable[[], None] = lambda: None) -> None:
        """Pede o aviso "Permitir" na TV e espera o aceite; `asked` roda quando ela o recebe.

        Sem o aceite levanta `TvPairingFailed`, com o motivo, ou `PermissionScreenRequired`.

        É o único caminho que fala com a TV enquanto a permissão é necessária, e só roda quando a
        pessoa pede com o celular na tela de espera (a concessão): sem ela nada é aberto e a marca
        fica. O fim da concessão fecha a conexão pendente. O token novo, se houver, vai para o
        cofre.
        """
        if self._request_token is None or self._guard is None or not self._guard.live:
            raise PermissionScreenRequired
        async with self._permission_lock:
            # Um pedido novo substitui a espera anterior: a TV não deve ver duas conexões.
            await self._drop_prompt()
            if self._accepted_is_fresh():
                return  # o aceite chegou pela espera anterior
            await self._drop_accepted()
            await self.disconnect()
            try:
                token = await self._request_token(self._token, asked)
            except TvPairingFailed as exc:
                # The TV answered that it does not know this PC: without the mark the session would
                # open again by itself, and the TV would ask with nobody waiting.
                # What was asked is the PC's own: the phone's permission is as it was.
                if self._lent:
                    pass
                elif exc.reason == PERMISSION_REFUSED:
                    self._mark("refused", None)
                elif exc.reason == PAIR_TIMEOUT:
                    self._mark("timeout", None)
                raise
            if token != self._token:
                self._keep_token(token)
            self._recover_permission("pedido da pessoa", None)
            self._reopen.clear()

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
        if self._takes(client.token):
            self._keep_token(client.token)
        # Fechá-la e abrir outra faria a TV perguntar de novo: a sessão continua nesta.
        self._accepted = (client, self._monotonic())
        self._prompted = None
        if self._access.needed:
            self._recover_permission("aceite depois da espera", None)
        else:
            # Sem marca não há mudança de estado, mas a sessão precisa saber que já pode abrir.
            self._tell_permission(False)

    async def _drop_prompt(self) -> None:
        """Encerra a espera do aceite; sem aceite, ela termina com a marca."""
        client, task = self._prompted, self._prompt_task
        if client is None or task is None:
            return
        await self._close_quietly(client)
        # Unlike `gather`, never passes on the cancellation of a request that took too long: the
        # wait has to end by itself, or it would count as pending for good.
        await asyncio.wait({task})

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
        if self._access.needed and not self._may_try_again():
            # Sem tocar na rede: cada tentativa faria a TV mostrar o aviso sem ninguém ter pedido.
            # Só o pedido com o celular na tela de espera (`request_permission`) ou, depois do
            # descanso, um comando da pessoa a abre.
            self._not_asked(f"marked:{self._access.reason}")
            raise TvPermissionNeeded("a TV Samsung pediu a permissão do UniOver de novo")
        if not self._token:
            raise TvNotPaired("a TV Samsung ainda não foi pareada")
        if self._prompted is not None:
            # A TV ainda não respondeu à abertura anterior: a espera segue nela, sem abrir outra.
            self._not_asked("pending")
            raise TvPermissionNeeded("a TV Samsung ainda não respondeu ao pedido do UniOver")
        self._rest(self._now())  # whatever comes of it, this was the one try
        self._steps = OpenSteps(self._monotonic)
        client = await self._accepted_client()
        if client is None:
            client = self._factory(self._host, self._token, self._name)
            if isinstance(client, _SamsungTvWs):
                client.pin = self._pin
                client.steps = self._steps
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
        if self._takes(client.token):
            with self._steps.measure("token"):
                self._keep_token(client.token)
        elif self._unsaved and self._token:
            self._keep_token(self._token)
        self._proven_token = self._token
        # A TV pode ter mudado de endereço de serviço desde a conexão anterior: descobre de novo.
        if self._slept:
            self._upnp.woke()
        self._slept = False
        self._upnp.reset()
        self._follow.opened()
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
            self._rest(None)  # a TV in standby was not asked anything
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
            with self._steps.measure("energia"):
                return await self._fetch_power(self._host)
        with self._steps.measure("energia"):
            info = await fetch_samsung_info(self._host)
        identity = samsung_identity(info)
        if info and identity is not None:
            model = info["device"].get("modelName") or info["device"].get("model")
            if isinstance(model, str):
                self.hardware = ("Samsung", model)
        if identity is not None and self._on_identity is not None:
            try:
                with self._steps.measure("identidade"):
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
        if power is False:
            self._follow.tv_off()
        return power

    @property
    def power_mode(self) -> TvMode | None:
        """O da última leitura pelo REST da TV."""
        return self._power_mode

    async def read_volume(self) -> int | None:
        """Volume atual pelo serviço UPnP que a própria TV descreve; `None` se ela não o tem.

        A sessão o chama ao abrir e logo depois de uma tecla de volume. Entre uma e outra,
        `SamsungVolumeFollow` acompanha o número por pouco tempo ou, enquanto ele falta, repete a
        leitura poucas vezes, com a espera crescendo.
        """
        level = await self._follow.read()
        self._volume_used()
        return level

    def _volume_used(self) -> None:
        """Alguém usa o controle: acompanha o volume por mais um tempo."""
        self._follow.used()
        self._follow_volume()

    def _volume_unknown(self, reason: str) -> None:
        if self._record is not None:
            self._record(VOLUME_UNKNOWN, "info", reason)

    def _follow_volume(self) -> None:
        if self._connected and (self._volume_task is None or self._volume_task.done()):
            self._volume_task = asyncio.get_running_loop().create_task(self._follow.run())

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
        if key in _VOLUME_WAYS and direction != "END_LONG":
            self._upnp.pressed(_VOLUME_WAYS[key])
        try:
            await self._call_client(client.send_key, mapped, 1, 0, command)
        except Exception:
            self._lost()
            raise TvUnreachable("o canal da TV Samsung foi fechado") from None
        if key != "POWER":
            self._volume_used()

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
        self._volume_used()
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
                self.apps_by_rest = False
                apps: list[dict[str, Any]] = listed
                catalog = {
                    item["icon"]
                    for item in apps
                    if isinstance(item.get("icon"), str) and item["icon"]
                }
                client.icon_catalog(catalog)
                return apps
        self.apps_by_rest = True
        if self._client is not None:
            self._client.icon_catalog(())
        return await self._rest_app_list()

    async def app_icon(self, icon_path: str) -> str | None:
        """Um ícone da lista, em base64; `None` se a TV não respondeu. Nunca abre o canal."""
        client = self._client
        if client is None or not self._connected:
            return None
        try:
            image = await self._call_client(
                client.app_icon, icon_path, wait_seconds=SAMSUNG_APP_ICON_TIMEOUT_SECONDS
            )
        except Exception:
            return None
        return image if isinstance(image, str) else None

    async def run_app(self, app_id: str) -> None:
        self._volume_used()
        if await self._launch_app_rest(app_id):
            return
        client = self._require_client()
        try:
            await self._call_client(client.run_app, app_id, "NATIVE_LAUNCH", "")
        except Exception:
            self._lost()
            raise TvUnreachable("não consegui abrir o app na TV Samsung") from None

    def on_power(self, callback: Callable[[bool], None]) -> None:
        self._power.append(callback)

    def on_app(self, callback: Callable[[str], None]) -> None:
        self._app.append(callback)

    def on_volume(self, callback: Callable[[int], None]) -> None:
        self._follow.on_level(callback)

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
        client, self._client = self._client, None
        if client is not None:
            # A thread cuja espera acabou pode seguir lendo, e a próxima abertura usa outro cliente.
            closing = asyncio.get_running_loop().create_task(self._close_quietly(client))
            self._closing.add(closing)
            closing.add_done_callback(self._closing.discard)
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
