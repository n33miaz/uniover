"""Bordas da `TvDirectBridge`: teto de pendentes, canal fechado, falhas da entrega e do laço."""

import logging
from collections.abc import Callable
from typing import Any

import pytest

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.tv_bridge import (
    BUSY,
    CHANNEL_CLOSED,
    MAX_PENDING_TV,
    TvDirectBridge,
)

Finish = Callable[[CommandResult], None]


class Rig:
    """Laço principal e laço do canal simulados: tudo fica em fila até o teste liberar."""

    def __init__(self, max_pending: int = MAX_PENDING_TV) -> None:
        self.main_queue: list[tuple[Callable[..., None], tuple[Any, ...]]] = []
        self.lane_queue: list[Callable[[], None]] = []
        self.delivered: list[tuple[Command, float, Finish]] = []
        self.results: list[CommandResult] = []
        self.bridge = TvDirectBridge(
            self._deliver,
            to_main=lambda cb, *args: self.main_queue.append((cb, args)),
            to_lane=self.lane_queue.append,
            max_pending=max_pending,
        )

    def _deliver(
        self,
        command: Command,
        received_at: float,
        on_result: Finish,
        valid: Callable[[], bool],
    ) -> None:
        self.delivered.append((command, received_at, on_result))

    def run_main(self) -> None:
        queue, self.main_queue = self.main_queue, []
        for callback, args in queue:
            callback(*args)

    def run_lane(self) -> None:
        queue, self.lane_queue = self.lane_queue, []
        for callback in queue:
            callback()

    def submit(self, command_id: str = "c1", **kwargs: Any) -> None:
        self.bridge.submit(Command(command_id, "tv.key"), 1.0, self.results.append, **kwargs)


def ok(command_id: str) -> CommandResult:
    return CommandResult(command_id, ResultStatus.OK)


def test_submit_never_waits_and_counts_pending() -> None:
    rig = Rig()
    rig.submit()
    assert rig.bridge.pending == 1
    assert rig.delivered == []
    assert rig.results == []


def test_result_returns_through_lane_and_frees_slot() -> None:
    rig = Rig()
    rig.submit()
    rig.run_main()
    rig.delivered[0][2](ok("c1"))
    assert rig.bridge.pending == 1  # a vaga só sai quando o laço do canal roda
    assert rig.results == []
    rig.run_lane()
    assert rig.bridge.pending == 0
    assert [r.command_id for r in rig.results] == ["c1"]


def test_refuses_at_ceiling_with_busy_result() -> None:
    rig = Rig(max_pending=2)
    rig.submit("a")
    rig.submit("b")
    rig.submit("c")
    assert rig.bridge.pending == 2
    assert len(rig.main_queue) == 2
    [refused] = rig.results
    assert refused == CommandResult("c", ResultStatus.REJECTED, "ocupado", BUSY)


@pytest.mark.parametrize("ceiling", [0, -1])
def test_non_positive_ceiling_refuses_everything(ceiling: int) -> None:
    rig = Rig(max_pending=ceiling)
    rig.submit()
    assert rig.bridge.pending == 0
    assert rig.main_queue == []
    assert rig.results[0].code == BUSY


def test_slot_freed_after_refusal_accepts_again() -> None:
    rig = Rig(max_pending=1)
    rig.submit("a")
    rig.submit("b")
    rig.run_main()
    rig.delivered[0][2](ok("a"))
    rig.run_lane()
    rig.submit("c")
    assert rig.bridge.pending == 1
    assert [r.command_id for r in rig.results] == ["b", "a"]


