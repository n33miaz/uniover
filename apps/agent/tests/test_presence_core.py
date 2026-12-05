"""Serviço de presença: o estado que ele lê, o relato à API e a instalação com elevação."""

import asyncio
import threading
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.presence_service import (
    MAX_UPTIME_SECONDS,
    STOP_DUPLICATE,
    ElevatedStep,
    PresenceReporter,
    PresenceState,
    PresenceTimings,
    install_presence,
    read_state,
    summarize_agent,
    summarize_session,
    uninstall_presence,
)
from uniover_agent.ports import (
    ConnectionReplaced,
    CredentialRejected,
    PolicyViolation,
    TransportError,
)
from uniover_agent.ports.presence import ElevationResult, PresenceApiError, UserSession

AGENT_ID = "sala-pc"
VERSION = "0.80.0"
FAST = PresenceTimings(
    report_seconds=30.0, poll_seconds=0.01, rejected_seconds=0.05, max_backoff_seconds=0.02
)


# ---------------------------------------------------------------------------------------------
# O estado
# ---------------------------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------------------------
# O relato
# ---------------------------------------------------------------------------------------------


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


async def test_reports_on_connect_and_on_change_only() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    await asyncio.sleep(0.05)
    assert len(transport.sent[0]) == 1  # nada mudou, o batimento ainda não venceu
    probe.sessions = [UserSession(1, active=True, locked=True)]
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task
    first, second = bodies(transport.sent[0])
    assert (first["session"], first["agent"]) == ("none", "stopped")
    assert (second["session"], second["agent"]) == ("locked", "stopped")
    assert transport.closed == 1


async def test_reports_again_when_the_heartbeat_is_due() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    clock[0] = FAST.report_seconds
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task


async def test_a_growing_uptime_alone_waits_for_the_heartbeat() -> None:
    class Ticking(FakeProbe):
        def uptime_seconds(self) -> int:
            self.uptime += 5
            return self.uptime

    transport, probe, clock = FakeTransport([]), Ticking(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: probe.reads >= 5)
    assert len(transport.sent[0]) == 1  # só o tempo ligado mudou: o batimento ainda não venceu
    clock[0] = FAST.report_seconds
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task
    first, second = bodies(transport.sent[0])
    assert second["uptimeSeconds"] > first["uptimeSeconds"]


async def test_ignores_anything_the_api_sends() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    transport.inbound = ['{"type":"command.request.v1"}', "lixo"]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    await asyncio.sleep(0.03)
    stop.set()
    await task
    assert transport.attempts == 1
    assert all(m["type"] == "presence.state.v1" for m in transport.sent[0])


async def test_reconnects_after_the_channel_drops_and_reports_again() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    transport.drop()
    await until(lambda: len(transport.sent) == 2 and len(transport.sent[1]) == 1)
    stop.set()
    await task
    assert transport.closed == 2


async def test_retries_while_the_network_is_down() -> None:
    transport, probe, clock = FakeTransport(["down", "down"]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.attempts == 3 and transport.sent)
    stop.set()
    await task


async def test_waits_the_long_pause_after_a_rejected_token() -> None:
    timings = PresenceTimings(
        report_seconds=30.0, poll_seconds=0.01, rejected_seconds=0.3, max_backoff_seconds=0.02
    )
    transport, probe, clock = FakeTransport(["refused"]), FakeProbe(), [0.0]
    service = reporter(transport, probe, clock)
    service.timings = timings
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 1)
    await asyncio.sleep(0.1)
    assert transport.attempts == 1  # sem martelar a API com um token recusado
    await until(lambda: transport.attempts == 2)
    stop.set()
    await task


async def test_a_revocation_while_open_also_waits_the_long_pause() -> None:
    timings = PresenceTimings(
        report_seconds=30.0, poll_seconds=0.01, rejected_seconds=0.3, max_backoff_seconds=0.02
    )
    transport, probe, clock = FakeTransport(["revoked-later"]), FakeProbe(), [0.0]
    service = reporter(transport, probe, clock)
    service.timings = timings
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    transport.drop()
    await until(lambda: transport.closed == 1)
    await asyncio.sleep(0.1)
    assert transport.attempts == 1
    stop.set()
    await task


