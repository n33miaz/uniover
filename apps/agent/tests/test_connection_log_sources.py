"""Log sources exposed by the agent connection."""

from pathlib import Path

import pytest

from uniover_agent.adapters.agent_log_file import SUPERVISOR_HEADER, UPDATE_HEADER
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.composition import connection, system
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus


@pytest.mark.parametrize("configured_exists", [False, True])
async def test_log_request_includes_supervisor_output_and_uses_the_legacy_log_as_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, configured_exists: bool
) -> None:
    monkeypatch.setattr(connection, "installation_base", lambda: tmp_path)
    log_dir = tmp_path / "logs"
    log_dir.mkdir()
    configured = log_dir / "custom-agent.log"
    if configured_exists:
        configured.write_text("configured agent entry\n", encoding="utf-8")
    (tmp_path / "agent.log").write_text("legacy agent entry\n", encoding="utf-8")
    (log_dir / "supervisor.log").write_text("supervisor entry\n", encoding="utf-8")
    clock = FakeClock()
    transport = FakeTransport()
    envelopes = EnvelopeFactory("pc-test", EnvelopeGate("pc-test"), clock)
    handlers = connection.build_remote_care(
        Settings(log_file=str(configured)), transport, envelopes, FakeSecretStore(), "pc-test"
    )

    request = Command(
        "0192f1e4-0000-7000-8000-000000000001",
        "agent.logs.request.v1",
        {"requestId": "0192f1e4-0000-7000-8000-000000000002", "lines": 8},
    )
    assert (await handlers[request.type](request)).status is ResultStatus.OK
    (excerpt,) = transport.sent
    assert excerpt["type"] == "agent.logs.v1"
    assert excerpt["body"]["text"].splitlines() == [
        "configured agent entry" if configured_exists else "legacy agent entry",
        SUPERVISOR_HEADER,
        "supervisor entry",
    ]


@pytest.mark.parametrize("configured", [".", Path.cwd().anchor])
async def test_a_log_file_without_a_name_still_assembles_remote_care(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, configured: str
) -> None:
    monkeypatch.setattr(connection, "installation_base", lambda: tmp_path)
    monkeypatch.setattr(system, "installation_base", lambda: tmp_path)
    (tmp_path / "logs").mkdir()
    (tmp_path / "agent.log").write_text("legacy agent entry\n", encoding="utf-8")
    (tmp_path / "logs" / "update.log").write_text("update entry\n", encoding="utf-8")
    transport = FakeTransport()
    envelopes = EnvelopeFactory("pc-test", EnvelopeGate("pc-test"), FakeClock())

    handlers = connection.build_remote_care(
        Settings(log_file=configured), transport, envelopes, FakeSecretStore(), "pc-test"
    )

    request = Command(
        "0192f1e4-0000-7000-8000-000000000001",
        "agent.logs.request.v1",
        {"requestId": "0192f1e4-0000-7000-8000-000000000002", "lines": 8},
    )
    assert (await handlers[request.type](request)).status is ResultStatus.OK
    (excerpt,) = transport.sent
    assert excerpt["body"]["text"].splitlines() == [
        "legacy agent entry",
        UPDATE_HEADER,
        "update entry",
    ]
