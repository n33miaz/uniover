"""The inputs of a Samsung TV by name, on the channel `com.samsung.tv.mobilebff` of the TV itself.

The channel is not documented by Samsung (`adr/0049-entradas-da-samsung-por-nome.md`). It is opened
for one exchange at a time, on a connection of its own, with the steps of the remote channel (host,
port, certificate check, token): the remote channel in use is never closed, replaced or waited for.

It must never make the TV ask for permission. It is only opened while the remote channel is
accepted, and a TV that refuses it, or takes the connection and does not accept the channel (what a
TV showing the prompt does), is not asked again until a new pairing.
"""

import asyncio
import contextlib
import json
import logging
import re
import socket
import time
from collections import Counter
from collections.abc import Callable
from functools import partial
from http import HTTPStatus
from typing import Any, Final

import websocket
from samsungtvws.event import MS_CHANNEL_UNAUTHORIZED
from samsungtvws.exceptions import UnauthorizedError

from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_PORT,
    SAMSUNG_TIMEOUT_SECONDS,
)
from uniover_agent.adapters.tv_samsung_messages import receive
from uniover_agent.adapters.tv_samsung_pin import SamsungCertificateMismatch, SamsungPin
from uniover_agent.adapters.tv_samsung_refusal import MS_CHANNEL_TIMEOUT, is_permission_failure
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs
from uniover_agent.core.domain import TvState
from uniover_agent.core.tv.handlers import UNSUPPORTED
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import TvChannelError, TvNotPaired, TvSendUncertain, TvUnreachable
from uniover_agent.ports.tv_inputs import (
    INPUT_NAME_MAX,
    MAX_INPUTS,
    TvInput,
    TvInputKind,
    TvInputs,
)

_log = logging.getLogger(__name__)

INPUTS_CHANNEL: Final = "com.samsung.tv.mobilebff"
_EVENT: Final = "/sec/tv/appdata/mobilebff"
_LIST: Final = "get.extsources"
_LAUNCH: Final = "launch.extsource"
# The channel also changes settings of the TV: nothing else is ever sent on it.
_REQUESTS: Final = frozenset({_LIST, _LAUNCH})
# After the change is sent, how long the TV has to point to the new input, and how often to look.
SAMSUNG_INPUT_CONFIRM_SECONDS: Final = 5.0
SAMSUNG_INPUT_POLL_SECONDS: Final = 0.3
# The answer is already known when the channel closes: a TV that does not say goodbye is not waited.
_CLOSE_SECONDS: Final = 1
# Socket timeouts end each step; this many of them in a row end the whole exchange.
_EXCHANGE_STEPS: Final = 5

# What the contract of `tv.inputs.v1` takes, without the `/` that starts the suffix.
_INPUT_ID = re.compile(r"[A-Za-z0-9._:$-]{1,255}")
_HDMI = re.compile(r"HDMI([1-9][0-9]?)")
_KINDS: Final[dict[str, TvInputKind]] = {"TV": "antenna", "AV": "av"}


class _NotListed(ValueError):  # noqa: N818
    """The input asked for is not in the list the TV gives now; nothing was sent."""


def _decode(value: object) -> dict[str, Any]:
    """The object in `value`, itself or as JSON text; empty for anything else."""
    if isinstance(value, str | bytes):
        try:
            value = json.loads(value)
        except ValueError, RecursionError:
            return {}
    return value if isinstance(value, dict) else {}


def _input(input_id: str, title: object) -> TvInput:
    hdmi = _HDMI.fullmatch(input_id)
    kind = "hdmi" if hdmi else _KINDS.get(input_id, "other")
    name = title.strip()[:INPUT_NAME_MAX] if isinstance(title, str) else ""
    return TvInput(input_id, kind, int(hdmi[1]) if hdmi else None, name or None)


def read_sources(response: object) -> tuple[TvInputs, dict[str, str]] | None:
    """The inputs of an answer and the `sourceId` of each; `None` if it is not a list of them."""
    if not isinstance(response, list):
        return None
    items: dict[str, TvInput] = {}
    sources: dict[str, str] = {}
    current: str | None = None
    for entry in response:
        source = entry.get("sourceId") if isinstance(entry, dict) else None
        if not isinstance(source, str) or "@" not in source:
            continue
        input_id = source.partition("@")[2].partition("/")[0]
        if not _INPUT_ID.fullmatch(input_id):
            continue
        if input_id not in items:
            if len(items) == MAX_INPUTS:
                continue
            items[input_id] = _input(input_id, entry.get("title"))
            sources[input_id] = source
        # Published as text ("true"); a real boolean says the same.
        if str(entry.get("currentSource")).lower() == "true":
            current = input_id
    if response and not items:
        return None
    return TvInputs(tuple(items.values()), current), sources


