"""Protocol violations, the ready message and the text command."""

import time

from uniover_agent.core.pc.direct_protocol import press_cost
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support_pc_direct import SESSION, Lab, settle, settle_close
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# violations: JSON válido com conteúdo recusado também conta, e só uma mensagem aceita zera


async def test_valid_json_with_refused_content_is_counted_too(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for _ in range(30):
        peer.phone(POINTER_CHANNEL, {"k": "zzz", "x": 1})  # JSON perfeito, tipo que não existe
    await settle_close()

    assert peer.closed
    assert lab.closed == [(SESSION, "failed")]


async def test_commands_refused_by_the_contract_are_violations_even_when_well_formed(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    for index in range(30):
        peer.phone(INPUT_CHANNEL, lab.command("pc.power.v1", {"action": "SHUTDOWN"}, f"p{index}"))
    await settle_close()

    assert peer.closed
    assert lab.pc.calls == [("release_all",)]


async def test_a_command_whose_snapshot_closes_the_session_is_not_dispatched(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for _ in range(29):
        peer.phone(POINTER_CHANNEL, {"k": "zzz"})
    command = lab.command("pc.media.v1", {"action": "MUTE"})
    command["p"] = {"s": "x"}  # o instantâneo inválido é a recusa que fecha o canal
    peer.phone(INPUT_CHANNEL, command)
    await settle_close()

    assert peer.closed
    assert lab.pc.calls == [("release_all",)]
    assert lab.audio.calls == []
    assert peer.acks() == []


async def test_garbage_between_valid_pings_does_not_reset_the_count(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for index in range(30):
        peer.phone(POINTER_CHANNEL, {"k": "zzz"})
        peer.phone(POINTER_CHANNEL, {"k": "ping", "n": 10 + index, "t": int(time.time() * 1000)})
    await settle_close()

    assert peer.closed


async def test_an_accepted_command_restarts_the_count(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for _ in range(29):
        peer.phone(POINTER_CHANNEL, {"k": "zzz"})
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    for _ in range(29):
        peer.phone(POINTER_CHANNEL, {"k": "zzz"})
    await settle()

    assert not peer.closed
    assert ("media", "MUTE", 1) in lab.pc.calls


async def test_the_ready_message_lists_the_v2_commands_this_agent_accepts(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    ready = [m for c, m in peer.sent if c == INPUT_CHANNEL and m.get("k") == "ready"]
    assert ready[0]["caps"] == [
        "pc.click.v2",
        "pc.direct.drop.v1",
        "pc.pointer.zoom.v1",
        "pc.text.v2",
        "pc.text.v3",
        "pc.volume.v1",
    ]


async def test_the_v3_text_with_lines_goes_through_the_channel_and_pays_each_line(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v3", {"text": "a\n\tb", "key": "ENTER"}, "t"))
    await settle()

    assert peer.acks() == [{"k": "ack", "i": "t", "ok": True}]
    assert lab.pc.calls == [("edit", 0, "a\n\tb", "ENTER")]
    assert press_cost("pc.text.v3", {"text": "a\n\tb", "key": "ENTER"}) == 3
    # Na v2 o texto não tem quebra: só o `erase` e o `key` contam.
    assert press_cost("pc.text.v2", {"erase": 2, "text": "ab"}) == 2