async def test_stop_ends_the_service_promptly_even_while_waiting() -> None:
    timings = PresenceTimings(rejected_seconds=900.0)
    transport, probe, clock = FakeTransport(["refused"]), FakeProbe(), [0.0]
    service = reporter(transport, probe, clock)
    service.timings = timings
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 1)
    stop.set()
    async with asyncio.timeout(1.0):
        await task


async def test_stop_cancels_a_connection_that_is_still_opening() -> None:
    class Opening(FakeTransport):
        def __init__(self) -> None:
            super().__init__([])
            self.entered = asyncio.Event()
            self.cancelled = False

        async def connect(self) -> None:
            self.attempts += 1
            self.entered.set()
            try:
                await asyncio.Event().wait()  # a API não termina o aperto de mão
            except asyncio.CancelledError:
                self.cancelled = True
                raise

    transport = Opening()
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, FakeProbe(), [0.0]).run(stop))
    async with asyncio.timeout(1.0):
        await transport.entered.wait()
    stop.set()
    async with asyncio.timeout(1.0):
        await task
    assert transport.cancelled
    assert transport.closed == 1
    assert transport.attempts == 1


class Pauses:
    """As esperas entre tentativas, anotadas em vez de dormidas; `advance` anda o relógio falso
    junto (para simular esperas longas sem esperar)."""

    def __init__(self, clock: list[float], *, advance: bool = False) -> None:
        self.clock = clock
        self.advance = advance
        self.waits: list[float] = []

    async def __call__(self, stop: asyncio.Event, seconds: float) -> None:
        self.waits.append(seconds)
        if self.advance:
            self.clock[0] += seconds
        await asyncio.sleep(0)


CADENCE = PresenceTimings(
    report_seconds=30.0,
    poll_seconds=0.01,
    rejected_seconds=900.0,
    replaced_seconds=60.0,
    refused_seconds=1800.0,
    stable_seconds=60.0,
    max_backoff_seconds=8.0,
)


def paced(
    transport: FakeTransport,
    clock: list[float],
    timings: PresenceTimings = CADENCE,
    *,
    advance: bool = False,
) -> tuple[PresenceReporter, Pauses]:
    service = reporter(transport, FakeProbe(), clock)
    service.timings = timings
    pauses = Pauses(clock, advance=advance)
    service.pause = pauses
    return service, pauses


async def test_a_replaced_connection_waits_the_replaced_pause_instead_of_one_second() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {1: ConnectionReplaced("4409")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 2 and transport.sent[1])
    stop.set()
    await task
    assert pauses.waits == [CADENCE.replaced_seconds]
    assert service.stop_reason is None


async def test_two_replacements_in_the_window_stop_the_service_as_a_duplicate() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {1: ConnectionReplaced("4409"), 2: ConnectionReplaced("4409")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    async with asyncio.timeout(2.0):
        await service.run(stop)  # volta sozinho, sem `stop`
    assert not stop.is_set()
    assert service.stop_reason == STOP_DUPLICATE
    assert transport.attempts == 2
    assert pauses.waits == [CADENCE.replaced_seconds]


async def test_replacements_far_apart_are_not_a_duplicate() -> None:
    timings = PresenceTimings(
        poll_seconds=0.01, replaced_seconds=700.0, duplicate_window_seconds=600.0
    )
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {n: ConnectionReplaced("4409") for n in (1, 2, 3)}
    service, pauses = paced(transport, clock, timings, advance=True)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 4 and transport.sent[3])
    stop.set()
    await task
    assert service.stop_reason is None
    assert pauses.waits == [700.0, 700.0, 700.0]


async def test_a_policy_close_waits_the_refused_pause() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {1: PolicyViolation("código 1008")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 2 and transport.sent[1])
    stop.set()
    await task
    assert pauses.waits == [CADENCE.refused_seconds]


async def test_a_channel_that_keeps_closing_right_away_backs_off() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {n: TransportError("fechada pelo servidor") for n in range(1, 6)}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 6 and transport.sent[5])
    stop.set()
    await task
    assert pauses.waits == [1.0, 2.0, 4.0, 8.0, 8.0]


