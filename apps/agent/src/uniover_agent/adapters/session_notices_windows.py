r"""Avisos de sessão do Windows para o `DesktopWatch` (`core.pc.unlock_gate.SessionNotices`).

Uma thread própria cria uma janela só de mensagens (`HWND_MESSAGE`: nunca aparece, não recebe
difusão), registra `WTSRegisterSessionNotification(NOTIFY_FOR_THIS_SESSION)` e roda o laço de
mensagens; cada `WM_WTSSESSION_CHANGE` vira `changed(código)` nessa mesma thread. Não pode ser uma
das threads do `DesktopWorker`: `SetThreadDesktop` falha numa thread que tem janela.

Fechada em caso de dúvida: janela ou registro que falham ou demoram mais que `start_seconds`,
`changed` que levanta, laço que termina ou erro de `GetMessageW` deixam `alive()` falso, e o
`DesktopWatch` desarma a trava na leitura seguinte. Os avisos valem uma vez: depois de `stop`, outro
objeto.

Risco que fica (aceito; a trava fecha em todo o resto): o Windows entrega o aviso de forma
assíncrona, depois de um atraso curto. Um pedido que chega dentro desse atraso, logo depois de um
desbloqueio e um novo bloqueio que caibam entre duas leituras do desktop, ainda passa, só até o fim
da autorização que já existia (no máximo `UnlockGate.max_seconds`) e só para a conexão que a tinha.
"""

import contextlib
import ctypes
import logging
import sys
import threading
from collections.abc import Callable
from ctypes import wintypes
from typing import Final, Protocol

_log = logging.getLogger(__name__)

WM_WTSSESSION_CHANGE: Final = 0x02B1
WM_STOP: Final = 0x8000 + 1  # `WM_APP + 1`: pede o fim do laço, vindo de outra thread
NOTIFY_FOR_THIS_SESSION: Final = 0
START_SECONDS: Final = 5.0


class NoticeApi(Protocol):
    """O Win32 por trás dos avisos; tudo, menos `wake`, roda na thread dos avisos."""

    def open(self, on_message: Callable[[int, int], None]) -> int | None: ...
    def register(self, window: int) -> bool: ...
    def pump(self, window: int) -> bool: ...  # até `wake`; `False` se o laço falhou
    def wake(self, window: int) -> None: ...
    def unregister(self, window: int) -> None: ...
    def close(self, window: int) -> None: ...


class WtsSessionNotices:
    def __init__(self, api: NoticeApi, start_seconds: float = START_SECONDS) -> None:
        self._api = api
        self._start_seconds = start_seconds
        self._changed: Callable[[int], None] | None = None
        self._thread: threading.Thread | None = None
        self._window: int | None = None
        self._live = False
        self._stopping = False
        self._lock = threading.Lock()

    @property
    def window(self) -> int | None:
        return self._window

    def start(self, changed: Callable[[int], None]) -> bool:
        ready = threading.Event()
        with self._lock:
            if self._thread is not None or self._stopping:
                return False
            self._changed = changed
            self._thread = threading.Thread(
                target=self._run, args=(ready,), name="session-notices", daemon=True
            )
        self._thread.start()
        if ready.wait(self._start_seconds) and self._live:
            return True
        self.stop()
        return False

    def alive(self) -> bool:
        thread = self._thread
        return self._live and thread is not None and thread.is_alive()

    def stop(self) -> None:
        with self._lock:
            self._stopping = True
            self._live = False
            window, thread = self._window, self._thread
        if window is not None:
            with contextlib.suppress(Exception):
                self._api.wake(window)
        if thread is not None and thread is not threading.current_thread():
            thread.join(self._start_seconds)

    def _run(self, ready: threading.Event) -> None:
        window: int | None = None
        registered = False
        try:
            window = self._api.open(self._on_message)
            with self._lock:
                self._window = window
                stopping = self._stopping
            if window is None or stopping:
                return
            registered = self._api.register(window)
            with self._lock:
                self._live = registered and not self._stopping
                live = self._live
            ready.set()
            if live and not self._api.pump(window):
                _log.error("laço dos avisos de sessão falhou")
        except Exception:
            _log.exception("avisos de sessão pararam")
        finally:
            self._live = False
            ready.set()
            if registered and window is not None:
                with contextlib.suppress(Exception):
                    self._api.unregister(window)
            if window is not None:
                with contextlib.suppress(Exception):
                    self._api.close(window)

    def _on_message(self, message: int, code: int) -> None:
        if message != WM_WTSSESSION_CHANGE or self._changed is None:
            return
        try:
            self._changed(code)
        except Exception:
            _log.exception("aviso de sessão sem tratamento; avisos parados")
            self.stop()  # na própria thread: só marca e pede o fim do laço


