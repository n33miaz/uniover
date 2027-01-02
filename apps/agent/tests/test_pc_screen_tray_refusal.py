"""Without a live tray the offer is refused, from the screen worker up to the app."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from uniover_agent.adapters import pc_screen_process, pc_screen_worker
from uniover_agent.adapters.pc_screen_presence import TRAY_UNAVAILABLE
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.adapters.pc_screen_worker import ScreenSession
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports.pc_direct import DirectUnavailable

from .support_pc_direct import Lab, _Approvals
from .support_pc_screen_tray import WORKER
from .test_pc_screen_lifecycle import FakeScreen, offer


@pytest.mark.parametrize("alive", [False, True], ids=["sem-bandeja", "com-bandeja"])
async def test_the_worker_answers_the_offer_only_with_a_live_tray(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], alive: bool
) -> None:
    offered = {"sdp": "oferta", "token": "bilhete", "tokenTtlSeconds": 10, "maxLifetimeSeconds": 60}

    def read_pipe(
        loop: asyncio.AbstractEventLoop,
        raw: asyncio.Future[bytes],
        _closed: asyncio.Event,
        *_: object,
    ) -> None:
        loop.call_soon_threadsafe(raw.set_result, json.dumps(offered).encode("ascii"))

    started = AsyncMock()
    # O `Mock` aceita a atribuição de `argtypes`, como a função do ctypes.
    user32 = Mock()
    monkeypatch.setattr(pc_screen_worker, "_read_pipe", read_pipe)
    monkeypatch.setattr(pc_screen_worker, "tray_alive", lambda: alive)
    monkeypatch.setattr(
        f"{WORKER}.ctypes",
        SimpleNamespace(windll=SimpleNamespace(user32=user32), c_void_p=lambda value: value),
    )
    monkeypatch.setattr(ScreenSession, "run", started)

    await pc_screen_worker.main()

    printed = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    if alive:
        started.assert_awaited_once()
        assert printed == []
    else:
        started.assert_not_awaited()
        assert [reply["code"] for reply in printed] == [TRAY_UNAVAILABLE]
        assert "sdp" not in printed[0]


class _Pipe:
    def __init__(self, line: bytes = b"") -> None:
        self.line = line

    def write(self, _data: bytes) -> None:
        pass

    async def drain(self) -> None:
        pass

    def close(self) -> None:
        pass

    async def readline(self) -> bytes:
        return self.line


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        ({"error": "sem ícone", "code": TRAY_UNAVAILABLE}, DirectUnavailable),
        ({"error": "outra falha"}, RuntimeError),
    ],
)
async def test_the_agent_tells_a_missing_tray_from_any_other_refusal(
    monkeypatch: pytest.MonkeyPatch, reply: dict[str, str], expected: type[Exception]
) -> None:
    stderr = asyncio.StreamReader()
    stderr.feed_eof()
    process = SimpleNamespace(
        pid=1,
        stdin=_Pipe(),
        stdout=_Pipe(json.dumps(reply).encode("ascii") + b"\n"),
        stderr=stderr,
        terminate=lambda: None,
        wait=AsyncMock(),
    )
    monkeypatch.setattr(pc_screen_process, "exec_hidden", AsyncMock(return_value=process))
    monkeypatch.setattr(
        pc_screen_process, "ScreenJob", lambda _pid: SimpleNamespace(close=lambda: None)
    )

    with pytest.raises(expected):
        await ScreenProcess().accept_offer("oferta", "bilhete", 10, 60)

    process.wait.assert_awaited()


async def test_a_missing_tray_reaches_the_app_as_unavailable_and_keeps_the_control() -> None:
    class NoTray(FakeScreen):
        async def accept_offer(
            self, sdp: str, token: str, ttl: int, lifetime: int, *, viewing: object = None
        ) -> str:
            raise DirectUnavailable("ícone da bandeja fechado")

    screen = NoTray()
    lab = Lab(screen_factory=lambda: screen)
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    try:
        await lab.open_authenticated(device_id="iphone-da-casa", clock=False)

        with pytest.raises(DirectRefused) as refused:
            await offer(lab)

        assert refused.value.code == "rtc_unavailable"
        assert screen.stopped.is_set()
        assert lab.service.authenticated
    finally:
        await lab.aclose()