def test_refusal_warning_logged_first_then_every_fiftieth(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(max_pending=0)
    with caplog.at_level(logging.WARNING):
        for _ in range(100):
            rig.submit()
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 3  # recusas 1, 50 e 100
    assert len(rig.results) == 100


def test_refusal_does_not_touch_the_main_loop() -> None:
    rig = Rig(max_pending=0)
    rig.submit()
    rig.run_main()
    rig.run_lane()
    assert rig.delivered == []


def test_closed_channel_is_rejected_without_delivery() -> None:
    rig = Rig()
    rig.submit(valid=lambda: False)
    rig.run_main()
    assert rig.delivered == []
    rig.run_lane()
    [result] = rig.results
    assert result == CommandResult("c1", ResultStatus.REJECTED, "canal fechado", CHANNEL_CLOSED)
    assert rig.bridge.pending == 0


def test_validity_is_checked_when_the_main_loop_runs() -> None:
    rig = Rig()
    state = {"open": True}
    rig.submit(valid=lambda: state["open"])
    state["open"] = False  # o canal fecha enquanto a tecla espera
    rig.run_main()
    assert rig.delivered == []
    rig.run_lane()
    assert rig.results[0].code == CHANNEL_CLOSED


def test_deliver_receives_command_timestamp_and_validity() -> None:
    seen: list[tuple[Command, float, Callable[[], bool]]] = []

    def deliver(
        command: Command, received_at: float, finish: Finish, valid: Callable[[], bool]
    ) -> None:
        seen.append((command, received_at, valid))

    queue: list[Callable[[], None]] = []
    bridge = TvDirectBridge(
        deliver, to_main=lambda cb, *a: queue.append(lambda: cb(*a)), to_lane=lambda cb: cb()
    )
    command = Command("k", "tv.key")

    def valid() -> bool:
        return True

    bridge.submit(command, 12.5, lambda r: None, valid)
    queue[0]()
    assert seen == [(command, 12.5, valid)]


def test_deliver_exception_fails_command_and_frees_slot(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig()

    def boom(*args: Any) -> None:
        raise RuntimeError("tv down")

    rig.bridge._deliver = boom
    rig.submit()
    with caplog.at_level(logging.ERROR):
        rig.run_main()
    rig.run_lane()
    [result] = rig.results
    assert result == CommandResult("c1", ResultStatus.FAILED, "falha interna", "failed")
    assert rig.bridge.pending == 0
    assert "tv down" not in result.detail
    assert any(r.exc_info for r in caplog.records)


def test_base_exception_from_deliver_is_not_swallowed() -> None:
    rig = Rig()

    def stop(*args: Any) -> None:
        raise KeyboardInterrupt

    rig.bridge._deliver = stop
    rig.submit()
    with pytest.raises(KeyboardInterrupt):
        rig.run_main()


def test_stray_result_never_drives_pending_negative() -> None:
    rig = Rig()
    rig.bridge._done(rig.results.append, ok("x"))
    assert rig.bridge.pending == 0
    assert [r.command_id for r in rig.results] == ["x"]


def test_pending_tracks_many_in_flight() -> None:
    rig = Rig(max_pending=MAX_PENDING_TV)
    for i in range(MAX_PENDING_TV):
        rig.submit(f"c{i}")
    assert rig.bridge.pending == MAX_PENDING_TV
    rig.submit("extra")
    assert rig.results[-1].code == BUSY
    rig.run_main()
    for _, _, finish in rig.delivered:
        finish(ok("done"))
    rig.run_lane()
    assert rig.bridge.pending == 0


def test_on_result_exception_still_frees_slot() -> None:
    rig = Rig()

    def bad(result: CommandResult) -> None:
        raise OSError("lane gone")

    rig.bridge.submit(Command("c1", "tv.key"), 1.0, bad)
    rig.run_main()
    rig.delivered[0][2](ok("c1"))
    with pytest.raises(OSError, match="lane gone"):
        rig.run_lane()
    assert rig.bridge.pending == 0


@pytest.mark.xfail(strict=True, reason="slot leaks when to_main raises on a closed loop")
def test_to_main_failure_does_not_leak_slot() -> None:
    def closed(callback: Callable[..., None], *args: Any) -> None:
        raise RuntimeError("Event loop is closed")

    bridge = TvDirectBridge(lambda *a: None, to_main=closed, to_lane=lambda cb: cb())
    for _ in range(3):
        with pytest.raises(RuntimeError):
            bridge.submit(Command("c1", "tv.key"), 1.0, lambda r: None)
    assert bridge.pending == 0


@pytest.mark.xfail(strict=True, reason="slot leaks when valid() raises in the main loop")
def test_valid_exception_frees_slot() -> None:
    rig = Rig()

    def broken() -> bool:
        raise RuntimeError("session gone")

    rig.submit(valid=broken)
    try:
        rig.run_main()
    except RuntimeError:
        pass
    rig.run_lane()
    assert rig.bridge.pending == 0


@pytest.mark.xfail(strict=True, reason="result is reported twice when deliver replies then raises")
def test_deliver_replying_then_raising_reports_once() -> None:
    rig = Rig()

    def reply_then_boom(command: Command, received_at: float, finish: Finish, valid: Any) -> None:
        finish(ok(command.id))
        raise RuntimeError("late failure")

    rig.bridge._deliver = reply_then_boom
    rig.submit()
    rig.run_main()
    rig.run_lane()
    assert len(rig.results) == 1
