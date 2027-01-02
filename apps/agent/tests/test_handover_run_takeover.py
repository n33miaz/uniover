"""Posse da instalação: a confirmação da API, a trava e o que a execução nova herda da antiga."""

import asyncio
import json
import time
import uuid
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.adapters.single_instance import EXIT_ALREADY_RUNNING
from uniover_agent.care_setup import announce_start
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers
from uniover_agent.core.pc.devices import device_key
from uniover_agent.ports.pc_devices import DeviceRecord

from .support import AGENT_ID, FakeApi, dump, envelope
from .support_handover_run import (
    CANDIDATE_PATH,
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


async def test_the_new_run_connects_first_and_only_then_opens_what_belongs_to_the_old_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.1)
    events: list[str] = []
    attempts = {"n": 0}

    def acquire(base: Path | None = None) -> bool:
        # A execução antiga ainda segura a trava nas duas primeiras tentativas.
        attempts["n"] += 1
        events.append(f"acquire:{attempts['n'] >= 3}")
        return attempts["n"] >= 3

    monkeypatch.setattr(connection_module, "acquire", acquire)

    def slug(agent_id: str) -> bool:
        events.append(f"slug:{agent_id}")
        return True

    monkeypatch.setattr(connection_module, "acquire_slug", slug)

    def announce(*args: Any, **kwargs: Any) -> Any:
        events.append("announce_start")
        return announce_start(*args, **kwargs)

    monkeypatch.setattr(connection_module, "announce_start", announce)

    class RecordingInput(FakeInput):
        def key(self, key: str, modifiers: Any, *, repeat: int = 1, action: str = "PRESS") -> None:
            events.append("key")
            super().key(key, modifiers, repeat=repeat, action=action)

    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=RecordingInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
        ),
    )
    hello: dict[str, Any] = {}

    async def script(connection: ServerConnection) -> None:
        hello.update(json.loads(await connection.recv()))
        events.append("hello")
        await accept(connection, hello)
        # A API já fez desta a dona: um comando chega antes de a antiga largar a TV e o PC.
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "A"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000c1",
                )
            )
        )
        # Já como dona (a antiga largou a trava na 3a tentativa), o comando seguinte executa. A
        # marca "pronta" é gravada logo depois de virar a dona, sem `await` no meio.
        await wait_until(ready_mark_written)
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "B"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000c2",
                )
            )
        )
        await wait_until(lambda: events.count("key") == 1)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await run(settings_for(api), store, handover=True)
    assert code == EXIT_CREDENTIAL_REJECTED
    body = hello["body"]
    # A conexão se apresenta como candidata, na rota própria dela: a API só a promove com o hello.
    assert api.paths == [CANDIDATE_PATH]
    assert body["handover"] is True
    # O primeiro `hello` sai com o que a API já disse aceitar (a consulta da partida), e não com a
    # lista vazia de quem ainda não perguntou: senão a API anunciaria um agente mais pobre.
    assert {"pc.key.v2", "pc.text.v2", "agent.diagnostics.v1"} <= set(body["capabilities"])
    assert str(uuid.UUID(body["instanceId"])) == body["instanceId"]
    # Primeiro conectou e disse o hello; só depois de a trava vir é que o rastro da execução, a
    # arrumação da pasta e o comando seguraram a instalação.
    assert events.index("hello") < events.index("acquire:True")
    assert events.index("acquire:True") < events.index("announce_start") < events.index("key")
    # O comando que chegou antes da posse foi recusado na hora (sem prender a leitura do canal),
    # e só o que veio depois dela executou.
    assert events.count("key") == 1
    refusals = [m for m in api.received if m["type"] == "command.result.v1"]
    assert [
        (m["correlationId"], m["body"]["ok"], m["body"].get("error", {}).get("code"))
        for m in refusals
    ] == [
        ("0192f1e4-0000-7000-8000-0000000000c1", False, "agent_starting"),
        ("0192f1e4-0000-7000-8000-0000000000c2", True, None),
    ]
    # As duas travas: a da instalação e a da identidade, as duas só quando a antiga larga.
    assert f"slug:{AGENT_ID}" in events
    assert events.index(f"slug:{AGENT_ID}") > events.index("acquire:False")
    assert "acquire:False" in events
    marker = json.loads((runtime() / "connected.json").read_text(encoding="utf-8"))
    assert marker["connectedAt"] <= marker["readyAt"]


async def test_the_new_run_gives_up_when_the_api_never_confirms_the_handover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "HANDOVER_CONFIRM_SECONDS", 2.0)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: False)
    started: list[bool] = []

    def announce(*args: Any, **kwargs: Any) -> Any:
        started.append(True)
        return announce_start(*args, **kwargs)

    monkeypatch.setattr(connection_module, "announce_start", announce)

    hellos: list[str | bytes] = []

    async def script(connection: ServerConnection) -> None:
        hellos.append(await connection.recv())
        # Só a falta de confirmação pode fazer a candidata sair: o servidor nunca fecha antes dela.
        async with asyncio.timeout(30):
            await connection.wait_closed()

    async with FakeApi(script) as api:
        began = time.monotonic()
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
        elapsed = time.monotonic() - began
    # Código 5 ("outra instância já roda"): o supervisor mantém a antiga e tenta de novo depois.
    assert code == 5
    # O prazo conta do começo da execução: desiste ao vencê-lo, nem antes nem muito depois.
    assert_within_deadline(elapsed, 2.0)
    # Desistiu já candidata (o hello chegou), e não antes de se apresentar.
    assert len(hellos) == 1
    # Nunca foi a dona: não escreveu rastro nenhum de execução.
    assert started == []
    assert not (runtime() / "run-state.json").exists()


