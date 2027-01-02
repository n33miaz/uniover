"""Apoio dos testes do serviço de presença: o probe e o canal falsos e o relator montado neles."""

import asyncio
from collections.abc import AsyncIterator
from typing import Any

from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.presence_service import PresenceReporter, PresenceTimings
from uniover_agent.ports import CredentialRejected, TransportError
from uniover_agent.ports.presence import UserSession

AGENT_ID = "sala-pc"
VERSION = "0.80.0"
FAST = PresenceTimings(
    report_seconds=30.0, poll_seconds=0.01, rejected_seconds=0.05, max_backoff_seconds=0.02
)


class FakeProbe:
    def __init__(self) -> None:
        self.uptime = 120
        self.sessions: list[UserSession] = []
        self.running: dict[int, bool | None] = {}
        self.reads = 0
        self.failing = False

    def uptime_seconds(self) -> int:
        return self.uptime

    def user_sessions(self) -> list[UserSession]:
        self.reads += 1
        if self.failing:
            raise OSError("WTSEnumerateSessionsW falhou")
        return list(self.sessions)

    def agent_running(self, session_id: int) -> bool | None:
        return self.running.get(session_id, False)


class FakeTransport:
    """Um canal por `connect`; `script` diz como cada tentativa termina."""

    def __init__(self, script: list[str]) -> None:
        self.script = script
        self.attempts = 0
        self.sent: list[list[dict[str, Any]]] = []
        self.closed = 0
        self.inbound: list[str] = []
        self._end: asyncio.Event | None = None
        self._failure: Exception | None = None
        # Tentativa (1, 2, ...) -> como a API fecha o canal logo depois do primeiro relato.
        self.closing: dict[int, Exception] = {}

    @property
    def connected(self) -> bool:
        return self._end is not None

    async def connect(self) -> None:
        step = self.script[self.attempts] if self.attempts < len(self.script) else "open"
        self.attempts += 1
        if step == "refused":
            raise CredentialRejected("401")
        if step == "down":
            raise TransportError("sem rede")
        self._end = asyncio.Event()
        self._failure = CredentialRejected("4403") if step == "revoked-later" else None
        self.sent.append([])

    async def send(self, message: dict[str, Any]) -> None:
        self.sent[-1].append(message)
        failure = self.closing.get(self.attempts)
        if failure is not None and len(self.sent[-1]) == 1:
            assert self._end is not None
            self._failure = failure
            self._end.set()

    async def incoming(self) -> AsyncIterator[str | bytes]:
        for raw in self.inbound:
            yield raw
        assert self._end is not None
        await self._end.wait()
        if self._failure is not None:
            raise self._failure

    def drop(self) -> None:
        assert self._end is not None
        self._end.set()

    async def close(self) -> None:
        self.closed += 1
        self._end = None


def reporter(transport: FakeTransport, probe: FakeProbe, clock: list[float]) -> PresenceReporter:
    gate = EnvelopeGate(AGENT_ID)
    return PresenceReporter(
        transport=transport,
        envelopes=EnvelopeFactory(AGENT_ID, gate, SystemClock()),
        probe=probe,
        service_version=VERSION,
        timings=FAST,
        monotonic=lambda: clock[0],
        jitter=lambda: 1.0,
    )


async def until(condition: Any) -> None:
    async with asyncio.timeout(2.0):
        while not condition():  # noqa: ASYNC110 - o transporte falso não avisa
            await asyncio.sleep(0.005)


def bodies(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [m["body"] for m in messages]
