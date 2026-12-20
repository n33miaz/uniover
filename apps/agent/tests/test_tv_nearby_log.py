"""The TV search the app asks for (`tv.discover.v1`) leaves one INFO line in the agent log.

The line says how many TVs answered and whether one of them is the TV this PC controls, so a
failed "connect a new TV" can be traced to the PC that searched. It never carries a TV name,
address or MAC.
"""

import logging

import pytest

from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import build_finder
from uniover_agent.core.tv.locator import TvKnown

HOST = "192.168.0.50"


async def test_each_search_logs_one_info_line_without_names_or_addresses(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def scan() -> list[DiscoveredTv]:
        return [
            DiscoveredTv(HOST, "samsung", ("duid-1", "AA:BB:CC:DD:EE:FF"), "Sala do Sogro"),
            DiscoveredTv("192.168.0.77", "android", (), "TCL Quarto"),
        ]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    caplog.set_level(logging.INFO, logger="uniover_agent.adapters.tv_nearby")

    await build_finder(None, TvKnown("outra-tv", None))()

    lines = [r for r in caplog.records if r.name == "uniover_agent.adapters.tv_nearby"]
    assert len(lines) == 1
    assert lines[0].levelno == logging.INFO
    text = lines[0].getMessage()
    assert "2" in text
    assert "controlada: nenhuma" in text
    for secret in ("Sala do Sogro", "TCL Quarto", "192.168", "AA:BB", "duid-1"):
        assert secret not in text


async def test_the_line_says_when_the_controlled_tv_answered(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def scan() -> list[DiscoveredTv]:
        return [DiscoveredTv(HOST, "samsung", ("duid-1",), "Sala")]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    caplog.set_level(logging.INFO, logger="uniover_agent.adapters.tv_nearby")

    await build_finder(HOST, TvKnown("duid-1", None))()

    (line,) = [r for r in caplog.records if r.name == "uniover_agent.adapters.tv_nearby"]
    assert "controlada: sim" in line.getMessage()
