"""O que vence e o que não vence: a validade de cada comando do PC."""

import pytest

from uniover_agent.core import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.freshness import EXPIRED

from .support_pc_freshness import Lab


async def test_only_a_command_that_runs_counts_as_use_of_the_pc() -> None:
    lab = Lab()
    assert lab.use.seconds_since_use() is None  # nada foi controlado desde que o agente subiu
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)
    assert lab.use.seconds_since_use() is None, "recusado por idade: não chegou ao adaptador"

    assert (await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 0.5))[0] == "ok"
    lab.elapsed += 40
    assert lab.use.seconds_since_use() == pytest.approx(40)
    assert (await lab.run("pc.key.v1", {"key": "A"}, 0.5))[0] == "ok"
    assert lab.use.seconds_since_use() == pytest.approx(0)


async def test_a_fresh_command_runs() -> None:
    lab = Lab()
    lab.heartbeat()
    assert await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5) == ("ok", "")
    assert lab.pc.calls == [("click", "LEFT", "CLICK")]


@pytest.mark.parametrize(
    ("handler", "body"),
    [
        ("pc.click.v1", {"button": "LEFT"}),
        ("pc.click.v1", {"button": "LEFT", "action": "DOWN"}),
        ("pc.key.v1", {"key": "ENTER"}),
        ("pc.text.v1", {"text": "oi"}),
        ("pc.media.v1", {"action": "MUTE"}),
        ("pc.pointer.zoom.v1", {"steps": 2}),
        ("pc.volume.v1", {"level": 10}),
        ("pc.app.launch.v1", {"appId": "notas"}),
    ],
)
async def test_a_stale_command_is_rejected_as_expired_and_never_executed(
    handler: str, body: dict[str, object]
) -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    assert await lab.run(handler, body, 6.5) == ("rejected", EXPIRED)
    assert lab.pc.calls == []
    assert lab.audio.calls == []
    assert lab.launcher.opened == []


async def test_a_stale_up_is_still_executed_because_letting_go_is_always_safe() -> None:
    lab = Lab()
    lab.heartbeat()
    status = await lab.run("pc.click.v1", {"button": "LEFT", "action": "UP"}, 60)
    assert status == ("ok", "")
    assert lab.pc.calls == [("click", "LEFT", "UP")]


async def test_a_stale_key_up_is_still_executed_so_a_held_modifier_is_never_stuck() -> None:
    lab = Lab()
    lab.heartbeat()
    status = await lab.run("pc.key.v2", {"key": "ALT", "action": "UP"}, 60)
    assert status == ("ok", "")
    assert lab.pc.calls == [("key", "ALT", (), 1, "UP")]


async def test_a_stale_key_v2_that_presses_or_holds_is_rejected_as_expired() -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    assert await lab.run("pc.key.v2", {"key": "BACKSPACE", "repeat": 9}, 6.5) == (
        "rejected",
        EXPIRED,
    )
    assert await lab.run("pc.key.v2", {"key": "ALT", "action": "DOWN"}, 6.5) == (
        "rejected",
        EXPIRED,
    )
    assert lab.pc.calls == []


async def test_a_stale_pointer_is_dropped_without_a_word(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    with caplog.at_level("DEBUG"):
        assert await lab.run("pc.pointer.v1", {"dx": 900, "dy": 0}, 8) == ("rejected", EXPIRED)
        assert (await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 0.3))[0] == "ok"
    assert lab.pc.calls == [("move", 1, 1)]
    assert caplog.text == ""
    assert lab.refusals == []  # o movimento não vai ao diagnóstico


async def test_a_pointer_move_that_arrives_a_few_seconds_late_is_still_applied() -> None:
    # Decisão do dono: o movimento é relativo, então o deslocamento descartado não volta (o dedo
    # andou e o cursor ficou para trás). Só o que passa de 5 s é descartado.
    lab = Lab()
    lab.heartbeat(0.2)
    assert (await lab.run("pc.pointer.v1", {"dx": 40, "dy": 0}, 3.5))[0] == "ok"
    assert (await lab.run("pc.pointer.v1", {"dx": 7, "dy": 0}, 4.5))[0] == "ok"
    assert await lab.run("pc.pointer.v1", {"dx": 9, "dy": 0}, 6.0) == ("rejected", EXPIRED)
    assert lab.pc.calls == [("move", 40, 0), ("move", 7, 0)]


async def test_power_has_its_own_longer_validity() -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    assert await lab.run("pc.power.v1", {"action": "LOCK"}, 10.2) == ("ok", "")
    assert await lab.run("pc.power.v1", {"action": "SHUTDOWN"}, 16.2) == ("rejected", EXPIRED)
    assert lab.power.calls == ["lock"]
    # A v2 tem a mesma validade: um reinício pedido muito antes não é executado.
    assert await lab.run("pc.power.v2", {"action": "RESTART"}, 16.2) == ("rejected", EXPIRED)
    assert await lab.run("pc.power.v2", {"action": "MONITOR_OFF"}, 10.2) == ("ok", "")
    assert lab.power.calls == ["lock", "monitor_off"]
    # Dez segundos de idade já vencem uma tecla, mas não a energia.
    assert (await lab.run("pc.key.v1", {"key": "A"}, 10.2))[1] == EXPIRED


async def test_cancelling_a_shutdown_never_expires() -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    assert await lab.run("pc.power.v1", {"action": "CANCEL_SHUTDOWN"}, 300) == ("ok", "")
    assert lab.power.calls == ["cancel"]


async def test_an_edit_with_nothing_to_do_is_refused_not_reported_as_done() -> None:
    lab = Lab()
    assert await lab.run("pc.text.v2", {}, 0.5) == ("rejected", "invalid_message")
    assert await lab.run("pc.text.v2", {"text": ""}, 0.5) == ("rejected", "invalid_message")
    assert lab.pc.calls == []
    assert (await lab.run("pc.text.v2", {"key": "ENTER"}, 0.5))[0] == "ok"


async def test_the_commands_that_return_data_expire_like_a_key() -> None:
    # A troca da área de transferência pedida muito antes não acontece: o texto colado depois iria
    # para onde a pessoa já não está olhando.
    ran: list[str] = []

    async def writes(command: Command) -> CommandResult:
        ran.append(command.type)
        return CommandResult(command.id, ResultStatus.OK)

    lab = Lab(extra={"pc.clipboard.set.v1": writes})
    assert await lab.run("pc.clipboard.set.v1", {"text": "x"}, 10.2) == ("rejected", EXPIRED)
    assert ran == []
    assert await lab.run("pc.clipboard.set.v1", {"text": "x"}, 0.3) == ("ok", "")
    assert ran == ["pc.clipboard.set.v1"]
