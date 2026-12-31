"""Closing releases what the PC held: close, bye and silent drop."""

import logging
import re

import pytest

from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support_pc_direct import SDP, SESSION, TOKEN, Lab, settle
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# ---- fechar solta o que o PC segurava ----------------------------------------------------------


async def test_closing_the_channel_releases_what_the_pc_held(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}, "d"))
    peer.phone(INPUT_CHANNEL, lab.command("pc.key.v2", {"key": "ALT", "action": "DOWN"}, "a"))
    await settle()
    lab.pc.calls.clear()

    peer.callbacks.on_closed()  # o par caiu (consentimento do ICE, rede, página fechada)
    await settle()

    assert lab.pc.calls == [("release_all",)]
    assert lab.service.session_id is None
    assert lab.closed == [(SESSION, "failed")]
    assert peer.closed


def _closing_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if "canal direto fechado" in r.getMessage()]


@pytest.mark.parametrize("reason", ["hidden", "stopped", "stalled", "closed"])
async def test_a_bye_from_the_app_closes_with_its_reason_and_releases_what_the_pc_held(
    lab: Lab, caplog: pytest.LogCaptureFixture, reason: str
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "DOWN"}, "d"))
    await settle()
    lab.pc.calls.clear()
    peer.sent.clear()

    peer.phone(INPUT_CHANNEL, {"k": "bye", "r": reason})
    await settle()

    assert lab.pc.calls == [("release_all",)]
    assert lab.service.session_id is None
    assert lab.closed == [(SESSION, "failed")]  # o aviso à API segue no contrato de sempre
    assert peer.closed
    assert peer.sent == []  # quem se despede não recebe um `bye` de volta
    lines = _closing_lines(caplog)
    assert len(lines) == 1 and f"motivo peer_{reason};" in lines[0]
    assert "sem `bye`" not in lines[0]


@pytest.mark.parametrize("reason", ["x" * 500, "../etc/passwd", 7, None, ["hidden"]])
async def test_a_bye_with_any_other_reason_is_logged_as_peer_other(
    lab: Lab, caplog: pytest.LogCaptureFixture, reason: object
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()

    peer.phone(INPUT_CHANNEL, {"k": "bye", "r": reason})
    await settle()

    lines = _closing_lines(caplog)
    assert len(lines) == 1 and "motivo peer_other;" in lines[0]
    assert "etc" not in caplog.text and "xxxx" not in caplog.text


async def test_a_bye_is_not_a_violation_and_a_second_one_changes_nothing(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()

    peer.phone(INPUT_CHANNEL, {"k": "bye", "r": "hidden"})
    peer.phone(INPUT_CHANNEL, {"k": "bye", "r": "stopped"})
    await settle()

    assert lab.closed == [(SESSION, "failed")]
    assert len(_closing_lines(caplog)) == 1


async def test_a_bye_before_the_auth_closes_without_blaming_the_token(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    await lab.open()

    lab.peer.phone(INPUT_CHANNEL, {"k": "bye", "r": "stopped"})
    await settle()

    assert lab.service.session_id is None
    assert "token válido" not in caplog.text
    assert any(
        "antes de autenticar" in line and "peer_stopped" in line for line in _closing_lines(caplog)
    )


async def test_a_bye_on_the_pointer_channel_is_not_a_close(lab: Lab) -> None:
    peer = await lab.open_authenticated()

    peer.phone(POINTER_CHANNEL, {"k": "bye", "r": "hidden"})
    await settle()

    assert lab.service.session_id == SESSION  # o aviso só vale no canal de entrada


async def test_a_drop_without_bye_logs_the_silence_and_the_state_of_the_connection(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()
    peer.info = (
        "evento: canal input fechado; connectionState connected; "
        "iceConnectionState completed; sctp connected"
    )

    peer.callbacks.on_closed()
    await settle()

    assert lab.closed == [(SESSION, "failed")]
    lines = _closing_lines(caplog)
    assert len(lines) == 1
    assert "motivo failed;" in lines[0]
    assert re.search(
        r"sem `bye`; último recebido há \d+\.\d s; evento: canal input fechado", lines[0]
    )
    assert "connectionState connected; iceConnectionState completed; sctp connected" in lines[0]


async def test_a_drop_without_bye_still_closes_when_the_peer_cannot_describe_itself(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()

    def broken() -> str:
        raise RuntimeError("sem estado")

    peer.close_info = broken  # type: ignore[method-assign]
    peer.callbacks.on_closed()
    await settle()

    assert lab.closed == [(SESSION, "failed")]
    assert "sem `bye`; último recebido há" in _closing_lines(caplog)[0]


@pytest.mark.parametrize("reason", ["revoked", "replaced", "requested"])
async def test_the_app_is_told_why_the_channel_closed_so_it_does_not_insist(
    lab: Lab, reason: str
) -> None:
    peer = await lab.open_authenticated()
    await lab.service.close(SESSION, reason)

    assert (INPUT_CHANNEL, {"k": "bye", "r": reason}) in peer.sent
    assert lab.closed == []  # a API já sabe: ela quem mandou


async def test_a_second_device_replacing_the_channel_tells_the_first_one_replaced(lab: Lab) -> None:
    first = await lab.open_authenticated()
    await lab.service.open("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02", SDP, TOKEN, 30)

    assert (INPUT_CHANNEL, {"k": "bye", "r": "replaced"}) in first.sent


async def test_an_unknown_reason_from_the_api_counts_as_requested(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    await lab.service.close(SESSION, "porque-sim")

    assert (INPUT_CHANNEL, {"k": "bye", "r": "requested"}) in peer.sent
