"""Faixa própria dos comandos do PC: nem esperam as teclas da TV nem as seguram."""

import asyncio
from typing import Any

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import EnvelopeFactory, EnvelopeGate, HandleCommand, ProcessMessage
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc import (
    ClickPacer,
    pc_click_handler,
    pc_click_v2_handler,
    pc_key_handler,
    pc_pointer_handler,
)

from .support import AGENT_ID, dump, envelope, tv_key
from .support_pc_lane import Lab, build, click, now, pointer, settle, start_blocked_down


async def test_the_pointer_is_not_held_up_by_a_slow_tv_key() -> None:
    lab = Lab()
    process, _ = build(lab)
    await process(dump(tv_key("HOME")))
    await settle()
    assert lab.log == ["tv:start"]  # a tecla da TV está presa
    await process(pointer(7))
    await settle()
    # O ponteiro foi executado com a tecla ainda em andamento.
    assert lab.log == ["tv:start", "pointer:7"]
    lab.tv_gate.set()
    await settle()
    assert lab.log[-1] == "tv:end"
    await process.aclose()


async def test_a_tv_key_is_not_held_up_by_a_slow_pc_command() -> None:
    lab = Lab()
    process, _ = build(lab, tv=lab.tv_quick)
    await start_blocked_down(lab, process)  # preso até o teste soltar
    await process(dump(tv_key("HOME")))
    await settle()
    assert lab.log == ["tv:quick"]
    lab.pc_gate.set()
    await settle()
    assert lab.log == ["tv:quick", "click:DOWN"]
    await process.aclose()


async def test_media_query_does_not_delay_mouse_release_or_key() -> None:
    lab = Lab()
    process, _ = build(lab)
    try:
        await process(dump(envelope("pc.media.query.v1", {}, ts=now())))
        await settle()
        assert lab.log == ["tv:start"]
        await process(click("UP"))
        await process(dump(envelope("pc.key.v1", {"key": "A"}, ts=now())))
        await settle()
        assert lab.log == ["tv:start", "click:UP", "tv:quick"]
    finally:
        await process.aclose()


async def test_pc_commands_keep_their_order_even_when_the_first_is_slow() -> None:
    lab = Lab()
    process, _ = build(lab)
    await start_blocked_down(lab, process)
    await process(pointer(1))
    await process(pointer(2))
    await process(click("UP"))
    await settle()
    assert lab.log == []  # tudo espera pelo DOWN, que é o primeiro
    lab.pc_gate.set()
    await settle()
    assert lab.log == ["click:DOWN", "pointer:1", "pointer:2", "click:UP"]
    await process.aclose()


async def test_pc_commands_are_answered_without_the_tv_timeout() -> None:
    lab = Lab()
    process, transport = build(lab, timeout=0.01)
    await start_blocked_down(lab, process)
    # O handler fica preso bem além do limite da TV: nada pode cancelá-lo nem responder por ele.
    await asyncio.sleep(0.15)
    assert transport.sent == []
    assert lab.log == []
    lab.pc_gate.set()
    for _ in range(200):
        if transport.sent:
            break
        await asyncio.sleep(0)
    (reply,) = transport.sent
    assert reply["body"] == {"ok": True}
    assert lab.log == ["click:DOWN"]
    await process.aclose()


async def test_only_the_api_heartbeat_feeds_the_clock_estimate() -> None:
    lab = Lab()
    seen: list[str | None] = []
    clock = FakeClock()
    gate = EnvelopeGate(AGENT_ID)
    process = ProcessMessage(
        AGENT_ID,
        gate,
        HandleCommand({"pc.pointer.v1": lab.pointer}, clock),
        EnvelopeFactory(AGENT_ID, gate, clock),
        FakeTransport(),
        silent_types={"pc.pointer.v1"},
        observe_timestamp=seen.append,
    )
    await process(dump(envelope("api.keepalive.v1", {}, ts="2026-11-07T12:00:00.000Z")))
    await process(
        dump(envelope("pc.pointer.v1", {"dx": 1, "dy": 0}, ts="2026-11-07T12:00:01.000Z"))
    )
    await process.aclose()
    # O comando do PC (que a API poderia ter segurado) não entra: só o batimento.
    assert seen == ["2026-11-07T12:00:00.000Z"]


async def test_a_click_waiting_for_its_gap_is_not_overtaken_by_the_next_commands() -> None:
    log: list[str] = []
    gate = asyncio.Event()
    clock = [0.0]

    async def sleeper(seconds: float) -> None:
        log.append(f"waiting:{seconds:.2f}")
        await gate.wait()

    pacer = ClickPacer(lambda: clock[0], sleeper)

    class Input:
        def click(self, button: str, action: str, modifiers: object = ()) -> None:
            log.append(f"click:{button}:{action}")

        def key(self, key: str, modifiers: object, **_: object) -> None:
            log.append(f"key:{key}")

        def move(self, dx: int, dy: int) -> None:
            log.append(f"move:{dx}")

    pc: Any = Input()
    handlers: dict[str, Handler] = {
        "pc.click.v1": pc_click_handler(pc, pacer),
        "pc.click.v2": pc_click_v2_handler(pc, pacer),
        "pc.key.v1": pc_key_handler(pc),
        "pc.pointer.v1": pc_pointer_handler(pc),
    }
    gate_ = EnvelopeGate(AGENT_ID)
    clock_ = FakeClock()
    process = ProcessMessage(
        AGENT_ID,
        gate_,
        HandleCommand(handlers, clock_),
        EnvelopeFactory(AGENT_ID, gate_, clock_),
        FakeTransport(),
        silent_types={"pc.pointer.v1"},
    )
    await process(click("CLICK"))
    await settle()
    clock[0] = 0.05
    second = envelope("pc.click.v2", {"button": "LEFT", "gapMs": 150}, ts=now())
    await process(dump(second))
    await process(dump(envelope("pc.key.v1", {"key": "ENTER"}, ts=now())))
    await process(pointer(4))
    await settle()
    # O segundo toque espera os 100 ms que faltam; a tecla e o movimento seguintes esperam por ele.
    assert log == ["click:LEFT:CLICK", "waiting:0.10"]
    gate.set()
    await settle()
    assert log == ["click:LEFT:CLICK", "waiting:0.10", "click:LEFT:CLICK", "key:ENTER", "move:4"]
    await process.aclose()
