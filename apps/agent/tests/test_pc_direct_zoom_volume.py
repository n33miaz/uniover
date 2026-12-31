"""O zoom da pinça e o volume absoluto pelo canal direto: validação, idade, taxa e fila."""

from collections.abc import AsyncIterator
from typing import Any

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.ports import INPUT_CHANNEL
from uniover_agent.ports.pc import PcUnsupported

from .support import dump, envelope
from .support_pc_direct import SESSION, Lab, wait_until
from .test_pc_direct_zoom import wait_acks


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


# ---- o zoom da pinça e o volume absoluto pelo canal: a mesma validação, idade, taxa e fila --------------


async def test_a_zoom_through_the_channel_runs_in_the_lane_and_is_acknowledged(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.pointer.zoom.v1", {"steps": 3}, "z1"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.pointer.zoom.v1", {"steps": -2}, "z2"))
    await wait_acks(peer, 2)

    assert lab.pc.calls == [("zoom", 3), ("zoom", -2)]
    assert {a["i"]: a["ok"] for a in peer.acks()} == {"z1": True, "z2": True}


async def test_a_volume_through_the_channel_runs_in_the_lane_and_is_acknowledged(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.volume.v1", {"level": 35}, "v1"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.volume.v1", {"muted": True}, "v2"))
    await wait_acks(peer, 2)

    assert lab.audio.calls == [("level", 35), ("muted", True)]
    assert {a["i"]: a["ok"] for a in peer.acks()} == {"v1": True, "v2": True}


@pytest.mark.parametrize(
    ("message_type", "body"),
    [
        ("pc.pointer.zoom.v1", {"steps": 0}),
        ("pc.pointer.zoom.v1", {"steps": 13}),
        ("pc.pointer.zoom.v1", {"steps": 1, "extra": True}),
        ("pc.volume.v1", {}),
        ("pc.volume.v1", {"level": 101}),
        ("pc.volume.v1", {"level": 5, "extra": True}),
    ],
)
async def test_a_zoom_or_volume_body_the_contract_refuses_never_reaches_the_pc(
    lab: Lab, message_type: str, body: dict[str, Any]
) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command(message_type, body, "bad"))
    await wait_acks(peer, 1)

    assert lab.pc.calls == [] and lab.audio.calls == []
    assert peer.acks() == [{"k": "ack", "i": "bad", "ok": False, "c": "invalid_message"}]


async def test_a_stale_zoom_or_volume_through_the_channel_is_refused_as_expired(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for command_id, message_type, body in (
        ("oz", "pc.pointer.zoom.v1", {"steps": 2}),
        ("ov", "pc.volume.v1", {"level": 90}),
    ):
        message = lab.command(message_type, body, command_id)
        message["ts"] -= 10_000  # o app o deu há 10 s
        peer.phone(INPUT_CHANNEL, message)
    await wait_acks(peer, 2)

    assert lab.pc.calls == [] and lab.audio.calls == []
    assert {a["i"]: a["c"] for a in peer.acks()} == {"oz": "expired", "ov": "expired"}


@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (PcUnsupported("sem controle de volume"), "unsupported"),
        (ValueError("nível recusado"), "invalid_message"),
    ],
    ids=["unsupported", "invalid-value"],
)
async def test_a_volume_the_device_rejects_is_tried_once_and_acknowledged_as_refused(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, failure: Exception, code: str
) -> None:
    attempts: list[int] = []

    def reject(level: int) -> None:
        attempts.append(level)
        raise failure

    monkeypatch.setattr(lab.audio, "set_level", reject)
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.volume.v1", {"level": 35, "muted": True}, "v"))
    await wait_acks(peer, 1)
    await lab.process.lane.drain(5)

    assert attempts == [35]
    assert lab.audio.calls == [], "o mudo não é tentado depois de o nível ser recusado"
    assert peer.acks() == [{"k": "ack", "i": "v", "ok": False, "c": code}]


async def test_flooding_zooms_through_the_channel_is_cut_by_the_rate_limit() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=2))
    try:
        peer = await lab.open_authenticated()
        for n in range(5):
            peer.phone(INPUT_CHANNEL, lab.command("pc.pointer.zoom.v1", {"steps": 1}, f"z{n}"))
        await wait_acks(peer, 5)

        assert lab.pc.calls == [("zoom", 1), ("zoom", 1)]
        assert {a["c"] for a in peer.acks() if not a["ok"]} == {"rate_limited"}
    finally:
        await lab.aclose()


async def test_a_zoom_or_volume_from_the_cloud_closes_the_used_channel_first(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "d"))
    cloud = dump(envelope("pc.pointer.zoom.v1", {"steps": 1}, ts=lab.service._stamp(0.0)))
    await lab.process(cloud)
    await wait_until(lambda: peer.closed and ("zoom", 1) in lab.pc.calls)

    # O aperto do canal que esperava na faixa saiu; o zoom da nuvem rodou depois da soltura.
    assert lab.pc.calls == [("release_all",), ("zoom", 1)]
    assert (SESSION, "cloud") in lab.closed
    assert peer.closed


async def test_the_zoom_the_channel_had_waiting_is_dropped_when_it_closes(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.pointer.zoom.v1", {"steps": 2}, "z1"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.pointer.zoom.v1", {"steps": 2}, "z2"))
    # Sem ceder a vez: a faixa ainda não executou nada quando o canal fecha.
    await lab.service.close(SESSION)
    await lab.process.lane.drain(5)  # a faixa quieta: nada mais sai dela

    assert ("zoom", 2) not in lab.pc.calls
    assert lab.pc.calls == [("release_all",)]


def zoom_pc() -> tuple[Any, list[list[Any]]]:
    """O adaptador de verdade com o envio trocado por um registro: nada toca o mouse nem o teclado."""
    from uniover_agent.adapters.pc_windows import WindowsPcInput

    batches: list[list[Any]] = []
    return WindowsPcInput(lambda inputs: batches.append(list(inputs))), batches


@pytest.mark.parametrize("zoom_delay", [0.0, 0.05], ids=["prompt-lane", "late-lane"])
async def test_a_zoom_through_the_channel_never_leaves_the_ctrl_down_even_when_the_channel_drops(
    zoom_delay: float,
) -> None:
    pc, batches = zoom_pc()
    lab = Lab(pc=pc, zoom_delay=zoom_delay)
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.pointer.zoom.v1", {"steps": 4}, "z"))
        await wait_acks(peer, 1)
        assert peer.acks() == [{"k": "ack", "i": "z", "ok": True}]
        peer.callbacks.on_closed()  # a queda do canal: solta o que o PC segurava
        await wait_until(lambda: peer.closed)
    finally:
        await lab.aclose()

    keys = [e for batch in batches for e in batch if e.kind == "keyboard"]
    downs = [e for e in keys if not e.flags & 0x0002]
    ups = [e for e in keys if e.flags & 0x0002]
    assert len(downs) == len(ups) == 1, "o Ctrl foi apertado e solto uma vez, no mesmo lote"
    assert batches[0][0].vk == batches[0][-1].vk == 0x11
    assert len(batches) == 1, "a queda do canal não enviou mais nada ao teclado"
