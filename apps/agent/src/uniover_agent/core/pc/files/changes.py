"""Changes inside the allowed folders: their order, their limits and which one runs.

The rules are here and the disk is behind `ChangeDisk`. Everything that can be refused is judged
before the first item is touched. After that a failure stops the change: what is done stays done,
nothing is half written, and nothing is ever removed for good.
"""

import asyncio
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Generator, Iterator
from contextlib import AbstractContextManager, closing
from dataclasses import dataclass, field
from functools import partial
from threading import Event
from typing import Any, Final, Literal, Protocol, Self

from uniover_agent.core.pc.files.paths import FileRefusedError, RefusalReason, numbered_name
from uniover_agent.core.pc.files.transfer import Conflict, FileStore, Root

_log = logging.getLogger(__name__)

ChangeKind = Literal["folder", "rename", "move", "copy", "recycle"]
MAX_COPY_ENTRIES: Final = 10_000
MAX_COPY_BYTES: Final = 20 * 1024**3
MAX_NUMBER: Final = 1000
# What Windows itself writes, hidden, to show a folder, and writes again when it is gone.
VIEW_FILES: Final = frozenset({"desktop.ini", "thumbs.db"})
# Transfers, sessions and changes remembered after they end.
MAX_REMEMBERED: Final = 64
Stopped = Callable[[], bool]


@dataclass(frozen=True, slots=True)
class ChangeLimits:
    entries: int = MAX_COPY_ENTRIES
    size: int = MAX_COPY_BYTES


@dataclass(frozen=True, slots=True)
class Place:
    """A folder or an item: the id of a root and the names below it."""

    root: str
    path: tuple[str, ...] = ()

    @classmethod
    def from_body(cls, folder: dict[str, Any]) -> Self:
        return cls(folder["root"], tuple(folder["path"]))

    def below(self, *names: str) -> Place:
        return Place(self.root, (*self.path, *names))


@dataclass(frozen=True, slots=True)
class Change:
    kind: ChangeKind
    folder: Place
    names: tuple[str, ...] = ()
    new_name: str = ""
    to: Place | None = None
    conflict: Conflict = "rename"

    @classmethod
    def from_body(cls, body: dict[str, Any]) -> Self:
        return cls(
            body["kind"],
            Place.from_body(body["folder"]),
            tuple(body.get("names", ())),
            body.get("newName", ""),
            Place.from_body(body["to"]) if "to" in body else None,
            body.get("conflict", "rename"),
        )


@dataclass(frozen=True, slots=True)
class Found:
    """What a copy would take, or leave out (`apart` says why): `path` goes from the item down,
    empty for the item itself."""

    path: tuple[str, ...]
    folder: bool
    size: int = 0
    stamp: int = 0
    apart: Literal["hidden", "link"] | None = None


# Gives the whole copy its name; `False` if it is taken. To replace the file there, that one goes to
# the Recycle Bin first, and a refusal of the bin leaves both as they were.
Give = Callable[[Place, bool], bool]


class ChangeDisk(Protocol):
    """The confined disk. Each call judges again what it touches."""

    def hold(self, *folders: Place) -> AbstractContextManager[None]:
        """Keeps these folders, and all above them, from being renamed or swapped."""
        ...

    def where(self, folder: Place) -> str:
        """The real path, only to compare folders of different roots."""
        ...

    def same_volume(self, one: Place, other: Place) -> bool: ...

    def check(self, item: Place) -> None:
        """Refuses a name that is not plain or a path that is too long."""
        ...

    def is_folder(self, item: Place, *, leaves: bool) -> bool:
        """Judges an item; one that `leaves` its place also has to be free to go."""
        ...

    def taken(self, item: Place) -> bool: ...

    def tree(self, item: Place, to: Place | None = None) -> Generator[Found]:
        """The item and what is inside it, each folder before its content. What the phone cannot
        see comes marked (`apart`), without its content. With `to`, refuses what a copy in that
        folder would not keep whole."""
        ...

    def reserve(self, folder: Place, size: int) -> None: ...

    def make_folder(self, item: Place) -> bool: ...

    def rename(self, item: Place, target: Place, *, replace: bool) -> bool:
        """Moves an item in its volume; `False` if the name is taken. To `replace` the file there,
        that one goes to the Recycle Bin first, or nothing changes."""
        ...

    def copy(
        self, item: Place, found: Found, to: Place, *, verify: bool, go_on: Callable[[], None]
    ) -> AbstractContextManager[Give]:
        """A whole copy still without a name, on the volume of `to`; gone if it receives none."""
        ...

    def check_bin(self, item: Place) -> None:
        """Refuses what the Recycle Bin is known not to keep."""
        ...

    def recycle(self, item: Place) -> None: ...


