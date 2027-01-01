"""Mouse, teclado, energia e abertura de programas falsos dos testes dos handlers do PC."""

import asyncio
from collections.abc import Sequence

from uniover_agent.core import Command, Handler, ResultStatus
from uniover_agent.core.pc import PcApp, pc_handlers


class FakeInput:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.error: Exception | None = None

    def _record(self, *call: object) -> None:
        if self.error is not None:
            raise self.error
        self.calls.append(call)

    def move(self, dx: int, dy: int) -> None:
        self._record("move", dx, dy)

    def scroll(self, horizontal: int, vertical: int) -> None:
        self._record("scroll", horizontal, vertical)

    def zoom(self, steps: int) -> None:
        self._record("zoom", steps)

    def click(self, button: str, action: str, modifiers: Sequence[str] = ()) -> None:
        if modifiers:
            self._record("click", button, action, tuple(modifiers))
        else:
            self._record("click", button, action)

    def key(
        self, key: str, modifiers: Sequence[str], *, repeat: int = 1, action: str = "PRESS"
    ) -> None:
        if repeat == 1 and action == "PRESS":
            self._record("key", key, tuple(modifiers))
        else:
            self._record("key", key, tuple(modifiers), repeat, action)

    def type_text(self, text: str) -> None:
        self._record("text", text)

    def edit_text(self, erase: int, text: str, key: str | None = None) -> None:
        self._record("edit", erase, text, key)

    def media(self, action: str, steps: int) -> None:
        self._record("media", action, steps)

    def release_all(self) -> None:
        self.calls.append(("release_all",))

    def release_orphans(self) -> None:
        self.calls.append(("release_orphans",))


class FakePower:
    def __init__(self, *, hibernation: bool = True) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.slept = asyncio.Event()
        self.done = asyncio.Event()
        self.hibernation = hibernation
        self.countdowns: list[str] = []

    def lock(self) -> None:
        self.calls.append(("lock",))

    def sleep(self) -> None:
        self.calls.append(("sleep",))
        self.slept.set()

    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None: ...

    def shutdown(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append(("shutdown", delay_seconds))
        self.countdowns.append(countdown_id)

    def cancel_shutdown(self, countdown_id: str | None = None) -> bool:
        self.calls.append(("cancel", countdown_id))
        return countdown_id != "gone"

    def restart(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append(("restart", delay_seconds))
        self.countdowns.append(countdown_id)

    def hibernation_available(self) -> bool:
        return self.hibernation

    def hibernate(self) -> None:
        self.calls.append(("hibernate",))
        self.done.set()

    def log_off(self) -> None:
        self.calls.append(("log_off",))
        self.done.set()

    def monitor_off(self) -> None:
        self.calls.append(("monitor_off",))


class FakeLauncher:
    def __init__(self) -> None:
        self.opened: list[str] = []

    def launch(self, target: str) -> None:
        self.opened.append(target)


APPS = [PcApp("navegador", "Navegador", "https://exemplo.test"), PcApp("notas", "Notas", "notepad")]


def build() -> tuple[dict[str, Handler], FakeInput, FakePower, FakeLauncher]:
    pc, power, launcher = FakeInput(), FakePower(), FakeLauncher()
    handlers = pc_handlers(pc, power, launcher, APPS, shutdown_delay_seconds=45)
    return dict(handlers), pc, power, launcher


async def run(handler: Handler, body: dict[str, object]) -> ResultStatus:
    result = await handler(Command("1", "pc.x.v1", body))
    return result.status
