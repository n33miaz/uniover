"""O desligamento agendado do PC: a mesma contagem, presa a uma hora do relógio."""

import json
import math
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_windows
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_windows import (
    SCHEDULE_CHECK_SECONDS,
    WindowsPcPower,
)
from uniover_agent.adapters.power_countdown_file import (
    POWER_COUNTDOWN_FILE,
    PowerCountdownFile,
)
from uniover_agent.composition.connection_capabilities import (
    API_LISTED_CAPABILITIES,
    declarable_capabilities,
)
from uniover_agent.composition.pc import build_pc
from uniover_agent.config import Settings
from uniover_agent.contracts.registry import MESSAGE_MODELS
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.domain import Command, ResultStatus
from uniover_agent.core.pc.handlers import PC_POWER_SCHEDULE_CAPABILITY, pc_power_handler
from uniover_agent.core.pc.power_outcomes import PendingOutcomes, PowerOutcomes
from uniover_agent.ports.pc import MAX_SCHEDULE_SECONDS, MIN_SCHEDULE_SECONDS

from .support import AGENT_ID

ID_A = "0192f1e4-0000-7000-8000-0000000000a1"
ID_B = "0192f1e4-0000-7000-8000-0000000000b2"
START = 1_800_000_000.0
NOTICE = 30
MINUTE = 60.0


class Timers:
    """Os temporizadores e a hora do PC: `run` anda acordado, `sleep` salta a hora sem disparar."""

    def __init__(self) -> None:
        self.now = START
        self.waiting: list[tuple[float, Callable[[], None], Timers.Handle]] = []

    class Handle:
        def __init__(self) -> None:
            self.cancelled = False

        def cancel(self) -> None:
            self.cancelled = True

    def __call__(self, delay: float, callback: Callable[[], None]) -> Timers.Handle:
        handle = Timers.Handle()
        self.waiting.append((self.now + delay, callback, handle))
        return handle

    def run(self, seconds: float) -> None:
        end = self.now + seconds
        while live := [w for w in self.waiting if not w[2].cancelled and w[0] <= end]:
            item = min(live, key=lambda w: w[0])
            self.waiting.remove(item)
            self.now = max(self.now, item[0])
            item[1]()
        self.now = end

    def sleep(self, seconds: float) -> None:
        """O PC dorme: a hora anda, e o temporizador pendente só dispara depois de acordar."""
        self.now += seconds
        self.waiting = [(max(at, self.now), call, handle) for at, call, handle in self.waiting]


class Notice:
    def __init__(self) -> None:
        self.shown: list[tuple[str, str, int]] = []
        self.closed: list[str] = []
        self.cancel: Callable[[], None] = lambda: None

    def show(
        self, countdown_id: str, action: str, seconds: int, cancel: Callable[[], None]
    ) -> None:
        self.shown.append((countdown_id, action, seconds))
        self.cancel = cancel

    def close(self, countdown_id: str) -> None:
        self.closed.append(countdown_id)


class Pc:
    """Um agente no PC: o adaptador com o relógio falso, e tudo o que ele pede e avisa."""

    def __init__(self, timers: Timers, marker: PowerCountdownFile | None = None) -> None:
        self.timers = timers
        self.asked: list[list[str]] = []
        self.outcomes: list[tuple[str, str]] = []
        self.schedules: list[tuple[str, float | None]] = []
        self.notice = Notice()
        self.power = WindowsPcPower(
            run=self._run,
            notice=self.notice,
            on_outcome=lambda cid, _action, outcome, _code: self.outcomes.append((cid, outcome)),
            on_schedule=lambda cid, due: self.schedules.append((cid, due)),
            marker=marker,
            now=lambda: timers.now,
        )

    def _run(self, arguments: list[str]) -> int:
        self.asked.append(arguments)
        return 0

    @property
    def turned_off(self) -> bool:
        return ["/s", "/t", "0"] in self.asked


@pytest.fixture
def timers(monkeypatch: pytest.MonkeyPatch) -> Timers:
    fake = Timers()
    monkeypatch.setattr(pc_windows, "_start_power_timer", fake)
    return fake


