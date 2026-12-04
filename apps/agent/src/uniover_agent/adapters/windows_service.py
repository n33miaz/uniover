"""O processo como serviço do Windows, por `ctypes` (sem pywin32): despachante, estado e parada.

O Gerenciador de Serviços (SCM) inicia o processo; `StartServiceCtrlDispatcherW` liga a thread
principal a ele e chama o `ServiceMain` numa thread própria. Ali o serviço registra quem atende
"parar" e "desligar", diz que está no ar e roda o corpo até a parada ser pedida. O executável é o
`python.exe` do próprio serviço (nunca o lançador de um venv, que criaria outro processo).
"""

import ctypes
import logging
import sys
import threading
from collections.abc import Callable
from ctypes import wintypes
from typing import Any, Final, Literal

_log = logging.getLogger(__name__)

_SERVICE_WIN32_OWN_PROCESS: Final = 0x10
_SERVICE_STOPPED: Final = 1
_SERVICE_START_PENDING: Final = 2
_SERVICE_STOP_PENDING: Final = 3
_SERVICE_RUNNING: Final = 4
_SERVICE_ACCEPT_STOP: Final = 0x1
_SERVICE_ACCEPT_SHUTDOWN: Final = 0x4
_SERVICE_CONTROL_STOP: Final = 0x1
_SERVICE_CONTROL_INTERROGATE: Final = 0x4
_SERVICE_CONTROL_SHUTDOWN: Final = 0x5
_NO_ERROR: Final = 0
_ERROR_CALL_NOT_IMPLEMENTED: Final = 120
_ERROR_SERVICE_SPECIFIC: Final = 1066
_ERROR_SERVICE_DOES_NOT_EXIST: Final = 1060
_SC_MANAGER_CONNECT: Final = 0x1
_SERVICE_QUERY_STATUS: Final = 0x4
# Quanto o SCM deve esperar a parada (o canal fecha e o relato para em poucos segundos).
_STOP_WAIT_HINT_MS: Final = 15_000

ControlAction = Literal["stop", "interrogate", "ignore"]
ServiceState = Literal["running", "stopped", "starting", "stopping", "not_installed", "unknown"]


def control_action(control: int) -> ControlAction:
    """O que fazer com um pedido do SCM: parar (parar ou desligar o PC), responder ou ignorar."""
    if control in {_SERVICE_CONTROL_STOP, _SERVICE_CONTROL_SHUTDOWN}:
        return "stop"
    if control == _SERVICE_CONTROL_INTERROGATE:
        return "interrogate"
    return "ignore"


_STATE_NAMES: Final[dict[int, ServiceState]] = {
    _SERVICE_RUNNING: "running",
    _SERVICE_STOPPED: "stopped",
    _SERVICE_START_PENDING: "starting",
    _SERVICE_STOP_PENDING: "stopping",
}


def state_name(current_state: int) -> ServiceState:
    return _STATE_NAMES.get(current_state, "unknown")


class _ServiceStatus(ctypes.Structure):
    _fields_ = (
        ("dwServiceType", wintypes.DWORD),
        ("dwCurrentState", wintypes.DWORD),
        ("dwControlsAccepted", wintypes.DWORD),
        ("dwWin32ExitCode", wintypes.DWORD),
        ("dwServiceSpecificExitCode", wintypes.DWORD),
        ("dwCheckPoint", wintypes.DWORD),
        ("dwWaitHint", wintypes.DWORD),
    )


def _callback_types() -> tuple[Any, Any, Any]:
    """Os tipos das funções que o SCM chama e a tabela do despachante. `WINFUNCTYPE` só existe no
    Windows: criados aqui, o módulo segue importável (e testável) fora dele."""
    service_main_type = ctypes.WINFUNCTYPE(None, wintypes.DWORD, ctypes.POINTER(wintypes.LPWSTR))
    handler_type = ctypes.WINFUNCTYPE(
        wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID, wintypes.LPVOID
    )

    class TableEntry(ctypes.Structure):
        _fields_ = (("lpServiceName", wintypes.LPWSTR), ("lpServiceProc", service_main_type))

    return service_main_type, handler_type, TableEntry


