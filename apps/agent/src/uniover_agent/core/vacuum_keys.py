"""The key of a robot vacuum on this PC: its delivery, where it is kept and what it is used for.

The messages are `vacuum.*` (ADR 0059). One delivery at a time: it lives in memory, belongs to the
connection its `begin` came by, and ends with its `put`, the closed window, the lost connection or
the end of its time. Nothing here says the key, the id at the maker, the address or a sealed text.
"""

import asyncio
import json
import logging
import threading
from collections.abc import Awaitable, Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, replace
from typing import Any, Final, Protocol, runtime_checkable

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.access import DELIVERY_SECONDS, CodeWindow, SealedInvalid
from uniover_agent.core.tv.permission import SEND_TIMEOUT_SECONDS
from uniover_agent.ports import SecretStore, Transport
from uniover_agent.ports.vacuum import (
    Controls,
    Refusal,
    RobotVacuum,
    VacuumReading,
    VacuumRefused,
    VacuumRobot,
)

_log = logging.getLogger(__name__)

VACUUM_CAPABILITY: Final = "vacuum.v1"
LIST_NAME: Final = "vacuum-robots"
MAX_ROBOTS: Final = 8
# From the arrival of a request to the answer of the robot. The API waits 20 s, and a key kept after
# that would be one that it does not know: 5 s are left for the vault and for both ways.
ROBOT_SECONDS: Final = 15.0
OK: Final = "ok"
BUSY: Final = "busy"
EXPIRED: Final = "expired"
NO_SCREEN: Final = "no_screen"
SEALED_INVALID: Final = "sealed_invalid"
UNKNOWN_ROBOT: Final = "unknown_robot"
INVALID: Final = Refusal.INVALID.value
FAILED: Final = Refusal.FAILED.value
# Every answer: a code outside this list leaves as `failed`, and no other text ever leaves.
_ANSWERS: Final = {
    OK: "",
    BUSY: "este PC está ocupado com outro pedido; tente de novo em instantes",
    EXPIRED: "esta entrega acabou; comece de novo",
    NO_SCREEN: "não há tela neste PC para mostrar o código",
    SEALED_INVALID: "a chave recebida não serve para esta entrega",
    UNKNOWN_ROBOT: "este PC não guarda a chave deste robô",
    Refusal.UNREACHABLE.value: "o robô não respondeu a este PC",
    Refusal.NOT_PAIRED.value: "o robô não aceitou a chave que este PC tem",
    Refusal.NOT_KNOWN.value: "este PC ainda não conhece este modelo de robô",
    INVALID: "este PC não pode atender a este pedido",
    FAILED: "não consegui falar com o robô por este PC",
    Refusal.UNCERTAIN.value: "o comando saiu, mas o robô não confirmou",
}


