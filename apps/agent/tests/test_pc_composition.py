"""Composição do controle do PC: só existe quando ligado, e de ponta a ponta pelo agente."""

import asyncio
import json
import tomllib
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.client import ClientConnection
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.pc_inputs import KEY_UP, RawInput
from uniover_agent.adapters.pc_windows import WindowsPcInput
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import build_handler, run
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import (
    EXIT_CREDENTIAL_REJECTED,
    EXIT_OK,
    silence_noisy_loggers,
)
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.pc.direct import INPUT_TYPES
from uniover_agent.main import main
from uniover_agent.ports.pc import PcUnsupported
from uniover_agent.ports.pc_media import NowPlaying

from .support import AGENT_ID, TOKEN, FakeApi, FakeAudio, dump, envelope

# Maior que os prazos de 10 s dos roteiros, para a falha deles aparecer primeiro no registro.
RUN_LIMIT_SECONDS = 30.0


class FakeInput:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []

    def move(self, dx: int, dy: int) -> None:
        self.calls.append(("move", dx, dy))

    def scroll(self, horizontal: int, vertical: int) -> None:
        self.calls.append(("scroll", horizontal, vertical))

    def zoom(self, steps: int) -> None:
        self.calls.append(("zoom", steps))

    def click(self, button: str, action: str, modifiers: Sequence[str] = ()) -> None:
        if modifiers:
            self.calls.append(("click", button, action, tuple(modifiers)))
        else:
            self.calls.append(("click", button, action))

    def key(
        self, key: str, modifiers: Sequence[str], *, repeat: int = 1, action: str = "PRESS"
    ) -> None:
        if repeat == 1 and action == "PRESS":
            self.calls.append(("key", key, tuple(modifiers)))
        else:
            self.calls.append(("key", key, tuple(modifiers), repeat, action))

    def type_text(self, text: str) -> None:
        self.calls.append(("text", text))

    def edit_text(self, erase: int, text: str, key: str | None = None) -> None:
        self.calls.append(("edit", erase, text, key))

    def media(self, action: str, steps: int) -> None:
        self.calls.append(("media", action, steps))

    def release_all(self) -> None:
        self.calls.append(("release_all",))

    def release_orphans(self) -> None:
        self.calls.append(("release_orphans",))


class FakePower:
    def __init__(self, hibernation: bool | Exception = True) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.hibernation = hibernation

    def lock(self) -> None:
        self.calls.append(("lock",))

    def sleep(self) -> None:
        self.calls.append(("sleep",))

    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None: ...

    def shutdown(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append(("shutdown", delay_seconds))

    def cancel_shutdown(self, countdown_id: str | None = None) -> bool:
        self.calls.append(("cancel",))
        return True

    def restart(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append(("restart", delay_seconds))

    def hibernation_available(self) -> bool:
        if isinstance(self.hibernation, Exception):
            raise self.hibernation
        return self.hibernation

    def hibernate(self) -> None:
        self.calls.append(("hibernate",))

    def log_off(self) -> None:
        self.calls.append(("log_off",))

    def monitor_off(self) -> None:
        self.calls.append(("monitor_off",))


class FakeLauncher:
    def __init__(self) -> None:
        self.opened: list[str] = []

    def launch(self, target: str) -> None:
        self.opened.append(target)


def parts(settings: Settings) -> tuple[Settings, FakeTransport, EnvelopeFactory]:
    clock = FakeClock()
    return settings, FakeTransport(), EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)


async def run_until_rejected(settings: Settings, store: FakeSecretStore) -> None:
    """Roda o agente até o roteiro recusar a credencial, com prazo para a execução inteira: um
    roteiro que falha derruba só a conexão dele, e o agente reconecta para sempre."""
    async with asyncio.timeout(RUN_LIMIT_SECONDS):
        assert await run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED


def test_it_is_on_by_default() -> None:
    assert Settings().pc_control is True


def test_turned_off_it_builds_nothing() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=False))
    assert build_pc(settings, transport, envelopes, platform="win32") is None


def test_it_stays_off_outside_windows_even_when_turned_on(
    caplog: pytest.LogCaptureFixture,
) -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    assert build_pc(settings, transport, envelopes, platform="linux") is None
    assert "só o Windows" in caplog.text


async def test_the_built_handlers_feed_the_use_tracker_the_update_waits_on() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None
    assert pc.use.seconds_since_use() is None
    await pc.handlers["pc.key.v1"](Command("1", "pc.key.v1", {"key": "A"}))
    assert pc.use.seconds_since_use() is not None


