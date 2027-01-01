"""Preparo depois da partida: a TV e a arrumação da pasta não seguram os comandos do PC."""

import asyncio
import json
import logging
import threading
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeTvRemote
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers
from uniover_agent.config import Settings

from .support import AGENT_ID, FakeApi, dump, envelope
from .support_handover_run import (
    LISTED,
    accept,
    features_of,
    next_frame,
    now_stamp,
    pc_input_patch,
    ready_mark_written,
    runtime,
    settings_for,
    slow_tv_prepare,
    store,
    tv_settings,
    wait_until,
)
from .support_pc_composition import FakeInput
from .test_tv_composition import TV_HOST, pair_fake_tv


async def test_the_new_run_opens_the_tv_only_after_it_owns_the_installation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Com TV configurada: a sessão com a TV (e a marca de conexão, que o agente com TV também
    # grava) é da antiga até ela sair; um comando da API que chega antes é recusado.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.1)
    events: list[str] = []
    attempts = {"n": 0}

    def acquire(base: Path | None = None) -> bool:
        attempts["n"] += 1
        events.append(f"acquire:{attempts['n'] >= 3}")
        return attempts["n"] >= 3

    monkeypatch.setattr(connection_module, "acquire", acquire)
    remote = FakeTvRemote()
    remote.on_connect = lambda: events.append("tv-connect")
    pair_fake_tv(monkeypatch, remote)

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        events.append("hello")
        await connection.send(
            dump(envelope("tv.wake.v1", {}, id="0192f1e4-0000-7000-8000-0000000000e1"))
        )
        # O primeiro foi recusado (a TV ainda é da antiga); já como dona, o seguinte a acorda. O
        # `hello` reenviado no fim do preparo da TV é o sinal de que ela está liberada.
        seen: list[Any] = []
        await next_frame(connection, "agent.hello.v1", seen)
        assert [
            (m["correlationId"], m["body"]["error"]["code"])
            for m in seen
            if m["type"] == "command.result.v1"
        ] == [("0192f1e4-0000-7000-8000-0000000000e1", "agent_starting")]
        await connection.send(
            dump(envelope("tv.wake.v1", {}, id="0192f1e4-0000-7000-8000-0000000000e2"))
        )
        await wait_until(lambda: "tv-connect" in events)
        await connection.close(4403, "revoked")

    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            tv_host=TV_HOST,
            pc_control=False,
            update_handover=True,
        )
        code = await run(settings, store, handover=True)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert "tv-connect" in events
    assert events.index("hello") < events.index("acquire:True") < events.index("tv-connect")
    marker = json.loads((runtime() / "connected.json").read_text(encoding="utf-8"))
    assert marker["connectedAt"] <= marker["readyAt"]


async def test_the_new_run_serves_the_pc_while_the_folder_is_tidied_in_the_background(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A arrumação da pasta (até 60 s) não segura mais a recusa `agent_starting`: o dono a abre logo
    # depois da trava.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    tidying = threading.Event()
    release = threading.Event()

    def slow_tidy(base: Path) -> None:
        tidying.set()
        release.wait(5)

    monkeypatch.setattr(connection_module, "tidy", slow_tidy)
    pc_input = FakeInput()
    pc_input_patch(monkeypatch, pc_input)
    seen: list[Any] = []

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        await wait_until(ready_mark_written)
        await wait_until(tidying.is_set)
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "B"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000f2",
                )
            )
        )
        result = await next_frame(connection, "command.result.v1", seen)
        # Respondido com a arrumação ainda em curso: o comando foi atendido, não recusado.
        assert not release.is_set()
        assert result["body"]["ok"] is True
        release.set()
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    try:
        async with FakeApi(script) as api:
            code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 30)
    finally:
        release.set()
    assert code == EXIT_CREDENTIAL_REJECTED
    assert any(call[:2] == ("key", "B") for call in pc_input.calls)