class VacuumVault:
    """The keys in the vault of the system, which cannot list: the ids have an entry of their own.

    Nothing here gives the loop away between a check and a write; the lock does the same for the
    thread that cleans the vault in a handover.
    """

    def __init__(self, secrets: SecretStore, agent_id: str) -> None:
        self._secrets, self._agent_id = secrets, agent_id
        self._writing = threading.Lock()

    def ids(self) -> list[str]:
        raw = self._secrets.get(LIST_NAME)
        ids = [] if raw is None else json.loads(raw)
        if not isinstance(ids, list) or not all(isinstance(each, str) for each in ids):
            raise ValueError("the list of robots cannot be read")
        return ids

    def full(self, robot_id: str) -> bool:
        ids = self.ids()
        return len(ids) >= MAX_ROBOTS and robot_id not in ids

    def get(self, robot_id: str) -> VacuumRobot | None:
        """Nothing for an entry of another agent id, or that cannot be read."""
        entry = self._entry(robot_id)
        if entry.pop("agent", None) != self._agent_id:
            return None
        try:
            return VacuumRobot(**entry)
        except TypeError:  # other fields than the five
            return None

    def keep(self, robot_id: str, robot: VacuumRobot) -> None:
        """The list first: a failure between the two leaves a line without a key, never a key
        without its line."""
        with self._writing:
            ids = self.ids()
            if robot_id not in ids:
                self._secrets.set(LIST_NAME, json.dumps([*ids, robot_id]))
            entry = {**asdict(robot), "agent": self._agent_id}
            self._secrets.set(_name(robot_id), json.dumps(entry))

    def retain(self, robot_ids: Iterable[str] | None) -> None:
        """Erases every other robot, and what `get` does not give. `None`: only the latter."""
        allowed = None if robot_ids is None else set(robot_ids)
        for robot_id in self.ids():
            with self._writing:
                other = allowed is not None and robot_id not in allowed
                if other or self.get(robot_id) is None:
                    self._erase(robot_id)

    def secrets(self) -> list[str]:
        """What has to leave any text that goes out, also of an entry of another agent id."""
        entries = [self._entry(robot_id) for robot_id in self.ids()]
        return [entry[name] for entry in entries for name in ("key", "device") if entry.get(name)]

    def _erase(self, robot_id: str) -> None:
        self._secrets.delete(_name(robot_id))
        left = [each for each in self.ids() if each != robot_id]
        if left:
            self._secrets.set(LIST_NAME, json.dumps(left))
        else:
            self._secrets.delete(LIST_NAME)

    def _entry(self, robot_id: str) -> dict[str, str]:
        raw = self._secrets.get(_name(robot_id))
        try:
            entry = json.loads(raw or "{}")
        except ValueError, RecursionError:
            return {}
        readable = isinstance(entry, dict) and all(isinstance(each, str) for each in entry.values())
        return entry if readable else {}


def _name(robot_id: str) -> str:
    return f"vacuum:{robot_id}"


class VacuumEnvelopes(EnvelopeFactory):
    """What the PC sends about a robot, before the result of the same request."""

    def key_offer(self, transfer_id: str, public_key: str, correlation_id: str) -> dict[str, Any]:
        """`vacuum.key.offer.v1`: the public key of this delivery; the code never goes with it."""
        body = {"transferId": transfer_id, "publicKey": public_key}
        return self._build("vacuum.key.offer.v1", body, correlation_id)

    def state(self, robot_id: str, controls: Controls, correlation_id: str) -> dict[str, Any]:
        """`vacuum.state.v1`: what the robot says now."""
        body = {"robotId": robot_id, "controls": controls}
        return self._build("vacuum.state.v1", body, correlation_id)


@runtime_checkable
class ReplyPaths(Protocol):
    """A transport that can replace its link without a fall."""

    def reply_path(self, command_id: str) -> Callable[[], bool]:
        """Asked when the command arrives; says later if its link can still take the answer."""
        ...


def _any_link(_command_id: str) -> Callable[[], bool]:
    return lambda: True


class RobotKey(Protocol):
    """The pair of one delivery."""

    @property
    def public_key(self) -> str: ...
    @property
    def code(self) -> str: ...
    def open(self, sealed: str) -> VacuumRobot: ...


@dataclass(frozen=True, slots=True, eq=False)
class _Delivery:
    transfer_id: str
    robot_id: str
    key: RobotKey = field(repr=False)
    created: float


@dataclass(frozen=True, slots=True)
class _Arrival:
    """What a request found when it arrived, before it waited for its turn."""

    connection: int
    limit: float
    answerable: Callable[[], bool]


class _Busy(Exception):  # noqa: N818 - a fact about the robot
    """Another request of the same robot is in course."""


