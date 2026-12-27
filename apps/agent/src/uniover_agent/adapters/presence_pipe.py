"""A passagem do token de presença ao passo elevado, sem arquivo.

O passo elevado nunca abre nem apaga um caminho que veio deste processo: qualquer arquivo que só um
administrador alcança poderia ser indicado ali. Ele recebe o nome de um pipe e lê o que a própria
conta que pediu a instalação escreve nele. O conteúdo também não vai na linha de comando: o Windows
pode guardá-la num registro que outras contas leem. O instalador faz o mesmo (`Open-PresencePipe`).
"""

import contextlib
import ctypes
import secrets
import sys
import threading
from pathlib import Path
from typing import Final

from uniover_agent.adapters.presence_files import private_attributes

if sys.platform == "win32":
    import _winapi

PIPE_PREFIX: Final = r"\\.\pipe\uniover-presence-"
# PIPE_ACCESS_OUTBOUND e FILE_FLAG_FIRST_PIPE_INSTANCE: só escreve, e o nome não pode já existir.
_OPEN_MODE: Final = 0x2 | 0x80000
_REJECT_REMOTE_CLIENTS: Final = 0x8
_ERROR_PIPE_CONNECTED: Final = 535
_JOIN_SECONDS: Final = 5.0
_CANCEL_SECONDS: Final = 0.1


class PipeHandoffStore:
    """Implementa `HandoffStore`: um pipe só do usuário, dos administradores e do SYSTEM, entregue
    uma vez, que existe até `discard`."""

    def __init__(self) -> None:
        self._serving: dict[Path, tuple[int, threading.Thread]] = {}

    def write(self, blob: bytes) -> Path:
        if sys.platform != "win32":
            raise OSError("a passagem do token só existe no Windows")
        name = PIPE_PREFIX + secrets.token_hex(16)
        with private_attributes() as attributes:
            handle = _winapi.CreateNamedPipe(
                name, _OPEN_MODE, _REJECT_REMOTE_CLIENTS, 1, len(blob), 0, 0,
                ctypes.addressof(attributes),
            )  # fmt: skip
        thread = threading.Thread(target=_serve, args=(handle, blob), daemon=True)
        path = Path(name)
        self._serving[path] = (handle, thread)
        thread.start()
        return path

    def discard(self, path: Path) -> None:
        served = self._serving.pop(path, None)
        if sys.platform != "win32" or served is None:
            return
        handle, thread = served
        # Se ninguém leu, a espera pelo leitor termina com esta conexão; se já leram, ela falha.
        with contextlib.suppress(OSError), open(path, "rb"):
            pass
        thread.join(_JOIN_SECONDS)
        # Still alive: a reader is connected and takes nothing. Closing a synchronous handle waits
        # behind that write, so cancel it first, again if the thread had not got there yet.
        while thread.is_alive():
            _cancel_io(handle)
            thread.join(_CANCEL_SECONDS)
        _winapi.CloseHandle(handle)


def _cancel_io(handle: int) -> None:
    if sys.platform != "win32":
        return
    cancel = ctypes.WinDLL("kernel32").CancelIoEx
    cancel.argtypes = (ctypes.c_void_p, ctypes.c_void_p)
    cancel(handle, None)


def _serve(handle: int, blob: bytes) -> None:
    if sys.platform != "win32":
        return
    try:
        _winapi.ConnectNamedPipe(handle, overlapped=False)
    except OSError as exc:
        if exc.winerror != _ERROR_PIPE_CONNECTED:  # já conectado antes da espera: também serve
            return
    with contextlib.suppress(OSError):  # o leitor já saiu
        _winapi.WriteFile(handle, blob, overlapped=False)
