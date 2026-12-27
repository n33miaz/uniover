"""A admissão na partida: quem é consultado, em que ordem, e o código de saída de cada recusa."""

import asyncio

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.single_instance import ALREADY_RUNNING_MESSAGE, EXIT_ALREADY_RUNNING
from uniover_agent.composition.connection_handover import HandoverTimeout, admit, wait_for_lock
from uniover_agent.composition.system import EXIT_HANDOVER_UNSUPPORTED

LISTED = frozenset({"agent.handover.v1"})


@pytest.mark.parametrize(
    ("handover", "enabled", "listed", "identity_free", "expected", "asked"),
    [
        (True, False, LISTED, True, EXIT_HANDOVER_UNSUPPORTED, []),
        (True, True, None, True, EXIT_HANDOVER_UNSUPPORTED, ["api"]),
        (True, True, LISTED, False, LISTED, ["api"]),
        (False, True, LISTED, True, frozenset(), ["identity"]),
        (False, True, LISTED, False, EXIT_ALREADY_RUNNING, ["identity"]),
    ],
)
async def test_admission_asks_only_what_the_start_needs(  # noqa: PLR0913, PLR0917
    handover: bool,
    enabled: bool,
    listed: frozenset[str] | None,
    identity_free: bool,
    expected: frozenset[str] | int,
    asked: list[str],
    capsys: pytest.CaptureFixture[str],
) -> None:
    calls: list[str] = []

    async def probe() -> frozenset[str] | None:
        calls.append("api")
        return listed

    def take_identity(agent_id: str) -> bool:
        assert agent_id == "pc"
        calls.append("identity")
        return identity_free

    admitted = await admit(
        "pc", handover=handover, enabled=enabled, probe=probe, take_identity=take_identity
    )
    assert admitted == expected
    assert calls == asked
    refused = expected == EXIT_ALREADY_RUNNING
    assert (ALREADY_RUNNING_MESSAGE in capsys.readouterr().err) is refused


async def test_a_drop_restarts_both_deadlines_of_the_wait() -> None:
    # A conexão cai com a confirmação já dada: a trava deixa de ser tentada, e o prazo da
    # confirmação que vale é o recomeçado, não o que havia no começo da espera.
    accepted = asyncio.Event()
    accepted.set()
    until = [3.0]
    tried: list[float] = []

    class DroppingClock(FakeClock):
        async def sleep(self, seconds: float) -> None:
            await super().sleep(seconds)
            if self.monotonic() == 2.0:
                accepted.clear()
                until[0] = 8.0
            elif self.monotonic() == 6.0:
                accepted.set()

    clock = DroppingClock()

    def acquire() -> bool:
        tried.append(clock.monotonic())
        return clock.monotonic() >= 9.0

    await wait_for_lock(
        acquire,
        clock,
        accepted,
        confirm_until=lambda: until[0],
        takeover_seconds=4.0,
        log_seconds=30.0,
        poll_seconds=1.0,
    )

    assert tried == [0.0, 1.0, 6.0, 7.0, 8.0, 9.0]


async def test_the_wait_for_the_lock_is_logged_at_its_interval_until_it_gives_up(
    caplog: pytest.LogCaptureFixture,
) -> None:
    accepted = asyncio.Event()
    accepted.set()
    clock = FakeClock()

    with pytest.raises(HandoverTimeout):
        await wait_for_lock(
            lambda: False,
            clock,
            accepted,
            confirm_until=lambda: 0.0,
            takeover_seconds=5.0,
            log_seconds=2.0,
            poll_seconds=1.0,
        )

    waiting = "a API me promoveu, mas a execução anterior ainda não largou a trava"
    gave_up = "a API me promoveu, mas a execução anterior não largou a trava em 5 s"
    assert [record.getMessage() for record in caplog.records] == [waiting, waiting, gave_up]
    assert clock.monotonic() == 5.0
