r"""O que o serviço de presença lê do Windows: sessões, bloqueio, agente no ar e tempo ligado.

Tudo só de leitura, por `ctypes` e sem privilégio especial (o serviço roda como LocalService):

- **Sessões:** `WTSEnumerateSessionsW` e, por sessão, `WTSQuerySessionInformationW` com
  `WTSSessionInfoEx`. Conta só a sessão com usuário; a sessão 0 (dos serviços) nunca entra.
- **Bloqueio:** `SessionFlags` do `WTSINFOEX_LEVEL1_W` (`WTS_SESSIONSTATE_LOCK` = 0,
  `WTS_SESSIONSTATE_UNLOCK` = 1; outro valor é "não se sabe").
- **Agente no ar:** o agente segura, enquanto roda, o mutex `Local\UniOver-AgentSlug-<hash>`
  (`adapters/single_instance.py`). De outra sessão ele se chama
  `Session\<id>\UniOver-AgentSlug-...`.
  Abrir dá certo, ou dá acesso negado (o mutex é do usuário, não do serviço): ele existe. "Não
  encontrado" (2) ou "caminho não encontrado" (3): não existe. Acesso negado também apareceria se o
  serviço não pudesse nem olhar a pasta de objetos da sessão; por isso um nome de controle, que
  nunca existe, é aberto antes: se ele também dá acesso negado, a resposta é "não se sabe".
- **Tempo ligado:** `GetTickCount64`.
"""

import ctypes
import secrets
import sys
from ctypes import wintypes
from typing import Any, Final

from uniover_agent.adapters.single_instance import slug_mutex_name
from uniover_agent.ports.presence import UserSession

_WTS_CURRENT_SERVER_HANDLE: Final = None
_WTS_SESSION_INFO_EX: Final = 25
_WTS_ACTIVE: Final = 0
_WTS_DISCONNECTED: Final = 4
_SESSIONSTATE_LOCK: Final = 0
_SESSIONSTATE_UNLOCK: Final = 1
_SYNCHRONIZE: Final = 0x00100000
_ERROR_FILE_NOT_FOUND: Final = 2
_ERROR_PATH_NOT_FOUND: Final = 3
_ERROR_ACCESS_DENIED: Final = 5
_LOCAL_PREFIX: Final = "Local\\"


class _WtsSessionInfo(ctypes.Structure):
    _fields_ = (
        ("SessionId", wintypes.DWORD),
        ("pWinStationName", wintypes.LPWSTR),
        ("State", ctypes.c_int),
    )


class _WtsInfoExLevel1(ctypes.Structure):
    _fields_ = (
        ("SessionId", wintypes.ULONG),
        ("SessionState", ctypes.c_int),
        ("SessionFlags", wintypes.LONG),
        ("WinStationName", wintypes.WCHAR * 33),
        ("UserName", wintypes.WCHAR * 21),
        ("DomainName", wintypes.WCHAR * 18),
        ("LogonTime", ctypes.c_longlong),
        ("ConnectTime", ctypes.c_longlong),
        ("DisconnectTime", ctypes.c_longlong),
        ("LastInputTime", ctypes.c_longlong),
        ("CurrentTime", ctypes.c_longlong),
        ("IncomingBytes", wintypes.DWORD),
        ("OutgoingBytes", wintypes.DWORD),
        ("IncomingFrames", wintypes.DWORD),
        ("OutgoingFrames", wintypes.DWORD),
        ("IncomingCompressedBytes", wintypes.DWORD),
        ("OutgoingCompressedBytes", wintypes.DWORD),
    )


class _WtsInfoEx(ctypes.Structure):
    _fields_ = (("Level", wintypes.DWORD), ("Data", _WtsInfoExLevel1))


def session_object_name(session_id: int, agent_id: str) -> str:
    """O nome do mutex do agente visto de fora da sessão dele."""
    local = slug_mutex_name(agent_id)
    return f"Session\\{session_id}\\{local.removeprefix(_LOCAL_PREFIX)}"


def classify_open(error: int | None, control_error: int | None) -> bool | None:
    """Traduz a abertura do mutex do agente e a do nome de controle (que nunca existe).

    `error` é `None` quando a abertura deu certo. Acesso negado só prova que o mutex existe se o
    nome de controle não deu acesso negado também (o serviço enxerga a pasta da sessão)."""
    if error is None:
        return True
    if error in {_ERROR_FILE_NOT_FOUND, _ERROR_PATH_NOT_FOUND}:
        return False
    if error == _ERROR_ACCESS_DENIED:
        return None if control_error == _ERROR_ACCESS_DENIED else True
    return None


