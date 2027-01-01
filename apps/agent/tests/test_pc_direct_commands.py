"""Canal direto do controle do PC: comandos, recusas, ordem com o ponteiro e limites da entrada."""

import json
import logging
import time
from collections.abc import AsyncIterator
from typing import Any

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support_pc_direct import SESSION, TOKEN, Lab, ptr, settle


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


# ---- comandos ----------------------------------------------------------------------------------


async def test_a_click_runs_through_the_same_handlers_and_is_acknowledged(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}))
    await settle()

    assert lab.pc.calls == [("click", "LEFT", "DOWN")]
    assert peer.acks() == [{"k": "ack", "i": "c1", "ok": True}]
    # Nada do canal direto vai para a API: nem o resultado do comando.
    assert [m["type"] for m in lab.transport.sent] == []


async def test_the_pointer_snapshot_of_a_command_is_applied_before_it(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    command = lab.command("pc.click.v1", {"button": "LEFT"})
    command["p"] = {"s": 4, "x": 40, "y": -3, "w": 0, "h": 0}
    peer.phone(INPUT_CHANNEL, command)  # o canal do ponteiro ainda não entregou nada
    peer.phone(POINTER_CHANNEL, ptr(4, 40, -3))  # chega depois: já aplicado, não repete
    await settle()

    assert lab.pc.calls == [("move", 40, -3), ("click", "LEFT", "CLICK")]


async def test_commands_keep_their_order_with_the_pointer(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(POINTER_CHANNEL, ptr(1, 10))
    down = lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}, "d")
    down["p"] = {"s": 1, "x": 10, "y": 0, "w": 0, "h": 0}
    peer.phone(INPUT_CHANNEL, down)
    peer.phone(POINTER_CHANNEL, ptr(2, 25))
    up = lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "u")
    up["p"] = {"s": 2, "x": 25, "y": 0, "w": 0, "h": 0}
    peer.phone(INPUT_CHANNEL, up)
    await settle()

    assert lab.pc.calls == [
        ("move", 10, 0),
        ("click", "LEFT", "DOWN"),
        ("move", 15, 0),
        ("click", "LEFT", "UP"),
    ]


@pytest.mark.parametrize(
    ("message_type", "body", "code"),
    [
        ("pc.power.v1", {"action": "SHUTDOWN"}, "not_allowed"),
        ("pc.app.launch.v1", {"appId": "x"}, "not_allowed"),
        ("tv.key.v1", {"key": "POWER"}, "not_allowed"),
        ("pc.click.v1", {"button": "X"}, "invalid_message"),
        ("pc.key.v1", {"key": "A", "modifiers": ["CTRL", "CTRL"]}, "invalid_message"),
        ("pc.text.v1", {"text": ""}, "invalid_message"),
        ("pc.text.v2", {}, "invalid_message"),
        ("pc.text.v2", {"erase": 0, "text": "a"}, "invalid_message"),
        ("pc.text.v2", {"text": "a", "key": "ESCAPE"}, "invalid_message"),
        ("pc.click.v2", {"button": "LEFT", "modifiers": ["WIN"]}, "invalid_message"),
        (
            "pc.click.v2",
            {"button": "LEFT", "action": "DOWN", "modifiers": ["CTRL"]},
            "invalid_message",
        ),
        ("pc.click.v2", {"button": "LEFT", "gapMs": 401}, "invalid_message"),
        ("pc.click.v1", {"button": "LEFT", "owner": True}, "invalid_message"),
        ("pc.click.v2", {"button": "LEFT", "gapMs": 1, "owner": True}, "invalid_message"),
        ("pc.key.v1", {"key": "A", "owner": True}, "invalid_message"),
        ("pc.key.v2", {"key": "TAB", "repeat": 2, "owner": True}, "invalid_message"),
        ("pc.text.v1", {"text": "a", "owner": True}, "invalid_message"),
        ("pc.text.v2", {"text": "a", "owner": True}, "invalid_message"),
        ("pc.text.v3", {"text": "a", "owner": True}, "invalid_message"),
        ("pc.pointer.zoom.v1", {"steps": 1, "owner": True}, "invalid_message"),
    ],
)
async def test_what_the_cloud_would_refuse_is_refused_here_too(
    lab: Lab, message_type: str, body: dict[str, Any], code: str
) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command(message_type, body))
    await settle()

    assert lab.pc.calls == []
    assert peer.acks() == [{"k": "ack", "i": "c1", "ok": False, "c": code}]


