"""Bordas da bandeja no Windows: erro de cada chamada, valores limite e fora do Windows.

As chamadas são trocadas por falsas (`ctypes.windll` e `WinDLL`), então quase tudo roda em qualquer
sistema; só o que usa o Windows de verdade fica marcado `windows_only`.
"""

import ctypes
import hashlib
import re
import sys
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import tray_win32
from uniover_agent.adapters.tray_win32 import (
    ERROR_ALREADY_EXISTS,
    SingleInstance,
    is_windows,
    load_icon_handle,
    make_dpi_aware,
    mutex_name,
    own_image_path,
    small_icon_size,
)

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="chamadas do Windows")


class _Fn:
    """Função falsa de DLL: aceita `argtypes`/`restype` e devolve o que lhe mandaram."""

    def __init__(self, result: Any = 0, *, error: BaseException | None = None) -> None:
        self.result = result
        self.error = error
        self.calls: list[tuple[Any, ...]] = []
        self.argtypes: Any = None
        self.restype: Any = None

    def __call__(self, *args: Any) -> Any:
        self.calls.append(args)
        if self.error is not None:
            raise self.error
        return self.result


def _as_windows(monkeypatch: pytest.MonkeyPatch, **dlls: Any) -> None:
    monkeypatch.setattr(tray_win32, "is_windows", lambda: True)
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(**dlls), raising=False)


def _as_other_system(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tray_win32, "is_windows", lambda: False)


def test_is_windows_follows_the_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    assert is_windows() is False
    monkeypatch.setattr(sys, "platform", "win32")
    assert is_windows() is True


# --- mutex_name ---------------------------------------------------------------------------------


def test_the_mutex_name_has_a_fixed_shape_and_is_stable() -> None:
    name = mutex_name(Path("C:/Programas/UniOver"))

    assert re.fullmatch(r"Local\\UniOverTray-[0-9a-f]{16}", name)
    assert name == mutex_name(Path("C:/Programas/UniOver"))


def test_the_mutex_name_hashes_the_lowercased_path_text() -> None:
    base = Path("pasta") / "Instalação"
    expected = hashlib.sha256(str(base).lower().encode("utf-8")).hexdigest()[:16]

    assert mutex_name(base) == f"Local\\UniOverTray-{expected}"


def test_the_mutex_name_accepts_an_empty_relative_path() -> None:
    assert re.fullmatch(r"Local\\UniOverTray-[0-9a-f]{16}", mutex_name(Path()))


def test_the_mutex_name_does_not_confuse_close_paths() -> None:
    assert mutex_name(Path("C:/UniOver")) != mutex_name(Path("C:/UniOver2"))
    assert mutex_name(Path("C:/UniOver")) != mutex_name(Path("C:/UniOver/sub"))


# --- make_dpi_aware -----------------------------------------------------------------------------


def test_dpi_awareness_is_refused_outside_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    _as_other_system(monkeypatch)

    assert make_dpi_aware() is False


@pytest.mark.parametrize(("raw", "expected"), [(1, True), (0, False)])
def test_dpi_awareness_reports_what_the_call_returned(
    monkeypatch: pytest.MonkeyPatch, raw: int, expected: bool
) -> None:
    call = _Fn(raw)
    _as_windows(monkeypatch, user32=SimpleNamespace(SetProcessDpiAwarenessContext=call))

    assert make_dpi_aware() is expected
    [(context,)] = call.calls
    assert context.value == (-4) % (1 << (8 * ctypes.sizeof(ctypes.c_void_p)))
    assert call.argtypes == [ctypes.c_void_p]


