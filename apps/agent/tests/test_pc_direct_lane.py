"""What the command lane does with direct work around a close."""

from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support import dump, envelope
from .support_pc_direct import SESSION, Lab, ptr, settle, settle_close
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture


async def test_a_message_after_the_close_does_nothing(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    await lab.service.close(SESSION)
    lab.pc.calls.clear()
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    peer.phone(POINTER_CHANNEL, ptr(9, 9))
    await settle()

    assert lab.pc.calls == []


async def test_closing_drops_what_the_channel_still_had_waiting_in_the_lane(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m1"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "m2"))
    # Sem ceder a vez: a faixa ainda não executou nada quando o canal fecha.
    await lab.service.close(SESSION)
    await settle()

    assert ("media", "MUTE", 1) not in lab.pc.calls
    assert lab.pc.calls == [("release_all",)]


async def test_a_stale_direct_down_never_lands_after_a_cloud_up(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}, "d"))
    await settle()
    lab.pc.calls.clear()

    up = dump(
        envelope("pc.click.v1", {"button": "LEFT", "action": "UP"}, ts=lab.service._stamp(0.0))
    )
    await lab.process(up)
    # O DOWN que ainda estivesse a caminho pelo canal chega depois do UP da nuvem.
    peer.phone(
        INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}, "late")
    )
    await settle_close()

    assert lab.pc.calls == [("release_all",), ("click", "LEFT", "UP")]
    assert not any(c[:3] == ("click", "LEFT", "DOWN") for c in lab.pc.calls)


# a faixa: movimento da fila, resultado perdido e o gancho da nuvem


async def test_closing_the_channel_also_purges_the_queued_direct_pointer_moves(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for n in range(1, 6):
        peer.phone(POINTER_CHANNEL, ptr(n, n * 10))
    # Sem ceder a vez: a faixa ainda não executou nenhum movimento quando o canal fecha.
    lab.process.direct_lost()
    await settle()

    assert [c for c in lab.pc.calls if c[0] == "move"] == []


async def test_the_result_of_a_direct_command_that_was_running_when_the_channel_closed_is_dropped() -> (
    None
):
    lab = Lab(block_clicks=True)
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}, "slow"))
        await settle()  # o clique está executando (preso no portão)
        lab.process.direct_lost()  # o canal fechou no meio
        lab.click_gate.set()
        await settle()

        assert lab.transport.sent == []  # nunca vira `command.result.v1` para a API
        assert peer.acks() == []
    finally:
        await lab.aclose()


async def test_a_direct_move_that_was_running_never_reports_to_the_api_either() -> None:
    lab = Lab()
    try:
        peer = await lab.open_authenticated()
        peer.phone(POINTER_CHANNEL, ptr(1, 5))
        await settle()

        assert lab.transport.sent == []
        assert lab.process.lane._direct_ids == set()  # nada ficou registrado
    finally:
        await lab.aclose()


async def test_a_merged_or_discarded_move_leaves_no_id_behind() -> None:
    from uniover_agent.core.process_message import MAX_PENDING_PC

    lab = Lab()
    try:
        peer = await lab.open_authenticated()
        for n in range(1, MAX_PENDING_PC + 60):
            peer.phone(POINTER_CHANNEL, ptr(n, n))  # sem ceder a vez: a fila enche e se soma
        await settle()
        await settle()

        assert lab.process.lane._direct_ids == set()
    finally:
        await lab.aclose()
