"""The permission a TV gave to the phone, handed to this PC sealed (ADR 0062, `tv.access.*`).

One delivery at a time. It lives in memory, belongs to the connection its `begin` came by, and ends
with the first `put`, a `drop`, the closed window, the lost connection or the end of its time.
"""

import asyncio
import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Final, Protocol

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.pairing import TV_UNREACHABLE_CODE
from uniover_agent.core.tv.permission import SEND_TIMEOUT_SECONDS, TV_STANDBY_CODE
from uniover_agent.core.tv.question_target import TV_NOT_SELECTED
from uniover_agent.ports import Transport

_log = logging.getLogger(__name__)

# `tv.access.v1` is the one of 0.92.0, whose `drop` erased by the TV, whoever gave the permission.
ACCESS_CAPABILITY: Final = "tv.access.v2"
DELIVERY_SECONDS: Final = 300.0
OK: Final = "ok"
FAILED: Final = "failed"
SEALED_INVALID: Final = "sealed_invalid"
PHONE_PERMISSION_REFUSED: Final = "phone_permission_refused"
# Every answer: a code outside this list leaves as `failed`, and no other text ever leaves.
_ANSWERS: Final = {
    OK: "",
    "already_allowed": "este PC já tem a permissão desta TV",
    "busy": "este PC já cuida de outra entrega; tente de novo em instantes",
    "no_screen": "não há tela neste PC para mostrar o código",
    "expired": "esta entrega acabou; comece de novo",
    SEALED_INVALID: "a permissão recebida não serve para esta entrega",
    TV_NOT_SELECTED: "este PC controla outra TV",
    TV_UNREACHABLE_CODE: "a TV não respondeu",
    TV_STANDBY_CODE: "a TV está em espera",
    PHONE_PERMISSION_REFUSED: "a TV não aceitou deste PC a permissão do celular",
    FAILED: "não consegui usar a permissão do celular",
}


@dataclass(frozen=True, slots=True)
class PhonePermission:
    """What was sealed. `token` is opaque: any character may be in it."""

    name: str
    token: str = field(repr=False)
    device: str = field(repr=False)
    certificate: str = field(repr=False)


# What the contract allows for a token: up to 128 characters of text (no half surrogate pair).
_TOKEN: Final = re.compile("[^\\ud800-\\udfff]{1,128}")


def phone_token_fits(token: object) -> bool:
    """Whether the phone's token may be kept and used, wherever it came from."""
    return isinstance(token, str) and _TOKEN.fullmatch(token) is not None


class SealedInvalid(Exception):  # noqa: N818 - a fact about what arrived
    """The text does not open for this delivery, or what is inside is not a permission."""


class DeliveryKey(Protocol):
    @property
    def public_key(self) -> str: ...
    @property
    def code(self) -> str: ...
    def open(self, sealed: str) -> PhonePermission: ...


class CodeWindow(Protocol):
    def available(self) -> bool: ...
    async def show(self, name: str, code: str, closed: Callable[[], None]) -> bool: ...
    def close(self) -> None: ...


class AccessTv(Protocol):
    """The TV this PC drives, and the permissions it keeps."""

    def asking(self) -> bool: ...
    def drives(self, tv_id: str) -> bool: ...
    def allowed(self) -> bool: ...
    async def prove(self, tv_id: str, delivery: str, permission: PhonePermission) -> str: ...
    async def forget(self, tv_id: str, delivery: str) -> None: ...


@dataclass(frozen=True, slots=True, eq=False)
class _Delivery:
    transfer_id: str
    tv_id: str
    key: DeliveryKey = field(repr=False)
    created: float


