"""Serviço de presença: o estado que ele lê e o envelope que o leva."""

import pytest

from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.presence_service import (
    MAX_UPTIME_SECONDS,
    PresenceState,
    read_state,
    summarize_agent,
    summarize_session,
)
from uniover_agent.ports.presence import UserSession

from .support_presence_core import AGENT_ID, VERSION, FakeProbe


def test_no_user_session_means_none() -> None:
    assert summarize_session([]) == "none"


def test_an_unlocked_session_on_screen_is_open() -> None:
    assert summarize_session([UserSession(1, active=True, locked=False)]) == "open"


@pytest.mark.parametrize(
    "session",
    [
        UserSession(1, active=True, locked=True),
        UserSession(1, active=True, locked=None),
        UserSession(1, active=False, locked=False),
    ],
)
def test_locked_unknown_or_disconnected_sessions_count_as_locked(session: UserSession) -> None:
    assert summarize_session([session]) == "locked"


def test_one_open_session_among_others_is_open() -> None:
    sessions = [
        UserSession(1, active=False, locked=True),
        UserSession(2, active=True, locked=False),
    ]
    assert summarize_session(sessions) == "open"


def test_agent_running_in_any_session_wins() -> None:
    sessions = [
        UserSession(1, active=True, locked=False),
        UserSession(2, active=False, locked=True),
    ]
    answers = {1: None, 2: True}
    assert summarize_agent(sessions, answers.__getitem__) == "running"


def test_agent_unknown_when_a_session_cannot_be_read() -> None:
    sessions = [
        UserSession(1, active=True, locked=False),
        UserSession(2, active=False, locked=True),
    ]
    answers = {1: False, 2: None}
    assert summarize_agent(sessions, answers.__getitem__) == "unknown"


def test_agent_stopped_without_sessions_or_mutex() -> None:
    assert summarize_agent([], lambda _: True) == "stopped"
    assert summarize_agent([UserSession(1, True, False)], lambda _: False) == "stopped"


def test_read_state_clamps_uptime_to_the_contract() -> None:
    probe = FakeProbe()
    probe.uptime = -5
    assert read_state(probe) == PresenceState("none", "stopped", 0)
    probe.uptime = MAX_UPTIME_SECONDS + 10
    probe.sessions = [UserSession(1, active=True, locked=False)]
    probe.running = {1: True}
    assert read_state(probe) == PresenceState("open", "running", MAX_UPTIME_SECONDS)


def test_the_envelope_is_valid_against_the_contract() -> None:
    gate = EnvelopeGate(AGENT_ID)
    message = EnvelopeFactory(AGENT_ID, gate, SystemClock()).presence_state(
        uptime_seconds=3600, session="none", agent="stopped", service_version=VERSION
    )
    assert message["type"] == "presence.state.v1"
    assert message["correlationId"] is None
    assert message["source"] == f"agent:{AGENT_ID}"
    assert message["body"] == {
        "uptimeSeconds": 3600,
        "session": "none",
        "agent": "stopped",
        "serviceVersion": VERSION,
    }


def test_the_contract_refuses_a_state_outside_the_enum() -> None:
    gate = EnvelopeGate(AGENT_ID)
    with pytest.raises(ValueError, match="fora do contrato"):
        EnvelopeFactory(AGENT_ID, gate, SystemClock()).presence_state(
            uptime_seconds=1, session="unlocked", agent="running", service_version=VERSION
        )
