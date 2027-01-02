"""Como a estimativa de idade se forma, sem depender dos relógios do PC."""

import pytest

from uniover_agent.core import Command, ResultStatus
from uniover_agent.core.pc.freshness import EXPIRED

from .support_pc_freshness import Lab


async def test_with_an_empty_window_the_age_is_unknown_and_the_command_is_accepted() -> None:
    lab = Lab(seeded=False)
    assert lab.clock.offset is None
    assert (await lab.run("pc.key.v1", {"key": "A"}, 0.5))[0] == "ok"
    # Sem referência não se recusa por idade: a API já não segura comando durante a reconexão.
    assert (await lab.run("pc.key.v1", {"key": "B"}, 25.0))[0] == "ok"
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 25.0))[0] == "ok"
    assert [call[0] for call in lab.pc.calls] == ["key", "key", "move"]


@pytest.mark.parametrize("pc_ahead", [3.0, 60.0, -30.0])
async def test_with_a_confirmed_estimate_the_pc_wall_clock_does_not_matter(pc_ahead: float) -> None:
    lab = Lab(pc_ahead=pc_ahead)  # semeado: a estimativa existe
    assert lab.clock.offset is not None
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert (await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 0.5))[0] == "ok"
    # Pelo relógio de parede um comando de 10 s e outro de 0,5 s seriam indistinguíveis aqui.
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_a_single_beat_is_not_enough_to_make_an_estimate() -> None:
    lab = Lab(seeded=False)
    lab.heartbeat(0.2)
    assert lab.clock.offset is None
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 30.0))[0] == "ok"


async def test_a_bad_first_beat_does_not_become_the_reference() -> None:
    lab = Lab(seeded=False)
    lab.heartbeat(-30.0)  # o primeiro batimento tem um carimbo 30 s no futuro
    lab.heartbeat(0.2)  # o segundo não concorda com o primeiro: nenhum dos dois vale ainda
    assert lab.clock.offset is None
    lab.heartbeat(0.2)  # este concorda com o segundo
    assert lab.clock.offset is not None
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_two_beats_that_agree_within_the_margin_confirm_the_estimate() -> None:
    lab = Lab(seeded=False)
    lab.heartbeat(0.2)
    lab.heartbeat(0.5)
    assert lab.clock.offset is not None
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_a_command_never_seeds_the_estimate() -> None:
    lab = Lab(seeded=False)
    await lab.run("pc.key.v1", {"key": "A"}, 0.5)
    await lab.run("pc.key.v1", {"key": "B"}, 25.0)
    assert lab.clock.offset is None  # só o batimento da API a inaugura


async def test_a_command_without_a_usable_timestamp_runs_as_it_arrived() -> None:
    lab = Lab()
    lab.heartbeat()
    assert (await lab.run("pc.key.v1", {"key": "A"}, None))[0] == "ok"
    bad = Command("2", "pc.key.v1", {"key": "B"}, sent_at="ontem")
    naive = Command("3", "pc.key.v1", {"key": "C"}, sent_at="2020-01-01T00:00:00")
    assert (await lab.handlers["pc.key.v1"](bad)).status is ResultStatus.OK
    assert (await lab.handlers["pc.key.v1"](naive)).status is ResultStatus.OK
    assert [call[1] for call in lab.pc.calls] == ["A", "B", "C"]


@pytest.mark.parametrize("pc_ahead", [3.0, 60.0, -30.0])
async def test_a_pc_clock_that_is_off_does_not_kill_the_pointer_or_the_clicks(
    pc_ahead: float,
) -> None:
    lab = Lab(pc_ahead=pc_ahead)
    lab.heartbeat(0.2)
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 0.4))[0] == "ok"
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.6))[0] == "ok"
    assert (await lab.run("pc.key.v1", {"key": "A"}, 1.0))[0] == "ok"
    assert [call[0] for call in lab.pc.calls] == ["move", "click", "key"]


@pytest.mark.parametrize("pc_ahead", [3.0, 60.0, -30.0])
async def test_a_command_really_delivered_late_is_rejected_whatever_the_pc_clock(
    pc_ahead: float,
) -> None:
    lab = Lab(pc_ahead=pc_ahead)
    lab.heartbeat(0.2)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    # Chegou 10 s mais tarde que os demais, com a mesma diferença de relógio.
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.5) == ("rejected", EXPIRED)
    assert lab.pc.calls == [("click", "LEFT", "CLICK")]


@pytest.mark.parametrize("mono_origin", [0.0, 123456.0, -50.0])
async def test_the_origin_of_the_monotonic_clock_does_not_matter(mono_origin: float) -> None:
    lab = Lab(mono_origin=mono_origin)
    lab.heartbeat(0.2)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 9.0) == ("rejected", EXPIRED)


async def test_the_pc_wall_clock_jumping_forward_mid_session_changes_nothing() -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    before = lab.clock.offset
    lab.elapsed = 10
    lab.pc_ahead = 60.0  # alguém acertou o relógio do PC 60 s para a frente
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 0.3))[0] == "ok"
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert lab.clock.offset == before
    # A idade continua certa: um comando entregue tarde de verdade segue sendo recusado.
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)
    assert [call[0] for call in lab.pc.calls] == ["move", "click"]


async def test_the_pc_wall_clock_jumping_backward_changes_nothing_either() -> None:
    lab = Lab(pc_ahead=40.0)
    lab.heartbeat(0.2)
    lab.elapsed = 10
    lab.pc_ahead = -40.0
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)
