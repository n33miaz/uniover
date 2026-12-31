"""Bordas e caminhos de erro de `NetworkWake`, sem a sessão no meio."""

import logging

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.tv.session_types import TV_UNREACHABLE, TvSessionError
from uniover_agent.core.tv.session_wake import (
    WAKE_ON_LAN_GUARD_SECONDS,
    WAKE_ON_LAN_LIVENESS_CHECKS,
    WAKE_ON_LAN_LIVENESS_PAUSE_SECONDS,
    WAKE_ON_LAN_WAIT_SECONDS,
    NetworkWake,
)


class Tv:
    """Pacote e teste de vida falsos; `answers` vale em ordem e o último se repete."""

    def __init__(self, *answers: bool, sent: bool = True) -> None:
        self.answers = list(answers) or [False]
        self.sent = sent
        self.packets = 0
        self.checks = 0

    async def packet(self) -> bool:
        self.packets += 1
        return self.sent

    async def liveness(self) -> bool:
        self.checks += 1
        return self.answers[min(self.checks, len(self.answers)) - 1]


async def never_done(first: bool) -> bool:
    return False


async def test_a_silent_tv_is_off_the_network_after_all_checks() -> None:
    clock, tv = FakeClock(), Tv()
    started = clock.monotonic()

    assert await NetworkWake(clock).off_the_network(tv.liveness) is True

    assert tv.checks == WAKE_ON_LAN_LIVENESS_CHECKS
    # Sem pausa depois do último teste.
    pauses = WAKE_ON_LAN_LIVENESS_CHECKS - 1
    assert clock.monotonic() - started == pytest.approx(pauses * WAKE_ON_LAN_LIVENESS_PAUSE_SECONDS)


@pytest.mark.parametrize("check", range(1, WAKE_ON_LAN_LIVENESS_CHECKS + 1))
async def test_an_answer_on_any_check_stops_the_checking(check: int) -> None:
    tv = Tv(*[False] * (check - 1), True)

    assert await NetworkWake(FakeClock()).off_the_network(tv.liveness) is False

    assert tv.checks == check


async def test_the_guard_lasts_until_its_deadline_and_not_at_it() -> None:
    clock, tv = FakeClock(), Tv()
    wake = NetworkWake(clock)
    assert not wake.guarding(clock.monotonic())

    await wake.send(tv.packet)
    deadline = clock.monotonic() + WAKE_ON_LAN_GUARD_SECONDS

    assert wake.guarding(deadline - 0.001)
    assert not wake.guarding(deadline)


async def test_finishing_closes_the_guard() -> None:
    clock = FakeClock()
    wake = NetworkWake(clock)
    await wake.send(Tv().packet)

    wake.finished()

    assert not wake.guarding(clock.monotonic())


async def test_a_packet_that_cannot_be_sent_is_refused_and_arms_no_guard() -> None:
    clock = FakeClock()
    wake = NetworkWake(clock)

    with pytest.raises(TvSessionError) as caught:
        await wake.send(Tv(sent=False).packet)

    assert caught.value.code == TV_UNREACHABLE
    assert not wake.guarding(clock.monotonic())


async def test_only_the_first_answer_is_marked_and_the_end_stops_the_packets() -> None:
    tv = Tv(False, True, False, True)
    firsts: list[bool] = []

    async def done_on_the_second_answer(first: bool) -> bool:
        firsts.append(first)
        return len(firsts) == 2

    await NetworkWake(FakeClock()).follow(tv.packet, tv.liveness, done_on_the_second_answer)

    # A TV que some entre duas respostas não volta a ser "a primeira".
    assert firsts == [True, False]
    assert (tv.checks, tv.packets) == (4, 3)


async def test_a_tv_on_the_network_that_never_opens_the_control_is_not_a_failed_wake(
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock, tv = FakeClock(), Tv(True)
    wake = NetworkWake(clock)
    failed: list[str] = []
    wake.on_failed(lambda: failed.append("falhou"))
    started = clock.monotonic()

    with caplog.at_level(logging.WARNING):
        await wake.follow(tv.packet, tv.liveness, never_done)

    assert clock.monotonic() - started == pytest.approx(WAKE_ON_LAN_WAIT_SECONDS)
    assert failed == []
    assert "não abriu o controle" in caplog.text
    assert "não respondeu" not in caplog.text


async def test_a_listener_that_raises_does_not_silence_the_next_one(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tv = Tv()
    wake = NetworkWake(FakeClock())
    heard: list[str] = []

    def broken() -> None:
        raise RuntimeError("defeito no aviso")

    wake.on_failed(broken)
    wake.on_failed(lambda: heard.append("avisado"))

    with caplog.at_level(logging.ERROR):
        await wake.follow(tv.packet, tv.liveness, never_done)

    assert heard == ["avisado"]
    assert "falha ao avisar" in caplog.text
    assert "defeito no aviso" in caplog.text
