"""O orçamento de entrada do canal direto: o balde das teclas, a recusa que não gasta e a soltura."""

import time
from collections.abc import AsyncIterator
from typing import Any

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.core.pc.direct_rate import Bucket, Rate
from uniover_agent.ports import INPUT_CHANNEL

from .support_pc_direct import FakePeer, Lab, settle


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


# o balde das teclas: o pedido mais pesado do contrato nunca é recusado só pelo canal


def test_the_press_bucket_refills_over_time_and_never_past_its_burst() -> None:
    bucket = Bucket(rate=100, burst=250)
    assert bucket.allow(0.0, 250)
    assert not bucket.allow(0.0, 1), "vazio"
    assert not bucket.allow(0.2, 21), "20 voltaram, e 21 não cabem"
    assert bucket.allow(0.2, 20)
    assert bucket.allow(10.0, 250), "cheio de novo, mas nunca acima do máximo"
    assert not bucket.allow(10.0, 1)


def test_a_refused_request_spends_nothing_from_the_bucket() -> None:
    bucket = Bucket(rate=100, burst=250)
    assert bucket.allow(0.0, 200)
    assert not bucket.allow(0.0, 100)  # recusado: não gasta
    assert bucket.allow(0.0, 50)


def test_a_fixed_window_refusal_spends_nothing_either() -> None:
    window = Rate(10)
    assert not window.allow(0.0, 11)
    assert window.allow(0.0, 10), "a recusa de 11 não tirou a vaga"
    assert not window.allow(0.5, 1)
    assert window.allow(1.5, 10), "a janela seguinte"


async def test_120_erased_characters_then_text_all_go_through_the_channel(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    # O que o app manda para apagar 120 e digitar: dois pedidos em seguida.
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v2", {"erase": 80}, "e1"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v2", {"erase": 40, "text": "ok"}, "e2"))
    await settle()

    assert [a["i"] for a in peer.acks()] == ["e1", "e2"]
    assert all(a["ok"] for a in peer.acks()), peer.acks()
    assert lab.pc.calls == [("edit", 80, "", None), ("edit", 40, "ok", None)]


async def test_the_heaviest_request_the_contract_allows_is_never_refused_by_the_channel(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    body = {"erase": 200, "text": "x" * 200, "key": "ENTER"}
    peer.phone(INPUT_CHANNEL, lab.command("pc.text.v2", body, "heavy"))
    await settle()

    assert peer.acks() == [{"k": "ack", "i": "heavy", "ok": True}]
    assert lab.pc.calls == [("edit", 200, "x" * 200, "ENTER")]


async def test_a_bucket_smaller_than_the_heaviest_request_is_raised_to_fit_it() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_press_burst=10))
    try:
        peer = await lab.open_authenticated()
        body = {"erase": 200, "key": "TAB"}
        peer.phone(INPUT_CHANNEL, lab.command("pc.text.v2", body, "heavy"))
        await settle()
        assert peer.acks()[0]["ok"] is True
    finally:
        await lab.aclose()


async def test_a_refused_request_does_not_spend_the_budget_of_the_next() -> None:
    lab = Lab(
        DirectSettings(tick_seconds=0.005, max_input_per_second=1000, max_text_chars_per_second=10)
    )
    try:
        peer = await lab.open_authenticated()
        # Recusado pelo teto de texto: não pode gastar nem as teclas nem a mensagem.
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.text.v2", {"erase": 200, "text": "x" * 20}, "refused")
        )
        for n in range(5):  # 5 x 50 = 250 apertos: tudo o que o balde cheio comporta
            peer.phone(
                INPUT_CHANNEL,
                lab.command("pc.key.v2", {"key": "BACKSPACE", "repeat": 50}, f"k{n}"),
            )
        await settle()

        acks = {a["i"]: a for a in peer.acks()}
        assert acks["refused"] == {"k": "ack", "i": "refused", "ok": False, "c": "rate_limited"}
        assert [acks[f"k{n}"]["ok"] for n in range(5)] == [True] * 5
    finally:
        await lab.aclose()


# a cobrança só vem depois de o pedido passar: a recusa não gasta balde nem vaga


def _stale(lab: Lab, message_type: str, body: dict[str, Any], command_id: str) -> dict[str, Any]:
    """Um comando com o instante do app 10 s no passado (vai ser recusado por `expired`)."""
    message = lab.command(message_type, body, command_id)
    message["ts"] = int(time.time() * 1000) - 10_000
    return message


async def _a_full_bucket_still_fits(lab: Lab, peer: FakePeer) -> None:
    """5 x 50 = 250 apertos: tudo o que o balde cheio comporta. Passa só se nada foi gasto antes."""
    for n in range(5):
        body = {"key": "BACKSPACE", "repeat": 50}
        peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", body, f"ok{n}"))
    await settle()
    acks = {a["i"]: a for a in peer.acks()}
    assert [acks[f"ok{n}"]["ok"] for n in range(5)] == [True] * 5, peer.acks()


async def test_an_expired_request_spends_neither_the_bucket_nor_the_message_slot() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=5))
    try:
        peer = await lab.open_authenticated()
        for n in range(8):  # mais que as 5 mensagens por segundo: se cobrasse, esgotaria a janela
            body = {"key": "BACKSPACE", "repeat": 50}
            peer.phone(INPUT_CHANNEL, _stale(lab, "pc.key.v2", body, f"old{n}"))
        await settle()
        refused = [a for a in peer.acks() if a["i"].startswith("old")]
        assert [a["c"] for a in refused] == ["expired"] * 8
        await _a_full_bucket_still_fits(lab, peer)
    finally:
        await lab.aclose()


async def test_a_request_before_the_clock_is_set_spends_nothing() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=5))
    try:
        peer = await lab.open_authenticated(clock=False)
        for n in range(8):
            body = {"key": "BACKSPACE", "repeat": 50}
            peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", body, f"early{n}"))
        await settle()
        assert {a["c"] for a in peer.acks()} == {"not_ready"}
        await lab.sync_clock(peer)
        await _a_full_bucket_still_fits(lab, peer)
    finally:
        await lab.aclose()


async def test_a_request_the_schema_refuses_spends_nothing() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_input_per_second=5))
    try:
        peer = await lab.open_authenticated()
        for n in range(8):
            body = {"key": "BACKSPACE", "repeat": 50, "bogus": 1}
            peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", body, f"bad{n}"))
        await settle()
        assert {a["c"] for a in peer.acks()} == {"invalid_message"}
        await _a_full_bucket_still_fits(lab, peer)
    finally:
        await lab.aclose()


async def test_a_release_is_never_refused_for_age_and_its_own_ceiling_still_holds() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_release_per_second=3))
    try:
        peer = await lab.open_authenticated()
        # Soltar nunca expira (passa com idade zero): vai e gasta a vaga dele, como sempre.
        for n in range(3):
            body = {"button": "LEFT", "action": "UP"}
            peer.phone(INPUT_CHANNEL, _stale(lab, "pc.click.v1", body, f"up{n}"))
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "up3")
        )
        await settle()
        acks = {a["i"]: a for a in peer.acks()}
        assert [acks[f"up{n}"]["ok"] for n in range(3)] == [True] * 3
        assert acks["up3"]["c"] == "rate_limited", "o teto de soltar segue valendo para o que passa"
    finally:
        await lab.aclose()
