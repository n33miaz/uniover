"""Job do Windows para os testes: encerra o que o teste abriu e só volta quando nada sobrou."""

import ctypes
import time
from ctypes import wintypes

from uniover_agent.adapters.pc_screen_job import ScreenJob

_BASIC_ACCOUNTING = 1


class _Accounting(ctypes.Structure):
    _fields_ = [
        ("times", ctypes.c_longlong * 4),
        ("page_faults", wintypes.DWORD),
        ("total", wintypes.DWORD),
        ("active", wintypes.DWORD),
        ("terminated", wintypes.DWORD),
    ]


class ProcessJob(ScreenJob):
    """Todo descendente entra no job ao nascer, mesmo que o pai já tenha saído: nenhum escapa."""

    def active(self) -> int:
        kernel = ctypes.windll.kernel32
        kernel.QueryInformationJobObject.argtypes = (
            wintypes.HANDLE,
            ctypes.c_int,
            ctypes.c_void_p,
            wintypes.DWORD,
            ctypes.c_void_p,
        )
        found = _Accounting()
        if not kernel.QueryInformationJobObject(
            self._handle, _BASIC_ACCOUNTING, ctypes.byref(found), ctypes.sizeof(found), None
        ):
            raise ctypes.WinError()
        return int(found.active)

    def end(self, seconds: float = 30.0) -> None:
        """Encerra todos e espera a contagem do próprio Windows chegar a zero."""
        kernel = ctypes.windll.kernel32
        kernel.TerminateJobObject.argtypes = (wintypes.HANDLE, wintypes.UINT)
        try:
            if not kernel.TerminateJobObject(self._handle, 1):
                raise ctypes.WinError()
            deadline = time.monotonic() + seconds
            while left := self.active():
                assert time.monotonic() < deadline, f"{left} processo(s) do teste não encerraram"
                time.sleep(0.02)
        finally:
            self.close()
