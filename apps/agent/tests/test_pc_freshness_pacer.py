"""A validade é conferida de novo depois da espera do intervalo do duplo clique."""

import pytest

from uniover_agent.core.pc.freshness import EXPIRED

from .support_pc_freshness import Lab


async def test_a_click_that_ages_out_while_waiting_for_its_gap_is_not_sent() -> None:
    lab = Lab(paced=True)
    assert await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5) == ("ok", "")
    # Chegou com 4,9 s de idade (vale) e a espera de 400 ms o leva a 5,3 s: passou da validade.
    status = await lab.run("pc.click.v2", {"button": "LEFT", "gapMs": 400}, 5.1)
    assert status == ("rejected", EXPIRED)
    assert lab.sleeps == [0.4], "esperou, e só depois conferiu de novo"
    assert lab.pc.calls == [("click", "LEFT", "CLICK")], "o segundo clique nunca saiu"
    # Como toda recusa por idade, esta alimenta o aviso de relógio (idade medida depois da espera).
    assert len(lab.refusals) == 1
    assert lab.refusals[0] == pytest.approx(5.1 - 0.2 + 0.4)


async def test_a_click_already_expired_does_not_wait_at_all() -> None:
    lab = Lab(paced=True)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v2", {"button": "LEFT", "gapMs": 400}, 10.0) == (
        "rejected",
        EXPIRED,
    )
    assert lab.sleeps == []


async def test_a_click_that_is_still_fresh_after_the_wait_goes_out() -> None:
    lab = Lab(paced=True)
    assert (await lab.run("pc.click.v1", {"button": "LEFT"}, 0.5))[0] == "ok"
    assert await lab.run("pc.click.v2", {"button": "LEFT", "gapMs": 150}, 1.0) == ("ok", "")
    assert lab.sleeps == [0.15]
    assert lab.pc.calls == [("click", "LEFT", "CLICK"), ("click", "LEFT", "CLICK")]