@pytest.mark.parametrize("blocked", ["tv", "diagnostics", "previous_run", "cleanup"])
async def test_signed_in_pc_serves_a_key_while_optional_startup_is_blocked(
    monkeypatch: pytest.MonkeyPatch, blocked: str
) -> None:
    pair_fake_tv(monkeypatch, FakeTvRemote())
    pc_input_patch(monkeypatch, FakeInput())
    gate = asyncio.Event()
    release = threading.Event()
    received = asyncio.Event()

    async def wait_forever(_self: object) -> None:
        await gate.wait()

    def wait_for_release(*args: Any) -> None:
        # The timeout only lets a broken implementation return control to pytest.
        assert release.wait(6)

    if blocked == "tv":
        slow_tv_prepare(monkeypatch, gate)
    elif blocked == "diagnostics":
        monkeypatch.setattr(DiagnosticsDelivery, "prepare", wait_forever)
    elif blocked == "previous_run":
        monkeypatch.setattr(connection_module, "announce_start", wait_for_release)
    else:
        monkeypatch.setattr(connection_module, "tidy", wait_for_release)

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        await connection.send(dump(envelope("pc.key.v1", {"key": "C"}, ts=now_stamp())))
        result = await next_frame(connection, "command.result.v1", [])
        assert result["body"]["ok"]
        received.set()
        await connection.close(4403, "revoked")

    async with FakeApi(script) as api:
        task = asyncio.create_task(run(tv_settings(api), store, relocate=False))
        try:
            await asyncio.wait_for(received.wait(), 4)
        finally:
            gate.set()
            release.set()
            if not received.is_set():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def test_the_tv_capabilities_reach_the_api_as_soon_as_the_tv_prepare_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # O preparo da TV declara capacidades DEPOIS do `hello` da candidata: sem o reenvio elas só
    # chegariam no `hello` periódico (até 5 minutos). Enquanto ele não termina, os comandos `tv.*`
    # são recusados e o PC já atende.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pair_fake_tv(monkeypatch, FakeTvRemote())
    pc_input = FakeInput()
    pc_input_patch(monkeypatch, pc_input)
    gate = asyncio.Event()
    slow_tv_prepare(monkeypatch, gate)
    seen: list[Any] = []
    hellos: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        first = json.loads(await connection.recv())
        hellos.append(first)
        await accept(connection, first)
        await wait_until(ready_mark_written)
        await connection.send(
            dump(envelope("tv.wake.v1", {}, id="0192f1e4-0000-7000-8000-0000000000a1"))
        )
        refused = await next_frame(connection, "command.result.v1", seen)
        assert refused["body"]["error"]["code"] == "agent_starting"
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "C"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000a2",
                )
            )
        )
        served = await next_frame(connection, "command.result.v1", seen)
        assert served["body"]["ok"] is True
        gate.set()
        hellos.append(await next_frame(connection, "agent.hello.v1", seen))
        await connection.send(
            dump(envelope("tv.wake.v1", {}, id="0192f1e4-0000-7000-8000-0000000000a3"))
        )
        after = await next_frame(connection, "command.result.v1", seen)
        assert after["body"].get("error", {}).get("code") != "agent_starting"
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(tv_settings(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert "tv.focus-catalog.v1" not in hellos[0]["body"]["capabilities"]
    assert "tv.focus-catalog.v1" in hellos[1]["body"]["capabilities"]
    # O reenvio sai já como dona: a candidatura acabou (a API confirmou) e o hello é comum.
    assert "handover" not in hellos[1]["body"]


async def test_a_tv_prepare_that_takes_too_long_does_not_hold_the_tv_and_still_ends_in_a_hello(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING, logger="uniover_agent")
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "HANDOVER_TV_PREPARE_SECONDS", 0.3)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pair_fake_tv(monkeypatch, FakeTvRemote())
    pc_input_patch(monkeypatch, FakeInput())
    gate = asyncio.Event()
    slow_tv_prepare(monkeypatch, gate)
    seen: list[Any] = []
    hellos: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        first = json.loads(await connection.recv())
        hellos.append(first)
        await accept(connection, first)
        await wait_until(ready_mark_written)
        # O prazo do preparo venceu (o aviso sai logo antes de a TV ser liberada, sem `await` no
        # meio) e o preparo segue preso: o comando da TV já é atendido.
        await wait_until(
            lambda: any("o preparo da TV passou de" in r.getMessage() for r in caplog.records)
        )
        assert not gate.is_set()
        await connection.send(
            dump(envelope("tv.wake.v1", {}, id="0192f1e4-0000-7000-8000-0000000000b1"))
        )
        late = await next_frame(connection, "command.result.v1", seen)
        assert late["body"].get("error", {}).get("code") != "agent_starting"
        # O preparo termina depois do prazo: a capacidade que ele declara ainda vai ao `hello`.
        gate.set()
        hellos.append(await next_frame(connection, "agent.hello.v1", seen))
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(tv_settings(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert "tv.focus-catalog.v1" in hellos[1]["body"]["capabilities"]


async def test_a_tv_prepare_that_fails_never_takes_the_new_owner_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pair_fake_tv(monkeypatch, FakeTvRemote())
    pc_input_patch(monkeypatch, FakeInput())
    gate = asyncio.Event()
    gate.set()
    failed = asyncio.Event()
    slow_tv_prepare(monkeypatch, gate, fail=True, finished=failed)
    seen: list[Any] = []

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        await wait_until(ready_mark_written)
        await wait_until(failed.is_set)
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1",
                    {"key": "D"},
                    ts=now_stamp(),
                    id="0192f1e4-0000-7000-8000-0000000000b2",
                )
            )
        )
        result = await next_frame(connection, "command.result.v1", seen)
        assert result["body"]["ok"] is True
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(tv_settings(api), store, handover=True), 30)
    # Saiu pela credencial recusada (o fim do roteiro), não por uma falha do preparo da TV.
    assert code == EXIT_CREDENTIAL_REJECTED
