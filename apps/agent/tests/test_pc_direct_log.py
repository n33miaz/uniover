"""What the channel writes to the log: cycle, firewall hint and operation id."""

import asyncio
import logging
import time

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support_pc_direct import SDP, SESSION, TOKEN, Lab, settle
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture


async def test_the_channel_cycle_goes_to_the_log_without_secrets(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()
    for n in range(3, 6):
        peer.phone(POINTER_CHANNEL, {"k": "ping", "n": n, "t": int(time.time() * 1000), "r": 12})
    await settle()
    await lab.service.close(SESSION, "requested")

    lines = [r.getMessage() for r in caplog.records if "canal direto" in r.getMessage()]
    assert len(lines) == 2
    assert "canal direto aberto" in lines[0]
    assert "canal direto fechado" in lines[1]
    assert "motivo requested" in lines[1]
    assert "aberto por" in lines[1] and "RTT abaixo de 30 ms" in lines[1]
    assert "movimentos perdidos 0" in lines[1]
    text = caplog.text
    assert TOKEN not in text and SDP not in text and "192.168" not in text


async def test_a_channel_that_never_authenticated_is_logged_with_its_reason(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    lab = Lab(DirectSettings(connect_timeout_seconds=0.05, tick_seconds=0.005))
    try:
        await lab.open()
        await asyncio.sleep(0.15)

        lines = [r.getMessage() for r in caplog.records if "canal direto" in r.getMessage()]
        assert any(
            "antes de autenticar" in line and "motivo connect_timeout" in line for line in lines
        )
    finally:
        await lab.aclose()


# diagnóstico de firewall


async def test_a_channel_that_never_opened_by_the_connect_timeout_hints_at_the_firewall() -> None:
    lab = Lab(DirectSettings(connect_timeout_seconds=0.05, tick_seconds=0.005))
    try:
        await lab.open()
        await asyncio.sleep(0.2)

        [(kind, severity, detail)] = lab.records
        assert (kind, severity) == ("pc.direct_unreachable", "warn")
        assert "Firewall" in detail
        assert SESSION not in detail
    finally:
        await lab.aclose()


async def test_a_channel_that_opened_but_never_authenticated_is_not_a_firewall_problem() -> None:
    lab = Lab(DirectSettings(connect_timeout_seconds=0.05, tick_seconds=0.005))
    try:
        await lab.open()
        lab.peer.callbacks.on_open()
        await asyncio.sleep(0.2)

        assert lab.records == []
        assert lab.closed == [(SESSION, "connect_timeout")]
    finally:
        await lab.aclose()


async def test_a_direct_command_carries_its_own_id_as_the_operation(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "c42"))
    await settle()

    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("operação")]
    assert len(lines) == 1
    assert "operação c42:" in lines[0] and "via canal direto" in lines[0]
    assert "MUTE" not in caplog.text


@pytest.mark.parametrize(
    "command_id",
    ["c1\nFALSO: operação x resultado ok", "c1\r", "com espaço", "c\u202e1", "", "x" * 41, "ação"],
)
async def test_a_command_id_outside_the_contract_pattern_never_reaches_the_log(
    lab: Lab, caplog: pytest.LogCaptureFixture, command_id: str
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()
    message = lab.command("pc.media.v1", {"action": "MUTE"}, command_id)

    peer.phone(INPUT_CHANNEL, message)
    await settle()

    assert ("media", "MUTE", 1) not in lab.pc.calls  # recusado como violação, nunca executado
    assert not [r for r in caplog.records if r.getMessage().startswith("operação")]
    assert "FALSO" not in caplog.text


async def test_a_command_id_in_the_pattern_is_the_operation_in_the_log(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    peer = await lab.open_authenticated()

    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}, "Cmd_7-a"))
    await settle()

    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("operação")]
    assert len(lines) == 1 and lines[0].startswith("operação Cmd_7-a:")
