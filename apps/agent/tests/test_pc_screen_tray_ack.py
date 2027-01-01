"""Opening a viewing: the tray has to acknowledge it, and the published state must be valid."""

import asyncio
import ctypes
import mmap
import threading
import time
from contextlib import ExitStack
from types import SimpleNamespace

import pytest

from uniover_agent.adapters import pc_screen_presence
from uniover_agent.adapters.pc_screen_presence import (
    TrayBeat,
    TrayUnavailableError,
    screen_indicator,
    tray_alive,
    viewing_session,
)

from .support_pc_screen_tray import held_viewing_reader, windows_only
from .test_pc_screen_stop import run_session


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_a_tray_that_does_not_acknowledge_refuses_the_viewing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tray = pc_screen_presence.TrayBeat()
    tray.beat()
    assert tray_alive()
    # Reduz o tempo limite para o teste ser rápido.
    monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 0.1)
    try:
        with pytest.raises(TrayUnavailableError, match="não confirmou"):
            async with screen_indicator():
                pytest.fail("a visualização não pode começar sem a confirmação da bandeja")
        assert viewing_session() is None
    finally:
        tray.withdraw()


async def test_repeated_ack_refusals_do_not_open_the_view(monkeypatch: pytest.MonkeyPatch) -> None:
    now = 1.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", lambda _kernel: False)
    kernel = SimpleNamespace()

    assert not await pc_screen_presence._await_ack(kernel, ctypes.c_void_p(1))
    assert not await pc_screen_presence._await_ack(kernel, ctypes.c_void_p(1))


async def test_the_tray_can_close_while_waiting_for_ack(monkeypatch: pytest.MonkeyPatch) -> None:
    now = [0.0]
    alive_checks = [0]

    def monotonic() -> float:
        return now[0]

    def tray_alive_during_wait(_kernel: object) -> bool:
        alive_checks[0] += 1
        return alive_checks[0] == 1

    def wait_for_ack(_handle: int, _timeout_ms: int) -> int:
        now[0] = 0.049
        return 258

    monkeypatch.setattr(time, "monotonic", monotonic)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", tray_alive_during_wait)
    monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 0.05)
    kernel = SimpleNamespace(WaitForSingleObject=wait_for_ack)

    assert not await pc_screen_presence._await_ack(kernel, ctypes.c_void_p(1))
    assert alive_checks == [2]


@pytest.mark.usefixtures("private_screen_names")
def test_viewing_session_rejects_an_invalid_state(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        pc_screen_presence,
        "_read_mapping",
        lambda _kernel, _name, _size: b"not-a-valid-viewing-state",
    )

    assert viewing_session() is None


@windows_only
async def test_a_reader_holding_the_mapping_open_does_not_see_a_finished_viewing(
    live_tray: TrayBeat,
) -> None:
    with ExitStack() as stack:
        async with screen_indicator():
            stack.enter_context(held_viewing_reader())
            assert viewing_session() is not None
        assert viewing_session() is None


async def test_cancelling_ack_wait_keeps_its_handle_open_until_the_worker_finishes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wait_started = threading.Event()
    release_wait = threading.Event()
    wait_finished = threading.Event()

    created = 0
    closed: list[tuple[int, bool]] = []

    def create_event_w(*_args: object) -> int:
        nonlocal created
        created += 1
        return created

    def wait_for_single_object(handle: int, _timeout_ms: int) -> int:
        if handle == 1:
            # O evento de parada da visualização: o dono não pediu para parar.
            return 1
        if handle == 2:
            wait_started.set()
            release_wait.wait()
            wait_finished.set()
            return 1
        return pc_screen_presence._WAIT_OBJECT_0

    def close_handle(handle: int) -> None:
        closed.append((handle, wait_finished.is_set()))

    class FakeMapping:
        def __enter__(self) -> FakeMapping:
            return self

        def __exit__(self, *_args: object) -> None:
            pass

        def __setitem__(self, _key: object, _value: bytes) -> None:
            pass

        def seek(self, _position: int) -> None:
            pass

        def write(self, _data: bytes) -> None:
            pass

    kernel = SimpleNamespace(
        CreateEventW=create_event_w,
        WaitForSingleObject=wait_for_single_object,
        CloseHandle=close_handle,
    )
    monkeypatch.setattr(pc_screen_presence, "_kernel", lambda: kernel)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", lambda _kernel: True)
    monkeypatch.setattr(pc_screen_presence, "_namespace", lambda: "test")
    monkeypatch.setattr(pc_screen_presence, "wake_tray", lambda: False)
    monkeypatch.setattr(mmap, "mmap", lambda *_args, **_kwargs: FakeMapping())
    monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 5.0)

    async def open_indicator() -> None:
        async with screen_indicator():
            pytest.fail("a cancelled acknowledgement must not open the indicator")

    task = asyncio.create_task(open_indicator())
    try:
        assert await asyncio.to_thread(wait_started.wait, 1)
        task.cancel()
        await asyncio.sleep(0)

        assert not task.done()
        assert closed == []

        release_wait.set()
        with pytest.raises(asyncio.CancelledError):
            await task

        assert closed == [(2, True), (1, True)]
    finally:
        release_wait.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_closing_the_pipe_while_the_ack_is_pending_ends_the_session_promptly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A bandeja está viva, mas não confirma a visualização.
    tray = pc_screen_presence.TrayBeat()
    tray.beat()
    pipe_closed = asyncio.Event()
    loop = asyncio.get_running_loop()
    published: list[str] = []

    def wake() -> bool:
        viewing = viewing_session()
        assert viewing is not None
        published.append(viewing)
        loop.call_soon(pipe_closed.set)
        return False

    monkeypatch.setattr(pc_screen_presence, "wake_tray", wake)
    screen, channel, task = run_session(monkeypatch, screen_indicator, pipe_closed)
    try:
        started = time.monotonic()
        await asyncio.wait_for(task, timeout=1)
        assert time.monotonic() - started < 1.0
        assert pipe_closed.is_set()
        assert channel.sent == []
        screen.peer.close.assert_awaited_once()
        assert viewing_session() is None
        (viewing,) = published
        assert not pc_screen_presence.acknowledge_viewing(viewing)
        assert not pc_screen_presence.request_screen_stop(viewing)
    finally:
        tray.withdraw()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
