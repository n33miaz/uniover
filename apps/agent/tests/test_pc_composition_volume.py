"""PC control composition: volume state through the agent."""

import asyncio
import json
from collections.abc import Callable
from datetime import UTC, datetime
from functools import partial
from typing import Any

import pytest
from websockets.asyncio.client import ClientConnection
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import (
    silence_noisy_loggers,
)
from uniover_agent.config import Settings

from .support import AGENT_ID, TOKEN, FakeApi, FakeAudio, dump, envelope
from .support_pc_composition import (
    FakeInput,
    FakeLauncher,
    FakePower,
    hold_agent_message,
    open_when_the_server_reads,
    run_until_rejected,
)


async def volume_session(
    monkeypatch: pytest.MonkeyPatch, features: frozenset[str], audio: FakeAudio
) -> list[dict[str, Any]]:
    """Roda o agente (com áudio de mentira) contra uma API que lista `features`; devolve o que ela
    recebeu. A API manda um `pc.volume.v1` e um zoom e fecha a conexão."""

    async def listed(base_url: str, wait_seconds: float = 10.0) -> frozenset[str]:
        return features

    monkeypatch.setattr(connection_module, "fetch_api_features", listed)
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
            audio=audio,
        ),
    )

    received: list[dict[str, Any]] = []
    announces = "pc.volume.v1" in features

    async def read_until(connection: ServerConnection, done: Callable[[], bool]) -> None:
        # Espera as mensagens em vez de dormir no relógio de parede, que falha sob carga.
        async with asyncio.timeout(10):
            while not done():
                received.append(json.loads(await connection.recv()))

    def states() -> list[int]:
        return [m["body"]["level"] for m in received if m["type"] == "pc.volume.state.v1"]

    def results() -> int:
        return len([m for m in received if m["type"] == "command.result.v1"])

    async def script(connection: ServerConnection) -> None:
        # O `hello` com o zoom (listado nos dois casos) e, se a API listou o volume, o nível de
        # antes do comando: só então o comando sai, para o primeiro aviso ser o de antes.
        await read_until(
            connection,
            lambda: (
                any(
                    m["type"] == "agent.hello.v1"
                    and "pc.pointer.zoom.v1" in m["body"]["capabilities"]
                    for m in received
                )
                and (not announces or bool(states()))
            ),
        )
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        vol_id = "0192f1e4-0000-7000-8000-0000000000e1"
        zoom_id = "0192f1e4-0000-7000-8000-0000000000e2"
        await connection.send(dump(envelope("pc.volume.v1", {"level": 65}, ts=now, id=vol_id)))
        await connection.send(
            dump(envelope("pc.pointer.zoom.v1", {"steps": 2}, ts=now, id=zoom_id))
        )
        # Os dois resultados e, se a API listou o volume, o nível de depois do comando.
        await read_until(connection, lambda: results() >= 2 and (not announces or 65 in states()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=True
        )
        await run_until_rejected(settings, store)
    assert ("zoom", 2) in pc_input.calls
    return [*received, *api.received]


async def test_a_held_message_that_is_never_released_fails_instead_of_hanging(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hold_agent_message(monkeypatch, lambda m: True, limit=0.05)
    with pytest.raises(AssertionError, match="never released"):
        async with asyncio.timeout(5):
            await ClientConnection.send(object(), json.dumps({"type": "x"}))  # type: ignore[arg-type]


VOLUME_LISTING = frozenset(
    {"agent.diagnostics.v1", "pc.key.v2", "pc.pointer.zoom.v1", "pc.volume.v1"}
)


async def test_the_volume_state_that_comes_after_the_result_still_reaches_the_api(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # O nível de depois do comando só sai quando a API já leu o resultado: o roteiro tem de esperar
    # pela mensagem, não por um tempo fixo (que sob carga acaba antes de ela chegar).
    gate = hold_agent_message(
        monkeypatch, lambda m: m["type"] == "pc.volume.state.v1" and m["body"]["level"] == 65
    )
    open_when_the_server_reads(
        monkeypatch,
        gate,
        lambda m: (
            m["type"] == "command.result.v1"
            and m["correlationId"] == "0192f1e4-0000-7000-8000-0000000000e1"
        ),
    )
    audio = FakeAudio(level=40)
    received = await volume_session(monkeypatch, VOLUME_LISTING, audio)
    states = [m["body"] for m in received if m["type"] == "pc.volume.state.v1"]
    assert [(s["level"], s["muted"]) for s in states] == [(40, False), (65, False)]


async def test_the_volume_state_is_sent_only_after_the_api_lists_pc_volume(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listing = frozenset({"agent.diagnostics.v1", "pc.key.v2", "pc.pointer.zoom.v1", "pc.volume.v1"})
    # API anterior: o tipo `pc.volume.state.v1` ela nem conhece, e o agente nunca o manda.
    audio = FakeAudio(level=40)
    older = await volume_session(monkeypatch, listing - {"pc.volume.v1"}, audio)
    assert [m for m in older if m["type"] == "pc.volume.state.v1"] == []

    audio = FakeAudio(level=40)
    received = await volume_session(monkeypatch, listing, audio)
    states = [m["body"] for m in received if m["type"] == "pc.volume.state.v1"]
    assert states, "a API listou: o nível sobe"
    assert (states[0]["level"], states[0]["muted"]) == (40, False)
    assert (states[-1]["level"], states[-1]["muted"]) == (65, False), "o de depois do comando"
    results = {m["correlationId"]: m["body"] for m in received if m["type"] == "command.result.v1"}
    assert results["0192f1e4-0000-7000-8000-0000000000e1"] == {"ok": True}
    assert audio.calls == [("level", 65)]
