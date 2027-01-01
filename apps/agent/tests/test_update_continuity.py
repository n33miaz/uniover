"""A restart to enter a new version, with the swap without downtime off: the program is killed and
another one starts. What the API sees meanwhile, what is served again without anybody touching the
PC, and what the killed program leaves behind."""

import asyncio
import json
import multiprocessing
import sys
import time
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.composition.connection import run
from uniover_agent.composition.system import silence_noisy_loggers
from uniover_agent.config import Settings

from .support import AGENT_ID, FakeApi, dump, envelope
from .support_handover_run import next_frame, now_stamp, pc_input_patch, runtime, store
from .support_pc_composition import FakeInput

# The program takes about 1 s to connect here; the limit only stops a hang.
CONNECT_SECONDS = 30.0
KILLED_RUN = {"state": "running", "pid": 1, "version": "0.0.0", "startedAt": "2026-01-01T00:00:00Z"}


def settings_for(http_url: str) -> Settings:
    # The question about a new phone is not what is tried here.
    settings = Settings(
        api_url=http_url,
        agent_id=AGENT_ID,
        allow_insecure=True,
        pc_control=True,
        pc_device_approval=False,
    )
    assert settings.update_handover is False, "the swap without downtime is off by default"
    return settings


def serve_forever(http_url: str) -> None:
    """One life of the program, in a process of its own, with a PC that only takes notes."""
    silence_noisy_loggers()
    with pytest.MonkeyPatch.context() as patch:
        pc_input_patch(patch, FakeInput())
        asyncio.run(run(settings_for(http_url), store))


def key(number: int) -> str:
    return dump(
        envelope(
            "pc.key.v1",
            {"key": "A"},
            ts=now_stamp(),
            id=f"0192f1e4-0000-7000-8000-0000000000{number:02x}",
        )
    )


@pytest.mark.skipif(sys.platform == "win32", reason="the real restart is in upgrade-drill.ps1")
async def test_a_killed_program_is_served_again_by_the_next_one_without_a_touch() -> None:
    lives: list[dict[str, Any]] = []
    ready: asyncio.Queue[int] = asyncio.Queue()
    ended: asyncio.Queue[float] = asyncio.Queue()

    async def script(connection: ServerConnection) -> None:
        seen: list[Any] = []
        hello = json.loads(await connection.recv())
        lives.append({"hello": hello, "at": time.monotonic()})
        await connection.send(key(len(lives)))
        answer = await next_frame(connection, "command.result.v1", seen)
        lives[-1]["ok"] = answer["body"]["ok"]
        ready.put_nowait(len(lives))
        await connection.wait_closed()
        ended.put_nowait(time.monotonic())

    context = multiprocessing.get_context("spawn")
    processes = []
    try:
        async with FakeApi(script) as api:
            for life in (1, 2):
                process = context.Process(target=serve_forever, args=(api.http_url,), daemon=True)
                process.start()
                processes.append(process)
                async with asyncio.timeout(CONNECT_SECONDS):
                    assert await ready.get() == life
                # What the supervisor does to enter a version: no warning and no orderly exit.
                process.kill()
                async with asyncio.timeout(CONNECT_SECONDS):
                    lives[-1]["ended"] = await ended.get()
    finally:
        for process in processes:
            process.kill()
            process.join()

    first, second = lives
    assert first["ok"] is True
    assert second["ok"] is True
    assert second["hello"]["body"]["capabilities"] == first["hello"]["body"]["capabilities"]
    print(f"without the program for {second['at'] - first['ended']:.2f} s")


@pytest.mark.xfail(
    raises=AssertionError,
    strict=True,
    reason="defeito conhecido: só a passagem sem queda solta o que o programa derrubado segurava",
)
async def test_the_next_program_lets_go_of_what_the_killed_one_held(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The killed program left its trace open and, perhaps, Alt or a mouse button pressed.
    runtime().mkdir(parents=True, exist_ok=True)
    (runtime() / "run-state.json").write_text(json.dumps(KILLED_RUN), encoding="utf-8")
    pc_input = FakeInput()
    pc_input_patch(monkeypatch, pc_input)

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        await connection.send(key(1))
        await next_frame(connection, "command.result.v1", [])
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        await asyncio.wait_for(run(settings_for(api.http_url), store), CONNECT_SECONDS)
    kinds = [call[0] for call in pc_input.calls]
    assert "key" in kinds
    assert "release_orphans" in kinds