async def test_a_power_outcome_goes_out_after_the_hello_once_the_api_lists_it() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None and pc.power_outcomes is not None
    pc.power_outcomes.report("0192f1e4-0000-7000-8000-0000000000c1", "SHUTDOWN", "refused", 5)
    for step in pc.after_hello:
        await step()
    assert [m for m in transport.sent if m["type"] == "pc.power.outcome.v1"] == []
    pc.power_outcomes.bind_enabled(lambda: True)
    for step in pc.after_hello:
        await step()
    (sent,) = [m for m in transport.sent if m["type"] == "pc.power.outcome.v1"]
    assert sent["body"]["outcome"] == "refused"


async def test_a_countdown_lost_in_a_restart_is_logged_and_told_to_the_app(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class LostMarker:
        def __init__(self) -> None:
            self.confirmed: list[str] = []

        def save(self, action: str, countdown_id: str, due: float | None = None) -> None: ...

        def take_schedule(self) -> tuple[str, float] | None:
            return None

        def clear(self) -> None: ...

        def take_lost(self) -> list[tuple[str, str]]:
            return [("RESTART", "0192f1e4-0000-7000-8000-0000000000c2")]

        def confirm_lost(self, countdown_id: str) -> None:
            self.confirmed.append(countdown_id)

    marker = LostMarker()

    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        power_marker=marker,
    )
    assert pc is not None and pc.power_outcomes is not None
    assert "reiniciou no meio da contagem para reiniciar" in caplog.text
    pc.power_outcomes.bind_enabled(lambda: True)
    pc.power_outcomes.bind_acks(lambda: True)
    for step in pc.after_hello:
        await step()
    (sent,) = [m for m in transport.sent if m["type"] == "pc.power.outcome.v1"]
    assert (sent["body"]["action"], sent["body"]["outcome"]) == ("RESTART", "lost")
    assert sent["body"]["countdownId"] == "0192f1e4-0000-7000-8000-0000000000c2"
    # A marca em disco só sai quando a API confirma o aviso.
    assert marker.confirmed == []
    pc.power_outcomes.acked("0192f1e4-0000-7000-8000-0000000000c2", "lost")
    assert marker.confirmed == ["0192f1e4-0000-7000-8000-0000000000c2"]


async def test_a_remount_in_the_same_process_keeps_the_unconfirmed_outcomes() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    first = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert first is not None and first.power_outcomes is not None
    first.power_outcomes.report("0192f1e4-0000-7000-8000-0000000000c3", "SHUTDOWN", "refused", 5)
    # A conexão é remontada (a TV mudou de endereço) antes de o desfecho sair.
    second = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert second is not None and second.power_outcomes is not None
    second.power_outcomes.bind_enabled(lambda: True)
    for step in second.after_hello:
        await step()
    assert [m["body"]["outcome"] for m in transport.sent if m["type"] == "pc.power.outcome.v1"] == [
        "refused"
    ]


def test_turned_on_declares_the_capability_and_every_command() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True, pc_apps=["Notas=notepad"]))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None
    # O que este agente sabe; o `hello` só declara as `v2` depois de a API listá-las.
    assert pc.capabilities == [
        "pc.control.v1",
        "pc.key.v2",
        "pc.text.v2",
        "pc.text.v3",
        "pc.mouse.v1",
        "pc.click.v2",
        "pc.pointer.zoom.v1",
        "pc.power.v2",
        "pc.power.cancel.v1",
        "pc.power.outcome.ack.v1",
        "pc.power.schedule.v1",
        "pc.power.hibernate.v1",
        "pc.media.state.v1",
        "pc.clipboard.v1",
        "pc.volume.v1",
        "pc.op.v1",
        "pc.target.v1",
        "pc.unlock.v1",  # só vai ao `hello` com a trava ligada (`present`)
    ]
    assert sorted(pc.handlers) == [
        "pc.app.launch.v1",
        "pc.click.v1",
        "pc.click.v2",
        "pc.clipboard.set.v1",
        "pc.key.v1",
        "pc.key.v2",
        "pc.media.query.v1",
        "pc.media.v1",
        "pc.pointer.v1",
        "pc.pointer.zoom.v1",
        "pc.power.v1",
        "pc.power.v2",
        "pc.text.v1",
        "pc.text.v2",
        "pc.text.v3",
        "pc.unlock.proofs.v1",
        "pc.unlock.request.v1",
        "pc.volume.v1",
    ]
    assert [app.id for app in pc.apps] == ["notas"]