if sys.platform == "win32":
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _wtsapi32 = ctypes.WinDLL("wtsapi32", use_last_error=True)

    _LRESULT = ctypes.c_ssize_t
    _WNDPROC = ctypes.WINFUNCTYPE(
        _LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
    )
    _HWND_MESSAGE: Final = -3
    _CLASS: Final = "UniOverSessionNotices"

    class _WndClass(ctypes.Structure):
        _fields_ = (
            ("cbSize", wintypes.UINT),
            ("style", wintypes.UINT),
            ("lpfnWndProc", _WNDPROC),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", wintypes.HINSTANCE),
            ("hIcon", wintypes.HICON),
            ("hCursor", wintypes.HANDLE),
            ("hbrBackground", wintypes.HBRUSH),
            ("lpszMenuName", wintypes.LPCWSTR),
            ("lpszClassName", wintypes.LPCWSTR),
            ("hIconSm", wintypes.HICON),
        )

    _M = wintypes.MSG
    for _fn, _args, _res in (
        (_kernel32.GetModuleHandleW, (wintypes.LPCWSTR,), wintypes.HMODULE),
        (_user32.RegisterClassExW, (ctypes.POINTER(_WndClass),), wintypes.ATOM),
        (
            _user32.CreateWindowExW,
            (wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD)
            + (ctypes.c_int,) * 4
            + (wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID),
            wintypes.HWND,
        ),
        (
            _user32.DefWindowProcW,
            (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM),
            _LRESULT,
        ),
        (
            _user32.GetMessageW,
            (ctypes.POINTER(_M), wintypes.HWND, wintypes.UINT, wintypes.UINT),
            ctypes.c_int,
        ),
        (_user32.DispatchMessageW, (ctypes.POINTER(_M),), _LRESULT),
        (
            _user32.PostMessageW,
            (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM),
            wintypes.BOOL,
        ),
        (_user32.PostQuitMessage, (ctypes.c_int,), None),
        (_user32.DestroyWindow, (wintypes.HWND,), wintypes.BOOL),
        (_user32.IsWindow, (wintypes.HWND,), wintypes.BOOL),
        (_user32.IsWindowVisible, (wintypes.HWND,), wintypes.BOOL),
        (_wtsapi32.WTSRegisterSessionNotification, (wintypes.HWND, wintypes.DWORD), wintypes.BOOL),
        (_wtsapi32.WTSUnRegisterSessionNotification, (wintypes.HWND,), wintypes.BOOL),
    ):
        _fn.argtypes, _fn.restype = _args, _res

    _handlers: dict[int, Callable[[int, int], None]] = {}
    _class_lock = threading.Lock()
    _class_ready = False

    @_WNDPROC  # type: ignore[untyped-decorator]
    def _window_proc(hwnd: int, message: int, wparam: int, lparam: int) -> int:
        if message == WM_STOP:
            _user32.PostQuitMessage(0)
            return 0
        handler = _handlers.get(hwnd or 0)
        if handler is not None:
            handler(message, wparam)  # `_on_message` não levanta
        return int(_user32.DefWindowProcW(hwnd, message, wparam, lparam))

    def _register_class() -> bool:
        global _class_ready  # noqa: PLW0603 - uma classe por processo
        with _class_lock:
            if not _class_ready:
                spec = _WndClass(cbSize=ctypes.sizeof(_WndClass), lpfnWndProc=_window_proc)
                spec.hInstance = _kernel32.GetModuleHandleW(None)
                spec.lpszClassName = _CLASS
                _class_ready = bool(_user32.RegisterClassExW(ctypes.byref(spec)))
            return _class_ready

    class Win32NoticeApi:
        def open(self, on_message: Callable[[int, int], None]) -> int | None:
            if not _register_class():
                return None
            module = _kernel32.GetModuleHandleW(None)
            hwnd = _user32.CreateWindowExW(
                0, _CLASS, None, 0, 0, 0, 0, 0, _HWND_MESSAGE, None, module, None
            )
            if not hwnd:
                return None
            _handlers[hwnd] = on_message
            return int(hwnd)

        def register(self, window: int) -> bool:
            return bool(_wtsapi32.WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION))

        def pump(self, window: int) -> bool:
            message = _M()
            while (result := _user32.GetMessageW(ctypes.byref(message), None, 0, 0)) > 0:
                _user32.DispatchMessageW(ctypes.byref(message))
            return int(result) == 0

        def wake(self, window: int) -> None:
            _user32.PostMessageW(window, WM_STOP, 0, 0)

        def unregister(self, window: int) -> None:
            _wtsapi32.WTSUnRegisterSessionNotification(window)

        def close(self, window: int) -> None:
            _handlers.pop(window, None)
            _user32.DestroyWindow(window)

    def post(window: int, message: int, code: int) -> bool:
        return bool(_user32.PostMessageW(window, message, code, 0))

    def window_exists(window: int) -> bool:
        return bool(_user32.IsWindow(window))

    def window_visible(window: int) -> bool:
        return bool(_user32.IsWindowVisible(window))
