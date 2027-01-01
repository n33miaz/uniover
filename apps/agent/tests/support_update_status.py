"""Setup compartilhado pelos testes do estado da auto-atualização."""

from datetime import UTC, datetime

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core import EnvelopeFactory, EnvelopeGate

from .support import AGENT_ID

OLD = "a" * 40
NEW = "b" * 40
LATEST = "c" * 40
NOW = datetime(2026, 10, 24, 15, 0, tzinfo=UTC)
STAMP = "2026-10-24T14:00:00.000Z"


def factory() -> EnvelopeFactory:
    return EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
