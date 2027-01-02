"""The window of this PC with the code that the person types on the phone (`tv.access.begin.v1` and
`vacuum.key.begin.v1`)."""

import asyncio
import contextlib
import time
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from typing import Final

from uniover_agent.adapters.pc_approval_prompt import WindowsApprovalPrompt
from uniover_agent.adapters.pc_dialog import Dialog, show_dialog, uses_portuguese
from uniover_agent.adapters.pc_input_guard import InputGuard
from uniover_agent.adapters.pc_input_refusal import USER_DESKTOP
from uniover_agent.adapters.pc_window_probes import input_desktop_name
from uniover_agent.core.pc.devices import clean_name
from uniover_agent.core.tv.access import DELIVERY_SECONDS

SHOW_SECONDS: Final = 5.0
_CANCEL: Final = 7  # the button the prompt clicks to close its window


@dataclass(frozen=True, slots=True)
class CodeWords:
    """What the code is for: each heading takes the name, or what stands for an empty one."""

    portuguese: str
    english: str
    unnamed_portuguese: str
    unnamed_english: str


TV_WORDS: Final = CodeWords("Código para usar a TV {name}", "Code to use the TV {name}", "TV", "TV")
ROBOT_WORDS: Final = CodeWords(
    "Código para o PC usar o robô {name}",
    "Code for the PC to use the robot {name}",
    "aspirador",
    "vacuum",
)


def code_dialog(
    name: str, code: str, shown: Callable[[], None], words: CodeWords = TV_WORDS
) -> Dialog:
    if uses_portuguese():
        heading = words.portuguese.format(name=clean_name(name, words.unnamed_portuguese))
        text = f"{code}\n\nDigite este código no celular. Se não foi você quem pediu, cancele."
        cancel, remaining = "Cancelar", "Tempo restante: {seconds} s"
    else:
        heading = words.english.format(name=clean_name(name, words.unnamed_english))
        text = f"{code}\n\nType this code on the phone. If you did not ask for it, cancel."
        cancel, remaining = "Cancel", "Time remaining: {seconds} s"
    deadline = time.monotonic() + DELIVERY_SECONDS
    buttons = ((_CANCEL, cancel),)
    return Dialog(heading, text, buttons, _CANCEL, deadline, remaining, True, shown)


robot_code_dialog: Final = partial(code_dialog, words=ROBOT_WORDS)


class AccessCodeWindow:
    """`box` and `desktop` are replaceable: no test opens a window."""

    def __init__(
        self,
        box: Callable[[Dialog, str], int] = show_dialog,
        desktop: Callable[[], str | None] = input_desktop_name,
        show_seconds: float = SHOW_SECONDS,
        build: Callable[[str, str, Callable[[], None]], Dialog] = code_dialog,
    ) -> None:
        self._desktop, self._show_seconds, self._build = desktop, show_seconds, build
        self._dialog: Dialog | None = None
        self._asking: asyncio.Task[bool | None] | None = None

        def show(_question: str, title: str, _flags: int) -> int:
            return box(self._dialog, title) if self._dialog is not None else _CANCEL

        # A guard of its own: nothing is decided here, so the remote mouse goes on working.
        self._prompt = WindowsApprovalPrompt(
            show, ask_timeout_seconds=DELIVERY_SECONDS, guard=InputGuard()
        )

    def available(self) -> bool:
        """Somebody is signed in and the screen is not locked."""
        return (self._desktop() or "").lower() == USER_DESKTOP

    async def show(self, name: str, code: str, closed: Callable[[], None]) -> bool:
        """`True` once the window is on the screen; `closed` runs when it leaves."""
        loop, shown = asyncio.get_running_loop(), asyncio.Event()

        def notify() -> None:  # in the thread of the window
            with contextlib.suppress(RuntimeError):  # the agent is closing
                loop.call_soon_threadsafe(shown.set)

        def ended(task: asyncio.Task[bool | None]) -> None:
            if not task.cancelled():
                task.exception()  # seen: a window that failed is `no_screen`
            closed()

        self._dialog = self._build(name, code, notify)
        asking = self._asking = loop.create_task(self._prompt.ask(name))
        asking.add_done_callback(ended)
        appeared = loop.create_task(shown.wait())
        try:
            await asyncio.wait(
                {asking, appeared}, timeout=self._show_seconds, return_when=asyncio.FIRST_COMPLETED
            )
        finally:
            appeared.cancel()
        return shown.is_set() and not asking.done()

    def close(self) -> None:
        if self._asking is not None:
            self._asking.cancel()

    async def aclose(self) -> None:
        self.close()
        await self._prompt.aclose()
