"""Failure contracts of the PC volume adapter.

Nothing touches the real audio: the device opener and the system `ctypes` entry points are doubles.
The native tests only run on Windows, where that part of the adapter exists.
"""

import ctypes
import sys
from contextlib import AbstractContextManager
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_audio
from uniover_agent.adapters.pc_audio import Endpoint, WindowsPcAudio

windows_only = pytest.mark.skipif(
    sys.platform != "win32", reason="the native part only exists on Windows"
)

E_FAIL = -2147467259  # 0x80004005


@pytest.mark.parametrize("level", [None, "50"])
def test_a_non_numeric_level_is_refused_before_opening_the_device(level: object) -> None:
    def forbidden() -> AbstractContextManager[Endpoint]:
        raise AssertionError("the device must not be opened")

    with pytest.raises(TypeError):
        WindowsPcAudio(forbidden).set_level(level)  # type: ignore[arg-type]


def _install_system_doubles(
    monkeypatch: pytest.MonkeyPatch,
    log: list[str],
    *,
    init_result: int = 0,
    create_error: OSError | None = None,
) -> None:
    def initialize(reserved: object, mode: int) -> int:
        log.append("init")
        return init_result

    def create(*args: object) -> None:
        log.append("create")
        if create_error is not None:
            raise create_error

    ole32 = SimpleNamespace(CoInitializeEx=initialize, CoUninitialize=lambda: log.append("uninit"))
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(ole32=ole32), raising=False)
    monkeypatch.setattr(
        ctypes,
        "oledll",
        SimpleNamespace(ole32=SimpleNamespace(CoCreateInstance=create)),
        raising=False,
    )


def _install_com_double(
    monkeypatch: pytest.MonkeyPatch,
    log: list[str],
    *,
    call_error: OSError | None = None,
    release_error: OSError | None = None,
) -> None:
    class FakeCom:
        def __init__(self, pointer: Any) -> None:
            log.append("new")

        def call(self, index: int, argtypes: tuple[type, ...], *args: object) -> None:
            log.append(f"call:{index}")
            if call_error is not None:
                raise call_error

        def release(self) -> None:
            log.append("release")
            if release_error is not None:
                raise release_error

    monkeypatch.setattr(pc_audio, "_Com", FakeCom)


@windows_only
def test_a_com_initialization_failure_stops_before_creating_anything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    _install_system_doubles(monkeypatch, log, init_result=E_FAIL)
    with pytest.raises(OSError, match="0x80004005"):
        WindowsPcAudio().read()
    assert log == ["init"]


@windows_only
@pytest.mark.parametrize(
    ("init_result", "cleanup"),
    [(0, ["uninit"]), (pc_audio._RPC_E_CHANGED_MODE, [])],
)
def test_a_failure_creating_the_enumerator_only_undoes_an_owned_com_initialization(
    monkeypatch: pytest.MonkeyPatch, init_result: int, cleanup: list[str]
) -> None:
    log: list[str] = []
    failure = OSError("enumerator refused")
    _install_system_doubles(monkeypatch, log, init_result=init_result, create_error=failure)
    with pytest.raises(OSError) as raised:
        WindowsPcAudio().set_muted(True)
    assert raised.value is failure
    assert log == ["init", "create", *cleanup]


@windows_only
def test_a_missing_default_device_releases_only_the_enumerator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    failure = OSError("no output device")
    _install_system_doubles(monkeypatch, log)
    _install_com_double(monkeypatch, log, call_error=failure)
    with pytest.raises(OSError) as raised:
        WindowsPcAudio().set_level(10)
    assert raised.value is failure
    assert log == [
        "init",
        "create",
        "new",
        f"call:{pc_audio._ENUMERATOR_GET_DEFAULT_AUDIO_ENDPOINT}",
        "release",
        "uninit",
    ]


@windows_only
def test_a_release_failure_does_not_replace_the_original_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    failure = OSError("no output device")
    _install_system_doubles(monkeypatch, log)
    _install_com_double(
        monkeypatch, log, call_error=failure, release_error=OSError("release refused")
    )
    with pytest.raises(OSError) as raised:
        WindowsPcAudio().read()
    assert raised.value is failure
    assert log[-2:] == ["release", "uninit"]
