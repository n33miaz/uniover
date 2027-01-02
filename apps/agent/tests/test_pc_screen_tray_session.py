"""A running transmission ends when the tray goes away and stays open while it beats."""

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager

import pytest

from uniover_agent.adapters import pc_screen_presence, pc_screen_worker
from uniover_agent.adapters.pc_screen_presence import (
    STOP_TRAY,
    TrayBeat,
    screen_indicator,
    viewing_session,
)
from uniover_agent.adapters.pc_screen_worker import Capture, ScreenSession

from .support_pc_screen_tray import held_viewing_reader, windows_only
from .test_pc_screen_stop import run_session


async def event_or_end(event: asyncio.Event, session: asyncio.Task[None]) -> None:
    """Espera o evento ou o fim da sessão. Sem prazo do teste: a sessão tem os dela e
    sempre acaba."""
    waiter = asyncio.create_task(event.wait())
    try:
        await asyncio.wait((waiter, session), return_when=asyncio.FIRST_COMPLETED)
    finally:
        waiter.cancel()
    assert event.is_set(), "a sessão acabou antes do evento"


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_a_session_whose_tray_left_before_the_first_frame_sends_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    screen, channel, task = run_session(monkeypatch, screen_indicator)
    channel.message(k="s.get")

    await asyncio.wait_for(task, timeout=2)

    assert channel.sent == []
    screen.peer.close.assert_awaited_once()


@windows_only
@pytest.mark.parametrize("death", ["suspend", "withdraw", "hung"])
async def test_the_transmission_ends_when_the_tray_dies_mid_view(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat, death: str
) -> None:
    monkeypatch.setattr(pc_screen_worker, "capture_frame", lambda _r, _p: Capture(1, 1, 1, b"j"))
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)
    # O carimbo só envelhece quando o teste manda: numa máquina lenta ele não vence antes da hora.
    clock = pc_screen_presence.tray_tick()
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: clock)
    live_tray.beat()
    shown = asyncio.Event()
    answers: list[str | None] = []

    @asynccontextmanager
    async def indicator() -> AsyncIterator[Callable[[], str | None]]:
        async with screen_indicator() as must_stop:

            def asked() -> str | None:
                answers.append(must_stop())
                return answers[-1]

            shown.set()
            yield asked

    screen, channel, task = run_session(monkeypatch, indicator)
    try:
        await event_or_end(shown, task)
        assert viewing_session() is not None
        channel.message(k="s.get")
        await event_or_end(channel.frame_sent, task)
        assert not task.done()

        # Sem o leitor preso aqui, o resultado dependeria de a leitura de outra thread coincidir com
        # o fim da visualização.
        with held_viewing_reader():
            if death == "hung":
                # O objeto segue lá, mas o carimbo para de ser renovado.
                clock += round(pc_screen_presence.TRAY_STALE_SECONDS * 1000) + 1
            else:
                getattr(live_tray, death)()
            await task

            # Foi a falta da bandeja que encerrou a sessão, não um prazo dela.
            assert answers[-1] == STOP_TRAY
            assert screen.closed.is_set()
            screen.peer.close.assert_awaited_once()
            assert viewing_session() is None
        sent = len(channel.sent)
        channel.message(k="s.get")
        assert screen.requests.empty() and len(channel.sent) == sent
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@windows_only
@pytest.mark.parametrize("death", ["suspend", "withdraw", "hung"])
async def test_the_end_of_the_transmission_does_not_depend_on_the_clock_of_the_test(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat, death: str
) -> None:
    # Máquina carregada, sem carga: o relógio do laço salta 3 s depois de o quadro ser pedido.
    loop = asyncio.get_running_loop()
    real_time = loop.time
    ahead = 0.0
    monkeypatch.setattr(loop, "time", lambda: real_time() + ahead)
    refresh = ScreenSession.refresh_monitors
    passed = asyncio.Event()

    async def slow_refresh(self: ScreenSession) -> None:
        nonlocal ahead
        await refresh(self)
        if self.frames_since_refresh and not passed.is_set():
            ahead += 3
            passed.set()
            await asyncio.sleep(0.05)

    monkeypatch.setattr(pc_screen_worker, "MONITOR_RECHECK_FRAMES", 1)
    monkeypatch.setattr(ScreenSession, "refresh_monitors", slow_refresh)
    await test_the_transmission_ends_when_the_tray_dies_mid_view(monkeypatch, live_tray, death)
    assert passed.is_set()


@windows_only
async def test_a_tray_that_keeps_beating_keeps_the_view_open(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat
) -> None:
    clock = 1_000_000
    checked = asyncio.Event()

    def fake_tick(_kernel: object = None) -> int:
        return clock

    original_tray_alive = pc_screen_presence._tray_alive

    def tracked_tray_alive(kernel: object) -> bool:
        result = original_tray_alive(kernel)
        checked.set()
        return result

    monkeypatch.setattr(pc_screen_presence, "tray_tick", fake_tick)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", tracked_tray_alive)
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 1.0)
    live_tray.beat()
    screen, _channel, task = run_session(monkeypatch, screen_indicator)
    try:
        # Bem além da validade de um carimbo: só as renovações seguram a sessão.
        for _ in range(10):
            checked.clear()
            await asyncio.wait_for(checked.wait(), timeout=2)
            clock += 200  # 0.2 s no relógio controlado
            live_tray.beat()
        assert not task.done() and not screen.closed.is_set()
        assert viewing_session() is not None
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
