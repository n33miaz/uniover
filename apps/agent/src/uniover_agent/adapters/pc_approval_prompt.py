"""Local consent for a new device or a new PC permission."""

import asyncio
import contextlib
import logging
import secrets
import sys
import threading
import time
from collections.abc import Callable
from getpass import getuser
from typing import Final

from uniover_agent.adapters.pc_dialog import (
    BoundedCloser,
    Dialog,
    close_dialog,
    show_dialog,
    uses_portuguese,
)
from uniover_agent.adapters.pc_input_guard import GUARD, InputGuard
from uniover_agent.core.pc.devices import clean_name
from uniover_agent.ports.pc_devices import ApprovalScope

_log = logging.getLogger(__name__)

TITLE: Final = "UniOver"
# MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_SETFOREGROUND | MB_TOPMOST
_FLAGS: Final = 0x4 | 0x20 | 0x100 | 0x10000 | 0x40000
_IDYES: Final = 6
_IDNO: Final = 7
# Quanto o encerramento espera a janela sumir, e de quanto em quanto tempo tenta achá-la (a thread
# pode ainda não a ter criado).
CLOSE_WAIT_SECONDS: Final = 3.0
CLOSE_POLL_SECONDS: Final = 0.05
# A janela que venceu o prazo continua sendo procurada por até tanto tempo: o Windows pode criá-la
# depois dos `CLOSE_WAIT_SECONDS`, e ela não pode ficar aberta segurando a vez dos outros aparelhos.
LATE_CLOSE_SECONDS: Final = 60.0
# A pergunta sem resposta por tanto tempo (o dono longe, a tela bloqueada) fecha como "sem resposta"
# e libera a vez dos outros aparelhos; o aparelho pergunta de novo depois.
ASK_TIMEOUT_SECONDS: Final = 120.0

MessageBox = Callable[[str, str, int], int]
# Fecha a janela de título `title` clicando em "Não"; `True` se achou a janela.
WindowCloser = Callable[[str], bool]


def question(name: str) -> str:
    """O texto da janela (o `name` já vem limpo: ver `clean_name`)."""
    return (
        f"Permitir que {name} controle este PC?\n\n"
        "Ele poderá mover o mouse, digitar, abrir programas e usar a área de transferência. "
        "Só permita se foi você."
    )


def approval_dialog(name: str, scope: ApprovalScope, deadline: float, code: str = "") -> Dialog:
    """`code`: o resumo curto da sessão que pede (ver `session_code`), para o dono diferenciar
    dois aparelhos com o mesmo nome."""
    pt = uses_portuguese()
    if pt:
        heading = "Permitir acesso a este PC?"
        permission = {
            ApprovalScope.CONTROL: (
                "Controlar o mouse e o teclado, abrir programas e usar a área de transferência "
                "(ver e trocar o que foi copiado)."
            ),
            ApprovalScope.SCREEN: "Ver a tela deste PC.",
            ApprovalScope.POWER: "Usar ações de energia, como suspender, desligar ou reiniciar.",
        }[scope]
        session = f"\nCódigo da sessão: {code}" if code else ""
        details = f"Aparelho: {name}{session}\nUsuário do Windows: {clean_name(getuser())}"
        buttons = ((_IDYES, "Permitir"), (_IDNO, "Recusar"))
        remaining = "Tempo restante: {seconds} s"
    else:
        heading = "Allow access to this PC?"
        permission = {
            ApprovalScope.CONTROL: (
                "Control the mouse and keyboard, open apps, and use the clipboard "
                "(see and replace what was copied)."
            ),
            ApprovalScope.SCREEN: "View the screen of this PC.",
            ApprovalScope.POWER: "Use power actions such as sleep, shut down, or restart.",
        }[scope]
        session = f"\nSession code: {code}" if code else ""
        details = f"Device: {name}{session}\nWindows user: {clean_name(getuser())}"
        buttons = ((_IDYES, "Allow"), (_IDNO, "Deny"))
        remaining = "Time remaining: {seconds} s"
    text = f"{details}\n\n{permission}"
    return Dialog(heading, text, buttons, _IDNO, deadline, remaining, foreground=True)


class _Window:
    """Uma janela aberta: o título, a thread e se foi o encerramento que a mandou fechar."""

    def __init__(self, title: str) -> None:
        self.title = title
        self.thread: threading.Thread | None = None
        self.dismissed = False
        self.closed = asyncio.Event()
        # Entrada remota chegou à tela com a janela aberta: a resposta não vale.
        self.touched = False