@pytest.mark.parametrize(
    "hibernation", [False, OSError("sem resposta"), PcUnsupported("só no Windows")]
)
def test_hibernate_is_declared_only_with_hibernation_on_in_this_pc(
    hibernation: bool | Exception,
) -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(hibernation),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None
    # Sem a hibernação (ou sem como saber) o app nem mostra o botão; o resto da v2 segue.
    assert pc.present("pc.power.v2")
    assert not pc.present("pc.power.hibernate.v1")
    assert "pc.power.v2" in pc.handlers


def test_hibernation_is_asked_only_when_a_hello_needs_it_and_only_once() -> None:
    asked: list[str] = []

    def probe() -> bool:
        asked.append("hibernação")
        return True

    settings, transport, envelopes = parts(Settings(pc_control=True))
    power = FakePower()
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=power,
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        hibernation_probe=probe,
    )
    assert pc is not None
    # Montar o controle não pergunta nada ao sistema, e as outras capacidades não perguntam.
    assert asked == []
    assert pc.present("pc.power.v2")
    assert asked == []
    # Vários `hello` (reconexões) reusam a primeira resposta; nenhuma ação de energia sai.
    assert all(pc.present("pc.power.hibernate.v1") for _ in range(3))
    assert asked == ["hibernação"]
    assert power.calls == []


def test_without_a_probe_the_power_adapter_answers_about_hibernation() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(hibernation=False),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None
    assert not pc.present("pc.power.hibernate.v1")


async def test_the_favorites_list_is_announced_with_ids_and_labels_only() -> None:
    settings, transport, envelopes = parts(
        Settings(pc_control=True, pc_apps=["Navegador=C:\\Segredo\\caminho.exe"])
    )
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None
    for step in pc.after_hello:
        await step()
    (message,) = transport.sent
    assert message["type"] == "pc.apps.v1"
    assert message["body"]["apps"] == [{"id": "navegador", "label": "Navegador"}]
    assert "Segredo" not in str(message)


async def test_without_the_control_the_pc_commands_are_refused() -> None:
    handler = build_handler(FakeClock())
    result = await handler(Command("1", "pc.pointer.v1", {"dx": 1, "dy": 1}))
    assert result.status.value == "rejected"


def test_the_shutdown_countdown_has_a_floor() -> None:
    with pytest.raises(ValueError, match="pc_shutdown_delay_seconds"):
        Settings(pc_shutdown_delay_seconds=1)


def test_env_favorites_are_split_on_semicolons(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIOVER_PC_APPS", "A=1; B=2;")
    assert Settings().pc_apps == ["A=1", "B=2"]


def test_the_cli_turns_the_control_on_and_off_in_the_config_file(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["pc-control", "status"]) == EXIT_OK
    assert capsys.readouterr().out.strip() == "ligado"
    assert main(["pc-control", "off"]) == EXIT_OK
    assert tomllib.loads(isolated_env.read_text(encoding="utf-8"))["pc_control"] is False
    capsys.readouterr()
    assert main(["pc-control", "status"]) == EXIT_OK
    assert capsys.readouterr().out.strip() == "desligado"
    assert main(["pc-control", "on"]) == EXIT_OK
    assert tomllib.loads(isolated_env.read_text(encoding="utf-8"))["pc_control"] is True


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


class FakeMediaSession:
    def read(self) -> NowPlaying:
        return NowPlaying("playing", "Faixa", "Artista", "Spotify.exe")


class FakeClipboard:
    def __init__(self) -> None:
        self.text = "copiado no PC"

    def read(self) -> str:
        return self.text

    def write(self, text: str) -> None:
        self.text = text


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


async def hello_capabilities(
    monkeypatch: pytest.MonkeyPatch,
    features: frozenset[str],
    *,
    handover: bool = False,
    hibernation: bool = True,
) -> list[str]:
    """As capacidades do `hello` de um agente com o controle do PC, em API que lista `features`."""
    body = await hello_body(monkeypatch, features, handover=handover, hibernation=hibernation)
    return list(body["capabilities"])


async def hello_body(
    monkeypatch: pytest.MonkeyPatch,
    features: frozenset[str],
    *,
    handover: bool = False,
    hibernation: bool = True,
) -> dict[str, Any]:
    """O corpo do `hello` de um agente com o controle do PC, em API que lista `features`."""

    async def listed(base_url: str, wait_seconds: float = 10.0) -> frozenset[str]:
        return features

    monkeypatch.setattr(connection_module, "fetch_api_features", listed)
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(hibernation),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
        ),
    )

    async def script(connection: ServerConnection) -> None:
        api.received.append(json.loads(await connection.recv()))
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
            update_handover=handover,
        )
        # Só evita travar a suíte: um erro no roteiro deixaria o agente reconectando sem fim.
        async with asyncio.timeout(60):
            await run_until_rejected(settings, store)
    return dict(api.received[0]["body"])


async def test_the_hello_declares_pc_key_v2_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    # Uma API anterior recusaria o `hello` com capacidade que não conhece: o agente atual segue
    # declarando só o que ela entende, e a v1 das teclas segue servida.
    assert "pc.control.v1" in capabilities
    assert "pc.key.v2" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.key.v2"})
    assert capabilities[-2:] == ["pc.control.v1", "pc.key.v2"]


async def test_the_hello_declares_pc_text_v2_and_click_v2_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    # Uma API que ainda não lista as `v2` novas recusaria o `hello` com elas: o agente só declara
    # o que a API entende, e a v1 do texto e do clique segue servida.
    assert "pc.text.v2" not in capabilities
    assert "pc.click.v2" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.text.v2"})
    assert "pc.text.v2" in capabilities
    assert "pc.click.v2" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.text.v2", "pc.click.v2"})
    assert capabilities[-4:] == ["pc.control.v1", "pc.key.v2", "pc.text.v2", "pc.click.v2"]


async def test_the_hello_declares_pc_text_v3_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2", "pc.text.v2"})
    # Sem a v3 na lista, o app segue mandando as quebras de linha como a tecla Enter da v2.
    assert "pc.text.v3" not in await hello_capabilities(monkeypatch, older_api)
    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.text.v3"})
    assert {"pc.text.v2", "pc.text.v3"} <= set(capabilities)


async def test_the_hello_carries_the_windows_mouse_settings_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1"})
    body = await hello_body(monkeypatch, older_api)
    # Uma API que não lista `pc.mouse.v1` recusaria o campo: ele nem vai.
    assert "pc.mouse.v1" not in body["capabilities"]
    assert "pcMouse" not in body

    body = await hello_body(monkeypatch, older_api | {"pc.mouse.v1"})
    assert "pc.mouse.v1" in body["capabilities"]
    # O `conftest` fixa a leitura do Windows (aceleração ligada, velocidade 10).
    assert body["pcMouse"] == {"acceleration": True, "speed": 10}


async def test_the_hello_carries_the_uptime_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A leitura do Windows fica fixa: 1 h 30 min e uns milissegundos desde que o PC ligou.
    monkeypatch.setattr(connection_module, "windows_uptime_seconds", lambda: 5400.75)
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1"})
    # Uma API que não lista `agent.hello.uptime` recusaria o `hello` inteiro com o campo.
    assert "uptimeSeconds" not in await hello_body(monkeypatch, older_api)

    body = await hello_body(monkeypatch, older_api | {"agent.hello.uptime"})
    assert body["uptimeSeconds"] == 5400


async def test_the_hello_declares_the_restart_capability_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2"})
    # Uma API anterior recusaria o `hello` com capacidade que não conhece (e nunca mandaria o 4411).
    assert "transport.restart.v1" not in await hello_capabilities(monkeypatch, older_api)

    capabilities = await hello_capabilities(monkeypatch, older_api | {"transport.restart.v1"})
    assert capabilities[0] == "transport.keepalive.v1"
    assert "transport.restart.v1" in capabilities


async def test_the_hello_declares_the_swap_capability_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "transport.restart.v1"})
    assert "transport.swap.v1" not in await hello_capabilities(monkeypatch, older_api)
    listed = older_api | {"transport.swap.v1"}
    assert "transport.swap.v1" in await hello_capabilities(monkeypatch, listed)


async def test_the_hello_declares_zoom_and_volume_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "pc.key.v2", "pc.text.v2", "pc.click.v2"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    # Uma API que ainda não lista as novas recusaria o `hello` com elas, e um agente com esquema
    # fechado nunca recebe mensagem que não declarou: sem a listagem, nada de zoom nem de volume.
    assert "pc.pointer.zoom.v1" not in capabilities
    assert "pc.volume.v1" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.pointer.zoom.v1"})
    assert "pc.pointer.zoom.v1" in capabilities
    assert "pc.volume.v1" not in capabilities

    capabilities = await hello_capabilities(
        monkeypatch, older_api | {"pc.pointer.zoom.v1", "pc.volume.v1"}
    )
    assert capabilities[-2:] == ["pc.pointer.zoom.v1", "pc.volume.v1"]


async def test_the_hello_declares_hibernate_only_when_the_api_lists_it_and_the_pc_has_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "pc.key.v2", "pc.power.v2"})
    # Uma API anterior recusaria o `hello` com a capacidade nova: sem a listagem, nada de hibernar.
    capabilities = await hello_capabilities(monkeypatch, older_api)
    assert "pc.power.v2" in capabilities
    assert "pc.power.hibernate.v1" not in capabilities

    listed = older_api | {"pc.power.hibernate.v1"}
    capabilities = await hello_capabilities(monkeypatch, listed)
    assert "pc.power.hibernate.v1" in capabilities
    # Com a API listando, mas a hibernação desligada no PC, também não.
    capabilities = await hello_capabilities(monkeypatch, listed, hibernation=False)
    assert "pc.power.v2" in capabilities
    assert "pc.power.hibernate.v1" not in capabilities


async def test_the_hello_declares_now_playing_and_clipboard_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "pc.key.v2"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    assert "pc.media.state.v1" not in capabilities
    assert "pc.clipboard.v1" not in capabilities

    listed = older_api | {"pc.media.state.v1", "pc.clipboard.v1"}
    capabilities = await hello_capabilities(monkeypatch, listed)
    assert "pc.media.state.v1" in capabilities
    assert "pc.clipboard.v1" in capabilities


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


def hold_agent_message(
    monkeypatch: pytest.MonkeyPatch,
    held: Callable[[dict[str, Any]], bool],
    limit: float = 10.0,
) -> asyncio.Event:
    """Segura no agente o envio das mensagens `held` até o evento devolvido abrir.

    Imita a máquina carregada sem relógio de parede: a mensagem só sai quando o teste deixa, depois
    de qualquer prazo fixo que o servidor falso desse a ela.
    Se o evento não abre em `limit` segundos,
    o envio falha com uma mensagem clara em vez de travar a execução."""
    gate = asyncio.Event()
    original = ClientConnection.send

    async def send(self: ClientConnection, message: Any, *args: Any, **kwargs: Any) -> None:
        if isinstance(message, str) and held(json.loads(message)):
            try:
                async with asyncio.timeout(limit):
                    await gate.wait()
            except TimeoutError:
                raise AssertionError(f"held message never released: {message[:80]}") from None
        await original(self, message, *args, **kwargs)

    monkeypatch.setattr(ClientConnection, "send", send)
    return gate


def open_when_the_server_reads(
    monkeypatch: pytest.MonkeyPatch,
    gate: asyncio.Event,
    after: Callable[[dict[str, Any]], bool] | None = None,
) -> None:
    """Abre `gate` quando o servidor falso lê a mensagem `after` (sem ela: assim que ele pede para
    ler). Um roteiro que só lê depois de fechar a conexão nunca recebe o que ficou segurado."""
    original = ServerConnection.recv

    async def recv(self: ServerConnection, *args: Any, **kwargs: Any) -> Any:
        if after is None:
            gate.set()
        raw = await original(self, *args, **kwargs)
        if after is not None and isinstance(raw, str) and after(json.loads(raw)):
            gate.set()
        return raw

    monkeypatch.setattr(ServerConnection, "recv", recv)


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


async def test_the_hello_declares_the_handover_capability_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2"})
    # Sem ela a API fecharia a antiga com 4409 e não 4410 (que só quem a declara entende).
    assert "agent.handover.v1" not in await hello_capabilities(
        monkeypatch, older_api, handover=True
    )
    listed = older_api | {"agent.handover.v1"}
    assert "agent.handover.v1" in await hello_capabilities(monkeypatch, listed, handover=True)
    # Com a passagem desligada (o padrão) nem a declara, mesmo com a API a listando.
    assert "agent.handover.v1" not in await hello_capabilities(monkeypatch, listed)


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


async def test_the_api_confirmation_reaches_the_outcomes_waiting_for_it() -> None:
    from uniover_agent.composition.connection import _power_outcome_notices  # noqa: PLC0415
    from uniover_agent.core import Command  # noqa: PLC0415

    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None and pc.power_outcomes is not None
    pc.power_outcomes.bind_enabled(lambda: True)
    pc.power_outcomes.bind_acks(lambda: True)
    countdown = "0192f1e4-0000-7000-8000-0000000000c4"
    pc.power_outcomes.report(countdown, "SHUTDOWN", "cancelled")
    await pc.power_outcomes.flush()
    (acked,) = _power_outcome_notices(pc).values()
    acked(
        Command("a1", "pc.power.outcome.ack.v1", {"countdownId": countdown, "outcome": "cancelled"})
    )
    await pc.power_outcomes.after_hello()
    assert len([m for m in transport.sent if m["type"] == "pc.power.outcome.v1"]) == 1
    assert _power_outcome_notices(None) == {}
