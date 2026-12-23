"""The name a TV declares is free text: it must never keep the list of TVs from being sent."""

import json
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import build_finder
from uniover_agent.core.domain import Command, ResultStatus
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.tv.discovery import tv_discover_handler
from uniover_agent.core.tv.locator import TvKnown

from .support import AGENT_ID


class WireTransport(FakeTransport):
    """Encodes each message as the WebSocket does: compact JSON sent as UTF-8 text."""

    async def send(self, message: dict[str, Any]) -> None:
        wire = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        await super().send(json.loads(wire))


@pytest.mark.parametrize(
    ("declared", "shown"),
    [
        ("Sala \ud800", "Sala"),
        ("\udfff", None),
        ("Quarto\x00\x1b\x7f", "Quarto"),
        ("Televisão 📺 👨\u200d👩\u200d👧", "Televisão 📺 👨\u200d👩\u200d👧"),
        ("a" * 70, "a" * 60),
        (None, None),
    ],
)
async def test_a_tv_name_never_keeps_the_list_from_being_sent(
    monkeypatch: pytest.MonkeyPatch,
    declared: str | None,
    shown: str | None,
) -> None:
    async def scan() -> list[DiscoveredTv]:
        return [
            DiscoveredTv("192.168.0.50", "samsung", ("duid-1",), declared),
            DiscoveredTv("192.168.0.77", "android", (), "TCL Quarto"),
        ]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    transport = WireTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
    finder = build_finder(None, TvKnown(None, None), pc_name="pc", networks=lambda: [])
    handle = tv_discover_handler(finder, transport, envelopes)

    result = await handle(
        Command(
            "01900000-0000-7000-8000-000000000001",
            "tv.discover.v1",
            {"requestId": "01900000-0000-7000-8000-000000000002"},
        )
    )

    assert result.status is ResultStatus.OK
    assert [tv["name"] for tv in transport.sent[0]["body"]["tvs"]] == [shown, "TCL Quarto"]
