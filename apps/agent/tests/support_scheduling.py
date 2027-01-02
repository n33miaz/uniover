"""DLLs de mentira para os testes de `windows_scheduling`.

Nada aqui toca num processo de verdade: o kernel32 e o ntdll são de mentira (`_FakeDll`), então os
testes rodam igual no Windows e no Linux.
"""

import ctypes
import sys
from collections.abc import Callable
from ctypes import wintypes
from typing import Any

import pytest

LOGGER = "uniover_agent.adapters.windows_scheduling"
MB = 1024 * 1024


def _zero(*_args: Any) -> int:
    return 0


class _Fn:
    """Uma função da DLL de mentira: aceita `argtypes`/`restype` e guarda as chamadas."""

    def __init__(self, name: str, owner: _FakeDll) -> None:
        self.name = name
        self.owner = owner
        self.argtypes: Any = None
        self.restype: Any = None

    def __call__(self, *args: Any) -> Any:
        self.owner.calls.append((self.name, args))
        impl: Callable[..., Any] = self.owner.impl.get(self.name) or _zero
        return impl(*args)


class _FakeDll:
    def __init__(self, **impl: Callable[..., Any]) -> None:
        self.impl = impl
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self._functions: dict[str, _Fn] = {}

    def __getattr__(self, name: str) -> _Fn:
        if name.startswith("__"):
            raise AttributeError(name)
        if name not in self._functions:
            self._functions[name] = _Fn(name, self)
        return self._functions[name]

    def called(self, name: str) -> list[tuple[Any, ...]]:
        return [args for called, args in self.calls if called == name]


def _api(kernel32: _FakeDll, ntdll: _FakeDll | None = None) -> tuple[Any, Any, Any, Any]:
    return ctypes, wintypes, kernel32, ntdll if ntdll is not None else _FakeDll()


def _windows(
    monkeypatch: pytest.MonkeyPatch,
    kernel32: _FakeDll,
    ntdll: _FakeDll | None = None,
    last_error: int = 5,
) -> None:
    """Faz o módulo achar que está no Windows, com a DLL de mentira e um último erro fixo."""
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "get_last_error", lambda: last_error, raising=False)
    dlls = {"kernel32": kernel32, "ntdll": ntdll if ntdll is not None else _FakeDll()}
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_: dlls[name], raising=False)


def _set(reference: Any, value: int) -> None:
    """Escreve num `ctypes.byref(...)` como o Windows escreveria."""
    reference._obj.value = value