class TvAccess:
    def __init__(  # noqa: PLR0913, PLR0917 - what it talks to
        self,
        tv: AccessTv,
        window: CodeWindow,
        new_key: Callable[[str, str], DeliveryKey],
        may_begin: Callable[[], bool],
        transport: Transport,
        envelopes: EnvelopeFactory,
        monotonic: Callable[[], float],
    ) -> None:
        self._tv, self._window, self._new_key = tv, window, new_key
        self._may_begin, self._monotonic = may_begin, monotonic
        self._transport, self._envelopes = transport, envelopes
        self._open: _Delivery | None = None
        self._putting = False
        self._connection = 0
        # Fair: the messages take their turn in the order they arrived.
        self._turn = asyncio.Lock()

    def handlers(self) -> dict[str, Handler]:
        return {
            "tv.access.begin.v1": self._handler(self._begin, while_putting="busy"),
            "tv.access.put.v1": self._handler(self._put, while_putting="expired"),
            "tv.access.drop.v2": self._handler(self._drop),
        }

    def connection_lost(self) -> None:
        """The connection fell or was replaced. A `put` that took its delivery goes on."""
        self._connection += 1
        self._end(self._open)

    def _handler(
        self, step: Callable[[Command, int], Awaitable[str]], while_putting: str = ""
    ) -> Handler:
        async def handle(command: Command) -> CommandResult:
            if self._putting and while_putting:
                return _answer(command, while_putting)
            connection = self._connection
            async with self._turn:
                try:
                    code = await step(command, connection)
                except Exception as exc:  # its text could carry what was sealed
                    _log.warning("%s falhou (%s)", command.type, type(exc).__name__)
                    code = FAILED
            return _answer(command, code)

        return handle

    def _current(self) -> _Delivery | None:
        if self._open and self._monotonic() - self._open.created >= DELIVERY_SECONDS:
            self._end(self._open)
        return self._open

    def _end(self, delivery: _Delivery | None) -> None:
        if delivery is not None and self._open is delivery:
            self._open = None
            self._window.close()

    async def _begin(  # noqa: PLR0911 - one answer for each rule
        self, command: Command, connection: int
    ) -> str:
        tv_id, transfer_id = command.body["tvId"], command.body["transferId"].lower()
        if self._current() is not None or self._tv.asking():
            return "busy"
        if not self._tv.drives(tv_id):
            return TV_NOT_SELECTED
        if self._tv.allowed():
            return "already_allowed"
        if not self._window.available():
            return "no_screen"
        if not await asyncio.to_thread(self._may_begin):
            return "busy"
        if connection != self._connection:
            return FAILED
        key = self._new_key(tv_id, transfer_id)
        delivery = self._open = _Delivery(transfer_id, tv_id, key, self._monotonic())
        offered = False
        try:
            name = command.body["name"]
            if not await self._window.show(name, key.code, lambda: self._end(delivery)):
                return "no_screen"
            if self._open is not delivery:
                return FAILED
            offer = self._envelopes.tv_access_offer(transfer_id, key.public_key, command.id)
            await asyncio.wait_for(self._transport.send(offer), SEND_TIMEOUT_SECONDS)
            offered = True
            return OK
        finally:
            if not offered:
                self._end(delivery)

    async def _put(self, command: Command, _connection: int) -> str:
        tv_id, delivery = command.body["tvId"], self._current()
        if delivery is None or delivery.transfer_id != command.body["transferId"].lower():
            return "expired"
        self._putting = True
        try:
            self._end(delivery)  # taken, whatever happens next
            if self._tv.asking():
                return "busy"
            if not self._tv.drives(tv_id):
                return TV_NOT_SELECTED
            if tv_id != delivery.tv_id:
                return SEALED_INVALID
            permission = delivery.key.open(command.body["sealed"])
            return await self._tv.prove(tv_id, delivery.transfer_id, permission)
        except SealedInvalid:
            return SEALED_INVALID
        finally:
            self._putting = False

    async def _drop(self, command: Command, _connection: int) -> str:
        """Only the delivery it names, open or installed: of any other there is nothing to do."""
        transfer_id = command.body["transferId"].lower()
        if self._open is not None and self._open.transfer_id == transfer_id:
            self._end(self._open)
        await self._tv.forget(command.body["tvId"], transfer_id)
        return OK


def _answer(command: Command, code: str) -> CommandResult:
    code = code if code in _ANSWERS else FAILED
    body: dict[str, Any] = command.body
    _log.info("%s tv=%s %s: %s", command.type, body["tvId"], body.get("transferId", "-"), code)
    if code == OK:
        return CommandResult(command.id, ResultStatus.OK)
    status = ResultStatus.FAILED if code == FAILED else ResultStatus.REJECTED
    return CommandResult(command.id, status, _ANSWERS[code], code)