class VacuumKeys:
    def __init__(  # noqa: PLR0913, PLR0917 - what it talks to
        self,
        vault: VacuumVault,
        vacuum: RobotVacuum,
        window: CodeWindow,
        new_key: Callable[[str, str], RobotKey],
        transport: Transport,
        envelopes: VacuumEnvelopes,
        monotonic: Callable[[], float],
        robot_seconds: float = ROBOT_SECONDS,
    ) -> None:
        self._vault, self._vacuum, self._window = vault, vacuum, window
        self._new_key, self._transport, self._envelopes = new_key, transport, envelopes
        self._reply_path = transport.reply_path if isinstance(transport, ReplyPaths) else _any_link
        self._monotonic, self._robot_seconds = monotonic, robot_seconds
        self._open: _Delivery | None = None
        self._putting = False
        self._connection = 0
        self._falls = 0
        self._working: set[str] = set()
        # Fair: the keys and the lists take their turn in the order they arrived.
        self._turn = asyncio.Lock()

    def handlers(self) -> dict[str, Handler]:
        return {
            "vacuum.key.begin.v1": self._in_turn(self._begin, while_putting=BUSY),
            "vacuum.key.put.v1": self._in_turn(self._put, while_putting=EXPIRED),
            "vacuum.keep.v1": self._in_turn(self._keep),
            "vacuum.read.v1": self._handler(self._read),
            "vacuum.command.v1": self._handler(self._command),
        }

    def connection_lost(self) -> None:
        """The connection fell or was replaced. A `put` that took its delivery goes on."""
        self._connection += 1
        self._end(self._open)

    def connection_fell(self) -> None:
        """It was not replaced: the answer of a `put` in course has no way back, so its key is not
        kept. The API would go on listing the robot, and no `vacuum.keep.v1` would erase it."""
        self._falls += 1
        self.connection_lost()  # also for a `put` that still waits for its turn

    def _in_turn(
        self, step: Callable[[Command, _Arrival], Awaitable[str]], while_putting: str = ""
    ) -> Handler:
        async def turn(command: Command) -> str:
            if self._putting and while_putting:
                return while_putting
            arrival = _Arrival(self._connection, self._limit(), self._reply_path(command.id))
            async with self._turn:
                return await step(command, arrival)

        return self._handler(turn)

    def _handler(self, step: Callable[[Command], Awaitable[str]]) -> Handler:
        async def handle(command: Command) -> CommandResult:
            try:
                code = await step(command)
            except _Busy:
                code = BUSY
            except SealedInvalid:
                code = SEALED_INVALID
            except VacuumRefused as refused:
                code = refused.code.value
            except Exception as exc:  # its text could carry what is private
                code = _failed(command, exc, FAILED)
            return _answer(command, code)

        return handle

    @contextmanager
    def _alone_with(self, robot_id: str) -> Iterator[None]:
        if robot_id in self._working:
            raise _Busy
        self._working.add(robot_id)
        try:
            yield
        finally:
            self._working.discard(robot_id)

    def _limit(self) -> float:
        """Until when a request that arrives now may wait for the robot."""
        return asyncio.get_running_loop().time() + self._robot_seconds

    async def _reading(self, robot: VacuumRobot, limit: float) -> VacuumReading:
        """What the robot says until `limit`; what it says later is not used."""
        if asyncio.get_running_loop().time() >= limit:  # the API no longer waits
            raise VacuumRefused(Refusal.UNREACHABLE)
        timer = asyncio.timeout_at(limit)
        try:
            async with timer:
                reading = await self._vacuum.read(robot)
        except TimeoutError:
            if not timer.expired():
                raise
        else:
            # After a stop of the whole program the answer may be seen before the timer.
            if asyncio.get_running_loop().time() < limit:
                return reading
        raise VacuumRefused(Refusal.UNREACHABLE)

    def _current(self) -> _Delivery | None:
        if self._open and self._monotonic() - self._open.created >= DELIVERY_SECONDS:
            self._end(self._open)
        return self._open

    def _end(self, delivery: _Delivery | None) -> None:
        if delivery is not None and self._open is delivery:
            self._open = None
            self._window.close()

    async def _send(self, envelope: dict[str, Any]) -> None:
        await asyncio.wait_for(self._transport.send(envelope), SEND_TIMEOUT_SECONDS)

    async def _send_state(self, command: Command, robot_id: str, controls: Controls) -> None:
        await self._send(self._envelopes.state(robot_id, controls, command.id))

    def _refusal(self, robot_id: str, connection: int) -> str | None:
        """Why no delivery may begin now."""
        if self._current() is not None:
            return BUSY
        if self._vault.full(robot_id):
            return INVALID
        if not self._window.available():
            return NO_SCREEN
        return FAILED if connection != self._connection else None

    async def _begin(self, command: Command, arrival: _Arrival) -> str:
        connection = arrival.connection
        robot_id, transfer_id = _robot_id(command), command.body["transferId"].lower()
        if refusal := self._refusal(robot_id, connection):
            return refusal
        key = self._new_key(robot_id, transfer_id)
        delivery = self._open = _Delivery(transfer_id, robot_id, key, self._monotonic())
        offered = False
        try:
            name = command.body["name"]
            if not await self._window.show(name, key.code, lambda: self._end(delivery)):
                return NO_SCREEN
            if self._open is not delivery:
                return FAILED
            await self._send(self._envelopes.key_offer(transfer_id, key.public_key, command.id))
            offered = True
            return OK
        finally:
            if not offered:
                self._end(delivery)

    async def _put(self, command: Command, arrival: _Arrival) -> str:
        robot_id, delivery = _robot_id(command), self._current()
        if delivery is None or delivery.transfer_id != command.body["transferId"].lower():
            return EXPIRED
        self._putting, falls = True, self._falls
        try:
            self._end(delivery)  # taken, whatever happens next
            if robot_id != delivery.robot_id:
                return SEALED_INVALID
            with self._alone_with(robot_id):
                robot = delivery.key.open(command.body["sealed"])
                reading = await self._reading(robot, arrival.limit)
                if falls != self._falls or not arrival.answerable():
                    return FAILED
                self._vault.keep(robot_id, replace(robot, address=reading.address))
                return OK
        finally:
            self._putting = False

    async def _keep(self, command: Command, _arrival: _Arrival) -> str:
        self._vault.retain(robot_id.lower() for robot_id in command.body["robotIds"])
        return OK

    async def _read(self, command: Command) -> str:
        robot_id, limit = _robot_id(command), self._limit()
        with self._alone_with(robot_id):
            robot = self._vault.get(robot_id)
            if robot is None:
                return UNKNOWN_ROBOT
            reading = await self._reading(robot, limit)
            # A list may have erased the key meanwhile: it must not come back.
            if reading.address != robot.address and self._vault.get(robot_id) == robot:
                self._vault.keep(robot_id, replace(robot, address=reading.address))
            await self._send_state(command, robot_id, reading.controls)
            return OK

    async def _command(self, command: Command) -> str:
        robot_id, body = _robot_id(command), command.body
        with self._alone_with(robot_id):
            robot = self._vault.get(robot_id)
            if robot is None:
                return UNKNOWN_ROBOT
            try:
                controls = await self._vacuum.command(robot, body["control"], body.get("value"))
                await self._send_state(command, robot_id, controls)
            except VacuumRefused:
                raise
            except Exception as exc:  # the command may have left
                return _failed(command, exc, Refusal.UNCERTAIN.value)
            return OK


def _robot_id(command: Command) -> str:
    return str(command.body["robotId"]).lower()


def _failed(command: Command, exc: Exception, code: str) -> str:
    _log.warning("%s falhou (%s)", command.type, type(exc).__name__)
    return code


def _answer(command: Command, code: str) -> CommandResult:
    code = code if code in _ANSWERS else FAILED
    _log.info("%s robô=%s: %s", command.type, command.body.get("robotId", "-"), code)
    if code == OK:
        return CommandResult(command.id, ResultStatus.OK)
    status = ResultStatus.FAILED if code == FAILED else ResultStatus.REJECTED
    return CommandResult(command.id, status, _ANSWERS[code], code)
