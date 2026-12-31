"""O estado de uma execução só: a ordem da partida, o prazo da arrumação e o cancelamento dela."""

import asyncio
import logging
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.run_state import PreviousRun
from uniover_agent.composition import connection_shared_state
from uniover_agent.composition.connection_shared_state import SharedStateOpener
from uniover_agent.core.diagnostics import DiagnosticsRecorder

CRASHED = PreviousRun(outcome="crash", detail="sem fim registrado")


class Startup:
    """A partida roteirizada: guarda a ordem do que foi aberto e em qual pasta."""

    def __init__(self, base: Path) -> None:
        self.base = base
        self.calls: list[tuple[str, Any]] = []
        self.recorder: Any = object()
        self.previous: PreviousRun | None = CRASHED

    def announce(self) -> PreviousRun | None:
        self.calls.append(("announce", None))
        return self.previous

    def tidy(self, root: Path) -> None:
        self.calls.append(("tidy", root))

    def opener(
        self, tidy: Callable[[Path], object] | None = None, *, tidy_timeout: float = 60.0
    ) -> SharedStateOpener:
        return SharedStateOpener(
            lambda: self.base, self.recorder, self.announce, tidy or self.tidy, tidy_timeout
        )


class StuckTidy:
    """Uma arrumação presa no disco: avisa que começou e só termina quando o teste a solta."""

    def __init__(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._release = threading.Event()
        self.started = asyncio.Event()
        self.thread: int | None = None

    def __call__(self, _root: Path) -> None:
        self.thread = threading.get_ident()
        self._loop.call_soon_threadsafe(self.started.set)
        self._release.wait(10)

    def release(self) -> None:
        self._release.set()


@pytest.fixture
def startup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Startup:
    script = Startup(tmp_path)

    def crash_trace(logs: Path, recorder: DiagnosticsRecorder) -> None:
        assert recorder is script.recorder
        script.calls.append(("crash_trace", logs))

    monkeypatch.setattr(connection_shared_state, "install_crash_trace", crash_trace)
    return script


@pytest.fixture
async def stuck() -> Any:
    tidy = StuckTidy()
    yield tidy
    tidy.release()


@pytest.fixture
def agent_log(caplog: pytest.LogCaptureFixture) -> Iterator[pytest.LogCaptureFixture]:
    with caplog.at_level(logging.DEBUG, logger="uniover_agent"):
        yield caplog


async def settle() -> None:
    """Deixa rodar as tarefas já criadas, sem esperar tempo nenhum."""
    for _ in range(10):
        await asyncio.sleep(0)


@pytest.mark.parametrize("previous", [CRASHED, None])
def test_begin_opens_the_crash_trace_before_announcing_and_returns_the_previous_run(
    startup: Startup, previous: PreviousRun | None
) -> None:
    startup.previous = previous

    assert startup.opener().begin() is previous

    assert startup.calls == [("crash_trace", startup.base / "logs"), ("announce", None)]


async def test_start_tidies_the_folder_after_the_announcement(startup: Startup) -> None:
    opener = startup.opener()
    opener.trace_crashes()
    await opener.start()
    await opener.announce_once()

    assert startup.calls == [
        ("crash_trace", startup.base / "logs"),
        ("announce", None),
        ("tidy", startup.base),
    ]


async def test_the_folder_is_read_again_on_each_step(startup: Startup, tmp_path: Path) -> None:
    opener = startup.opener()
    opener.begin()
    startup.base = tmp_path / "moved"

    await opener.tidy_folder()

    assert startup.calls[-1] == ("tidy", tmp_path / "moved")


async def test_a_stuck_tidy_is_left_behind_only_when_its_time_is_over(
    startup: Startup,
    stuck: StuckTidy,
    agent_log: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = FakeClock()
    monkeypatch.setattr(asyncio.get_running_loop(), "time", clock.monotonic)
    task = asyncio.create_task(startup.opener(stuck, tidy_timeout=60.0).tidy_folder())
    await stuck.started.wait()
    assert stuck.thread != threading.get_ident()

    clock.advance(59.0)
    await settle()
    assert not task.done()
    assert agent_log.messages == []

    clock.advance(2.0)
    await task
    assert agent_log.record_tuples == [
        ("uniover_agent", logging.WARNING, "a arrumação da pasta passou de 60 s; sigo sem ela")
    ]


async def test_cancelling_the_tidy_stops_the_wait_without_a_timeout_line(
    startup: Startup, stuck: StuckTidy, agent_log: pytest.LogCaptureFixture
) -> None:
    task = asyncio.create_task(startup.opener(stuck).tidy_folder())
    await stuck.started.wait()

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert agent_log.messages == []


async def test_a_tidy_failure_reaches_the_caller(startup: Startup) -> None:
    def broken(_root: Path) -> None:
        raise PermissionError("pasta em uso")

    with pytest.raises(PermissionError):
        await startup.opener(broken).start()
