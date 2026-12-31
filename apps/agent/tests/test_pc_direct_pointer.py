"""Pointer and scroll totals on the direct channel."""

import time

from uniover_agent.ports import POINTER_CHANNEL

from .support_pc_direct import SESSION, Lab, ptr, settle
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# ---- ponteiro ----------------------------------------------------------------------------------


async def test_pointer_totals_become_relative_moves_and_survive_a_lost_message(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(POINTER_CHANNEL, ptr(1, 10, 5))
    peer.phone(POINTER_CHANNEL, ptr(3, 30, 5))  # a 2 se perdeu: o total traz a soma
    await settle()

    assert lab.pc.calls == [("move", 10, 5), ("move", 20, 0)]


async def test_a_late_or_repeated_pointer_message_is_ignored(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(POINTER_CHANNEL, ptr(2, 20))
    peer.phone(POINTER_CHANNEL, ptr(1, 10))  # chegou depois de uma mais nova
    peer.phone(POINTER_CHANNEL, ptr(2, 20))  # repetida
    await settle()

    assert lab.pc.calls == [("move", 20, 0)]


async def test_scroll_totals_are_applied_and_a_huge_jump_is_split_by_the_contract_limits(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    peer.phone(POINTER_CHANNEL, ptr(1, 5000, 0, 0, -240))
    await settle()

    assert lab.pc.calls == [
        ("move", 2000, 0),
        ("scroll", 0, -240),
        ("move", 2000, 0),
        ("move", 1000, 0),
    ]


async def test_a_still_pointer_sends_nothing_but_a_heartbeat_keeps_the_hold_alive(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(POINTER_CHANNEL, ptr(1, 0))
    peer.phone(POINTER_CHANNEL, ptr(2, 0, hb=1))
    await settle()

    assert lab.pc.calls == [("move", 0, 0)]


async def test_a_pointer_message_that_is_not_an_integer_is_a_violation_not_a_move(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(POINTER_CHANNEL, {"k": "ptr", "s": 1, "x": "10", "y": 0, "w": 0, "h": 0})
    peer.phone(POINTER_CHANNEL, {"k": "ptr", "s": True, "x": 1, "y": 0, "w": 0, "h": 0})
    await settle()

    assert lab.pc.calls == []


async def test_the_pointer_channel_answers_pings_and_keeps_the_rtt_for_the_summary(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    now_ms = int(time.time() * 1000)
    peer.phone(POINTER_CHANNEL, {"k": "ping", "n": 7, "t": now_ms, "r": 12})
    await settle()

    assert (POINTER_CHANNEL, {"k": "pong", "n": 7, "c": True}) in peer.sent
    await lab.service.close(SESSION)
    # O resumo vai ao diagnóstico em faixas fixas, sem identificador, endereço nem número exato.
    [(kind, severity, detail)] = lab.records
    assert (kind, severity) == ("pc.direct_closed", "info")
    assert "abaixo de 30 ms" in detail
    assert SESSION not in detail
