"""Limites de entrada do canal direto: ritmo, soltura, relógio, idade e tetos de teclas e texto."""

import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support_pc_direct import Lab, settle


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


# soltar não paga o limite de entrada


async def test_releasing_is_exempt_from_the_input_rate_like_it_is_from_the_age() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=2))
    try:
        peer = await lab.open_authenticated()
        for n in range(4):
            peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, f"m{n}"))
        for n in range(6):
            action = {"button": "LEFT", "action": "UP"}
            peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", action, f"u{n}"))
            peer.phone(
                INPUT_CHANNEL, lab.command("pc.key.v2", {"key": "ALT", "action": "UP"}, f"k{n}")
            )
        await settle()

        acks = {a["i"]: a for a in peer.acks()}
        assert [acks[f"m{n}"]["ok"] for n in range(4)] == [True, True, False, False]
        assert all(acks[f"u{n}"]["ok"] and acks[f"k{n}"]["ok"] for n in range(6))
    finally:
        await lab.aclose()


# `ts` obrigatório e escala de relógio antes de aceitar entrada


async def test_a_command_without_ts_is_refused(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    command = lab.command("pc.media.v1", {"action": "MUTE"})
    del command["ts"]
    peer.phone(INPUT_CHANNEL, command)
    command2 = lab.command("pc.media.v1", {"action": "MUTE"}, "c2")
    command2["ts"] = "agora"
    peer.phone(INPUT_CHANNEL, command2)
    await settle()

    assert lab.pc.calls == []
    assert [a["c"] for a in peer.acks()] == ["invalid_message", "invalid_message"]


async def test_input_waits_for_the_clock_scale_but_a_release_always_passes(lab: Lab) -> None:
    peer = await lab.open_authenticated(clock=False)
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}, "c"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "u"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", {"key": "ALT", "action": "UP"}, "k"))
    await settle()

    acks = {a["i"]: a for a in peer.acks()}
    assert acks["m"] == {"k": "ack", "i": "m", "ok": False, "c": "not_ready"}
    assert acks["c"]["c"] == "not_ready"
    assert acks["u"]["ok"] and acks["k"]["ok"]
    assert lab.pc.calls == [("click", "LEFT", "UP"), ("key", "ALT", (), 1, "UP")]


async def test_the_scale_exists_after_two_pings_that_agree_and_the_pong_says_so(lab: Lab) -> None:
    peer = await lab.open_authenticated(clock=False)
    now_ms = int(time.time() * 1000)
    peer.phone(POINTER_CHANNEL, {"k": "ping", "n": 1, "t": now_ms})
    await settle()
    first = [m for c, m in peer.sent if m.get("k") == "pong"][-1]
    peer.phone(POINTER_CHANNEL, {"k": "ping", "n": 2, "t": now_ms + 20})
    await settle()
    second = [m for c, m in peer.sent if m.get("k") == "pong"][-1]

    assert (first["n"], first["c"]) == (1, False)
    assert (second["n"], second["c"]) == (2, True)


async def test_the_stamp_keeps_the_handlers_age_check_alive(lab: Lab) -> None:
    from datetime import datetime

    now = datetime.fromisoformat(lab.service._stamp(0.0))
    older = datetime.fromisoformat(lab.service._stamp(3.0))

    assert 2.9 < (now - older).total_seconds() < 3.1


async def test_a_command_near_the_age_limit_passes_both_age_checks() -> None:
    # Com a escala da API firmada, o `ts` carimbado leva a idade medida no canal: o handler a confere também.
    lab = Lab()
    try:
        api_now = datetime.now(UTC)
        for _ in range(2):  # dois batimentos da API que concordam (como `api.keepalive.v1`)
            lab.api_clock.observe(api_now.isoformat(timespec="milliseconds").replace("+00:00", "Z"))
        peer = await lab.open_authenticated()
        command = lab.command("pc.media.v1", {"action": "MUTE"})
        # Idade de 4 s no canal: dentro do limite (5 s) do canal e do handler.
        command["ts"] = int(time.time() * 1000) - 4000
        peer.phone(INPUT_CHANNEL, command)
        await settle()
        assert ("media", "MUTE", 1) in lab.pc.calls
    finally:
        await lab.aclose()


# teto das teclas (repeat conta) e do texto


async def test_repeat_counts_every_press_against_the_press_budget() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=1000))
    try:
        peer = await lab.open_authenticated()
        # O balde cheio comporta 250 apertos de uma vez (5 x 50); o sexto pedido passa do que há.
        for n in range(6):
            body = {"key": "BACKSPACE", "repeat": 50}
            peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", body, f"r{n}"))
        await settle()

        acks = {a["i"]: a for a in peer.acks()}
        assert [acks[f"r{n}"]["ok"] for n in range(6)] == [True] * 5 + [False]
        assert acks["r5"]["c"] == "rate_limited"
    finally:
        await lab.aclose()


async def test_an_edit_counts_every_backspace_and_the_final_key_against_the_press_budget() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=1000))
    try:
        peer = await lab.open_authenticated()
        for n in range(6):
            body = {"erase": 49, "text": "x", "key": "ENTER"}  # 50 apertos cada
            peer.phone(INPUT_CHANNEL, lab.command("pc.text.v2", body, f"e{n}"))
        await settle()

        acks = {a["i"]: a for a in peer.acks()}
        assert [acks[f"e{n}"]["ok"] for n in range(6)] == [True] * 5 + [False]
        assert acks["e5"]["c"] == "rate_limited"
    finally:
        await lab.aclose()


async def test_text_is_capped_in_characters_per_second() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_text_chars_per_second=10))
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.text.v1", {"text": "12345678"}, "t1"))
        peer.phone(INPUT_CHANNEL, lab.command("pc.text.v1", {"text": "12345678"}, "t2"))
        await settle()

        acks = {a["i"]: a for a in peer.acks()}
        assert acks["t1"]["ok"] and acks["t2"] == {
            "k": "ack",
            "i": "t2",
            "ok": False,
            "c": "rate_limited",
        }
        assert lab.pc.calls == [("text", "12345678")]
    finally:
        await lab.aclose()
