"""Local notice and cancel button for a shutdown or restart countdown."""

import logging
import secrets
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Final

from uniover_agent.adapters.pc_dialog import (
    BoundedCloser,
    Dialog,
    close_dialog,
    show_dialog,
    uses_portuguese,
)

__all__ = ["WindowsPowerNotice", "notice_text", "power_dialog", "show_dialog"]

_log = logging.getLogger(__name__)

TITLE: Final = "UniOver"
# MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON1 | MB_TOPMOST
_FLAGS: Final = 0x1 | 0x30 | 0x0 | 0x40000
_IDOK: Final = 1
_IDCANCEL: Final = 2
# Quanto o fechamento tenta achar a janela (a thread pode ainda não a ter criado).
CLOSE_WAIT_SECONDS: Final = 3.0
CLOSE_POLL_SECONDS: Final = 0.05

MessageBox = Callable[[str, str, int], int]
# Fecha a janela de título `title` clicando em "OK"; `True` se achou a janela.
WindowCloser = Callable[[str], bool]

_VERB: Final = {"SHUTDOWN": "desligar", "RESTART": "reiniciar"}
_APP_BUTTON: Final = {"SHUTDOWN": "Cancelar Desligamento", "RESTART": "Cancelar Reinício"}


def notice_text(action: str, seconds: int, deadline: datetime) -> str:
    """O texto do aviso: o que vai acontecer, quando, e os dois jeitos de cancelar."""
    verb = _VERB.get(action, "desligar")
    button = _APP_BUTTON.get(action, _APP_BUTTON["SHUTDOWN"])
    return (
        f"Este PC vai {verb} às {deadline:%H:%M:%S} (em {seconds} s), a pedido do app UniOver.\n\n"
        f'Para impedir, clique em Cancelar aqui ou toque em "{button}" no app. '
        "OK só fecha este aviso."
    )


def power_dialog(
    action: str, seconds: int, deadline: datetime, ends_at: float | None = None
) -> Dialog:
    """`ends_at`: o fim da contagem no relógio monotônico, medido quando ela começou (a thread do
    aviso pode rodar bem depois); sem ele, a partir de agora."""
    if uses_portuguese():
        heading = "Reinício do PC" if action == "RESTART" else "Desligamento do PC"
        verb = _VERB.get(action, "desligar")
        button = _APP_BUTTON.get(action, _APP_BUTTON["SHUTDOWN"])
        text = f"Este PC vai {verb} às {deadline:%H:%M:%S}.\n\n"
        text += f'Para impedir, clique em Cancelar ou toque em "{button}" no app.'
        cancel, remaining = "Cancelar", "Tempo restante: {seconds} s"
    else:
        heading = "PC restart" if action == "RESTART" else "PC shutdown"
        verb = "restart" if action == "RESTART" else "shut down"
        text = f"This PC will {verb} at {deadline:%H:%M:%S}.\n\n"
        text += "To stop the countdown, select Cancel here or in the app."
        cancel, remaining = "Cancel", "Time remaining: {seconds} s"
    buttons = ((_IDOK, "OK"), (_IDCANCEL, cancel))
    ends = time.monotonic() + seconds if ends_at is None else ends_at
    return Dialog(heading, text, buttons, _IDOK, ends, remaining)


def _windows_close(title: str) -> bool:
    return close_dialog(title, _IDOK)


class _Window:
    def __init__(self, title: str, countdown_id: str) -> None:
        self.title = title
        self.countdown_id = countdown_id
        self.thread: threading.Thread | None = None
        # O agente mandou fechar: o que a caixa devolver depois disso não é decisão de ninguém.
        self.dismissed = False


class WindowsPowerNotice:
    """Um aviso por vez. `message_box`, `close_window` e `now` são trocáveis: os testes nunca abrem
    janela no desktop de quem os roda."""

    def __init__(
        self,
        message_box: MessageBox | None = None,
        close_window: WindowCloser | None = None,
        now: Callable[[], datetime] = datetime.now,
    ) -> None:
        self._message_box = message_box
        self._close_window = close_window
        self._now = now
        self._lock = threading.Lock()
        self._current: _Window | None = None

    def _closer(self) -> WindowCloser:
        if self._close_window is not None:
            return self._close_window
        return _windows_close if sys.platform == "win32" else (lambda title: False)

    def show(
        self, countdown_id: str, action: str, seconds: int, cancel: Callable[[], None]
    ) -> None:
        if self._message_box is None and sys.platform != "win32":
            return
        self._close_current()
        window = _Window(f"{TITLE} ({secrets.token_hex()})", countdown_id)
        deadline = self._now() + timedelta(seconds=seconds)
        ends_at = time.monotonic() + seconds

        def work() -> None:
            try:
                if self._message_box is not None:
                    answer = self._message_box(
                        notice_text(action, seconds, deadline), window.title, _FLAGS
                    )
                else:
                    dialog = power_dialog(action, seconds, deadline, ends_at)
                    answer = show_dialog(dialog, window.title)
            except Exception:
                _log.warning("não consegui mostrar o aviso da contagem na tela", exc_info=True)
                return
            finally:
                with self._lock:
                    if self._current is window:
                        self._current = None
            if window.dismissed or answer != _IDCANCEL:
                return
            try:
                cancel()
            except Exception:
                _log.warning("o cancelamento pedido no aviso da tela falhou", exc_info=True)

        window.thread = threading.Thread(target=work, name="uniover-power-notice", daemon=True)
        with self._lock:
            self._current = window
        window.thread.start()

    def close(self, countdown_id: str) -> None:
        with self._lock:
            window = self._current
            if window is None or window.countdown_id != countdown_id:
                return  # o aviso aberto é de outra contagem: fica
            self._current = None
        self._dismiss_in_background(window)

    def _close_current(self) -> None:
        with self._lock:
            window, self._current = self._current, None
        if window is not None:
            self._dismiss_in_background(window)

    def _dismiss_in_background(self, window: _Window) -> None:
        window.dismissed = True
        threading.Thread(
            target=self._dismiss, args=(window,), name="uniover-power-notice-close", daemon=True
        ).start()

    def _dismiss(self, window: _Window) -> None:
        """Clica em "OK" na janela, tentando por um instante até ela existir."""
        closer = BoundedCloser(self._closer(), "uniover-power-notice-closer")
        thread = window.thread
        # Prazo em tempo real: um fechador lento também gasta o prazo, não só as esperas.
        deadline = time.monotonic() + CLOSE_WAIT_SECONDS
        while thread is not None and thread.is_alive() and time.monotonic() < deadline:
            if closer(window.title, deadline - time.monotonic()):
                thread.join(CLOSE_POLL_SECONDS * 10)
                continue
            thread.join(CLOSE_POLL_SECONDS)