async def test_text_keys_media_and_the_v2_key_all_go_through(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v1", {"text": "olá"}, "t"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.key.v1", {"key": "ENTER"}, "k1"))
    peer.phone(
        INPUT_CHANNEL,
        lab.command("pc.key.v2", {"key": "TAB", "modifiers": ["ALT"], "repeat": 3}, "k2"),
    )
    peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", {"key": "ALT", "action": "DOWN"}, "k3"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", {"key": "ALT", "action": "UP"}, "k4"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m"))
    await settle()

    assert lab.pc.calls == [
        ("text", "olá"),
        ("key", "ENTER", (), 1, "PRESS"),
        ("key", "TAB", ("ALT",), 3, "PRESS"),
        ("key", "ALT", (), 1, "DOWN"),
        ("key", "ALT", (), 1, "UP"),
        ("media", "MUTE", 1),
    ]
    assert [a["i"] for a in peer.acks()] == ["t", "k1", "k2", "k3", "k4", "m"]
    assert all(a["ok"] for a in peer.acks())


async def test_the_v2_text_and_click_go_through_the_channel_like_the_cloud(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(
        INPUT_CHANNEL,
        lab.command("pc.text.v2", {"erase": 3, "text": "olá", "key": "ENTER"}, "t"),
    )
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v2", {"erase": 5}, "e"))
    peer.phone(
        INPUT_CHANNEL,
        lab.command("pc.click.v2", {"button": "LEFT", "modifiers": ["CTRL"], "gapMs": 0}, "c1"),
    )
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v2", {"button": "LEFT", "gapMs": 0}, "c2"))
    await settle()

    assert lab.pc.calls == [
        ("edit", 3, "olá", "ENTER"),
        ("edit", 5, "", None),
        ("click", "LEFT", "CLICK", ("CTRL",)),
        ("click", "LEFT", "CLICK"),
    ]
    assert [a["i"] for a in peer.acks()] == ["t", "e", "c1", "c2"]
    assert all(a["ok"] for a in peer.acks())


async def test_an_old_command_expires_by_the_age_the_phone_clock_shows_but_an_up_never_does(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    now_ms = int(time.time() * 1000)
    for n in (1, 2):  # dois pings que concordam firmam a escala de relógio do app
        peer.phone(POINTER_CHANNEL, {"k": "ping", "n": n, "t": now_ms})
    old = now_ms - 10_000
    stale_click = lab.command("pc.click.v1", {"button": "LEFT"}, "old")
    stale_click["ts"] = old
    stale_key = lab.command("pc.key.v2", {"key": "ALT", "action": "UP"}, "up")
    stale_key["ts"] = old
    stale_release = lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "up2")
    stale_release["ts"] = old
    for message in (stale_click, stale_key, stale_release):
        peer.phone(INPUT_CHANNEL, message)
    await settle()

    assert lab.pc.calls == [("key", "ALT", (), 1, "UP"), ("click", "LEFT", "UP")]
    acks = {a["i"]: a for a in peer.acks()}
    assert acks["old"] == {"k": "ack", "i": "old", "ok": False, "c": "expired"}
    assert acks["up"]["ok"] and acks["up2"]["ok"]


async def test_the_typed_text_never_reaches_the_log(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v1", {"text": "senha-secreta-123"}))
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "senha-secreta-123"}, "x"))
    peer.phone(INPUT_CHANNEL, "{ senha-secreta-123 ")
    await settle()
    await lab.service.close(SESSION)

    assert "senha-secreta-123" not in caplog.text
    assert TOKEN not in caplog.text


async def test_flooding_the_input_channel_is_cut_by_the_rate_limit() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=2))
    try:
        peer = await lab.open_authenticated()
        for n in range(5):
            peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, f"m{n}"))
        await settle()

        assert len(lab.pc.calls) == 2
        refused = [a for a in peer.acks() if not a["ok"]]
        assert {a["c"] for a in refused} == {"rate_limited"}
    finally:
        await lab.aclose()


async def test_garbage_closes_the_channel_after_a_run_of_violations(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for _ in range(30):
        peer.phone(POINTER_CHANNEL, "isto não é json")
    await settle()

    assert peer.closed
    assert lab.closed == [(SESSION, "failed")]


async def test_a_command_with_an_unhashable_type_is_refused_not_a_crash(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, {"k": "cmd", "i": "x", "t": ["pc.key.v1"], "b": {"key": "A"}})
    await settle()

    assert peer.acks() == [{"k": "ack", "i": "x", "ok": False, "c": "not_allowed"}]
    assert lab.pc.calls == []


async def test_oversized_messages_are_dropped(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, json.dumps({"k": "cmd", "pad": "x" * 5000}))
    await settle()

    assert lab.pc.calls == []
    assert not peer.closed
