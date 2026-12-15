"""Runs the real `tray-host.ps1` on a private Windows desktop and drives its menu.

Nothing appears on the desktop in use, no tray icon is registered and the Windows theme is never
written: the theme, the scale and the icon position are answered by the test, the rest is the
script as shipped. The menu opens with the message Windows sends for a right click.
"""

import ctypes
import subprocess
import uuid
from ctypes import wintypes
from pathlib import Path

from uniover_agent.adapters import tray_host
from uniover_agent.adapters.tray_assets import assets_dir
from uniover_agent.core.tray_model import TrayView

from .test_tray_comes_back import POWERSHELL

_PRELUDE = r"""
$script:testLight = @LIGHT@
$script:testDpi = @DPI@
$script:testHigh = $false
$script:testIcon = @(@ICON@)
$script:testOut = '@OUT@'
function Get-ItemProperty { [pscustomobject]@{ AppsUseLightTheme = $script:testLight } }
"""

_DRIVER = Path(__file__).parent / "fixtures" / "tray-menu-driver.ps1"


class _StartupInfo(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("lpReserved", wintypes.LPWSTR),
        ("lpDesktop", wintypes.LPWSTR),
        ("lpTitle", wintypes.LPWSTR),
        ("numbers", wintypes.DWORD * 8),
        ("words", wintypes.WORD * 2),
        ("lpReserved2", ctypes.c_void_p),
        ("handles", wintypes.HANDLE * 3),
    ]


class _ProcessInfo(ctypes.Structure):
    _fields_ = [
        ("process", wintypes.HANDLE),
        ("thread", wintypes.HANDLE),
        ("pid", wintypes.DWORD),
        ("tid", wintypes.DWORD),
    ]


def _run_on_private_desktop(command: str, timeout: float) -> None:
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32.CreateDesktopW.restype = wintypes.HANDLE
    user32.CloseDesktop.argtypes = [wintypes.HANDLE]
    for function in (kernel32.WaitForSingleObject, kernel32.TerminateProcess):
        function.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    name = f"uniover-test-{uuid.uuid4().hex[:8]}"
    desktop = user32.CreateDesktopW(name, None, None, 0, 0x10000000, None)
    if not desktop:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        start = _StartupInfo(cb=ctypes.sizeof(_StartupInfo), lpDesktop=name)
        info = _ProcessInfo()
        line = ctypes.create_unicode_buffer(command)
        if not kernel32.CreateProcessW(
            None,
            line,
            None,
            None,
            False,
            subprocess.CREATE_NO_WINDOW,
            None,
            None,
            ctypes.byref(start),
            ctypes.byref(info),
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            if kernel32.WaitForSingleObject(info.process, int(timeout * 1000)) != 0:
                kernel32.TerminateProcess(info.process, 1)
                raise TimeoutError(command)
        finally:
            kernel32.CloseHandle(info.thread)
            kernel32.CloseHandle(info.process)
    finally:
        user32.CloseDesktop(desktop)


def literal(path: Path) -> str:
    """The path for the inside of a single-quoted PowerShell literal."""
    return str(path).replace("'", "''")


def drive_menu(  # noqa: PLR0913 - the scene and the steps
    folder: Path,
    view: TrayView,
    steps: str,
    *,
    light: bool = True,
    scale: int = 100,
    icon: tuple[int, int, int, int] = (900, 830, 924, 854),
    script: Path | None = None,
    source: str | None = None,
) -> list[str]:
    """Opens the host with `view`, runs `steps` (PowerShell) and returns what they `Say`."""
    state = folder / "state.json"
    if source is None:
        assert tray_host._write_state(state, view, assets_dir())
    else:
        state.write_text(source, encoding="utf-8")
    out = folder / "said.txt"
    out.unlink(missing_ok=True)
    host = (script or tray_host.host_script()).read_text(encoding="ascii")
    prelude = (
        _PRELUDE.replace("@LIGHT@", str(int(light)))
        .replace("@DPI@", str(scale * 96 // 100))
        .replace("@ICON@", ", ".join(map(str, icon)))
        .replace("@OUT@", literal(out))
    )
    run = "[System.Windows.Forms.Application]::Run($context)"
    for old, new in (
        ("$ErrorActionPreference = 'Stop'", "$ErrorActionPreference = 'Stop'\n" + prelude),
        ("[UniOverTrayNative]::GetDpiForWindow($windowHandle)", "$script:testDpi"),
        ("[UniOverTrayNative]::IsIconRegistered($windowHandle, $iconId)", "$true"),
        ("[System.Windows.Forms.SystemInformation]::HighContrast", "$script:testHigh"),
        (run, _DRIVER.read_text(encoding="ascii").replace("@STEPS@", steps)),
    ):
        assert old in host, old
        host = host.replace(old, new)
    start = host.index("[UniOverTrayNative]::ApplyIconAndTip(")
    end = host.index(") {", start)
    host = host[:start] + "$true" + host[end:]
    target = folder / "menu-host.ps1"
    log = folder / "menu-host.log"
    # With the byte order mark, Windows PowerShell 5.1 reads the steps as UTF-8.
    target.write_text(host, encoding="utf-8-sig")
    _run_on_private_desktop(
        f'"{POWERSHELL}" -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass '
        f"-Command \"try {{ & '{literal(target)}' -StatePath '{literal(state)}' "
        f"*> '{literal(log)}' }} "
        f"catch {{ ($_ | Out-String) + $_.ScriptStackTrace >> '{literal(log)}' }}\"",
        timeout=60,
    )
    said = out.read_text(encoding="utf-8").splitlines() if out.exists() else []
    assert said and said[-1] == "DONE", (said, log.read_text(encoding="utf-16", errors="replace"))
    assert not [line for line in said if line.startswith("FAILED")], said
    return said[:-1]


def picture_steps(target: Path) -> str:
    """Steps that open the menu and save what it draws."""
    save = f"$p.Save('{literal(target)}')"
    return f'Open-Menu\n$p = Get-Picture\n{save}\nSay "$($p.Width) $($p.Height)"'
