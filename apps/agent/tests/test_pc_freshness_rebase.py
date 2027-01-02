"""Quando a estimativa é refeita: suspensão, saltos do relógio da API e batimentos atípicos."""

import pytest

from uniover_agent.core.pc.freshness import EXPIRED

from .support_pc_freshness import Lab


async def test_after_a_long_suspend_with_the_monotonic_counting_the_window_is_empty() -> None:
    lab = Lab()
    lab.suspend(3600, monotonic_counts=True)
    assert lab.clock.offset is None  # as amostras saíram da janela
    # O primeiro comando depois de acordar vale como chegou, ainda que o `ts` seja de 25 s atrás.
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 25.0))[0] == "ok"
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    lab.beats(2)
    assert (await lab.run("pc.click.v1", {"button": "RIGHT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 12.0) == ("rejected", EXPIRED)


async def test_after_a_suspend_where_the_monotonic_stops_three_heartbeats_rebase_the_estimate() -> (
    None
):
    lab = Lab()
    lab.heartbeat(0.2)
    lab.suspend(3600, monotonic_counts=False)
    # A API andou uma hora que o monotônico não viu: os batimentos saem MUITO abaixo do mínimo.
    lab.beats(2)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    lab.beats(1)  # o terceiro seguido refaz a estimativa
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 12.0) == ("rejected", EXPIRED)


async def test_the_estimate_follows_the_api_clock_once_old_samples_leave_the_window() -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    first = lab.clock.offset
    assert first is not None
    lab.elapsed = 400  # fora da janela de 5 minutos
    lab.drift = 7.0  # o relógio da API ficou 7 s para trás do monotônico do agente
    lab.heartbeat(0.2)
    lab.heartbeat(0.2)  # dois batimentos que concordam inauguram a estimativa
    assert lab.clock.offset == pytest.approx(first + 7.0)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"


async def test_when_the_api_clock_steps_back_commands_are_accepted_again_after_three_beats() -> (
    None
):
    lab = Lab()
    lab.beats(2)
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 0.3))[0] == "ok"
    lab.api_step = 6.0  # o relógio da API recuou 6 s
    lab.beats(1)
    # O mínimo antigo ainda vale: tudo parece 6 s mais velho.
    assert await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 0.3) == ("rejected", EXPIRED)
    assert await lab.run("pc.click.v1", {"button": "LEFT"}, 1.5) == ("rejected", EXPIRED)
    lab.beats(1)
    assert await lab.run("pc.click.v1", {"button": "LEFT"}, 1.5) == ("rejected", EXPIRED)
    lab.beats(1)  # o terceiro seguido
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 0.3))[0] == "ok"
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 1.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_a_slow_beat_now_and_then_does_not_move_the_estimate() -> None:
    lab = Lab()
    lab.beats(1)
    base = lab.clock.offset
    for in_flight in (3.0, 3.0, 0.2, 3.0, 3.0, 0.2):  # nunca três seguidos
        lab.beats(1, in_flight)
    assert lab.clock.offset == pytest.approx(base)


async def test_a_single_future_stamped_beat_does_not_make_later_commands_look_old() -> None:
    lab = Lab()
    lab.beats(2)
    base = lab.clock.offset
    lab.heartbeat(-30.0)  # um carimbo 30 s no futuro
    assert lab.clock.offset == pytest.approx(base)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    # Nem cinco minutos depois: sem o envenenamento, a idade segue certa.
    lab.beats(10)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_late_beats_delivered_in_one_burst_count_as_one_and_do_not_rebase() -> None:
    lab = Lab()
    lab.beats(2)
    base = lab.clock.offset
    assert base is not None
    # O agente voltou de uma parada: o socket entrega de uma vez os batimentos represados.
    lab.elapsed += 90.0
    for in_flight in (70.0, 50.0, 30.0, 10.0):
        lab.heartbeat(in_flight)
    assert lab.clock.offset == pytest.approx(base)
    assert await lab.run("pc.click.v1", {"button": "LEFT"}, 20.0) == ("rejected", EXPIRED)
    # Batimentos espaçados, todos altos, ainda refazem a estimativa (o relógio da API recuou).
    lab.beats(3, in_flight=6.0)
    assert lab.clock.offset == pytest.approx(base + 5.8)


async def test_a_real_forward_step_of_the_api_clock_is_followed_after_three_beats() -> None:
    lab = Lab()
    lab.beats(2)
    lab.api_step = -30.0  # a API avançou 30 s: os carimbos passam a vir 30 s à frente
    lab.beats(3)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_a_small_api_clock_step_back_is_rebased_after_three_beats() -> None:
    lab = Lab()
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 1.2))[0] == "ok"
    lab.api_step = 4.5  # o relógio da API recuou 4,5 s
    lab.beats(1)
    assert await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 1.2) == ("rejected", EXPIRED)
    lab.beats(1)
    assert await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 1.2) == ("rejected", EXPIRED)
    lab.beats(1)  # o terceiro seguido refaz a estimativa
    assert (await lab.run("pc.pointer.v1", {"dx": 5, "dy": 5}, 1.2))[0] == "ok"
    assert await lab.run("pc.click.v1", {"button": "RIGHT"}, 10.0) == ("rejected", EXPIRED)


async def test_an_old_outlier_streak_does_not_survive_an_empty_window() -> None:
    lab = Lab()
    lab.api_step = 4.0
    lab.beats(2)  # duas fora do esperado: falta uma para refazer a estimativa
    lab.suspend(3600, monotonic_counts=True)  # a janela esvazia
    assert lab.clock.offset is None
    lab.beats(2)  # dois batimentos que concordam (com a API 4 s atrás) confirmam de novo
    confirmed = lab.clock.offset
    assert confirmed is not None
    lab.api_step = 8.0
    lab.beats(1)  # UM batimento fora do esperado: com a sequência velha, seriam três
    assert lab.clock.offset == pytest.approx(confirmed)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
