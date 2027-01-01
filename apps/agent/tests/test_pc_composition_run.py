"""PC control composition: end to end through the agent."""

import asyncio
import json
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.adapters.pc_inputs import KEY_UP, RawInput
from uniover_agent.adapters.pc_windows import WindowsPcInput
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import (
    silence_noisy_loggers,
)
from uniover_agent.config import Settings
from uniover_agent.core.pc.direct import INPUT_TYPES

from .support import AGENT_ID, TOKEN, FakeApi, FakeAudio, dump, envelope
from .support_pc_composition import (
    FakeClipboard,
    FakeInput,
    FakeLauncher,
    FakeMediaSession,
    FakePower,
    hold_agent_message,
    open_when_the_server_reads,
    run_until_rejected,
)


async def test_run_registers_the_pc_use_marker_job_fed_by_the_pc_commands(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    created: list[tuple[Path, object]] = []
    running: list[Path] = []

    class RecordingMarker:
        def __init__(self, path: Path, seconds_since_use: object, _clock: object) -> None:
            self.path = path
            created.append((path, seconds_since_use))

        async def run(self) -> None:
            running.append(self.path)
            await asyncio.Event().wait()

    monkeypatch.setattr(connection_module, "TvUseMarker", RecordingMarker)
    monkeypatch.setattr(connection_module, "installation_base", lambda: tmp_path)
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
        ),
    )

    received: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        await connection.send(
            dump(
                envelope(
                    "pc.key.v1", {"key": "A"}, ts=now, id="0192f1e4-0000-7000-8000-0000000000c0"
                )
            )
        )
        # Waits for the reply instead of sleeping on the wall clock, which fails under load.
        async with asyncio.timeout(10):
            while len([m for m in received if m["type"] == "command.result.v1"]) < 1:
                received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=True
        )
        await run_until_rejected(settings, store)

    # Sem TV neste agente: a única marca é a do controle do PC, e o job dela foi posto para rodar.
    assert [path for path, _ in created] == [tmp_path / "runtime" / "pc-last-use"]
    assert running == [tmp_path / "runtime" / "pc-last-use"]
    since = created[0][1]
    assert callable(since)
    assert since() is not None, "o comando executado alimentou o relógio que a marca lê"


async def test_run_serves_the_pc_commands_without_any_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pc_input, power, launcher = FakeInput(), FakePower(), FakeLauncher()
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(build_pc, platform="win32", pc_input=pc_input, power=power, launcher=launcher),
    )
    ids = [f"0192f1e4-0000-7000-8000-0000000000b{n}" for n in range(8)]
    received: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        # A API monta o `ts` agora; o agente recusa comando do PC velho demais.
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        await connection.send(
            dump(envelope("pc.pointer.v1", {"dx": 4, "dy": -3}, ts=now, id=ids[0]))
        )
        await connection.send(dump(envelope("pc.click.v1", {"button": "LEFT"}, ts=now, id=ids[1])))
        await connection.send(dump(envelope("pc.text.v1", {"text": "olá"}, ts=now, id=ids[2])))
        await connection.send(dump(envelope("pc.power.v1", {"action": "LOCK"}, ts=now, id=ids[3])))
        await connection.send(
            dump(envelope("pc.app.launch.v1", {"appId": "notas"}, ts=now, id=ids[4]))
        )
        await connection.send(
            dump(envelope("pc.app.launch.v1", {"appId": "cmd"}, ts=now, id=ids[5]))
        )
        # Fora do contrato (botão que não existe): o envelope recusa antes do handler.
        await connection.send(dump(envelope("pc.click.v1", {"button": "BACK"}, ts=now, id=ids[6])))
        # Espera os 6 resultados (o movimento do mouse não responde) em vez de dormir no relógio
        # de parede, que falha sob carga.
        async with asyncio.timeout(10):
            while len([m for m in received if m["type"] == "command.result.v1"]) < 6:
                received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            pc_control=True,
            pc_apps=["Notas=notepad"],
        )
        await run_until_rejected(settings, store)

    hello = received[0]
    assert hello["body"]["capabilities"] == [
        "transport.keepalive.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "agent.diagnostics.v1",
        "tv.discovery.v1",
        "pc.control.v1",
    ]
    announced = next(m for m in received if m["type"] == "pc.apps.v1")
    assert announced["body"]["apps"] == [{"id": "notas", "label": "Notas"}]

    results = {m["correlationId"]: m["body"] for m in received if m["type"] == "command.result.v1"}
    # O movimento do mouse é executado e não respondido: a API o manda sem esperar resposta.
    assert ids[0] not in results
    assert results[ids[1]] == {"ok": True}
    assert results[ids[4]] == {"ok": True}
    assert results[ids[5]]["error"]["code"] == "unknown_app"
    assert results[ids[6]]["ok"] is False
    assert pc_input.calls[:3] == [("move", 4, -3), ("click", "LEFT", "CLICK"), ("text", "olá")]
    # Duas soltaduras: uma quando a conexão caiu (`on_disconnected`) e outra ao encerrar o agente
    # (`aclose`). Só a segunda existiria se a queda da conexão não chegasse ao PC.
    assert pc_input.calls.count(("release_all",)) == 2
    # Energia sem aparelho nunca dispensa a aprovação local, nem com a API anterior.
    assert results[ids[3]]["error"]["code"] == "device_unknown"
    assert power.calls == []
    assert launcher.opened == ["notepad"]


