"""Replacement, lost API link, grace period and revocation."""

import asyncio

from uniover_agent.core import DirectSettings
from uniover_agent.ports import INPUT_CHANNEL

from .support_pc_direct import SDP, SESSION, TOKEN, Lab, settle, settle_close
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture


async def test_a_new_offer_replaces_the_channel_and_releases_what_it_held(lab: Lab) -> None:
    first = await lab.open_authenticated()
    await lab.service.open("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02", SDP, TOKEN, 30)

    assert lab.pc.calls[-1] == ("release_all",)
    await settle_close()
    assert first.closed
    assert lab.service.session_id == "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
    first.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    await settle()
    assert ("media", "MUTE", 1) not in lab.pc.calls
    assert lab.closed == []  # a troca veio da API, que já sabe: nada de aviso de volta


async def test_losing_the_api_connection_keeps_the_channel_until_the_grace_runs_out() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, api_grace_seconds=0.15))
    try:
        peer = await lab.open_authenticated()
        lab.service.api_disconnected()
        await settle()

        assert not peer.closed  # a queda curta da nuvem não derruba o canal
        peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
        await settle()
        assert ("media", "MUTE", 1) in lab.pc.calls  # e ele segue comandando o PC

        await asyncio.sleep(0.3)
        assert peer.closed  # a API não voltou a tempo
        assert lab.pc.calls[-1] == ("release_all",)
        assert lab.closed == []  # sem API, não há a quem avisar
    finally:
        await lab.aclose()


async def test_the_api_coming_back_cancels_the_grace() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, api_grace_seconds=0.1))
    try:
        peer = await lab.open_authenticated()
        lab.service.api_disconnected()
        await settle()
        lab.service.api_reconnected()
        await asyncio.sleep(0.3)

        assert not peer.closed
        assert lab.service.authenticated
    finally:
        await lab.aclose()


async def test_a_revocation_closes_the_channel_at_once_even_during_the_grace() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, api_grace_seconds=30))
    try:
        peer = await lab.open_authenticated()
        lab.service.api_disconnected()
        await settle()
        await lab.service.close(SESSION, "revoked")

        assert peer.closed
        assert lab.service.session_id is None
        assert lab.closed == []
    finally:
        await lab.aclose()


async def test_a_second_drop_restarts_the_grace_and_a_closed_channel_forgets_it() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, api_grace_seconds=0.15))
    try:
        peer = await lab.open_authenticated()
        lab.service.api_disconnected()
        await asyncio.sleep(0.1)
        lab.service.api_disconnected()  # outra queda: o prazo recomeça
        await asyncio.sleep(0.1)
        assert not peer.closed

        await lab.service.close(SESSION)
        assert lab.service._grace is None  # fechado por outro motivo: nada fica esperando
    finally:
        await lab.aclose()


async def test_dropping_the_api_connection_keeps_what_the_direct_channel_holds() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, api_grace_seconds=5))
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}))
        await settle()
        lab.pc.calls.clear()

        lab.process.connection_lost()  # a nuvem caiu: o arrasto do canal direto continua
        lab.service.api_disconnected()
        await settle()

        assert ("release_all",) not in lab.pc.calls
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "c2")
        )
        await settle()
        assert ("click", "LEFT", "UP") in lab.pc.calls
        assert [a["i"] for a in peer.acks()][-1] == "c2"
    finally:
        await lab.aclose()


async def test_dropping_the_api_connection_still_releases_what_the_cloud_holds() -> None:
    lab = Lab()
    try:
        # Sem canal direto em uso, a queda da nuvem solta o que ela segurava, como sempre.
        lab.process.connection_lost()
        assert lab.pc.calls == [("release_all",)]
    finally:
        await lab.aclose()


async def test_a_close_for_another_session_is_ignored(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    await lab.service.close("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8eff")

    assert not peer.closed
    assert lab.service.authenticated
