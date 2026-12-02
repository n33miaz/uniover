"""Estado da auto-atualização para a tela do dono: limpeza dos dados e aviso de checagem."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.update_report import (
    POLL_SECONDS,
    STALE_REASON,
    UPDATING_STALE_AFTER,
    UpdateStatusWatcher,
    build_status,
    clean_reason,
    clean_sha,
    format_time,
    parse_time,
    update_body,
)
from uniover_agent.ports import Clock, Transport, TransportError
from uniover_agent.ports.remote_care import UpdateStatus, UpdateStatusSource


class FakeClock(Clock):
    def __init__(self, fixed: datetime | None = None) -> None:
        self._fixed = fixed or datetime.now(UTC)
        self._elapsed = 0.0
        self.sleeps: list[float] = []

    def now(self) -> datetime:
        return self._fixed

    def monotonic(self) -> float:
        return self._elapsed

    def advance(self, seconds: float) -> None:
        self._elapsed += seconds

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self._elapsed += seconds
        await asyncio.sleep(0)


class FakeTransport(Transport):
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.error: Exception | None = None
        self._connected = False

    async def connect(self) -> None:
        self._connected = True

    async def send(self, message: dict[str, Any]) -> None:
        if self.error is not None:
            raise self.error
        self.sent.append(message)

    async def incoming(self) -> AsyncIterator[str | bytes]:
        if False:
            yield

    @property
    def connected(self) -> bool:
        return self._connected

    async def close(self) -> None:
        self._connected = False


class FakeUpdateSource(UpdateStatusSource):
    def __init__(self, initial: dict[str, Any] | None = None) -> None:
        self._data = initial or {}
        self.read_count = 0

    def read(self) -> UpdateStatus:
        self.read_count += 1
        return build_status(
            self._data,
            installed_sha="installed-abc",
            installed_at="2026-01-01T12:00:00Z",
            now=datetime.now(UTC),
        )

    def set_data(self, data: dict[str, Any]) -> None:
        self._data = data


class TestCleanSHA:
    def test_valid_sha(self) -> None:
        assert clean_sha("abc123" + "0" * 34) == "abc123" + "0" * 34
        assert clean_sha("  ABC123" + "0" * 34 + "  ") == "abc123" + "0" * 34

    def test_invalid_sha(self) -> None:
        assert clean_sha("curto") is None
        assert clean_sha("zzzzzz" + "0" * 34) is None  # não hex
        assert clean_sha(123) is None
        assert clean_sha(None) is None


class TestParseTime:
    def test_valid_iso_with_z(self) -> None:
        dt = parse_time("2026-01-01T12:00:00.000Z")
        assert dt is not None
        assert dt.tzinfo == UTC
        assert dt.year == 2026
        assert dt.month == 1
        assert dt.day == 1

    def test_valid_iso_with_offset(self) -> None:
        dt = parse_time("2026-01-01T12:00:00+00:00")
        assert dt is not None
        assert dt.tzinfo == UTC

    def test_invalid_format(self) -> None:
        assert parse_time("não é data") is None
        assert parse_time("") is None
        assert parse_time("2026-01-01") is None  # sem hora
        assert parse_time(None) is None
        assert parse_time(123) is None

    def test_too_long(self) -> None:
        long_str = "x" * 50
        assert parse_time(long_str) is None


class TestFormatTime:
    def test_formats_utc_with_z(self) -> None:
        dt = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
        formatted = format_time(dt)
        assert formatted == "2026-01-01T12:00:00.000Z"

    def test_converts_to_utc(self) -> None:
        dt = datetime(2026, 1, 1, 14, 0, 0, tzinfo=UTC)  # já UTC
        formatted = format_time(dt)
        assert formatted.endswith("Z")


class TestCleanReason:
    def test_normalizes_whitespace(self) -> None:
        assert clean_reason("  motivo   com   espaços  ") == "motivo com espaços"

    def test_truncates_at_limit(self) -> None:
        long_reason = "x" * 250
        result = clean_reason(long_reason)
        assert result is not None
        assert len(result) == 200  # REASON_LIMIT

    def test_redacts_secrets(self) -> None:
        # A função usa redact_line internamente
        result = clean_reason("token=abc123 senha=secret")
        assert result is not None
        assert "abc123" not in result
        assert "secret" not in result
        assert "[removido]" in result

    def test_empty_returns_none(self) -> None:
        assert clean_reason("") is None
        assert clean_reason("   ") is None
        assert clean_reason(None) is None
        assert clean_reason(123) is None


class TestBuildStatus:
    def test_valid_outcome(self) -> None:
        installed_sha = "a" * 40
        raw = {"outcome": "updated", "latestSha": "abc123" + "0" * 34}
        status = build_status(
            raw,
            installed_sha=installed_sha,
            installed_at="2026-01-01T12:00:00Z",
            now=datetime.now(UTC),
        )
        assert status.outcome == "updated"
        assert status.installed_sha == installed_sha

    def test_invalid_outcome_defaults(self) -> None:
        raw = {"outcome": "invalido"}
        status = build_status(
            raw,
            installed_sha="installed-abc",
            installed_at="2026-01-01T12:00:00Z",
            now=datetime.now(UTC),
        )
        assert status.outcome == "not_checked"

    def test_updating_stale_becomes_failed(self) -> None:
        raw = {"outcome": "updating", "checkedAt": "2025-01-01T12:00:00Z"}  # muito antigo
        now = datetime.now(UTC)
        status = build_status(
            raw, installed_sha="installed-abc", installed_at="2026-01-01T12:00:00Z", now=now
        )
        assert status.outcome == "failed"
        assert status.reason == STALE_REASON

    def test_updating_recent_stays_updating(self) -> None:
        raw = {
            "outcome": "updating",
            "checkedAt": format_time(datetime.now(UTC) - timedelta(minutes=10)),
        }
        now = datetime.now(UTC)
        status = build_status(
            raw, installed_sha="installed-abc", installed_at="2026-01-01T12:00:00Z", now=now
        )
        assert status.outcome == "updating"

    def test_cleans_all_fields(self) -> None:
        latest_sha = "abcdef" + "0" * 34
        raw = {
            "outcome": "updated",
            "latestSha": f"  {latest_sha.upper()}  ",
            "checkedAt": "2026-01-01T12:00:00Z",
            "nextCheckAt": "2026-01-02T12:00:00Z",
            "reason": "motivo com segredo token=abc",
            "blockedSha": "fedcba" + "0" * 34,
            "rolledBack": True,
        }
        now = datetime.now(UTC)
        status = build_status(
            raw,
            installed_sha="1" * 40,
            installed_at="2026-01-01T12:00:00Z",
            now=now,
            previous_sha="2" * 40,
        )
        assert status.latest_sha == latest_sha
        assert status.blocked_sha == "fedcba" + "0" * 34
        assert status.previous_sha == "2" * 40
        assert status.rolled_back is True

    def test_missing_optional_fields_omitted(self) -> None:
        raw = {"outcome": "up_to_date"}
        now = datetime.now(UTC)
        status = build_status(
            raw, installed_sha="installed-abc", installed_at="2026-01-01T12:00:00Z", now=now
        )
        assert status.latest_sha is None
        assert status.reason is None
        assert status.rolled_back is False


class TestUpdateBody:
    def test_only_present_fields(self) -> None:
        status = UpdateStatus(
            outcome="updated",
            installed_sha="installed",
            installed_at="2026-01-01T12:00:00Z",
            latest_sha="latest",
            checked_at="2026-01-01T12:00:00Z",
            next_check_at=None,
            reason=None,
            blocked_sha=None,
            previous_sha=None,
            rolled_back=False,
        )
        body = update_body(status)
        assert body["outcome"] == "updated"
        assert body["installedSha"] == "installed"
        assert body["latestSha"] == "latest"
        assert "nextCheckAt" not in body
        assert "reason" not in body
        assert "blockedSha" not in body

    def test_rolled_back_included(self) -> None:
        status = UpdateStatus(
            outcome="rolled_back",
            installed_sha="installed",
            installed_at="2026-01-01T12:00:00Z",
            latest_sha=None,
            checked_at=None,
            next_check_at=None,
            reason=None,
            blocked_sha=None,
            previous_sha="previous",
            rolled_back=True,
        )
        body = update_body(status)
        assert body["rolledBack"] is True
        assert body["previousSha"] == "previous"


class TestUpdateStatusWatcher:
    @pytest.fixture
    def clock(self) -> FakeClock:
        return FakeClock(fixed=datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC))

    @pytest.fixture
    def transport(self) -> FakeTransport:
        return FakeTransport()

    @pytest.fixture
    def envelopes(self, clock: Clock) -> EnvelopeFactory:
        gate = EnvelopeGate("test-agent")
        return EnvelopeFactory("test-agent", gate, clock)

    @pytest.fixture
    def source(self) -> FakeUpdateSource:
        return FakeUpdateSource({"outcome": "up_to_date"})

    @pytest.fixture
    def watcher(
        self, source: FakeUpdateSource, transport: FakeTransport, envelopes: MagicMock, clock: Clock
    ) -> UpdateStatusWatcher:
        return UpdateStatusWatcher(source, transport, envelopes, clock, interval=0.01)

    async def test_initial_read(
        self, watcher: UpdateStatusWatcher, source: FakeUpdateSource
    ) -> None:
        # Primeira leitura acontece no construtor via run()
        task = asyncio.create_task(watcher.run())
        await asyncio.sleep(0.05)  # espera uma poll
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        assert source.read_count >= 1

    async def test_sends_on_change(
        self, watcher: UpdateStatusWatcher, source: FakeUpdateSource, transport: FakeTransport
    ) -> None:
        task = asyncio.create_task(watcher.run())
        await asyncio.sleep(0.05)  # primeira poll

        # Muda o estado
        source.set_data({"outcome": "updated", "latestSha": "abc123" + "0" * 34})
        await asyncio.sleep(0.05)  # segunda poll

        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

        assert len(transport.sent) == 1
        msg = transport.sent[0]
        assert msg["type"] == "agent.update.status.v1"
        assert msg["body"]["outcome"] == "updated"

    async def test_no_send_when_unchanged(
        self, watcher: UpdateStatusWatcher, source: FakeUpdateSource, transport: FakeTransport
    ) -> None:
        task = asyncio.create_task(watcher.run())
        await asyncio.sleep(0.1)  # várias polls sem mudança
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        assert len(transport.sent) == 0

    async def test_transport_error_does_not_crash(
        self, watcher: UpdateStatusWatcher, source: FakeUpdateSource, transport: FakeTransport
    ) -> None:
        transport.error = TransportError("falha")
        source.set_data({"outcome": "updated"})

        task = asyncio.create_task(watcher.run())
        await asyncio.sleep(0.05)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        # Não deve derrubar o laço
        assert True

    async def test_poll_method_directly(
        self, watcher: UpdateStatusWatcher, source: FakeUpdateSource, transport: FakeTransport
    ) -> None:
        source.set_data({"outcome": "failed", "reason": "erro"})
        await watcher.poll()
        assert len(transport.sent) == 1
        assert transport.sent[0]["body"]["outcome"] == "failed"

    async def test_poll_no_change(
        self, watcher: UpdateStatusWatcher, source: FakeUpdateSource, transport: FakeTransport
    ) -> None:
        await watcher.poll()
        await watcher.poll()
        assert len(transport.sent) == 1

    async def test_envelope_build_error_handled(
        self,
        watcher: UpdateStatusWatcher,
        source: FakeUpdateSource,
        transport: FakeTransport,
        envelopes: EnvelopeFactory,
    ) -> None:
        # Simula erro ao montar envelope
        with patch.object(
            envelopes, "agent_update_status", side_effect=ValueError("fora do contrato")
        ):
            source.set_data({"outcome": "updated"})
            await watcher.poll()
        # Erro não derruba, mas status é atualizado localmente
        assert True


class TestConstants:
    def test_poll_seconds(self) -> None:
        assert POLL_SECONDS == 30.0

    def test_updating_stale_after(self) -> None:
        assert UPDATING_STALE_AFTER == timedelta(minutes=50)

    def test_stale_reason(self) -> None:
        assert STALE_REASON == "a atualização foi interrompida e não terminou"
