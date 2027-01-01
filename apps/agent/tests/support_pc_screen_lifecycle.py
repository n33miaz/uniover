"""Ciclo de vida da medição junto ao canal existente, com dois pares falsos."""

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.ports.pc_direct import ScreenViewing

from .support_pc_direct import SESSION, Lab, _Approvals

_DEVICE = "iphone-da-casa"
_SCREEN = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e55"


class FakeScreen:
    def __init__(self) -> None:
        self.offers: list[tuple[str, str, int, int]] = []
        self.viewings: list[ScreenViewing | None] = []
        self.stopped = asyncio.Event()
        # O processo avisou que entregou ao app a parada pedida pelo dono.
        self.reported = False

    async def accept_offer(
        self, sdp: str, token: str, ttl: int, lifetime: int, *, viewing: ScreenViewing | None = None
    ) -> str:
        self.offers.append((sdp, token, ttl, lifetime))
        self.viewings.append(viewing)
        return "ANSWER-SCREEN"

    def stop(self) -> None:
        self.stopped.set()

    def stop_reported(self) -> bool:
        return self.reported

    async def wait(self) -> None:
        await self.stopped.wait()


@pytest.fixture
async def measurement() -> AsyncIterator[tuple[Lab, FakeScreen]]:
    screen = FakeScreen()
    lab = Lab(screen_factory=lambda: screen)
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    try:
        yield lab, screen
    finally:
        await lab.aclose()


async def offer(lab: Lab, parent: str = SESSION, device: str | None = _DEVICE) -> str:
    return await lab.service.open(
        _SCREEN,
        "OFFER-SCREEN",
        "TOKEN-SCREEN",
        15,
        900,
        scopes=["screen"],
        parent_session_id=parent,
        device_id=device,
    )


class FakeStream:
    def __init__(self, lines: list[bytes] | None = None) -> None:
        self._lines = list(lines or [])
        self._eof = False

    async def readline(self) -> bytes:
        if self._lines:
            return self._lines.pop(0)
        self._eof = True
        return b""

    def at_eof(self) -> bool:
        return self._eof and len(self._lines) == 0


class FakeStdin:
    def __init__(self) -> None:
        self.written: list[bytes] = []
        self.closed = False

    def write(self, data: bytes) -> None:
        self.written.append(data)

    async def drain(self) -> None:
        pass

    def close(self) -> None:
        self.closed = True


class FakeSubprocess:
    def __init__(
        self,
        stdout_lines: list[bytes] | None = None,
        stderr_lines: list[bytes] | None = None,
        returncode: int | None = 0,
        pid: int = 99999,
    ) -> None:
        self.stdin = FakeStdin()
        self.stdout = FakeStream(stdout_lines)
        self.stderr = asyncio.StreamReader()
        for line in stderr_lines or []:
            self.stderr.feed_data(line)
        self.stderr.feed_eof()
        self.returncode = returncode
        self.pid = pid
        self.terminated = False

    async def wait(self) -> int:
        assert self.returncode is not None
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True
        if self.returncode is None:
            self.returncode = -1


def patch_worker_process(monkeypatch: pytest.MonkeyPatch, fake: FakeSubprocess) -> None:
    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )
