"""PC control composition: what gets built and declared."""

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.composition.connection import build_handler
from uniover_agent.composition.pc import build_pc
from uniover_agent.config import Settings
from uniover_agent.core import Command
from uniover_agent.ports.pc import PcUnsupported

from .support import FakeAudio
from .support_pc_composition import FakeInput, FakeLauncher, FakePower, parts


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