def _new_process(monkeypatch: pytest.MonkeyPatch, timers: Timers) -> None:
    """O agente anterior morreu: os temporizadores e o estado do processo dele foram junto."""
    timers.waiting.clear()
    monkeypatch.setattr(pc_windows, "_PROCESS_COUNTDOWN", pc_windows.PowerCountdown())


def test_the_notice_opens_only_for_the_last_part_and_the_pc_turns_off_at_the_hour(
    timers: Timers,
) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(15 * 60, NOTICE, ID_A)
    assert pc.schedules == [(ID_A, START + 15 * 60)]
    timers.run(15 * MINUTE - NOTICE - 1)
    assert pc.notice.shown == [] and pc.asked == []
    timers.run(1)
    assert pc.notice.shown == [(ID_A, "SHUTDOWN", NOTICE)]
    timers.run(NOTICE - 1)
    assert pc.asked == []
    timers.run(1)
    assert pc.asked == [["/s", "/t", "0"]]
    assert pc.notice.closed == [ID_A]
    assert pc.outcomes == []
    assert pc.schedules[-1] == (ID_A, None)


def test_the_shortest_schedule_never_waits_past_its_hour(timers: Timers) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(MIN_SCHEDULE_SECONDS, 300, ID_A)
    assert pc.notice.shown == [(ID_A, "SHUTDOWN", MIN_SCHEDULE_SECONDS)]
    timers.run(MIN_SCHEDULE_SECONDS)
    assert pc.turned_off


def test_a_pc_that_wakes_five_minutes_late_warns_and_turns_off(timers: Timers) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    timers.run(10 * MINUTE)
    timers.sleep(55 * MINUTE)
    timers.run(0)
    # Quem abriu o PC agora vê o aviso inteiro, com o botão de cancelar.
    assert pc.notice.shown == [(ID_A, "SHUTDOWN", NOTICE)]
    assert not pc.turned_off
    timers.run(NOTICE)
    assert pc.turned_off and pc.outcomes == []


def test_a_pc_that_wakes_eleven_minutes_late_stays_on_and_says_so(
    timers: Timers, tmp_path: Path
) -> None:
    pc = Pc(timers, PowerCountdownFile(tmp_path, now=lambda: timers.now))
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    timers.run(10 * MINUTE)
    timers.sleep(61 * MINUTE)
    timers.run(60 * MINUTE)
    assert pc.asked == [] and pc.notice.shown == []
    assert pc.outcomes == [(ID_A, "lost")]
    assert pc.schedules[-1] == (ID_A, None)
    assert not (tmp_path / POWER_COUNTDOWN_FILE).exists()


@pytest.mark.parametrize(("asleep", "off"), [(5 * MINUTE, True), (11 * MINUTE, False)])
def test_sleeping_with_the_notice_open_warns_again_or_gives_up(
    timers: Timers, asleep: float, off: bool
) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    timers.run(60 * MINUTE - 10)
    assert len(pc.notice.shown) == 1
    timers.sleep(asleep)
    timers.run(0)
    assert not pc.turned_off and pc.notice.closed == [ID_A]
    timers.run(NOTICE)
    assert pc.turned_off is off
    assert len(pc.notice.shown) == (2 if off else 1)


def test_the_hour_is_checked_often_even_when_it_is_far(timers: Timers) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(MAX_SCHEDULE_SECONDS, NOTICE, ID_A)
    ((at, _, _),) = timers.waiting
    assert at - timers.now <= SCHEDULE_CHECK_SECONDS