async def test_a_connection_that_lasted_resets_the_backoff() -> None:
    class Lasting(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            clock[0] += CADENCE.stable_seconds  # esta conexão durou o bastante
            await super().send(message)

    clock = [0.0]
    transport = Lasting(["down", "down"])
    transport.closing = {3: TransportError("caiu")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 4 and transport.sent[1])
    stop.set()
    await task
    assert pauses.waits == [1.0, 2.0, 1.0]


async def test_a_failed_windows_read_keeps_the_channel_and_the_last_report() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    probe.failing = True
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: probe.reads >= 3)
    assert transport.sent == [[]]  # nada inventado enquanto a leitura falha
    probe.failing = False
    await until(lambda: len(transport.sent[0]) == 1)
    probe.failing = True
    reads = probe.reads
    await until(lambda: probe.reads >= reads + 3)
    probe.sessions = [UserSession(1, active=True, locked=False)]
    probe.failing = False
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task
    assert transport.attempts == 1
    assert transport.closed == 1
    first, second = bodies(transport.sent[0])
    assert (first["session"], second["session"]) == ("none", "open")


# ---------------------------------------------------------------------------------------------
# Instalar e remover
# ---------------------------------------------------------------------------------------------

TOKEN = "uo_prs_" + "A" * 43
DEVICE = "device-token-de-teste"
STEP = ElevatedStep(Path("C:/app/tools/install-presence.ps1"), ("-Action", "install"))
UNINSTALL_STEP = ElevatedStep(STEP.script, ("-Action", "uninstall"))


class FakeApi:
    def __init__(self, *, fail_issue: bool = False, fail_revoke: bool = False) -> None:
        self.calls: list[str] = []
        self.fail_issue = fail_issue
        self.fail_revoke = fail_revoke

    async def issue(self, device_token: str) -> str:
        self.calls.append(f"issue:{device_token}")
        if self.fail_issue:
            raise PresenceApiError("fora do ar")
        return TOKEN

    async def revoke(self, device_token: str) -> None:
        self.calls.append(f"revoke:{device_token}")
        if self.fail_revoke:
            raise PresenceApiError("fora do ar")


class FakeSealer:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail

    def seal(self, token: str) -> bytes:
        if self.fail:
            raise OSError("dpapi")
        return b"sealed:" + token[::-1].encode()


class FakeHandoff:
    def __init__(self) -> None:
        self.written: list[bytes] = []
        self.discarded: list[Path] = []

    def write(self, blob: bytes) -> Path:
        self.written.append(blob)
        return Path("C:/tmp/uniover-presence-x/handoff.bin")

    def discard(self, path: Path) -> None:
        self.discarded.append(path)


class FakeElevator:
    def __init__(self, result: ElevationResult) -> None:
        self.result = result
        self.runs: list[tuple[Path, list[str]]] = []

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.runs.append((script, arguments))
        return self.result


async def install(
    api: FakeApi, elevator: FakeElevator, sealer: FakeSealer | None = None
) -> tuple[str, FakeHandoff]:
    handoff = FakeHandoff()
    outcome = await install_presence(
        device_token=DEVICE,
        step=STEP,
        api=api,
        sealer=sealer or FakeSealer(),
        handoff=handoff,
        elevator=elevator,
    )
    return outcome, handoff


async def test_install_hands_only_the_sealed_token_path_to_the_elevated_step() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("ok", 0))
    outcome, handoff = await install(api, elevator)
    assert outcome == "installed"
    assert api.calls == [f"issue:{DEVICE}"]
    [(script, arguments)] = elevator.runs
    assert script == STEP.script
    assert arguments == ["-Action", "install", "-Handoff", str(handoff.discarded[0])]
    assert handoff.written == [b"sealed:" + TOKEN[::-1].encode()]
    assert all(TOKEN not in argument and DEVICE not in argument for argument in arguments)


async def test_refused_uac_changes_nothing_and_discards_the_handoff() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("cancelled"))
    outcome, handoff = await install(api, elevator)
    assert outcome == "cancelled"
    assert len(handoff.discarded) == 1
    assert api.calls == [f"issue:{DEVICE}"]  # o token novo fica pendente; o atual segue valendo


async def test_a_failed_elevated_step_still_discards_the_handoff() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("failed", 1))
    outcome, handoff = await install(api, elevator)
    assert outcome == "failed"
    assert len(handoff.discarded) == 1


async def test_an_exception_in_the_elevated_step_still_discards_the_handoff() -> None:
    class Broken(FakeElevator):
        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            raise OSError("shell")

    handoff = FakeHandoff()
    with pytest.raises(OSError, match="shell"):
        await install_presence(
            device_token=DEVICE,
            step=STEP,
            api=FakeApi(),
            sealer=FakeSealer(),
            handoff=handoff,
            elevator=Broken(ElevationResult("ok")),
        )
    assert len(handoff.discarded) == 1