class _InputsWs(_SamsungTvWs):
    """The remote channel's client, opened on the channel of the inputs."""

    # The TV accepted the channel: from here on, silence is not a permission prompt.
    opened = False
    _requests = 0

    def _check_for_token(self, response: dict[str, Any]) -> None:
        """The token is the remote channel's: this one never changes it."""

    def request(self, name: str, params: dict[str, Any]) -> dict[str, Any] | None:
        """Sends one of the two messages; its answer, or `None` when the TV gave none in time."""
        if name not in _REQUESTS:
            raise ValueError("mensagem fora da lista do canal de entradas")
        connection = self.connection
        if connection is None:
            raise ConnectionError("o canal de entradas não está aberto")
        self._requests += 1
        sequence = str(self._requests)
        data = {"version": "0.2", "id": name, "seqId": sequence, "params": params}
        self._send_private(
            "ms.channel.emit", {"event": _EVENT, "to": "host", "data": json.dumps(data)}
        )
        deadline = time.monotonic() + float(self.timeout or 0)
        # The TV sends notices of its own on this channel: they do not stretch the deadline.
        while (remaining := deadline - time.monotonic()) > 0:
            connection.settimeout(remaining)
            try:
                received = receive(connection, deadline)
            except websocket.WebSocketTimeoutException:
                return None
            if not received:
                raise ConnectionError("a TV fechou o canal de entradas")
            message = _decode(received)
            event = message.get("event")
            if event in {MS_CHANNEL_UNAUTHORIZED, MS_CHANNEL_TIMEOUT}:
                raise UnauthorizedError(event)
            answer = _decode(message.get("data")) if event == _EVENT else {}
            if answer.get("id") == name and str(answer.get("seqId", sequence)) == sequence:
                return answer
        return None

    def leave(self) -> None:
        connection, self.connection = self.connection, None
        if connection is not None:
            with contextlib.suppress(Exception):
                connection.close(timeout=_CLOSE_SECONDS)

    def abandon(self) -> None:
        """From another thread: whoever waits on this connection stops waiting now."""
        self._abandoned = True
        secure = getattr(self.connection or self._opening, "sock", None)
        if secure is not None:
            with contextlib.suppress(OSError):
                secure.shutdown(socket.SHUT_RDWR)


def _refused(client: _InputsWs, exc: BaseException) -> bool:
    """Did the TV refuse the channel, or may it be showing the permission prompt because of it?"""
    if isinstance(exc, websocket.WebSocketBadStatusException):
        return exc.status_code in {HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN}
    return is_permission_failure(exc) or (client.reached and not client.opened)


