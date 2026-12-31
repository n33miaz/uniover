"""Cloud commands arriving while the direct channel is in use."""

from typing import Any

import pytest

from uniover_agent.ports import INPUT_CHANNEL

from .support import dump, envelope
from .support_pc_direct import PAGE, SESSION, TOKEN, Lab, open_with_marker, settle, settle_close
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture


async def test_a_cloud_command_closes_the_used_channel_first_and_its_own_still_runs(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "d"))
    cloud = dump(envelope("pc.media.v1", {"action": "STOP"}, ts=lab.service._stamp(0.0)))
    await lab.process(cloud)
    await settle_close()

    # O comando do canal ainda esperava na faixa: saiu dela. O da nuvem rodou, depois da soltura.
    assert lab.pc.calls == [("release_all",), ("media", "STOP", 1)]
    assert lab.service.session_id is None
    assert peer.closed
    assert (SESSION, "cloud") in lab.closed


# a nuvem fecha o canal em uso


async def test_a_cloud_command_leaves_an_unused_channel_alone(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    await lab.process(dump(envelope("pc.media.v1", {"action": "STOP"}, ts=lab.service._stamp(0.0))))
    await settle_close()

    assert not peer.closed
    assert lab.service.authenticated


async def test_a_cloud_power_or_launch_never_closes_the_channel(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    await settle()
    lab.service.cloud_input("pc.power.v1")
    lab.service.cloud_input("pc.app.launch.v1")
    await settle_close()

    assert not peer.closed


@pytest.mark.parametrize(("sender", "closes"), [("member-phone", False), ("owner-phone", True)])
async def test_a_cloud_input_closes_only_the_channel_of_the_same_device(
    lab: Lab, sender: str, closes: bool
) -> None:
    peer = await lab.open_authenticated(device_id="owner-phone")
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    await settle()
    lab.pc.calls.clear()

    await lab.process(
        dump(
            envelope("pc.click.v1", {"button": "LEFT"}, ts=lab.service._stamp(0.0), deviceId=sender)
        )
    )
    await settle_close()

    assert peer.closed is closes
    assert lab.service.authenticated is not closes


# a troca da nuvem para o canal: o movimento atrasado e o marcador `cs`


async def test_a_late_cloud_pointer_after_a_direct_click_keeps_the_channel_and_the_click(
    lab: Lab,
) -> None:
    peer = await open_with_marker(lab, 5)
    peer.phone(
        INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}, "d1")
    )
    # O movimento da nuvem (o 204 saiu antes de o agente o ler) chega depois do clique do canal.
    late = envelope("pc.pointer.v1", {"dx": 4, "dy": 0, "seq": 5}, ts=lab.service._stamp(0.0))
    await lab.process(dump(late))
    await settle()

    assert ("click", "LEFT", "DOWN") in lab.pc.calls
    assert ("move", 4, 0) in lab.pc.calls  # o movimento é só somado
    assert ("release_all",) not in lab.pc.calls
    assert lab.service.authenticated
    assert not peer.closed
    assert peer.acks() == [{"k": "ack", "i": "d1", "ok": True}]


async def test_a_cloud_pointer_never_closes_the_channel_even_without_a_marker(lab: Lab) -> None:
    peer = await open_with_marker(lab, None)
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m1"))
    await settle()
    for seq in (None, 1, 99):
        body: dict[str, Any] = {"dx": 1, "dy": 1}
        if seq is not None:
            body["seq"] = seq
        await lab.process(dump(envelope("pc.pointer.v1", body, ts=lab.service._stamp(0.0))))
    await settle_close()

    assert lab.service.authenticated
    assert not peer.closed
    assert lab.closed == []


async def test_a_cloud_command_numbered_up_to_the_marker_runs_but_leaves_the_channel(
    lab: Lab,
) -> None:
    peer = await open_with_marker(lab, 7)
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m1"))
    await settle()
    old = envelope(
        "pc.media.v1", {"action": "STOP", "seq": 7, "epoch": PAGE}, ts=lab.service._stamp(0.0)
    )
    await lab.process(dump(old))
    await settle_close()

    assert ("media", "STOP", 1) in lab.pc.calls
    assert lab.service.authenticated
    assert not peer.closed


async def test_a_cloud_command_numbered_after_the_marker_closes_the_channel(lab: Lab) -> None:
    peer = await open_with_marker(lab, 7)
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m1"))
    await settle()
    new = envelope(
        "pc.media.v1", {"action": "STOP", "seq": 8, "epoch": PAGE}, ts=lab.service._stamp(0.0)
    )
    await lab.process(dump(new))
    await settle_close()

    assert lab.service.session_id is None
    assert (SESSION, "cloud") in lab.closed
    assert peer.closed


async def test_a_cloud_command_without_a_number_still_closes_the_channel(lab: Lab) -> None:
    peer = await open_with_marker(lab, 7)
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m1"))
    await settle()
    await lab.process(dump(envelope("pc.media.v1", {"action": "STOP"}, ts=lab.service._stamp(0.0))))
    await settle_close()

    assert (SESSION, "cloud") in lab.closed


async def test_the_marker_in_a_command_raises_it_and_never_lowers_it(lab: Lab) -> None:
    peer = await open_with_marker(lab, 7)
    first = lab.command("pc.media.v1", {"action": "MUTE"}, "m1")
    first["cs"] = 9
    first["ce"] = PAGE
    peer.phone(INPUT_CHANNEL, first)
    lower = lab.command("pc.media.v1", {"action": "MUTE"}, "m2")
    lower["cs"] = 3
    lower["ce"] = PAGE
    peer.phone(INPUT_CHANNEL, lower)
    await settle()
    await lab.process(
        dump(
            envelope(
                "pc.media.v1",
                {"action": "STOP", "seq": 9, "epoch": PAGE},
                ts=lab.service._stamp(0.0),
            )
        )
    )
    await settle_close()

    assert lab.service.authenticated  # 9 ainda é anterior à troca (o marcador não desceu a 3)


@pytest.mark.parametrize("bad", [-1, 2**31, "7", True, 1.5, None])
async def test_a_malformed_marker_is_ignored(lab: Lab, bad: object) -> None:
    await lab.open()
    lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN, "cs": bad, "ce": PAGE})
    await settle()
    await lab.sync_clock(lab.peer)
    lab.peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m1"))
    await settle()
    await lab.process(
        dump(
            envelope(
                "pc.media.v1",
                {"action": "STOP", "seq": 1, "epoch": PAGE},
                ts=lab.service._stamp(0.0),
            )
        )
    )
    await settle_close()

    assert (SESSION, "cloud") in lab.closed  # sem marcador válido, todo comando da nuvem fecha
