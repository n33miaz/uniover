# The exit request that the supervisor leaves in `runtime/handover-exit` for the running agent.
import asyncio
import json
import os
import time
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import (
    EXIT_CREDENTIAL_REJECTED,
    EXIT_OK,
    silence_noisy_loggers,
)

from .support import FakeApi, dump, envelope
from .support_handover_run import (
    LISTED,
    accept,
    features_of,
    now_stamp,
    pc_input_patch,
    ready_mark_written,
    runtime,
    settings_for,
    store,
    wait_until,
)
from .support_pc_composition import FakeInput


@pytest.mark.parametrize("isolate_input", [False, True], ids=["same-loop", "input-thread"])
async def test_the_old_run_exits_in_an_orderly_way_when_the_supervisor_asks_for_it(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], isolate_input: bool
) -> None:
    # A API não a mandou sair (ou o 4410 não chegou): o supervisor deixa o pedido em `runtime\` e
    # ela termina como no 4410, sem esperar a derrubada.
    pc_input = FakeInput()
    pc_input_patch(monkeypatch, pc_input, isolate_input=isolate_input)

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        await connection.send(
            dump(
                envelope(
                    "pc.key.v2",
                    {"key": "ALT", "action": "DOWN"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000d2",
                )
            )
        )
        await wait_until(lambda: any(call[:2] == ("key", "ALT") for call in pc_input.calls))
        (runtime() / "handover-exit").write_text("handover-exit:" + "c" * 32, encoding="ascii")
        # Quem fecha o canal é o agente, ao sair; sem isso o roteiro esperaria o teste inteiro.
        async with asyncio.timeout(15):
            await connection.wait_closed()

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store), 20)
    assert code == EXIT_OK
    assert api.connections == 1
    assert "Token revogado" not in capsys.readouterr().err
    assert ("release_all",) in pc_input.calls
    state = json.loads((runtime() / "run-state.json").read_text(encoding="utf-8"))
    assert (state["state"], state["reason"]) == ("stopped", "handover")


async def test_a_request_left_over_from_a_passage_that_did_not_end_is_dropped_on_start() -> None:
    runtime().mkdir(parents=True, exist_ok=True)
    stale = runtime() / "handover-exit"
    stale.write_text("handover-exit:" + "d" * 32, encoding="ascii")

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        await asyncio.sleep(1.5)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store), 20)
    # Nenhuma saída ordenada: o agente seguiu até o fim do roteiro, e o arquivo velho foi apagado.
    assert code == EXIT_CREDENTIAL_REJECTED
    assert not stale.exists()


@pytest.mark.parametrize(
    ("token", "expected"),
    [("e" * 32, EXIT_CREDENTIAL_REJECTED), ("f" * 32, EXIT_OK)],
    ids=["its-own-code", "another-code"],
)
async def test_the_new_run_ignores_the_exit_request_with_its_own_code_and_obeys_another(
    monkeypatch: pytest.MonkeyPatch, token: str, expected: int
) -> None:
    # A execução da passagem segue de pé como o agente: na próxima passagem ela é a antiga, e o
    # pedido que leva o código DELA (a passagem que a trouxe) não é para ela.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    monkeypatch.setenv("UNIOVER_WINDOW_TOKEN", "e" * 32)

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        await wait_until(ready_mark_written)
        (runtime() / "handover-exit").write_text("handover-exit:" + token, encoding="ascii")
        await asyncio.sleep(3.0)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    assert code == expected


@pytest.mark.parametrize(
    "content",
    [
        "",
        "handover-exit:",
        "handover-exit:abc",
        "c" * 32,
        "handover-exit:" + "C" * 32,
        "handover-exit:" + "c" * 32 + "\n",
        "handover-exit:" + "c" * 31,
    ],
    ids=["empty", "no-code", "short-code", "no-prefix", "uppercase", "newline", "partial"],
)
async def test_a_malformed_exit_request_never_takes_the_agent_down(content: str) -> None:
    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        await asyncio.sleep(0.3)
        (runtime() / "handover-exit").write_text(content, encoding="ascii")
        await asyncio.sleep(1.5)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store), 20)
    # Seguiu até o fim do roteiro: nenhuma saída ordenada.
    assert code == EXIT_CREDENTIAL_REJECTED


async def test_an_exit_request_older_than_the_run_is_ignored() -> None:
    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        await asyncio.sleep(0.3)
        path = runtime() / "handover-exit"
        path.write_text("handover-exit:" + "c" * 32, encoding="ascii")
        past = time.time() - 3600
        os.utime(path, (past, past))  # gravado antes de esta execução existir
        await asyncio.sleep(1.5)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store), 20)
    assert code == EXIT_CREDENTIAL_REJECTED


async def test_an_exit_request_that_cannot_be_read_yet_is_obeyed_once_it_can(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # On Windows another process (antivirus, indexer) may hold the file for a moment: the agent
    # stays up while the read fails and obeys the same request on a later poll.
    monkeypatch.setattr(connection_module, "HANDOVER_EXIT_POLL_SECONDS", 0.05)
    request = runtime() / "handover-exit"
    read_text = Path.read_text
    locked = True
    refused: list[Path] = []

    def read_unless_locked(path: Path, *args: Any, **kwargs: Any) -> str:
        if path == request and locked:
            refused.append(path)
            raise PermissionError("in use by another process")
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_unless_locked)

    async def script(connection: ServerConnection) -> None:
        nonlocal locked
        await connection.recv()
        request.write_text("handover-exit:" + "c" * 32, encoding="ascii")
        await wait_until(lambda: len(refused) >= 3)
        # Still connected after several failed reads.
        await asyncio.wait_for(await connection.ping(), 5)
        locked = False
        async with asyncio.timeout(15):
            await connection.wait_closed()

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store), 20)
    assert code == EXIT_OK
    assert api.connections == 1
    state = json.loads((runtime() / "run-state.json").read_text(encoding="utf-8"))
    assert (state["state"], state["reason"]) == ("stopped", "handover")