def test_a_timer_that_fires_before_it_is_stored_still_moves_the_schedule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Com um resto de milésimos, a thread do temporizador corre antes de quem o criou o guardar.
    clock = [START]
    failures: list[threading.ExceptHookArgs] = []
    monkeypatch.setattr(threading, "excepthook", failures.append)
    threads: list[threading.Thread] = []

    def at_once(delay: float, callback: Callable[[], None]) -> threading.Timer:
        clock[0] += delay
        timer = threading.Timer(0, callback)
        threads.append(timer)
        timer.start()
        time.sleep(0.02)  # a thread já rodou até onde a trava deixa
        return timer

    monkeypatch.setattr(pc_windows, "_start_power_timer", at_once)
    asked = threading.Event()

    def run(arguments: list[str]) -> int:
        asked.set()
        return 0

    power = WindowsPcPower(run=run, now=lambda: clock[0])
    power.schedule_shutdown(MIN_SCHEDULE_SECONDS, NOTICE, ID_A)
    assert asked.wait(10), "o agendamento parou no meio"
    for thread in threads:
        thread.join(10)
    assert failures == []


def test_whoever_is_at_the_pc_cancels_on_the_notice(timers: Timers, tmp_path: Path) -> None:
    pc = Pc(timers, PowerCountdownFile(tmp_path, now=lambda: timers.now))
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    timers.run(60 * MINUTE - 10)
    pc.notice.cancel()
    timers.run(60 * MINUTE)
    assert not pc.turned_off
    assert pc.outcomes == [(ID_A, "cancelled")]
    assert pc.schedules[-1] == (ID_A, None)
    assert not (tmp_path / POWER_COUNTDOWN_FILE).exists()


def test_cancelling_by_id_ends_only_that_schedule(timers: Timers) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    assert not pc.power.cancel_shutdown(ID_B)
    assert pc.schedules == [(ID_A, START + 3600)]
    assert pc.power.cancel_shutdown(ID_A)
    assert pc.schedules[-1] == (ID_A, None)
    timers.run(2 * 3600)
    assert not pc.turned_off and pc.outcomes == []


@pytest.mark.parametrize("action", ["shutdown", "restart"])
def test_an_immediate_action_replaces_the_schedule_that_waits(timers: Timers, action: str) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    getattr(pc.power, action)(NOTICE, ID_B)
    assert pc.schedules[-1] == (ID_A, None)
    assert not pc.power.cancel_shutdown(ID_A)
    timers.run(2 * 3600)
    assert pc.asked == [["/s" if action == "shutdown" else "/r", "/t", "0"]]
    assert pc.notice.shown == [(ID_B, action.upper(), NOTICE)]


def test_a_new_schedule_replaces_the_one_that_waits(timers: Timers) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(1800, NOTICE, ID_A)
    pc.power.schedule_shutdown(3600, NOTICE, ID_B)
    assert pc.schedules == [(ID_A, START + 1800), (ID_A, None), (ID_B, START + 3600)]
    timers.run(1800)
    assert not pc.turned_off
    timers.run(1800)
    assert pc.asked == [["/s", "/t", "0"]]


def test_a_schedule_never_replaces_the_countdown_that_already_runs(timers: Timers) -> None:
    pc = Pc(timers)
    pc.power.restart(NOTICE, ID_A)
    with pytest.raises(OSError, match="já há uma ação de energia agendada"):
        pc.power.schedule_shutdown(3600, NOTICE, ID_B)
    timers.run(NOTICE)
    assert pc.asked == [["/r", "/t", "0"]]
    assert pc.schedules == []


