"""Shared helpers for Windows PC agent tests."""

from collections.abc import Callable, Sequence

import pytest

from uniover_agent.adapters import pc_windows
from uniover_agent.adapters.pc_inputs import (
    KEY_UNICODE,
    KEY_UP,
    MOUSE_LEFTDOWN,
    MOUSE_LEFTUP,
    MOUSE_MOVE,
    MOUSE_RIGHTDOWN,
    MOUSE_RIGHTUP,
    RawInput,
    UnknownKey,
)

# Re-export for convenience
__all__ = [
    "ALT_DOWN",
    "ALT_UP",
    "KEY_UNICODE",
    "KEY_UP",
    "LEFT_DOWN",
    "LEFT_UP",
    "MOUSE_LEFTDOWN",
    "MOUSE_LEFTUP",
    "MOUSE_MOVE",
    "MOUSE_RIGHTDOWN",
    "MOUSE_RIGHTUP",
    "RIGHT_DOWN",
    "RIGHT_UP",
    "SHIFT_DOWN",
    "SHIFT_UP",
    "FakeMarker",
    "FakeNotice",
    "FakeTimer",
    "Flaky",
    "Handle",
    "Outcome",
    "PartialSendError",
    "RawInput",
    "Recorder",
    "Timers",
    "UnknownKey",
    "WindowsPcInput",
    "exits_with",
    "outcome_list",
]
from uniover_agent.adapters.pc_windows import (
    PartialSendError,
    WindowsPcInput,
)


class Recorder:
    def __init__(self) -> None:
        self.batches: list[list[RawInput]] = []

    def __call__(self, inputs: Sequence[RawInput]) -> None:
        self.batches.append(list(inputs))


def exits_with(code: int, calls: list[list[str]] | None = None) -> Callable[[list[str]], int]:
    def run(arguments: list[str]) -> int:
        if calls is not None:
            calls.append(arguments)
        return code

    return run


class FakeTimer:
    def __init__(self, interval: float, callback: Callable[[], None]) -> None:
        self.interval = interval
        self.callback = callback
        self.started = False
        self.cancelled = False

    def start(self) -> None:
        self.started = True

    def cancel(self) -> None:
        self.cancelled = True


class FakeNotice:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.cancels: dict[str, Callable[[], None]] = {}

    def show(
        self, countdown_id: str, action: str, seconds: int, cancel: Callable[[], None]
    ) -> None:
        self.calls.append(("show", countdown_id, action, seconds))
        self.cancels[countdown_id] = cancel

    def close(self, countdown_id: str) -> None:
        self.calls.append(("close", countdown_id))


Outcome = tuple[str, str, str, int | None]


def outcome_list() -> tuple[list[Outcome], Callable[[str, str, str, int | None], None]]:
    seen: list[Outcome] = []

    def report(countdown_id: str, action: str, outcome: str, code: int | None) -> None:
        seen.append((countdown_id, action, outcome, code))

    return seen, report


class FakeMarker:
    def __init__(self, lost: tuple[str, str] | None = None) -> None:
        self.marked: tuple[str, str] | None = None
        self.lost = lost

    def save(self, action: str, countdown_id: str, due: float | None = None) -> None:
        self.marked = (action, countdown_id)

    def take_schedule(self) -> tuple[str, float] | None:
        return None

    def clear(self) -> None:
        self.marked = None

    def take_lost(self) -> list[tuple[str, str]]:
        return [self.lost] if self.lost is not None else []

    def confirm_lost(self, countdown_id: str) -> None:
        if self.lost is not None and self.lost[1] == countdown_id:
            self.lost = None


LEFT_DOWN = RawInput("mouse", MOUSE_LEFTDOWN)
LEFT_UP = RawInput("mouse", MOUSE_LEFTUP)
RIGHT_DOWN = RawInput("mouse", MOUSE_RIGHTDOWN)
RIGHT_UP = RawInput("mouse", MOUSE_RIGHTUP)

ALT_DOWN = RawInput("keyboard", vk=0x12)
ALT_UP = RawInput("keyboard", flags=KEY_UP, vk=0x12)
SHIFT_DOWN = RawInput("keyboard", vk=0x10)
SHIFT_UP = RawInput("keyboard", flags=KEY_UP, vk=0x10)


class Handle:
    def __init__(self) -> None:
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True


class Timers:
    """Temporizador falso: guarda o que foi armado e só dispara quando o teste manda."""

    def __init__(self) -> None:
        self.armed: list[tuple[float, Callable[[], None], Handle]] = []

    def __call__(self, delay: float, callback: Callable[[], None]) -> Handle:
        handle = Handle()
        self.armed.append((delay, callback, handle))
        return handle

    def live(self) -> list[tuple[float, Callable[[], None]]]:
        return [(delay, call) for delay, call, handle in self.armed if not handle.cancelled]

    def fire_last(self) -> None:
        *_, (_, callback, handle) = (a for a in self.armed if not a[2].cancelled)
        handle.cancelled = True  # um temporizador que disparou não fica mais pendente
        callback()


class Flaky:
    """`SendInput` falso que aceita só parte de certos lotes e pode recusar tudo."""

    def __init__(self) -> None:
        self.batches: list[list[RawInput]] = []
        self.accept: list[int | None] = []  # por lote: quantos aceita (None = todos)
        self.refuse_all = False

    def __call__(self, inputs: Sequence[RawInput]) -> None:
        batch = list(inputs)
        if self.refuse_all:
            raise OSError("recusou tudo")
        limit = self.accept.pop(0) if self.accept else None
        if limit is not None and limit < len(batch):
            if limit:
                self.batches.append(batch[:limit])
            raise PartialSendError(limit, len(batch))
        self.batches.append(batch)