class WindowsApprovalPrompt:
    """Mostra a janela de verdade, uma por vez. `message_box` e `close_window` são trocáveis: os
    testes nunca abrem janela no desktop do dono."""

    def __init__(
        self,
        message_box: MessageBox | None = None,
        close_window: WindowCloser | None = None,
        ask_timeout_seconds: float | None = None,
        guard: InputGuard = GUARD,
    ) -> None:
        self._guard = guard
        self._message_box = message_box
        self._close_window = close_window
        self._ask_timeout = ask_timeout_seconds or ASK_TIMEOUT_SECONDS
        self._open: set[_Window] = set()
        # Os fechamentos em andamento (cada um numa thread própria): quem encerra espera por eles.
        self._closers: set[threading.Thread] = set()

    def _closer(self) -> WindowCloser:
        return self._close_window or (lambda key: close_dialog(key, _IDNO))

    async def _can_show(self) -> bool:
        if self._message_box is None and sys.platform != "win32":
            return False
        previous = next(iter(self._open), None)
        if previous is not None and previous.dismissed:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(previous.closed.wait(), CLOSE_WAIT_SECONDS)
        return not self._open

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        if not await self._can_show():
            return None
        loop = asyncio.get_running_loop()
        window = _Window(f"{TITLE} ({secrets.token_hex()})")
        answered: asyncio.Future[int] = loop.create_future()
        deadline = time.monotonic() + self._ask_timeout

        def retire() -> None:
            self._open.discard(window)
            window.closed.set()

        def deliver(value: int | BaseException) -> None:
            retire()
            if answered.done():
                return
            if isinstance(value, BaseException):
                answered.set_exception(value)
            else:
                answered.set_result(value)

        def work() -> None:
            outcome: int | BaseException
            try:
                outcome = self._show(window, name, scope, deadline, code)
            except Exception as exc:
                outcome = exc
            except BaseException:
                # A thread acaba sem resposta: libera a vez, senão nenhuma outra pergunta aparece.
                with contextlib.suppress(RuntimeError):
                    loop.call_soon_threadsafe(retire)
                raise
            with contextlib.suppress(RuntimeError):  # o laço já fechou (encerrando)
                loop.call_soon_threadsafe(deliver, outcome)

        window.thread = threading.Thread(target=work, name="uniover-approval", daemon=True)
        self._open.add(window)
        window.thread.start()
        try:
            async with asyncio.timeout(self._ask_timeout):
                answer = await answered
        except TimeoutError:
            _log.info("a pergunta ao dono ficou sem resposta; fechando a janela")
            window.dismissed = True
            self._dismiss_in_background(window)
            return None
        except asyncio.CancelledError:
            window.dismissed = True
            self._dismiss_in_background(window)  # nunca prende o laço de quem cancelou
            raise
        if window.touched:
            _log.warning("entrada remota chegou à tela com a pergunta aberta; resposta descartada")
        if window.dismissed or window.touched or time.monotonic() >= deadline:
            return None
        if answer == _IDYES:
            return True
        if answer == _IDNO:
            return False
        _log.warning("a janela de aprovação não devolveu uma resposta (%d)", answer)
        return None

    def _show(
        self, window: _Window, name: str, scope: ApprovalScope, deadline: float, code: str
    ) -> int:
        """Mostra a janela e espera a resposta (na thread dela). Só a mão de quem está no PC
        responde: a entrada remota fica fora da tela (ver `pc_input_guard`)."""
        mark = self._guard.hold()
        try:
            if self._message_box is not None:
                return self._message_box(question(name), window.title, _FLAGS)
            return show_dialog(approval_dialog(name, scope, deadline, code), window.title)
        finally:
            if not self._guard.release(mark):
                window.touched = True

    def _dismiss(self, window: _Window, budget: float | None = None) -> None:
        """Clica em "Não" na janela (tentando até ela existir). Nunca bloqueia mais que `budget`
        (padrão: `CLOSE_WAIT_SECONDS`)."""
        closer = BoundedCloser(
            self._closer(),
            "uniover-approval-closer",
            _log,
            "não consegui fechar a janela de aprovação",
        )
        thread = window.thread
        limit = CLOSE_WAIT_SECONDS if budget is None else budget
        # Real-time deadline: a slow closer spends the budget too, not only the waits.
        deadline = time.monotonic() + limit
        while thread is not None and thread.is_alive() and time.monotonic() < deadline:
            if closer(window.title, deadline - time.monotonic()):
                thread.join(CLOSE_POLL_SECONDS * 10)
                continue
            thread.join(CLOSE_POLL_SECONDS)

    def _dismiss_in_background(self, window: _Window) -> None:
        """Fecha a janela numa thread daemon: o laço que chama não espera. O `aclose` espera."""
        self._closers = {t for t in self._closers if t.is_alive()}  # poda as que já terminaram
        closer = threading.Thread(
            target=self._dismiss,
            args=(window, LATE_CLOSE_SECONDS),
            name="uniover-approval-close",
            daemon=True,
        )
        self._closers.add(closer)
        closer.start()

    def _dismiss_all(self, windows: list[_Window]) -> None:
        for window in windows:
            self._dismiss(window)

    async def aclose(self) -> None:
        """O agente está encerrando: fecha as janelas abertas (sem decisão) e espera as threads."""
        windows = [window for window in self._open if not window.dismissed]
        for window in windows:
            window.dismissed = True
        closers = list(self._closers)
        if windows or closers:
            await asyncio.to_thread(self._finish_closing, windows, closers)

    def _finish_closing(self, windows: list[_Window], closers: list[threading.Thread]) -> None:
        self._dismiss_all(windows)
        for closer in closers:
            closer.join(CLOSE_WAIT_SECONDS)
        self._closers = {t for t in self._closers if t.is_alive()}