@pytest.mark.parametrize("error", [OSError("falhou"), AttributeError("sem a função")])
def test_dpi_awareness_never_raises(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    _as_windows(
        monkeypatch,
        user32=SimpleNamespace(SetProcessDpiAwarenessContext=_Fn(error=error)),
    )

    assert make_dpi_aware() is False


def test_dpi_awareness_survives_an_old_windows_without_the_function(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _as_windows(monkeypatch, user32=SimpleNamespace())

    assert make_dpi_aware() is False


# --- small_icon_size ----------------------------------------------------------------------------


def _user32(*, window_dpi: Any = 96, system_dpi: Any = 96, metric: Any = 16) -> SimpleNamespace:
    return SimpleNamespace(
        GetDpiForWindow=_Fn(window_dpi),
        GetDpiForSystem=_Fn(system_dpi),
        GetSystemMetricsForDpi=_Fn(metric),
    )


def test_the_icon_size_is_the_default_outside_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    _as_other_system(monkeypatch)

    assert small_icon_size() == 16
    assert small_icon_size(1234) == 16


def test_the_icon_size_uses_the_window_dpi_when_there_is_a_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user32 = _user32(window_dpi=144, system_dpi=96, metric=24)
    _as_windows(monkeypatch, user32=user32)

    assert small_icon_size(77) == 24
    assert len(user32.GetDpiForWindow.calls) == 1
    assert user32.GetDpiForSystem.calls == []
    assert user32.GetSystemMetricsForDpi.calls == [(tray_win32.SM_CXSMICON, 144)]


@pytest.mark.parametrize("hwnd", [None, 0])
def test_the_icon_size_uses_the_system_dpi_without_a_window(
    monkeypatch: pytest.MonkeyPatch, hwnd: int | None
) -> None:
    user32 = _user32(system_dpi=192, metric=32)
    _as_windows(monkeypatch, user32=user32)

    assert small_icon_size(hwnd) == 32
    assert user32.GetDpiForWindow.calls == []
    assert user32.GetSystemMetricsForDpi.calls == [(tray_win32.SM_CXSMICON, 192)]


@pytest.mark.parametrize("window_dpi", [0, -1])
def test_the_icon_size_falls_back_to_the_system_dpi_when_the_window_has_none(
    monkeypatch: pytest.MonkeyPatch, window_dpi: int
) -> None:
    """`GetDpiForWindow` devolve 0 para uma janela inválida."""
    user32 = _user32(window_dpi=window_dpi, system_dpi=120, metric=20)
    _as_windows(monkeypatch, user32=user32)

    assert small_icon_size(5) == 20
    assert user32.GetSystemMetricsForDpi.calls == [(tray_win32.SM_CXSMICON, 120)]


@pytest.mark.parametrize("metric", [0, -5])
def test_the_icon_size_never_returns_zero_or_less(
    monkeypatch: pytest.MonkeyPatch, metric: int
) -> None:
    _as_windows(monkeypatch, user32=_user32(metric=metric))

    assert small_icon_size() == 16


@pytest.mark.parametrize(
    "failing", ["GetDpiForWindow", "GetDpiForSystem", "GetSystemMetricsForDpi"]
)
@pytest.mark.parametrize("error", [OSError("falhou"), AttributeError("sem a função")])
def test_the_icon_size_is_the_default_when_a_call_fails(
    monkeypatch: pytest.MonkeyPatch, failing: str, error: Exception
) -> None:
    user32 = _user32(window_dpi=0)  # força também o caminho do sistema
    setattr(user32, failing, _Fn(error=error))
    _as_windows(monkeypatch, user32=user32)

    assert small_icon_size(9) == 16


# --- load_icon_handle ---------------------------------------------------------------------------


def test_no_handle_outside_windows(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _as_other_system(monkeypatch)

    assert load_icon_handle(tmp_path / "a.ico", 16) is None


def test_the_ico_is_asked_for_with_the_exact_size_and_from_the_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    load = _Fn(4321)
    _as_windows(monkeypatch, user32=SimpleNamespace(LoadImageW=load))
    ico = tmp_path / "a.ico"

    assert load_icon_handle(ico, 24) == 4321
    assert load.calls == [
        (None, str(ico), tray_win32.IMAGE_ICON, 24, 24, tray_win32.LR_LOADFROMFILE)
    ]


@pytest.mark.parametrize("raw", [0, None])
def test_a_null_handle_becomes_none(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, raw: int | None
) -> None:
    _as_windows(monkeypatch, user32=SimpleNamespace(LoadImageW=_Fn(raw)))

    assert load_icon_handle(tmp_path / "a.ico", 16) is None


@pytest.mark.parametrize("error", [OSError("falhou"), AttributeError("sem a função")])
def test_a_failing_load_gives_no_handle(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, error: Exception
) -> None:
    _as_windows(monkeypatch, user32=SimpleNamespace(LoadImageW=_Fn(error=error)))

    assert load_icon_handle(tmp_path / "a.ico", 16) is None


@windows_only
def test_a_directory_instead_of_an_ico_gives_no_handle(tmp_path: Path) -> None:
    assert load_icon_handle(tmp_path, 16) is None


@windows_only
def test_a_file_that_is_not_an_ico_gives_no_handle(tmp_path: Path) -> None:
    fake = tmp_path / "texto.ico"
    fake.write_text("isto não é um ícone", encoding="utf-8")

    assert load_icon_handle(fake, 16) is None


# --- own_image_path -----------------------------------------------------------------------------


def test_the_own_image_is_the_python_executable_outside_windows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _as_other_system(monkeypatch)
    monkeypatch.setattr(sys, "executable", "/usr/bin/python-teste")

    assert own_image_path() == "/usr/bin/python-teste"


def _kernel32(query: _Fn) -> SimpleNamespace:
    return SimpleNamespace(
        OpenProcess=_Fn(),
        GetCurrentProcess=_Fn(-1),
        QueryFullProcessImageNameW=query,
    )


def test_the_own_image_is_read_from_the_buffer_the_call_filled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Query(_Fn):
        def __call__(self, *args: Any) -> int:
            _process, _flags, buffer, _length = args
            buffer.value = "C:\\UniOver\\uniover.exe"
            return 1

    _as_windows(monkeypatch, kernel32=_kernel32(Query()))

    assert own_image_path() == "C:\\UniOver\\uniover.exe"


def test_the_own_image_falls_back_when_the_call_reports_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _as_windows(monkeypatch, kernel32=_kernel32(_Fn(0)))
    monkeypatch.setattr(sys, "executable", "C:\\Python\\python.exe")

    assert own_image_path() == "C:\\Python\\python.exe"


@pytest.mark.parametrize("error", [OSError("falhou"), AttributeError("sem a função")])
def test_the_own_image_falls_back_when_the_call_raises(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    _as_windows(monkeypatch, kernel32=_kernel32(_Fn(error=error)))
    monkeypatch.setattr(sys, "executable", "C:\\Python\\python.exe")

    assert own_image_path() == "C:\\Python\\python.exe"


@windows_only
def test_the_real_own_image_is_an_existing_file() -> None:
    assert Path(own_image_path()).is_file()


# --- SingleInstance -----------------------------------------------------------------------------


def _patch_mutex(monkeypatch: pytest.MonkeyPatch, create: _Fn | None, last_error: int = 0) -> None:
    monkeypatch.setattr(tray_win32, "is_windows", lambda: True)

    def win_dll(name: str, use_last_error: bool = False) -> SimpleNamespace:
        assert name == "kernel32"
        assert use_last_error is True
        if create is None:
            raise OSError("sem kernel32")
        return SimpleNamespace(CreateMutexW=create)

    monkeypatch.setattr(ctypes, "WinDLL", win_dll, raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: last_error, raising=False)


def test_outside_windows_every_copy_is_the_first(monkeypatch: pytest.MonkeyPatch) -> None:
    _as_other_system(monkeypatch)

    one = SingleInstance("Local\\x")
    two = SingleInstance("Local\\x")

    assert one.first is True
    assert two.first is True
    assert one._handle is None


def test_the_mutex_is_created_by_name_and_not_owned_at_creation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    create = _Fn(900)
    _patch_mutex(monkeypatch, create, last_error=0)

    instance = SingleInstance("Local\\nome")

    assert create.calls == [(None, False, "Local\\nome")]
    assert instance.first is True
    assert instance._handle == 900


def test_an_existing_mutex_marks_the_copy_as_not_first(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_mutex(monkeypatch, _Fn(901), last_error=ERROR_ALREADY_EXISTS)

    instance = SingleInstance("Local\\nome")

    assert instance.first is False
    assert instance._handle == 901


def test_another_last_error_does_not_mean_a_running_copy(monkeypatch: pytest.MonkeyPatch) -> None:
    """Só 183 diz que já existe; qualquer outro código deixa esta cópia seguir."""
    _patch_mutex(monkeypatch, _Fn(902), last_error=5)

    assert SingleInstance("Local\\nome").first is True


def test_a_null_mutex_handle_is_not_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_mutex(monkeypatch, _Fn(0), last_error=5)

    instance = SingleInstance("Local\\nome")

    assert instance._handle is None
    assert instance.first is True


@pytest.mark.parametrize("error", [OSError("falhou"), AttributeError("sem a função")])
def test_a_failing_mutex_call_lets_the_copy_run(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    _patch_mutex(monkeypatch, _Fn(error=error))

    instance = SingleInstance("Local\\nome")

    assert instance.first is True
    assert instance._handle is None


def test_a_missing_kernel32_lets_the_copy_run(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_mutex(monkeypatch, None)

    assert SingleInstance("Local\\nome").first is True


@windows_only
def test_a_third_tray_also_finds_out_it_is_not_the_first() -> None:
    name = f"Local\\UniOverTrayTest-{uuid.uuid4().hex}"

    copies = [SingleInstance(name) for _ in range(3)]

    assert [copy.first for copy in copies] == [True, False, False]


@windows_only
def test_different_names_do_not_collide() -> None:
    one = SingleInstance(f"Local\\UniOverTrayTest-{uuid.uuid4().hex}")
    two = SingleInstance(f"Local\\UniOverTrayTest-{uuid.uuid4().hex}")

    assert one.first is True
    assert two.first is True