@dataclass(frozen=True, slots=True)
class Manager:
    """The closed list of roots and, with the file manager, the disk of the changes."""

    roots: tuple[Root[FileStore], ...]
    disk: ChangeDisk | None = None


def inside(folder: str, target: str) -> bool:
    """Whether `target` is `folder` or is below it; both are real paths."""
    folder, target = folder.casefold(), target.casefold()
    return target == folder or target.startswith(f"{folder}\\")


def _is_view_file(found: Found) -> bool:
    return found.apart == "hidden" and not found.folder and found.path[-1].casefold() in VIEW_FILES


@dataclass(frozen=True, slots=True)
class _Plan:
    item: Place
    folder: bool
    replace: bool
    tree: tuple[Found, ...]


class _Run:
    def __init__(
        self, change: Change, disk: ChangeDisk, stopped: Stopped, limits: ChangeLimits
    ) -> None:
        self._change = change
        self._disk = disk
        self._stopped = stopped
        self._limits = limits
        self._entries = self._size = 0

    def _go_on(self) -> None:
        if self._stopped():
            raise FileRefusedError("changed")

    def run(self) -> None:
        change, disk = self._change, self._disk
        items = [change.folder.below(name) for name in change.names]
        if len({name.casefold() for name in change.names}) != len(items):
            raise FileRefusedError("name")
        with disk.hold(change.folder, *([change.to] if change.to else [])):
            self._go_on()
            if change.to is not None:
                self._carry(items, change.to)
            elif change.kind == "recycle":
                for item in items:
                    disk.is_folder(item, leaves=True)
                    disk.check_bin(item)
                for item in items:
                    self._go_on()
                    disk.recycle(item)
            else:
                target = change.folder.below(change.new_name)
                disk.check(target)
                for item in items:
                    disk.is_folder(item, leaves=True)
                if not (
                    disk.rename(items[0], target, replace=False)
                    if change.kind == "rename"
                    else disk.make_folder(target)
                ):
                    raise FileRefusedError("exists")

    # ---- moving and copying -------------------------------------------------------------------

    def _carry(self, items: list[Place], to: Place) -> None:
        disk, moves = self._disk, self._change.kind == "move"
        source, target = disk.where(self._change.folder), disk.where(to)
        stays = source.casefold() == target.casefold()
        kinds = [disk.is_folder(item, leaves=False) for item in items]
        for item, folder in zip(items, kinds, strict=True):
            if folder and inside(f"{source}\\{item.path[-1]}", target):
                raise FileRefusedError("place")
        if moves and stays:
            return
        if moves:
            # Only now: a folder that holds the target is not free to go, and that is `place`.
            for item in items:
                disk.is_folder(item, leaves=True)
        renames = moves and disk.same_volume(self._change.folder, to)
        plans = [
            self._plan(item, folder, to, stays=stays, renames=renames)
            for item, folder in zip(items, kinds, strict=True)
        ]
        if not renames:
            disk.reserve(to, self._size)
        for plan in plans:
            self._go_on()
            if renames:
                self._first(plan, to, partial(self._move, plan))
                continue
            self._copy(plan, to, verify=moves)
            if moves:
                if set(self._tree(plan.item)) != set(plan.tree):
                    raise FileRefusedError("changed")
                self._go_on()
                disk.recycle(plan.item)

    def _plan(self, item: Place, folder: bool, to: Place, *, stays: bool, renames: bool) -> _Plan:
        disk, goal, replace = self._disk, to.below(item.path[-1]), False
        disk.check(goal)
        if self._change.conflict == "replace" and disk.taken(goal):
            replace = not (folder or stays or disk.is_folder(goal, leaves=False))
            if replace:
                disk.check_bin(goal)
        plan = _Plan(item, folder, replace, () if renames else tuple(self._count(item)))
        if next(self._goals(plan, to), None) is None:
            raise FileRefusedError("exists")
        if self._change.kind == "move" and not renames:
            disk.check_bin(item)
        return plan

    def _tree(self, item: Place) -> Generator[Found]:
        """What a copy takes. A copy leaves out what the phone cannot see; a move, whose source
        goes to the bin, would leave it behind and is refused."""
        moves = self._change.kind == "move"
        # Closed here: a refusal does not leave a folder open.
        with closing(self._disk.tree(item, self._change.to if moves else None)) as tree:
            for found in tree:
                if found.apart is None:
                    yield found
                elif moves and not _is_view_file(found):
                    raise FileRefusedError(found.apart)

    def _count(self, item: Place) -> Iterator[Found]:
        with closing(self._tree(item)) as tree:
            for found in tree:
                self._go_on()
                self._entries += 1
                self._size += found.size
                if self._entries > self._limits.entries or self._size > self._limits.size:
                    raise FileRefusedError("too_big")
                yield found

    def _goals(self, plan: _Plan, to: Place) -> Iterator[Place]:
        """The free names an item may receive, in order, each one with room for all its content."""
        last = MAX_NUMBER if self._change.conflict == "rename" else 1
        for number in range(1, last + 1):
            goal = to.below(numbered_name(plan.item.path[-1], number))
            if plan.replace or not self._disk.taken(goal):
                self._disk.check(goal)
                for found in plan.tree:
                    self._disk.check(goal.below(*found.path))
                yield goal

    def _first(self, plan: _Plan, to: Place, give: Callable[[Place], bool]) -> Place:
        """The first name that `give` could use: another program may take one meanwhile."""
        for goal in self._goals(plan, to):
            if give(goal):
                return goal
        raise FileRefusedError("exists")

    def _move(self, plan: _Plan, goal: Place) -> bool:
        return self._disk.rename(plan.item, goal, replace=plan.replace)

    def _copy(self, plan: _Plan, to: Place, *, verify: bool) -> None:
        disk = self._disk
        if not plan.folder:
            with disk.copy(plan.item, plan.tree[0], to, verify=verify, go_on=self._go_on) as give:
                self._first(plan, to, lambda goal: give(goal, plan.replace))
            return
        top = self._first(plan, to, disk.make_folder)
        for found in plan.tree[1:]:
            self._go_on()
            goal = top.below(*found.path)
            if found.folder:
                made = disk.make_folder(goal)
            else:
                source = plan.item.below(*found.path)
                with disk.copy(source, found, to, verify=verify, go_on=self._go_on) as give:
                    made = give(goal, False)
            if not made:
                raise FileRefusedError("exists")