class HeldElevator(FakeElevator):
    """O passo elevado que só termina quando o teste solta (o UAC ainda na tela)."""

    def __init__(self) -> None:
        super().__init__(ElevationResult("ok", 0))
        self.started = threading.Event()
        self.release = threading.Event()

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.started.set()
        self.release.wait(timeout=5)
        return super().run(script, arguments)


async def test_cancelling_keeps_the_handoff_until_the_elevated_step_returns() -> None:
    elevator, handoff = HeldElevator(), FakeHandoff()
    task = asyncio.create_task(
        install_presence(
            device_token=DEVICE,
            step=STEP,
            api=FakeApi(),
            sealer=FakeSealer(),
            handoff=handoff,
            elevator=elevator,
        )
    )
    assert await asyncio.to_thread(elevator.started.wait, 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert handoff.discarded == []  # o script elevado ainda pode ler a passagem
    elevator.release.set()
    await until(lambda: handoff.discarded)
    assert len(elevator.runs) == 1
    assert len(handoff.discarded) == 1


async def test_cancelling_before_the_worker_starts_discards_and_never_elevates() -> None:
    loop = asyncio.get_running_loop()
    executor = ThreadPoolExecutor(max_workers=1)
    loop.set_default_executor(executor)
    busy = threading.Event()
    blocker = loop.run_in_executor(None, busy.wait, 5)
    elevator, handoff = FakeElevator(ElevationResult("ok", 0)), FakeHandoff()
    try:
        task = asyncio.create_task(
            install_presence(
                device_token=DEVICE,
                step=STEP,
                api=FakeApi(),
                sealer=FakeSealer(),
                handoff=handoff,
                elevator=elevator,
            )
        )
        await until(lambda: handoff.written)
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert len(handoff.discarded) == 1
    finally:
        busy.set()
        await blocker
    await asyncio.to_thread(lambda: None)  # a fila do executor andou
    assert elevator.runs == []
    assert len(handoff.discarded) == 1


async def test_no_elevation_when_the_api_does_not_issue_the_token() -> None:
    elevator = FakeElevator(ElevationResult("ok", 0))
    outcome, handoff = await install(FakeApi(fail_issue=True), elevator)
    assert outcome == "api_failed"
    assert elevator.runs == []
    assert handoff.written == []


async def test_no_elevation_when_the_token_cannot_be_sealed() -> None:
    elevator = FakeElevator(ElevationResult("ok", 0))
    outcome, handoff = await install(FakeApi(), elevator, FakeSealer(fail=True))
    assert outcome == "failed"
    assert elevator.runs == []
    assert handoff.written == []


async def uninstall(api: FakeApi, elevator: FakeElevator, device_token: str | None = DEVICE) -> str:
    return await uninstall_presence(
        device_token=device_token, step=UNINSTALL_STEP, api=api, elevator=elevator
    )


async def test_uninstall_removes_the_service_before_revoking_the_token() -> None:
    trace: list[str] = []

    class Tracing(FakeElevator):
        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            trace.append(f"elevated:{' '.join(arguments)}")
            return super().run(script, arguments)

    class TracingApi(FakeApi):
        async def revoke(self, device_token: str) -> None:
            trace.append(f"revoke:{device_token}")
            await super().revoke(device_token)

    assert await uninstall(TracingApi(), Tracing(ElevationResult("ok", 0))) == "removed"
    assert trace == ["elevated:-Action uninstall", f"revoke:{DEVICE}"]


async def test_refused_uac_on_uninstall_keeps_service_and_token() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("cancelled"))
    assert await uninstall(api, elevator) == "cancelled"
    assert api.calls == []


async def test_failed_uninstall_keeps_the_token() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("failed", 1))
    assert await uninstall(api, elevator) == "failed"
    assert api.calls == []


async def test_uninstall_without_api_leaves_the_token_for_later() -> None:
    elevator = FakeElevator(ElevationResult("ok", 0))
    assert await uninstall(FakeApi(fail_revoke=True), elevator) == "removed_api_pending"
    api = FakeApi()
    assert await uninstall(api, elevator, device_token=None) == "removed_api_pending"
    assert api.calls == []
