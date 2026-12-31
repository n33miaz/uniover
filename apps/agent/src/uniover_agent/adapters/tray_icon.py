"""O ícone de reserva da bandeja (pystray), usado quando o host visual não abre."""

import ctypes
from pathlib import Path
from typing import Any

import pystray  # type: ignore[import-untyped]

from uniover_agent.adapters.tray_win32 import load_icon_handle
from uniover_agent.ports.tray import ICON_ID


class ShellNotifyError(OSError):
    pass


class SharpIcon(pystray.Icon):  # type: ignore[misc]
    """`pystray.Icon` que carrega o `.ico` no tamanho exato e usa um `hID` fixo."""

    ico_file: Path | None = None
    icon_size: int = 16
    # Valem quando o Windows recusa a classe: o `__del__` roda sem o resto do `__init__`.
    _atom: int | None = None
    _icon_handle: int | None = None

    def __del__(self) -> None:
        super().__del__()
        # O pystray só solta a classe da janela no fim do laço. Sem isto, um ícone que nunca rodou
        # a deixa presa, e outro no mesmo endereço (o nome leva o `id`) recebe o erro 1410.
        if self._atom:
            self._unregister_class(self._atom)

    def _unregister_class(self, atom: int) -> None:
        # Uma vez só: o Windows pode dar o mesmo número à classe de outro ícone.
        self._atom = None
        super()._unregister_class(atom)

    def _assert_icon_handle(self) -> None:
        if self._icon_handle:
            return
        if self.ico_file is not None:
            handle = load_icon_handle(self.ico_file, self.icon_size)
            if handle:
                self._icon_handle = handle
                return
        super()._assert_icon_handle()

    def _update_icon(self) -> None:
        # O pystray chama este método antes de NIM_ADD. Nessa hora só há um ícone para carregar.
        if self.visible:
            super()._update_icon()
        else:
            self._assert_icon_handle()

    def _message(self, code: int, flags: int, **kwargs: Any) -> None:
        from pystray._util import win32  # type: ignore[import-untyped]  # noqa: PLC0415 - só no Windows

        applied = win32.Shell_NotifyIcon(
            code,
            win32.NOTIFYICONDATAW(
                cbSize=ctypes.sizeof(win32.NOTIFYICONDATAW),
                hWnd=self._hwnd,
                hID=ICON_ID,
                uFlags=flags,
                **kwargs,
            ),
        )
        if not applied and code in (win32.NIM_ADD, win32.NIM_MODIFY):
            raise ShellNotifyError(f"O Windows recusou a atualização do ícone ({code}).")

    def confirm_visible(self) -> None:
        """Confirma o ícone atual com o Windows, mesmo quando o estado não mudou."""
        from pystray._util import win32  # noqa: PLC0415 - só no Windows

        self._assert_icon_handle()
        self._message(
            win32.NIM_MODIFY,
            win32.NIF_ICON | win32.NIF_TIP,
            hIcon=self._icon_handle,
            szTip=self.title,
        )
