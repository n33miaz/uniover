"""Alt held by a program killed in a process of its own, and the next one that releases it."""

import asyncio
import multiprocessing
import sys

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.pc_held_record import HeldRecord
from uniover_agent.adapters.pc_windows import WindowsPcInput
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import silence_noisy_loggers

from .support import FakeApi, dump, envelope
from .support_handover_run import (
    next_frame,
    now_stamp,
    pc_input_patch,
    runtime,
    store,
    wait_until,
)
from .test_pc_windows_shared import ALT_DOWN, ALT_UP, Recorder, Timers
from .test_update_continuity import CONNECT_SECONDS, key, settings_for

LEFT_ALT = 0xA4
SESSION = 7


def real_input(sent: Recorder, *pressed: int) -> WindowsPcInput:
    """The real adapter and the real record; only Windows itself is made up."""
    pc = WindowsPcInput(sent, start_timer=Timers(), key_probe=lambda vk: vk in pressed)
    pc.held_record = HeldRecord(runtime(), session=lambda: SESSION, uptime=lambda: None)
    return pc


def hold_forever(http_url: str) -> None:
    silence_noisy_loggers()
    with pytest.MonkeyPatch.context() as patch:
        pc_input_patch(patch, real_input(Recorder()))
        asyncio.run(run(settings_for(http_url), store))


@pytest.mark.skipif(sys.platform == "win32", reason="the real restart is in upgrade-drill.ps1")
async def test_alt_held_by_a_killed_program_is_released_once_by_the_next_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held = asyncio.Event()

    async def hold_alt(connection: ServerConnection) -> None:
        await connection.recv()
        await connection.send(
            dump(
                envelope(
                    "pc.key.v2",
                    {"key": "ALT", "action": "DOWN"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000a1",
                )
            )
        )
        await next_frame(connection, "command.result.v1", [])
        held.set()
        await connection.wait_closed()

    def trace() -> str:
        path = runtime() / "run-state.json"
        return path.read_text(encoding="utf-8") if path.exists() else ""

    async with FakeApi(hold_alt) as api:
        process = multiprocessing.get_context("spawn").Process(
            target=hold_forever, args=(api.http_url,), daemon=True
        )
        process.start()
        try:
            await asyncio.wait_for(held.wait(), CONNECT_SECONDS)
            await wait_until(lambda: "running" in trace())
            await wait_until((runtime() / "pc-held.json").exists)
        finally:
            process.kill()
            process.join()

    async def serve(connection: ServerConnection) -> None:
        await connection.recv()
        await connection.send(key(2))
        await next_frame(connection, "command.result.v1", [])
        await connection.close(4403, "revoked")

    sent = Recorder()
    # The person holds the right Shift on the real keyboard: it is not in the record.
    pc_input_patch(monkeypatch, real_input(sent, LEFT_ALT, 0xA1))
    silence_noisy_loggers()
    async with FakeApi(serve) as api:
        await asyncio.wait_for(run(settings_for(api.http_url), store), CONNECT_SECONDS)
    releases = [(e.vk, e.flags) for batch in sent.batches for e in batch if e.vk in {0xA4, 0xA1}]
    assert releases == [(LEFT_ALT, ALT_UP.flags)]
    assert sent.batches[0][0].vk == LEFT_ALT, "released before the first command"
    assert ALT_DOWN not in sent.batches[0]