def test_the_new_agent_takes_up_the_schedule_that_is_still_ahead(
    timers: Timers, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def marker(pid: int) -> PowerCountdownFile:
        return PowerCountdownFile(tmp_path, pid=lambda: pid, now=lambda: timers.now)

    Pc(timers, marker(100)).power.schedule_shutdown(3600, NOTICE, ID_A)
    _new_process(monkeypatch, timers)
    timers.now += 600
    pc = Pc(timers, marker(200))
    assert pc.power.resume_schedule(NOTICE) == ID_A
    assert pc.power.take_lost_countdowns() == []
    assert pc.schedules == [(ID_A, START + 3600)]
    # E sobrevive a outro reinício.
    _new_process(monkeypatch, timers)
    pc = Pc(timers, marker(300))
    assert pc.power.resume_schedule(NOTICE) == ID_A
    timers.run(3000)
    assert pc.turned_off
    assert marker(400).take_schedule() is None


def test_a_schedule_whose_hour_passed_without_an_agent_is_lost(
    timers: Timers, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def marker(pid: int) -> PowerCountdownFile:
        return PowerCountdownFile(tmp_path, pid=lambda: pid, now=lambda: timers.now)

    Pc(timers, marker(100)).power.schedule_shutdown(3600, NOTICE, ID_A)
    _new_process(monkeypatch, timers)
    timers.now += 3601
    pc = Pc(timers, marker(200))
    assert pc.power.resume_schedule(NOTICE) is None
    assert pc.power.take_lost_countdowns() == [("SHUTDOWN", ID_A)]
    assert timers.waiting == []


@pytest.mark.parametrize(
    "due", [None, True, "22:00", math.nan, math.inf, START - 1, START + 10 * MAX_SCHEDULE_SECONDS]
)
def test_a_mark_without_a_valid_hour_is_a_lost_countdown_as_before(
    tmp_path: Path, due: object
) -> None:
    mark: dict[str, object] = {"action": "SHUTDOWN", "id": ID_A, "pid": 100}
    if due is not None:
        mark["due"] = due
    (tmp_path / POWER_COUNTDOWN_FILE).write_text(json.dumps(mark), encoding="utf-8")
    marker = PowerCountdownFile(tmp_path, pid=lambda: 200, now=lambda: START)
    assert marker.take_schedule() is None
    assert marker.take_lost() == [("SHUTDOWN", ID_A)]


def test_a_clock_put_far_back_ends_the_schedule_instead_of_waiting_for_days(
    timers: Timers,
) -> None:
    pc = Pc(timers)
    pc.power.schedule_shutdown(3600, NOTICE, ID_A)
    timers.now -= 3 * MAX_SCHEDULE_SECONDS
    timers.waiting = [(timers.now, call, handle) for _, call, handle in timers.waiting]
    timers.run(0)
    assert pc.outcomes == [(ID_A, "lost")]


# --- o comando ---------------------------------------------------------------------------------


class FakePower:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []

    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None:
        self.calls.append(("schedule", wait_seconds, notice_seconds, countdown_id))

    def __getattr__(self, name: str) -> Any:
        return lambda *args, **kwargs: self.calls.append((name, *args))


@pytest.mark.parametrize("seconds", [MIN_SCHEDULE_SECONDS, MAX_SCHEDULE_SECONDS])
async def test_the_delay_is_accepted_up_to_its_limits(seconds: int) -> None:
    power = FakePower()
    handler = pc_power_handler(power, shutdown_delay_seconds=45)
    body = {"action": "SHUTDOWN", "delaySeconds": seconds}
    result = await handler(Command("cmd-1", "pc.power.v1", body))
    assert result.status is ResultStatus.OK
    assert power.calls == [("schedule", seconds, 45, "cmd-1")]


@pytest.mark.parametrize(
    "body",
    [
        {"action": "SHUTDOWN", "delaySeconds": MIN_SCHEDULE_SECONDS - 1},
        {"action": "SHUTDOWN", "delaySeconds": MAX_SCHEDULE_SECONDS + 1},
        {"action": "SHUTDOWN", "delaySeconds": True},
        {"action": "LOCK", "delaySeconds": 60},
        {"action": "CANCEL_SHUTDOWN", "delaySeconds": 60},
    ],
)
async def test_a_delay_out_of_the_limits_or_of_place_does_nothing(body: dict[str, Any]) -> None:
    power = FakePower()
    result = await pc_power_handler(power, shutdown_delay_seconds=45)(
        Command("cmd-1", "pc.power.v1", body)
    )
    assert (result.status, result.code) == (ResultStatus.REJECTED, "invalid_message")
    assert power.calls == []


# --- o aviso à API -----------------------------------------------------------------------------


def _outcomes(
    transport: FakeTransport, pending: PendingOutcomes | None = None, *, listed: bool = True
) -> PowerOutcomes:
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    outcomes = PowerOutcomes(transport, envelopes, clock, pending=pending)
    outcomes.bind_enabled(lambda: True)
    outcomes.bind_schedule(lambda: listed)
    return outcomes


def _said(transport: FakeTransport) -> list[tuple[str, str, str]]:
    bodies = [m["body"] for m in transport.sent if m["type"] == "pc.power.outcome.v1"]
    return [(b["countdownId"], b["outcome"], b["at"]) for b in bodies]


async def test_the_api_hears_the_schedule_when_it_changes_and_on_each_connection() -> None:
    transport = FakeTransport()
    outcomes = _outcomes(transport)
    outcomes.schedule(ID_A, START)
    await outcomes.flush()
    await outcomes.flush()
    waiting = (ID_A, "scheduled", "2027-01-15T08:00:00.000Z")
    assert _said(transport) == [waiting]
    MESSAGE_MODELS["pc.power.outcome.v1"].model_validate(transport.sent[-1])
    await outcomes.after_hello()
    assert _said(transport) == [waiting, waiting]
    outcomes.schedule(ID_A, None)
    await outcomes.flush()
    assert [said[:2] for said in _said(transport)][2:] == [(ID_A, "unscheduled")]


async def test_the_schedule_is_kept_for_the_next_assembly_of_the_same_process() -> None:
    pending = PendingOutcomes()
    _outcomes(FakeTransport(), pending).schedule(ID_A, START)
    transport = FakeTransport()
    await _outcomes(transport, pending).after_hello()
    assert [said[:2] for said in _said(transport)] == [(ID_A, "scheduled")]


async def test_an_older_api_never_hears_of_the_schedule() -> None:
    transport = FakeTransport()
    outcomes = _outcomes(transport, listed=False)
    outcomes.schedule(ID_A, START)
    outcomes.report(ID_B, "RESTART", "refused", 5)
    await outcomes.after_hello()
    assert [said[:2] for said in _said(transport)] == [(ID_B, "refused")]


# --- a montagem --------------------------------------------------------------------------------


def test_the_capability_is_declared_only_when_the_api_lists_it() -> None:
    assert PC_POWER_SCHEDULE_CAPABILITY in API_LISTED_CAPABILITIES
    declared = [PC_POWER_SCHEDULE_CAPABILITY]
    assert declarable_capabilities(declared, lambda _: False) == ()
    assert declarable_capabilities(declared, lambda _: True) == (PC_POWER_SCHEDULE_CAPABILITY,)


@pytest.mark.parametrize("handover", [False, True])
async def test_the_schedule_is_taken_up_by_the_agent_that_owns_the_pc(
    timers: Timers, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, handover: bool
) -> None:
    monkeypatch.setattr("sys.platform", "win32")
    # A montagem lê a hora de verdade: o agendamento fica a uma hora dela.
    PowerCountdownFile(tmp_path, pid=lambda: 100).save("SHUTDOWN", ID_A, time.time() + 3600)
    transport, clock = FakeTransport(), FakeClock()
    pc = build_pc(
        Settings(pc_control=True),
        transport,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        platform="win32",
        clock_source=clock,
        power_marker=PowerCountdownFile(tmp_path),
        direct_available=lambda: False,
        defer_power=handover,
    )
    assert pc is not None and pc.power_outcomes is not None
    assert PC_POWER_SCHEDULE_CAPABILITY in pc.capabilities
    # Na passagem sem queda a execução antiga ainda conta: só a dona do PC retoma o agendamento.
    assert (timers.waiting == []) is handover
    if handover:
        assert json.loads((tmp_path / POWER_COUNTDOWN_FILE).read_text())["pid"] == 100
        assert pc.resume_power is not None
        pc.resume_power()
    assert len(timers.waiting) == 1
    pc.power_outcomes.bind_enabled(lambda: True)
    pc.power_outcomes.bind_schedule(lambda: True)
    await pc.power_outcomes.after_hello()
    assert _said(transport)[-1][:2] == (ID_A, "scheduled")