async def test_after_the_confirmation_the_new_run_waits_for_the_lock_within_its_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A API já promoveu esta execução e mandou a antiga sair (que não reconecta): desistir agora
    # deixaria o PC sem agente. A trava demora bem mais que o prazo de confirmação e a nova ainda
    # assim vira a dona quando ela vem. O prazo de confirmação folga o bastante para a conexão (numa
    # máquina ocupada ela leva mais de 1 s) e a trava só abre depois de ele vencer, medido no fim
    # real do prazo que a execução calculou (e não num tempo fixo, que a carga poderia encurtar).
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "HANDOVER_CONFIRM_SECONDS", 3.0)
    monkeypatch.setattr(connection_module, "HANDOVER_WAIT_LOG_SECONDS", 0.1)
    confirm_ends: list[float] = []
    budget = connection_module._handover_budget

    def spied_budget() -> float:
        seconds = budget()
        confirm_ends.append(time.monotonic() + seconds)
        return seconds

    monkeypatch.setattr(connection_module, "_handover_budget", spied_budget)

    def acquire(base: Path | None = None) -> bool:
        return time.monotonic() >= confirm_ends[-1] + 0.5

    monkeypatch.setattr(connection_module, "acquire", acquire)
    monkeypatch.setattr(connection_module, "acquire_slug", lambda agent_id: True)

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        await wait_until(ready_mark_written, seconds=15)
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 15)
    assert code == EXIT_CREDENTIAL_REJECTED
    marker = json.loads((runtime() / "connected.json").read_text(encoding="utf-8"))
    assert {"connectedAt", "readyAt"} <= set(marker)
    state = json.loads((runtime() / "run-state.json").read_text(encoding="utf-8"))
    assert state["reason"] == "credencial_recusada"


async def test_after_the_confirmation_the_new_run_defers_when_the_lock_never_arrives(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setenv(connection_module.HANDOVER_TAKEOVER_SECONDS_ENV, "2.0")
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: False)
    monkeypatch.setattr(connection_module, "acquire_slug", lambda agent_id: True)

    accepted_at: list[float] = []

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        # Marcado antes de a confirmação sair: o prazo da trava só pode contar depois disto.
        accepted_at.append(time.monotonic())
        await accept(connection, hello)
        async with asyncio.timeout(30):
            await connection.wait_closed()

    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
        elapsed = time.monotonic() - accepted_at[0]
    assert code == EXIT_ALREADY_RUNNING
    # O prazo da trava conta da confirmação: desiste ao vencê-lo, nem antes nem muito depois.
    assert_within_deadline(elapsed, 2.0)
    marker = json.loads((runtime() / "connected.json").read_text(encoding="utf-8"))
    assert "connectedAt" in marker and "readyAt" not in marker
    assert not (runtime() / "run-state.json").exists()


async def test_without_the_confirmation_the_supervisor_has_no_connected_mark(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A API leu o hello mas nunca confirma: o agente não marca "conectou" (o supervisor, que exige
    # a marca em 60 s, encerra e bloqueia a versão nova) e segue se apresentando como candidata.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: False)
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "HANDOVER_CONFIRM_SECONDS", 2.0)

    hellos: list[str | bytes] = []

    async def script(connection: ServerConnection) -> None:
        hellos.append(await connection.recv())
        async with asyncio.timeout(30):
            await connection.wait_closed()

    async with FakeApi(script) as api:
        began = time.monotonic()
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
        elapsed = time.monotonic() - began
    assert code == 5
    assert_within_deadline(elapsed, 2.0)
    assert len(hellos) == 1
    assert not (runtime() / "connected.json").exists()


async def test_handover_keeps_an_approval_saved_by_the_outgoing_agent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        connection_module, "fetch_api_features", features_of(LISTED | {"pc.device.v1"})
    )
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pc_input_patch(monkeypatch, FakeInput())
    device = "11111111111111111111111111111111"
    outcomes = []

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        outgoing = JsonDeviceStore(runtime() / "pc-devices.json")
        outgoing.save({device_key(device): DeviceRecord("approved", "Test phone", 1.0)})
        await accept(connection, hello)
        await wait_until(ready_mark_written)
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "B"},
                    ts=now_stamp(),
                    deviceId=device,
                    deviceName="Test phone",
                )
            )
        )
        result = await next_frame(connection, "command.result.v1", [])
        outcomes.append(result["body"]["ok"])
        await connection.close(4403, "revoked")

    async with FakeApi(script) as api:
        assert (
            await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
            == EXIT_CREDENTIAL_REJECTED
        )
    assert outcomes == [True]
