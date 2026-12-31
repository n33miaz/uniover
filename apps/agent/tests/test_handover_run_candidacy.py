"""Candidatura interrompida: queda ou 4409 antes e depois da confirmação da API."""

import asyncio
import json
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers

from .support import FakeApi
from .support_handover_run import (
    CANDIDATE_PATH,
    LISTED,
    accept,
    features_of,
    ready_mark_written,
    runtime,
    settings_for,
    store,
    wait_until,
)


async def test_a_drop_between_the_local_send_and_the_admission_keeps_the_run_a_candidate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A 1ª conexão cai logo depois de o hello sair (a API nunca o leu); a reconexão tem de voltar
    # como candidata, com o cabeçalho e o hello de passagem, e nunca como conexão comum, que tiraria
    # a antiga do lugar. Só a confirmação da API encerra a candidatura.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    hellos: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        hellos.append(hello)
        if len(hellos) == 1:
            await connection.close(1011, "caiu antes da admissão")
            return
        await accept(connection, hello)
        await wait_until(ready_mark_written)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert api.paths == [CANDIDATE_PATH, CANDIDATE_PATH]
    assert [h["body"].get("handover") for h in hellos] == [True, True]
    assert hellos[0]["body"]["instanceId"] == hellos[1]["body"]["instanceId"]
    # "Conectou" para o supervisor é a confirmação (a 2ª conexão a recebeu): ela grava a marca.
    marker = json.loads((runtime() / "connected.json").read_text(encoding="utf-8"))
    assert {"connectedAt", "readyAt"} <= set(marker)


async def test_a_4409_after_the_confirmation_brings_the_candidate_back_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Um deploy da API no meio da passagem: a nova, já confirmada mas ainda sem a trava, é tirada
    # do lugar com 4409. Em vez de esperar 60 s sem agente nenhum, volta na hora como candidata.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    # A trava é tentada numa thread (`asyncio.to_thread`): o aviso é um evento de thread.
    first_takeover_started = threading.Event()

    def acquire(base: Path | None = None) -> bool:
        first_takeover_started.set()
        return False

    monkeypatch.setattr(connection_module, "acquire", acquire)
    hellos: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        hellos.append(hello)
        await accept(connection, hello)
        if len(hellos) == 1:
            await wait_until(first_takeover_started.is_set)
            await connection.close(4409, "replaced")
            return
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    started = time.monotonic()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert time.monotonic() - started < 20
    assert api.paths == [CANDIDATE_PATH, CANDIDATE_PATH]
    assert [h["body"].get("handover") for h in hellos] == [True, True]
    assert hellos[0]["body"]["instanceId"] == hellos[1]["body"]["instanceId"]


async def test_the_new_owner_needs_the_confirmation_of_the_current_candidacy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # ACK e 4409 logo depois: a confirmação da 1ª conexão não vale mais. Com a trava livre a nova só
    # vira dona quando a API confirmar a candidatura de agora (a 2ª conexão).
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    gate = threading.Event()
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: gate.is_set())
    hellos: list[dict[str, Any]] = []
    observed: dict[str, bool] = {}

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        hellos.append(hello)
        if len(hellos) == 1:
            await accept(connection, hello)
            await asyncio.sleep(0.2)
            await connection.close(4409, "replaced")
            return
        gate.set()  # a trava está livre; falta só a confirmação desta candidatura
        await asyncio.sleep(1.0)
        observed["owner_without_confirmation"] = ready_mark_written()
        await accept(connection, hello)
        await wait_until(ready_mark_written)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert observed == {"owner_without_confirmation": False}


async def test_the_lock_deadline_counts_from_the_confirmation_of_the_current_candidacy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # ACK, 4409 e uma 2ª confirmação que só vem depois de o prazo da trava (contado da 1ª) passar:
    # o prazo recomeça com a confirmação de agora, e a trava que chega a tempo ainda vale.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setenv(connection_module.HANDOVER_TAKEOVER_SECONDS_ENV, "1.0")
    gate = threading.Event()
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: gate.is_set())
    hellos: list[dict[str, Any]] = []
    confirmations: list[str] = []

    def connected_at() -> str | None:
        try:
            mark = json.loads((runtime() / "connected.json").read_text(encoding="utf-8"))
        except OSError, ValueError:
            return None
        return str(mark.get("connectedAt"))

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        hellos.append(hello)
        if len(hellos) == 1:
            await accept(connection, hello)
            await wait_until(lambda: connected_at() is not None)
            confirmations.append(str(connected_at()))
            await asyncio.sleep(0.1)
            await connection.close(4409, "replaced")
            return
        await asyncio.sleep(1.3)  # mais que o prazo da trava, contado da 1ª confirmação
        await accept(connection, hello)
        await wait_until(lambda: connected_at() != confirmations[0])
        confirmations.append(str(connected_at()))
        await asyncio.sleep(0.3)
        gate.set()
        await wait_until(ready_mark_written)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert len(confirmations) == 2 and confirmations[1] > confirmations[0]