def run_as_service(name: str, body: Callable[[threading.Event], int]) -> int:
    """Entrega o processo ao SCM e roda `body(stop)` como o serviço `name`.

    `body` devolve o código de saída e deve voltar logo depois de `stop` ser ligado. Fora do SCM
    (alguém rodou o comando à mão), `StartServiceCtrlDispatcherW` falha e nada roda."""
    if sys.platform != "win32":
        raise OSError("serviço do Windows só no Windows")
    service_main_type, handler_type, TableEntry = _callback_types()  # noqa: N806 - um tipo
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    advapi.RegisterServiceCtrlHandlerExW.argtypes = (
        wintypes.LPCWSTR,
        handler_type,
        wintypes.LPVOID,
    )
    advapi.RegisterServiceCtrlHandlerExW.restype = wintypes.HANDLE
    advapi.SetServiceStatus.argtypes = (wintypes.HANDLE, ctypes.POINTER(_ServiceStatus))
    advapi.SetServiceStatus.restype = wintypes.BOOL
    advapi.StartServiceCtrlDispatcherW.argtypes = (ctypes.POINTER(TableEntry),)
    advapi.StartServiceCtrlDispatcherW.restype = wintypes.BOOL

    stop = threading.Event()
    exit_code = [0]
    handle = [wintypes.HANDLE()]
    status_lock = threading.Lock()

    def report(state: int, *, code: int = 0) -> None:
        status = _ServiceStatus()
        status.dwServiceType = _SERVICE_WIN32_OWN_PROCESS
        status.dwCurrentState = state
        status.dwControlsAccepted = (
            _SERVICE_ACCEPT_STOP | _SERVICE_ACCEPT_SHUTDOWN if state == _SERVICE_RUNNING else 0
        )
        status.dwWin32ExitCode = _ERROR_SERVICE_SPECIFIC if code else _NO_ERROR
        status.dwServiceSpecificExitCode = code
        status.dwWaitHint = _STOP_WAIT_HINT_MS if state == _SERVICE_STOP_PENDING else 0
        with status_lock:
            advapi.SetServiceStatus(handle[0], ctypes.byref(status))

    def handler(control: int, _event: int, _data: int | None, _context: int | None) -> int:
        action = control_action(control)
        if action == "stop":
            report(_SERVICE_STOP_PENDING)
            stop.set()
            return _NO_ERROR
        if action == "interrogate":
            return _NO_ERROR
        return _ERROR_CALL_NOT_IMPLEMENTED

    handler_ref = handler_type(handler)

    def service_main(_argc: int, _argv: object) -> None:
        handle[0] = advapi.RegisterServiceCtrlHandlerExW(name, handler_ref, None)
        if not handle[0]:
            exit_code[0] = 1
            return
        report(_SERVICE_RUNNING)
        try:
            exit_code[0] = body(stop)
        except Exception:
            _log.exception("o serviço de presença parou por um erro")
            exit_code[0] = 1
        report(_SERVICE_STOPPED, code=exit_code[0])

    main_ref = service_main_type(service_main)
    table = (TableEntry * 2)()
    table[0].lpServiceName = name
    table[0].lpServiceProc = main_ref
    if not advapi.StartServiceCtrlDispatcherW(table):
        raise ctypes.WinError(ctypes.get_last_error())
    return exit_code[0]


def query_state(name: str) -> ServiceState:
    """O estado do serviço, sem privilégio (só consulta)."""
    if sys.platform != "win32":
        return "not_installed"
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    advapi.OpenSCManagerW.argtypes = (wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD)
    advapi.OpenSCManagerW.restype = wintypes.HANDLE
    advapi.OpenServiceW.argtypes = (wintypes.HANDLE, wintypes.LPCWSTR, wintypes.DWORD)
    advapi.OpenServiceW.restype = wintypes.HANDLE
    advapi.QueryServiceStatus.argtypes = (wintypes.HANDLE, ctypes.POINTER(_ServiceStatus))
    advapi.QueryServiceStatus.restype = wintypes.BOOL
    advapi.CloseServiceHandle.argtypes = (wintypes.HANDLE,)
    manager = advapi.OpenSCManagerW(None, None, _SC_MANAGER_CONNECT)
    if not manager:
        return "unknown"
    try:
        service = advapi.OpenServiceW(manager, name, _SERVICE_QUERY_STATUS)
        if not service:
            missing = ctypes.get_last_error() == _ERROR_SERVICE_DOES_NOT_EXIST
            return "not_installed" if missing else "unknown"
        try:
            status = _ServiceStatus()
            if not advapi.QueryServiceStatus(service, ctypes.byref(status)):
                return "unknown"
            return state_name(status.dwCurrentState)
        finally:
            advapi.CloseServiceHandle(service)
    finally:
        advapi.CloseServiceHandle(manager)
