"""Fake host, fake proof of life and clock shared by the tray host tests."""

import io
import os
import threading
from collections.abc import Iterator
from typing import cast

import pytest

from uniover_agent.adapters import pc_screen_presence


@pytest.fixture(autouse=True)
def host_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    if os.name != "nt":
        monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: 1)


class _FakeHost:
    """Um host que diz o que mandaram e depois fecha a saída, sem processo nem ícone."""

    def __init__(self, *lines: str) -> None:
        self.stdout = io.StringIO("".join(f"{line}\n" for line in lines))

    def poll(self) -> None:
        return None

    def terminate(self) -> None:
        pass

    def kill(self) -> None:
        pass

    def wait(self, timeout: float | None = None) -> int:
        return 0


class _Lines:
    """A saída de um host que fala aos poucos; fechada, acaba na próxima volta."""

    def __init__(self, lines: Iterator[str], closed: threading.Event | None = None) -> None:
        self._lines = lines
        self._closed = closed

    def __iter__(self) -> Iterator[str]:
        return self._lines

    def close(self) -> None:
        if self._closed is not None:
            self._closed.set()


class _TalkingHost(_FakeHost):
    def __init__(self, lines: Iterator[str], closed: threading.Event | None = None) -> None:
        self.stdout = cast(io.StringIO, _Lines(lines, closed))


class _Beats:
    """A prova de vida falsa: anota o que o host pediu, na ordem."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.ticks: list[int] = []

    def beat(self, received_tick: int) -> None:
        self.calls.append("beat")
        self.ticks.append(received_tick)

    def suspend(self) -> None:
        self.calls.append("suspend")


_VIEW_ID = "a" * 32
_OLD_ID = "b" * 32
