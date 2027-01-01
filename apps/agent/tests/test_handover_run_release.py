"""Saída da execução antiga, passos de encerramento e a soltura do que ficou apertado."""

import asyncio
import json
import time
from functools import partial
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import (
    EXIT_CREDENTIAL_REJECTED,
    EXIT_OK,
    silence_noisy_loggers,
)

from .support import FakeApi, dump, envelope
from .support_handover_run import (
    LISTED,
    accept,
    assert_within_deadline,
    features_of,
    next_frame,
    now_stamp,
    pc_input_patch,
    ready_mark_written,
    runtime,
    settings_for,
    store,
    wait_until,
)
from .support_pc_composition import FakeInput, FakeLauncher, FakePower


@pytest.mark.parametrize("isolate_input", [False, True], ids=["same-loop", "input-thread"])
async def test_the_old_run_exits_cleanly_and_releases_what_it_held_when_the_api_hands_over(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], isolate_input: bool
) -> None:
    # Com a entrada do PC numa thread própria a faixa fecha no laço dela: as teclas são soltas lá,
    # e a thread para (com prazo) antes de a execução sair.
    pc_input = FakeInput()
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=pc_input,
            power=FakePower(),
            launcher=FakeLauncher(),
            isolate_input=isolate_input,
        ),
    )

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        # ALT apertado e seguro quando a versão nova assume.
        await connection.send(
            dump(
                envelope(
                    "pc.key.v2",
                    {"key": "ALT", "action": "DOWN"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000d1",
                )
            )
        )
        await wait_until(lambda: ("key", "ALT", (), 1, "DOWN") in pc_input.calls)
        await connection.close(4410, "handover")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await run(settings_for(api), store)
    # Saída ordenada (0), sem o aviso de "token revogado" e sem reconectar.
    assert code == EXIT_OK
    assert api.connections == 1
    assert "Token revogado" not in capsys.readouterr().err
    assert ("release_all",) in pc_input.calls
    state = json.loads((runtime() / "run-state.json").read_text(encoding="utf-8"))
    assert state["state"] == "stopped"
    assert state["reason"] == "handover"


async def test_a_shutdown_step_that_never_ends_does_not_hold_the_exit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "SHUTDOWN_STEP_SECONDS", 0.2)

    async def never() -> None:
        await asyncio.Event().wait()

    started = time.monotonic()
    await connection_module._close_within("um passo que nunca fecha", never())
    assert_within_deadline(time.monotonic() - started, 0.2)

    async def broken() -> None:
        raise RuntimeError("falhou")

    # Uma falha também é registrada e não impede o resto do encerramento.
    await connection_module._close_within("um passo que falha", broken())


async def test_a_shutdown_step_cancelled_from_inside_does_not_stop_the_rest() -> None:
    # Uma tarefa interna cancelada por outro (a escrita da fila que o envio periódico esperava)
    # faz o passo levantar `CancelledError` sem que o encerramento tenha sido cancelado: é falha
    # do passo, e os seguintes (soltar o que está apertado) ainda rodam.
    async def cancelled_inside() -> None:
        inner = asyncio.get_running_loop().create_future()
        inner.cancel()
        await inner

    await connection_module._close_within("um passo cancelado por dentro", cancelled_inside())

    # Já o cancelamento de quem encerra segue adiante.
    async def closing() -> None:
        await connection_module._close_within("um passo longo", asyncio.Event().wait())

    task = asyncio.create_task(closing())
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


KILLED_OLD = {"state": "running", "pid": 1, "version": "0", "startedAt": "2026-11-10T00:00:00Z"}


ORDERLY_OLD = {"state": "stopped", "reason": "handover"}


@pytest.mark.parametrize(
    ("previous", "isolate_input", "releases"),
    [
        (KILLED_OLD, False, 1),
        (KILLED_OLD, True, 1),
        (ORDERLY_OLD, False, 0),
        (None, False, 0),
    ],
    ids=["old-killed", "old-killed-input-thread", "old-left-in-order", "no-trace"],
)
async def test_the_new_run_lets_go_of_what_the_old_one_left_pressed_only_if_it_was_not_orderly(
    monkeypatch: pytest.MonkeyPatch,
    previous: dict[str, Any] | None,
    isolate_input: bool,
    releases: int,
) -> None:
    # Numa saída ordenada a antiga solta o que apertou; o que está apertado depois dela pode ser de
    # uma pessoa de verdade. Só quando ela foi derrubada ou morreu (o rastro ficou `running`) a nova
    # solta o que ela deixou.
    if previous is not None:
        runtime().mkdir(parents=True, exist_ok=True)
        (runtime() / "run-state.json").write_text(json.dumps(previous), encoding="utf-8")
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pc_input = FakeInput()
    pc_input_patch(monkeypatch, pc_input, isolate_input=isolate_input)

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        await wait_until(ready_mark_written)
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "A"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000f1",
                )
            )
        )
        await next_frame(connection, "command.result.v1", [])
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    kinds = [call[0] for call in pc_input.calls]
    # Solto uma vez, e antes do primeiro comando da nova dona (a faixa é uma fila só).
    assert kinds.count("release_orphans") == releases
    if releases:
        assert kinds.index("release_orphans") < kinds.index("key")


async def test_a_run_that_is_not_a_handover_never_lets_go_of_what_it_did_not_press(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pc_input = FakeInput()
    pc_input_patch(monkeypatch, pc_input)

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        # Um comando atendido: a faixa da entrada é uma fila só, então uma soltura indevida na
        # partida já teria passado por ela antes dele.
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "A"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000f3",
                )
            )
        )
        await next_frame(connection, "command.result.v1", [])
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await run(settings_for(api), store)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert any(call[:2] == ("key", "A") for call in pc_input.calls)
    assert ("release_orphans",) not in pc_input.calls