class SamsungInputs:
    """`TvInputDriver` of a Samsung TV, and the one reading that finds out whether it has a list."""

    def __init__(  # noqa: PLR0913 - each dependency is injected to test the channel alone
        self,
        host: str,
        name: str,
        *,
        token: Callable[[], str | None],
        ready: Callable[[], bool],
        pin: SamsungPin | None = None,
        refused: bool = False,
        on_refused: Callable[[], None] = lambda: None,
        on_listed: Callable[[], None] = lambda: None,
        timeout_seconds: float = SAMSUNG_TIMEOUT_SECONDS,
        confirm_seconds: float = SAMSUNG_INPUT_CONFIRM_SECONDS,
    ) -> None:
        self._host, self._name = host, name
        self._token, self._ready, self._pin = token, ready, pin
        self._on_refused, self._on_listed = on_refused, on_listed
        self._timeout_seconds, self._confirm_seconds = timeout_seconds, confirm_seconds
        # Refused: until a new pairing. Silent: until the next start. Listed: nothing left to find.
        self._refused, self._silent, self._listed = refused, False, False
        self._lock = asyncio.Lock()
        self._hot = False
        self._reported = False
        self._reading: asyncio.Task[None] | None = None

    # ---- the one reading of each session ----

    def on_state(self, state: TvState) -> None:
        """The remote channel was just accepted: finds out, on the side, whether the TV lists."""
        was_hot, self._hot = self._hot, state.connection == "hot"
        if not self._hot or was_hot:
            return
        self._reported = False
        if self._listed or self._silent or (self._reading and not self._reading.done()):
            return
        if self._refused:
            self._report("recusa guardada; o canal não é aberto até um novo pareamento")
            return
        self._reading = asyncio.get_running_loop().create_task(
            self._find_out(), name="samsung-inputs"
        )

    async def _find_out(self) -> None:
        try:
            await self.list_inputs()
        except (TvChannelError, TvSessionError) as exc:
            _log.debug("a TV Samsung não listou as entradas (%s)", type(exc).__name__)

    def use(self, name: str, pin: SamsungPin | None) -> None:
        """The token changed owner: the name and the certificate go with it."""
        self._name, self._pin = name, pin

    def paired(self) -> None:
        """Somebody allowed UniOver on the TV again: what it answered before no longer counts."""
        self._refused = self._silent = self._listed = False

    async def aclose(self) -> None:
        if self._reading is not None:
            self._reading.cancel()
            await asyncio.gather(self._reading, return_exceptions=True)

    # ---- `TvInputDriver` ----

    async def list_inputs(self) -> TvInputs:
        found = await self._exchange(self._read)
        if found is None:
            self._report("outro formato")
            return TvInputs()
        inputs, _ = found
        if not inputs.items:
            self._report("nenhuma")
            return inputs
        kinds = Counter(item.kind for item in inputs.items)
        self._report(
            f"{len(inputs.items)} "
            f"({', '.join(f'{count} {kind}' for kind, count in sorted(kinds.items()))}); "
            f"a atual {'veio' if inputs.current else 'não veio'}"
        )
        self._listed = True
        self._on_listed()
        return inputs

    async def select_input(self, input_id: str) -> None:
        await self._exchange(partial(self._change, input_id))

    # ---- in the thread of the exchange ----

    @staticmethod
    def _read(client: _InputsWs) -> tuple[TvInputs, dict[str, str]] | None:
        answer = client.request(_LIST, {})
        if answer is None:
            raise TvUnreachable("a TV Samsung não respondeu a lista de entradas")
        return read_sources(answer.get("response"))

    def _change(self, input_id: str, client: _InputsWs) -> None:
        found = self._read(client)
        source = found[1].get(input_id) if found else None
        if source is None:
            raise _NotListed("a TV não tem essa entrada")
        try:
            answer = client.request(_LAUNCH, {"requestId": source})
            # With no answer the change may still have happened: the list tells.
            if answer is not None and _decode(answer.get("response")).get("status") != "ok":
                raise TvSendUncertain("a TV Samsung recusou a troca de entrada")
            deadline = time.monotonic() + self._confirm_seconds
            while True:
                found = self._read(client)
                if found is not None and found[0].current == input_id:
                    return
                if time.monotonic() >= deadline:
                    raise TvSendUncertain("a TV Samsung não mostrou a entrada nova")
                time.sleep(SAMSUNG_INPUT_POLL_SECONDS)
        except TvSendUncertain:
            raise
        except (TvUnreachable, OSError, websocket.WebSocketException) as exc:
            raise TvSendUncertain("a TV Samsung não confirmou a troca de entrada") from exc

    # ---- one connection ----

    async def _exchange[T](self, talk: Callable[[_InputsWs], T]) -> T:
        async with self._lock:
            token = self._token()
            if not token:
                raise TvNotPaired("a TV Samsung ainda não foi pareada")
            if self._refused or self._silent:
                raise TvSessionError(UNSUPPORTED, "esta TV Samsung não lista as entradas")
            if not self._ready():
                raise TvUnreachable("o controle remoto da TV Samsung não está aberto")
            client = _InputsWs(
                self._host,
                token=token,
                port=SAMSUNG_PORT,
                timeout=self._timeout_seconds,
                key_press_delay=0,
                name=self._name,
            )
            client.endpoint = INPUTS_CHANNEL
            # A copy: this connection neither records a first use nor touches a pairing under way.
            client.pin = SamsungPin(self._pin.remembered) if self._pin else None

            def run() -> T:
                try:
                    client.open()
                    client.opened = True
                    return talk(client)
                finally:
                    client.leave()

            try:
                async with asyncio.timeout(self._timeout_seconds * _EXCHANGE_STEPS):
                    return await asyncio.to_thread(run)
            except asyncio.CancelledError:
                client.abandon()
                if client.reached and not client.opened:
                    self._refuse()
                raise
            except _NotListed, TvSendUncertain:
                raise
            except Exception as exc:
                client.abandon()
                raise self._failure(client, exc) from None

    def _failure(self, client: _InputsWs, exc: Exception) -> TvChannelError | TvSessionError:
        """What the failed exchange says about the TV, remembered for as long as it is worth."""
        if isinstance(exc, SamsungCertificateMismatch):
            self._silent = True
            self._report("outro certificado; nada foi enviado")
        elif _refused(client, exc):
            self._refuse()
            return TvSessionError(UNSUPPORTED, "a TV Samsung recusou o canal de entradas")
        else:
            # A TV that has listed before is only slow now.
            self._silent = not self._listed
            self._report(f"sem resposta ({type(exc).__name__})")
        return TvUnreachable("a TV Samsung não respondeu as entradas")

    def _refuse(self) -> None:
        self._refused, self._listed, self._reported = True, False, False
        self._report("recusou o canal ou pediu permissão; não pergunto de novo")
        try:
            self._on_refused()
        except Exception:
            _log.exception("falha ao guardar a recusa das entradas da TV Samsung")

    def _report(self, outcome: str) -> None:
        """One line for each session, never with the names the TV gives."""
        if not self._reported:
            self._reported = True
            _log.info("entradas da TV Samsung: %s", outcome)