@pytest.mark.parametrize("input_thread", [True, False])
async def test_the_data_goes_out_before_the_result_of_the_command_that_asked_for_it(
    monkeypatch: pytest.MonkeyPatch, input_thread: bool
) -> None:
    # A API entrega o texto e o que toca a quem pediu ao ver o resultado: se o resultado saísse
    # antes do dado, ela responderia vazio (e a leitura da área entraria na trilha como feita).
    clipboard = FakeClipboard()
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
            media_session=FakeMediaSession(),
            clipboard=clipboard,
        ),
    )
    ids = [f"0192f1e4-0000-7000-8000-0000000000c{n}" for n in range(3)]
    received: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        await connection.send(dump(envelope("pc.media.query.v1", {}, ts=now, id=ids[0])))
        await connection.send(dump(envelope("pc.clipboard.query.v1", {}, ts=now, id=ids[1])))
        await connection.send(
            dump(envelope("pc.clipboard.set.v1", {"text": "do celular"}, ts=now, id=ids[2]))
        )
        # Waits for the replies instead of sleeping on the wall clock, which fails under load.
        async with asyncio.timeout(10):
            while len([m for m in received if m["type"] == "command.result.v1"]) < 3:
                received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            pc_control=True,
            pc_input_thread=input_thread,
            pc_clipboard_read=True,
        )
        await run_until_rejected(settings, store)

    order = [(m["type"], m.get("correlationId")) for m in received]
    for request, data in ((ids[0], "pc.media.state.v1"), (ids[1], "pc.clipboard.v1")):
        assert order.index((data, request)) < order.index(("command.result.v1", request))
    state = next(m for m in received if m["type"] == "pc.media.state.v1")
    assert state["body"]["title"] == "Faixa"
    copied = next(m for m in received if m["type"] == "pc.clipboard.v1")
    assert copied["body"]["text"] == "copiado no PC"
    results = {m["correlationId"]: m["body"] for m in received if m["type"] == "command.result.v1"}
    assert all(results[request] == {"ok": True} for request in ids)
    assert clipboard.text == "do celular"


def test_the_commands_that_return_data_never_ride_the_direct_channel() -> None:
    # O canal direto não passa pela API: sem ela não há trilha da leitura da área nem limite de
    # pedidos, e o dado (que vai pela nuvem) não teria quem o esperasse.
    returning = {"pc.media.query.v1", "pc.clipboard.query.v1", "pc.clipboard.set.v1"}
    assert not returning & INPUT_TYPES


async def test_a_held_modifier_is_let_go_when_the_connection_drops_and_old_keys_still_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # O adaptador de verdade, com o envio trocado por um registro: nada toca no teclado do PC.
    batches: list[list[RawInput]] = []
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=WindowsPcInput(lambda inputs: batches.append(list(inputs))),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
        ),
    )
    ids = [f"0192f1e4-0000-7000-8000-0000000000d{n}" for n in range(4)]
    received: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        await connection.send(dump(envelope("pc.key.v1", {"key": "C"}, ts=now, id=ids[0])))
        await connection.send(
            dump(envelope("pc.key.v2", {"key": "ALT", "action": "DOWN"}, ts=now, id=ids[1]))
        )
        await connection.send(dump(envelope("pc.key.v2", {"key": "TAB"}, ts=now, id=ids[2])))
        # A queda: o Alt segurado nunca pode ficar preso no PC.
        # Espera os 3 resultados em vez de dormir no relógio de parede, que falha sob carga.
        async with asyncio.timeout(10):
            while len([m for m in received if m["type"] == "command.result.v1"]) < 3:
                received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=True
        )
        await run_until_rejected(settings, store)

    results = {m["correlationId"]: m["body"] for m in received if m["type"] == "command.result.v1"}
    assert all(results[command_id] == {"ok": True} for command_id in ids[:3])
    alt_down = RawInput("keyboard", vk=0x12)
    alt_up = RawInput("keyboard", flags=KEY_UP, vk=0x12)
    flat = [event for batch in batches for event in batch]
    assert flat.index(alt_down) < flat.index(alt_up)
    assert flat.count(alt_down) == 1 and flat.count(alt_up) == 1
    assert batches[-1] == [alt_up], "a soltura foi a última coisa enviada ao teclado"


async def control_off_session() -> list[dict[str, Any]]:
    """Roda o agente com o controle do PC desligado; devolve o que a API recebeu antes de fechar."""

    received: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        # Espera o `hello` em vez de dormir no relógio de parede, que falha sob carga.
        async with asyncio.timeout(10):
            received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=False
        )
        await run_until_rejected(settings, store)
    return [*received, *api.received]


async def test_run_declares_nothing_when_the_control_is_off() -> None:
    received = await control_off_session()
    assert "pc.control.v1" not in received[0]["body"]["capabilities"]
    assert all(m["type"] != "pc.apps.v1" for m in received)


async def test_run_declares_nothing_even_when_the_hello_comes_late(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # O `hello` só sai quando a API já espera por ele: o roteiro tem de lê-lo antes de fechar.
    gate = hold_agent_message(monkeypatch, lambda m: m["type"] == "agent.hello.v1")
    open_when_the_server_reads(monkeypatch, gate)
    received = await control_off_session()
    assert [m["type"] for m in received[:1]] == ["agent.hello.v1"]
    assert "pc.control.v1" not in received[0]["body"]["capabilities"]
