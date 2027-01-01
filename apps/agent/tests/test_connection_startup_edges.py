"""Bordas, recusas e falhas do que roda depois da partida (`ConnectionStartup`)."""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from types import SimpleNamespace
from typing import cast

import pytest

from uniover_agent.adapters.absence_diary import AbsenceDiary
from uniover_agent.adapters.connection_marker import ConnectionMarker
from uniover_agent.adapters.run_state import PreviousRun
from uniover_agent.composition.connection_handover import HandoverTimeout
from uniover_agent.composition.connection_shared_state import SharedStateOpener
from uniover_agent.composition.connection_startup import ConnectionStartup
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.composition.pc import PcSetup
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_lane import TvLaneHop
from uniover_agent.core import ProcessMessage
from uniover_agent.ports import Clock


class Run:
    """Os colaboradores de uma partida, cada um anotando em `log` o que lhe pediram."""

    def __init__(self) -> None:
        self.log: list[str] = []
        self.tasks: list[asyncio.Task[None]] = []
        self.first_connection = asyncio.Event()
        self.owner = asyncio.Event()
        self.tv_ready = asyncio.Event()
        self.accepted = asyncio.Event()
        self.accepted.set()
        self.lock_free = True
        self.now = 0.0
        self.previous: PreviousRun | None = None
        self.delivery_error: Exception | None = None
        self.hello_error: Exception | None = None
        self.refresh_error: Exception | None = None

    def monotonic(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds
        await asyncio.sleep(0)

    def note(self, name: str) -> Callable[[], None]:
        return lambda: self.log.append(name)

    def step(self, name: str, error: Exception | None = None) -> Callable[[], Awaitable[None]]:
        async def run() -> None:
            self.log.append(name)
            if error is not None:
                raise error

        return run

    def acquire(self) -> bool:
        self.log.append("acquire")
        return self.lock_free

    def begin(self) -> PreviousRun | None:
        self.log.append("begin")
        return self.previous

    async def start_shared(self, announced: Callable[[], Awaitable[None]]) -> None:
        self.log.append("announce")
        await announced()
        self.log.append("tidy")

    async def after_hello(self) -> None:
        self.log.append("after_hello")
        if self.delivery_error is not None:
            raise self.delivery_error

    async def hello_now(self) -> None:
        self.log.append(f"hello tv_ready={self.tv_ready.is_set()}")
        if self.hello_error is not None:
            raise self.hello_error

    async def refresh_power_ids(self) -> None:
        self.log.append("refresh_power_ids")
        if self.refresh_error is not None:
            raise self.refresh_error

    def startup(
        self,
        *,
        tv: list[Callable[[], Awaitable[None]]] | None = None,
        pc: object = None,
        connect_wait: float = 0,
        tv_seconds: float = 60,
    ) -> ConnectionStartup:
        shared = SimpleNamespace(
            start=self.start_shared, begin=self.begin, tidy_folder=self.step("tidy_folder")
        )
        return ConnectionStartup(
            tv=None if tv is None else cast(TvSetup, SimpleNamespace(prepare=tv)),
            tv_hop=TvLaneHop(asyncio.get_running_loop()),
            pc=cast("PcSetup | None", pc),
            clock=cast(Clock, self),
            process=cast(ProcessMessage, self),
            shared_state=cast(SharedStateOpener, shared),
            delivery=cast(DiagnosticsDelivery, self),
            diary=cast(AbsenceDiary, SimpleNamespace(start=self.note("diary"))),
            connection_mark=cast(ConnectionMarker, SimpleNamespace(ready=self.note("ready"))),
            first_connection=self.first_connection,
            owner=self.owner,
            tv_ready=self.tv_ready,
            accepted=self.accepted,
            acquire=self.acquire,
            confirm_until=lambda: 1.0,
            hello_now=self.hello_now,
            start_background=self.note("background"),
            tasks=self.tasks,
            after_connect_wait_seconds=connect_wait,
            tv_prepare_seconds=tv_seconds,
            takeover_seconds=lambda: 1.0,
            log_seconds=60.0,
            poll_seconds=0.5,
        )


def fake_pc(run: Run, *, orphans: bool = True, extras: bool = True) -> SimpleNamespace:
    approvals = SimpleNamespace(load_decisions=run.note("decisions"), note_api=run.note("api"))
    return SimpleNamespace(
        release_orphans=run.note("release_orphans") if orphans else None,
        resume_power=run.note("resume_power") if extras else None,
        approvals=approvals if extras else None,
        files_access=SimpleNamespace(take_over=run.note("files")) if extras else None,
        on_lane=lambda call: call(),
    )


async def test_without_a_connection_the_folder_is_still_tidied_and_nothing_is_sent() -> None:
    run = Run()
    await run.startup().after_connect()
    assert run.log == ["announce", "tidy"]


async def test_after_the_connection_the_start_report_is_sent_before_tidying() -> None:
    run = Run()
    run.first_connection.set()

    await run.startup().after_connect()
    assert run.log == ["announce", "after_hello", "tidy"]


async def test_a_start_report_that_cannot_be_sent_does_not_stop_the_tidying(
    caplog: pytest.LogCaptureFixture,
) -> None:
    run = Run()
    run.first_connection.set()
    run.delivery_error = OSError("sem rede")

    await run.startup().after_connect()
    assert run.log == ["announce", "after_hello", "tidy"]
    assert "não consegui enviar a ocorrência da partida agora" in caplog.text


async def test_cancelling_the_wait_for_the_connection_opens_nothing() -> None:
    run = Run()
    waiting = asyncio.create_task(run.startup(connect_wait=60).after_connect())
    await asyncio.sleep(0)

    waiting.cancel()

    with pytest.raises(asyncio.CancelledError):
        await waiting
    assert run.log == []


async def test_a_failing_tv_step_skips_the_rest_and_still_frees_the_tv(
    caplog: pytest.LogCaptureFixture,
) -> None:
    run = Run()
    steps = [run.step("first", RuntimeError("adb")), run.step("second")]

    await run.startup(tv=steps).prepare_tv_within()
    assert run.log == ["first", "hello tv_ready=True"]
    assert "falha no preparo da TV" in caplog.text


async def test_a_hello_that_fails_after_the_tv_prepare_is_only_a_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    run = Run()
    run.hello_error = ConnectionError("caiu")

    await run.startup(tv=[run.step("prepare")]).prepare_tv_within()
    assert run.tv_ready.is_set()
    assert [task.exception() for task in run.tasks] == [None]
    assert "não consegui reenviar o hello" in caplog.text


async def test_a_tv_prepare_over_its_time_keeps_running_and_sends_the_hello_later(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING, logger="uniover_agent")
    run = Run()
    gate = asyncio.Event()

    async def slow() -> None:
        await gate.wait()

    await run.startup(tv=[slow], tv_seconds=0).prepare_tv_within()

    [preparing] = run.tasks
    assert run.tv_ready.is_set()
    assert not preparing.done()
    assert run.log == []
    assert "o preparo da TV passou de 0 s" in caplog.text

    gate.set()
    await preparing
    assert run.log == ["hello tv_ready=True"]


@pytest.mark.parametrize("accepted", [False, True], ids=["not-confirmed", "lock-kept"])
async def test_a_take_over_that_times_out_takes_nothing_over(accepted: bool) -> None:
    run = Run()
    run.lock_free = False
    if not accepted:
        run.accepted.clear()
    startup = run.startup(tv=[run.step("prepare")], pc=fake_pc(run))

    with pytest.raises(HandoverTimeout):
        await startup.take_over()

    assert set(run.log) == ({"acquire"} if accepted else set())
    assert not run.owner.is_set()
    assert not run.tv_ready.is_set()
    assert run.tasks == []


async def test_a_failure_before_opening_the_state_leaves_the_run_without_ownership() -> None:
    run = Run()
    run.refresh_error = OSError("disco")

    with pytest.raises(OSError, match="disco"):
        await run.startup(pc=fake_pc(run)).take_over()

    assert run.log == ["acquire", "refresh_power_ids"]
    assert not run.owner.is_set()


@pytest.mark.parametrize(
    ("outcome", "released"),
    [(None, False), ("clean", False), ("crash", True), ("killed", True)],
)
async def test_held_keys_are_released_only_after_an_unclean_previous_run(
    outcome: str | None, released: bool
) -> None:
    run = Run()
    run.previous = None if outcome is None else PreviousRun(outcome, "")

    await run.startup(pc=fake_pc(run)).take_over()

    assert ("release_orphans" in run.log) is released


@pytest.mark.parametrize("has_pc", [False, True], ids=["no-pc", "bare-pc"])
async def test_taking_over_works_without_the_optional_pc_parts(has_pc: bool) -> None:
    run = Run()
    run.previous = PreviousRun("crash", "")
    pc = fake_pc(run, orphans=False, extras=False) if has_pc else None

    await run.startup(pc=pc).take_over()
    await asyncio.gather(*run.tasks)

    assert run.log == [
        "acquire",
        "refresh_power_ids",
        "begin",
        "diary",
        "ready",
        "background",
        "tidy_folder",
    ]
    assert run.owner.is_set()


async def test_the_new_owner_is_announced_before_the_tv_and_the_background_jobs() -> None:
    run = Run()
    seen: list[bool] = []

    async def prepare() -> None:
        seen.append(run.owner.is_set())

    await run.startup(tv=[prepare], pc=fake_pc(run)).take_over()

    assert seen == [True]
    assert run.log.index("resume_power") < run.log.index("diary")
    assert run.log.index("api") < run.log.index("files") < run.log.index("ready")
    assert run.log.index("hello tv_ready=True") < run.log.index("background")
