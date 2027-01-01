"""Native Windows dialogs for PC consent and the power countdown."""

import ctypes as c
import logging
import math
import sys
import threading
import time
from collections.abc import Callable
from ctypes import wintypes as w
from dataclasses import dataclass

from uniover_agent.adapters.tray_win32 import load_icon_handle
from uniover_agent.config import agent_source_dir


@dataclass(frozen=True, slots=True)
class Dialog:
    heading: str
    text: str
    buttons: tuple[tuple[int, str], ...]
    default: int
    deadline: float
    remaining: str
    foreground: bool = False
    # Runs in the thread of the window once it is on the screen.
    shown: Callable[[], None] | None = None


WindowCloser = Callable[[str], bool]


class BoundedCloser:
    """Chama o fechador numa thread daemon e espera no máximo `timeout`. Enquanto a tentativa
    anterior segue presa, não abre outra thread: devolve falso. Com `log`, uma falha do
    fechador vira um registro de depuração com `failure` como mensagem."""

    def __init__(
        self,
        closer: WindowCloser,
        name: str,
        log: logging.Logger | None = None,
        failure: str = "could not close the window",
    ) -> None:
        self._closer = closer
        self._name = name
        self._log = log
        self._failure = failure
        self._worker: threading.Thread | None = None

    def __call__(self, title: str, timeout: float) -> bool:
        if self._worker is not None and self._worker.is_alive():
            return False
        result: list[bool] = []

        def attempt() -> None:
            # Janela ainda não existe ou o fechador falhou: a próxima volta tenta de novo.
            try:
                result.append(bool(self._closer(title)))
            except Exception:
                if self._log is not None:
                    self._log.debug(self._failure, exc_info=True)

        self._worker = threading.Thread(target=attempt, name=self._name, daemon=True)
        self._worker.start()
        self._worker.join(max(timeout, 0.0))
        return bool(result and result[0])


_windows: dict[str, int] = {}
_lock = threading.Lock()
_PORTUGUESE = 0x16
_TDN_CREATED, _TDN_TIMER, _TDN_DESTROYED = 0, 4, 5
_TDM_CLICK_BUTTON = 0x400 + 102


def uses_portuguese() -> bool:
    windll = getattr(c, "windll", None)
    if sys.platform != "win32" or windll is None:
        return True
    language: int = windll.kernel32.GetUserDefaultUILanguage()
    return (language & 0x3FF) == _PORTUGUESE


def close_dialog(key: str, button: int) -> bool:
    with _lock:
        hwnd = _windows.get(key)
        if hwnd is None:
            return False
        posted: int = c.windll.user32.PostMessageW(w.HWND(hwnd), _TDM_CLICK_BUTTON, button, 0)
        return bool(posted)


def show_dialog(  # noqa: PLR0915 - the whole life of one native window
    dialog: Dialog, key: str
) -> int:
    callback_type = c.WINFUNCTYPE(w.LONG, w.HWND, w.UINT, w.WPARAM, w.LPARAM, w.LPARAM)

    class Button(c.Structure):
        _pack_ = 1
        _layout_ = "ms"
        _fields_ = [("id", c.c_int), ("text", w.LPCWSTR)]

    class Config(c.Structure):
        _pack_ = 1
        _layout_ = "ms"
        _fields_ = [
            ("size", w.UINT),
            ("parent", w.HWND),
            ("instance", w.HINSTANCE),
            ("flags", w.DWORD),
            ("common_buttons", w.DWORD),
            ("title", w.LPCWSTR),
            ("icon", w.HICON),
            ("heading", w.LPCWSTR),
            ("content", w.LPCWSTR),
            ("button_count", w.UINT),
            ("buttons", c.POINTER(Button)),
            ("default", c.c_int),
            ("radio_count", w.UINT),
            ("radio_buttons", c.POINTER(Button)),
            ("default_radio", c.c_int),
            ("verification", w.LPCWSTR),
            ("expanded", w.LPCWSTR),
            ("expanded_label", w.LPCWSTR),
            ("collapsed_label", w.LPCWSTR),
            ("footer_icon", w.HICON),
            ("footer", w.LPCWSTR),
            ("callback", callback_type),
            ("callback_data", w.LPARAM),
            ("width", w.UINT),
        ]

    def seconds_left() -> int:
        return max(0, math.ceil(dialog.deadline - time.monotonic()))

    user32 = c.windll.user32
    seconds = seconds_left()
    expired = False

    def close_when_expired(hwnd: int) -> None:
        # Prazo vencido: a própria janela se fecha pelo botão padrão (nunca o que decide), mesmo
        # que o Windows a tenha criado depois de quem a mandou fechar desistir.
        nonlocal expired
        if not expired and seconds_left() == 0:
            expired = True
            user32.PostMessageW(w.HWND(hwnd), _TDM_CLICK_BUTTON, dialog.default, 0)

    @callback_type  # type: ignore[untyped-decorator]
    def callback(hwnd: int, notification: int, *_: int) -> int:
        nonlocal seconds
        if notification in (_TDN_CREATED, _TDN_TIMER):
            close_when_expired(hwnd)
        if notification == _TDN_CREATED:
            with _lock:
                _windows[key] = hwnd
            handle = w.HWND(hwnd)
            # HWND_TOPMOST, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
            user32.SetWindowPos(handle, w.HWND(-1), 0, 0, 0, 0, 0x13)
            if dialog.foreground:
                user32.SetForegroundWindow(handle)
            if dialog.shown is not None:
                dialog.shown()
        elif notification == _TDN_TIMER:
            remaining = seconds_left()
            if remaining != seconds:
                seconds = remaining
                footer = c.c_wchar_p(dialog.remaining.format(seconds=seconds))
                user32.SendMessageW(w.HWND(hwnd), 0x400 + 108, 2, footer)  # TDE_FOOTER
        elif notification == _TDN_DESTROYED:
            with _lock:
                _windows.pop(key, None)
        return 0

    icon = load_icon_handle(agent_source_dir() / "assets" / "tray" / "connected.ico", 32)
    buttons = (Button * len(dialog.buttons))(*(Button(*button) for button in dialog.buttons))
    config = Config()
    config.size = c.sizeof(config)
    config.flags = 0x0800 | 0x0008 | (0x0002 if icon else 0)  # timer, cancellation, HICON
    config.title, config.icon = "UniOver", icon
    config.heading, config.content = dialog.heading, dialog.text
    config.button_count, config.buttons, config.default = len(buttons), buttons, dialog.default
    config.footer, config.callback = dialog.remaining.format(seconds=seconds), callback
    answer = c.c_int()
    try:
        task_dialog = c.WinDLL("comctl32").TaskDialogIndirect
        if task_dialog(c.byref(config), c.byref(answer), None, None) != 0:
            raise OSError("TaskDialogIndirect failed")
        return int(answer.value)
    finally:
        if icon:
            user32.DestroyIcon(w.HICON(icon))