def lock_state(flags: int) -> bool | None:
    if flags == _SESSIONSTATE_LOCK:
        return True
    if flags == _SESSIONSTATE_UNLOCK:
        return False
    return None


class WindowsPcProbe:
    """Implementa `PcProbe` no Windows."""

    def __init__(self, agent_id: str) -> None:
        if sys.platform != "win32":
            raise OSError("o serviço de presença só roda no Windows")
        self._agent_id = agent_id
        self._kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self._wts = ctypes.WinDLL("wtsapi32", use_last_error=True)
        self._kernel.GetTickCount64.argtypes = ()
        self._kernel.GetTickCount64.restype = ctypes.c_uint64
        self._kernel.OpenMutexW.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
        self._kernel.OpenMutexW.restype = wintypes.HANDLE
        self._kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
        self._wts.WTSEnumerateSessionsW.argtypes = (
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.DWORD,
            ctypes.POINTER(ctypes.POINTER(_WtsSessionInfo)),
            ctypes.POINTER(wintypes.DWORD),
        )
        self._wts.WTSEnumerateSessionsW.restype = wintypes.BOOL
        self._wts.WTSQuerySessionInformationW.argtypes = (
            wintypes.HANDLE,
            wintypes.DWORD,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.POINTER(wintypes.DWORD),
        )
        self._wts.WTSQuerySessionInformationW.restype = wintypes.BOOL
        self._wts.WTSFreeMemory.argtypes = (ctypes.c_void_p,)
        self._wts.WTSFreeMemory.restype = None

    def uptime_seconds(self) -> int:
        return int(self._kernel.GetTickCount64()) // 1000

    def user_sessions(self) -> list[UserSession]:
        listing = ctypes.POINTER(_WtsSessionInfo)()
        count = wintypes.DWORD()
        if not self._wts.WTSEnumerateSessionsW(
            _WTS_CURRENT_SERVER_HANDLE, 0, 1, ctypes.byref(listing), ctypes.byref(count)
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            ids = [listing[i].SessionId for i in range(count.value)]
        finally:
            self._wts.WTSFreeMemory(listing)
        sessions: list[UserSession] = []
        for session_id in ids:
            if session_id == 0:
                continue
            info = self._info(session_id)
            if info is None or not info.UserName:
                continue
            if info.SessionState not in {_WTS_ACTIVE, _WTS_DISCONNECTED}:
                continue
            sessions.append(
                UserSession(
                    session_id=session_id,
                    active=info.SessionState == _WTS_ACTIVE,
                    locked=lock_state(info.SessionFlags),
                )
            )
        return sessions

    def _info(self, session_id: int) -> _WtsInfoExLevel1 | None:
        buffer = ctypes.c_void_p()
        size = wintypes.DWORD()
        if not self._wts.WTSQuerySessionInformationW(
            _WTS_CURRENT_SERVER_HANDLE,
            session_id,
            _WTS_SESSION_INFO_EX,
            ctypes.byref(buffer),
            ctypes.byref(size),
        ):
            return None
        try:
            if size.value < ctypes.sizeof(_WtsInfoEx):
                return None
            data: Any = ctypes.cast(buffer, ctypes.POINTER(_WtsInfoEx)).contents
            if data.Level != 1:
                return None
            copy = _WtsInfoExLevel1()
            ctypes.pointer(copy)[0] = data.Data
            return copy
        finally:
            self._wts.WTSFreeMemory(buffer)

    def agent_running(self, session_id: int) -> bool | None:
        error = self._open_error(session_object_name(session_id, self._agent_id))
        control: int | None = None
        if error == _ERROR_ACCESS_DENIED:
            control = self._open_error(
                f"Session\\{session_id}\\UniOver-Probe-{secrets.token_hex(8)}"
            )
        return classify_open(error, control)

    def _open_error(self, name: str) -> int | None:
        handle = self._kernel.OpenMutexW(_SYNCHRONIZE, False, name)
        if handle:
            self._kernel.CloseHandle(handle)
            return None
        return int(ctypes.get_last_error())
