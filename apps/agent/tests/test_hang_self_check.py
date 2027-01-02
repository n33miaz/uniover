"""A stuck check or repair does not hold the self-diagnosis."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tests.test_diagnostics import MemoryStore
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.self_care_checks import (
    SUPERVISOR_SILENCE_SECONDS,
    kill_wedged_supervisor,
    supervisor_check,
)
from uniover_agent.core.diagnostics import DiagnosticsRecorder
from uniover_agent.core.self_care import Check, CheckResult, SelfCare

from .support_hang import never


def care(checks: list[Check], **kwargs: Any) -> SelfCare:
    clock = FakeClock(datetime(2026, 11, 5, 12, 0, tzinfo=UTC))
    recorder = DiagnosticsRecorder(MemoryStore(), clock)
    return SelfCare(checks, recorder, clock, **kwargs)


async def test_a_check_that_never_answers_is_abandoned_and_the_next_one_still_runs() -> None:
    ran: list[str] = []

    async def stuck() -> CheckResult:
        await never()
        raise AssertionError

    async def fine() -> CheckResult:
        ran.append("fine")
        return CheckResult(True, "ok")

    outcomes = await care(
        [Check("trava", stuck), Check("boa", fine)], check_timeout=0.05
    ).run_once()
    assert [o.name for o in outcomes] == ["trava", "boa"]
    assert not outcomes[0].result.ok and "sem responder" in outcomes[0].result.detail
    assert outcomes[0].result.severity == "warn"
    assert ran == ["fine"]


async def test_a_repair_that_never_returns_is_abandoned() -> None:
    async def broken() -> CheckResult:
        return CheckResult(False, "quebrada", fixable=True)

    async def stuck_repair() -> str | None:
        await never()
        return None

    outcomes = await care([Check("x", broken, stuck_repair)], check_timeout=0.05).run_once()
    assert outcomes[0].repair_error == "o reparo passou do prazo"


async def test_the_launcher_is_asked_first_and_the_wedged_supervisor_is_taken_out_after(
    tmp_path: Path,
) -> None:
    alive = tmp_path / "supervisor-alive"
    alive.write_text("x", encoding="ascii")
    now = alive.stat().st_mtime + SUPERVISOR_SILENCE_SECONDS + 60
    order: list[str] = []

    def kill() -> bool:
        order.append("kill")
        return True

    def start(name: str) -> bool:
        order.append(f"start {name}")
        return True

    check = supervisor_check(
        tmp_path,
        name="teste",
        now=lambda: now,
        start_task=start,
        kill_supervisor=kill,
        recheck=0.0,
    )
    assert check.repair is not None and await check.repair() is None
    # O lançador é pedido ANTES: quem mata costuma estar dentro da árvore que morre.
    assert order == ["start teste", "kill"]


def test_killing_a_wedged_supervisor_without_its_script_touches_nothing(tmp_path: Path) -> None:
    # Sem o `run-agent.ps1` desta instalação não há o que procurar: nenhum processo é consultado.
    assert kill_wedged_supervisor(tmp_path / "app" / "tools" / "run-agent.ps1") is False


async def test_a_supervisor_whose_signal_came_back_is_not_killed_by_the_repair(
    tmp_path: Path,
) -> None:
    alive = tmp_path / "supervisor-alive"
    alive.write_text("x", encoding="ascii")
    order: list[str] = []

    def kill() -> bool:
        order.append("kill")
        return True

    def start(name: str) -> bool:
        order.append("start")
        return True

    # Na hora do reparo o sinal já está recente (a verificação o leu velho, o PC acordou).
    check = supervisor_check(
        tmp_path,
        name="teste",
        now=lambda: alive.stat().st_mtime + 10,
        start_task=start,
        kill_supervisor=kill,
        recheck=0.0,
    )
    assert check.repair is not None
    assert await check.repair() is None
    assert order == []