def run_change(
    change: Change, disk: ChangeDisk, stopped: Stopped, limits: ChangeLimits | None = None
) -> None:
    """Does the whole change, in the thread of the caller, or raises why it stopped."""
    _Run(change, disk, stopped, limits or ChangeLimits()).run()


# ---- which change runs ------------------------------------------------------------------------


class Remembered[K, T](OrderedDict[K, T]):
    """The newest `MAX_REMEMBERED` entries."""

    def note(self, key: K, value: T) -> None:
        self.pop(key, None)
        self[key] = value
        while len(self) > MAX_REMEMBERED:
            self.popitem(last=False)


class ChangeFailedError(Exception):
    """A failure without a reason of its own; it was already logged."""


# Why a change ended: `None` when it was done, a reason, or `failed`.
Outcome = RefusalReason | Literal["failed"] | None
_Key = tuple[str, str | None]


@dataclass(slots=True)
class _Running:
    key: _Key
    task: asyncio.Task[Outcome]
    stop: Event = field(default_factory=Event)


class Changes:
    """One change at a time, and each one only once, however many times it is asked."""

    def __init__(self) -> None:
        self._running: _Running | None = None
        self._ended: Remembered[_Key, Outcome] = Remembered()

    async def run(
        self, change: str, device: str | None, work: Callable[[Stopped], Awaitable[None]]
    ) -> None:
        """Runs `work`, joins the same change still going on, or repeats how it ended."""
        key = (change, device)
        if key in self._ended:
            outcome = self._ended[key]
        else:
            if self._running is None:
                stop = Event()
                task = asyncio.ensure_future(self._work(key, work, stop.is_set))
                self._running = _Running(key, task, stop)
            elif self._running.key != key:
                raise FileRefusedError("busy")
            # Whoever asked may give up: the change goes on.
            outcome = await asyncio.shield(self._running.task)
        if outcome == "failed":
            raise ChangeFailedError
        if outcome is not None:
            raise FileRefusedError(outcome)

    async def _work(
        self, key: _Key, work: Callable[[Stopped], Awaitable[None]], stopped: Stopped
    ) -> Outcome:
        outcome: Outcome = "failed"
        try:
            await work(stopped)
            outcome = None
        except FileRefusedError as refusal:
            outcome = refusal.reason
        except Exception as error:
            # Only the type: the text may hold a path.
            _log.warning("mudança de arquivo falhou (%s)", type(error).__name__)
        finally:
            self._ended.note(key, outcome)
            self._running = None
        return outcome

    def cancel(self, change: str, device: str | None) -> bool:
        """Asks the change to stop at the next safe point; `False` if it is not going on."""
        running = self._running
        if running is None or running.key != (change, device):
            return False
        running.stop.set()
        return True

    async def aclose(self, seconds: float) -> None:
        running = self._running
        if running is not None:
            running.stop.set()
            await asyncio.wait((running.task,), timeout=seconds)
