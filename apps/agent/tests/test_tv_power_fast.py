"""Ligar e desligar depressa: quando sai o pacote, quando sai a tecla e o que fica no registro.

Roda no laço virtual (`support_tv_time`): a TV falsa demora o que o teste diz e o que o agente faz
ao mesmo tempo acontece na ordem certa, sem esperar de verdade.
"""

import asyncio
import logging
import re
from collections.abc import Callable

import pytest

from uniover_agent.adapters.fakes import FakeTvRemote
from uniover_agent.core import PowerOffResult, TvSessionManager
from uniover_agent.core.domain import TvState
from uniover_agent.core.tv.session import PowerOnResult, TvSessionError
from uniover_agent.core.tv.session_types import TV_UNREACHABLE
from uniover_agent.ports import TvNotPaired, TvUnreachable

from .support_tv_time import LoopClock, run_virtual

DEAD_PORT_SECONDS = 3.0  # duas portas de 1,5 s que não respondem


class SlowTv(FakeTvRemote):
    """Uma TV com rede, energia e demoras próprias; anota o instante de tudo o que recebe."""

    def __init__(
        self, *, network: bool = True, on: bool = False, open_seconds: float = 0.3
    ) -> None:
        super().__init__()
        self.network = network
        self.on = on
        self.open_seconds = open_seconds
        self.rest_seconds = 0.05
        self.turns_on_after = 1.0
        self.mac = True
        self.log: list[tuple[str, float]] = []
        self.states: list[tuple[float, TvState]] = []
        self.reads: list[float] = []
        # A tecla chegou a uma TV ligada (ou ligando): ela a desligou.
        self.turned_off_by_key = False
        self.on_packet: Callable[[], None] = lambda: None
        self.manager = TvSessionManager(
            LoopClock(),
            self,
            liveness=self.alive,
            wake_on_lan=self.packet,
            power_reader=self.read,
        )
        self.manager.subscribe(lambda state: self.states.append((self.now(), state)))

    @staticmethod
    def now() -> float:
        return round(asyncio.get_running_loop().time(), 3)

    def later(self, seconds: float, **changes: object) -> None:
        def change() -> None:
            for name, value in changes.items():
                setattr(self, name, value)

        asyncio.get_running_loop().call_later(seconds, change)

    async def alive(self) -> bool:
        await asyncio.sleep(0.01 if self.network else DEAD_PORT_SECONDS)
        return self.network

    async def packet(self) -> bool:
        if not self.mac:
            return False
        self.log.append(("pacote", self.now()))
        self.on_packet()
        return True

    async def read(self) -> bool | None:
        self.reads.append(self.now())
        await asyncio.sleep(self.rest_seconds if self.network else DEAD_PORT_SECONDS)
        return self.on if self.network else None

    async def connect(self) -> None:
        await asyncio.sleep(self.open_seconds)
        await super().connect()

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        self.log.append(("tecla", self.now()))
        self.turned_off_by_key = self.turned_off_by_key or self.on
        self.later(self.turns_on_after, on=not self.on)

    def times(self, kind: str) -> list[float]:
        return [at for name, at in self.log if name == kind]

    def published(self, power: str) -> float:
        return next(at for at, state in self.states if state.power == power)


# --- uma TV calada --------------------------------------------------------------------------------


def test_a_silent_tv_gets_the_packet_within_half_a_second() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(network=False)
        assert await tv.manager.power_on() is PowerOnResult.WAKING
        await tv.manager.aclose()
        return tv

    tv = run_virtual(scenario())
    assert tv.times("pacote")[0] <= 0.5
    assert tv.times("tecla") == []


def test_turning_off_a_silent_tv_sends_no_packet() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(network=False)
        assert await tv.manager.power_off() is PowerOffResult.OFFLINE
        return tv

    assert run_virtual(scenario()).log == []


def test_a_tv_that_was_only_slow_to_answer_and_is_on_gets_no_key() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(network=False, on=True)
        tv.later(0.8, network=True)
        assert await tv.manager.power_on() is PowerOnResult.WAKING
        await tv.manager.settle()
        # A guarda de "está ligando" acaba com a TV lida como ligada: desligar volta a valer.
        assert await tv.manager.power_off() is PowerOffResult.OFF
        return tv

    assert len(run_virtual(scenario()).times("tecla")) == 1


def test_without_a_packet_to_send_a_slow_tv_is_still_turned_on_by_the_key() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(network=False)
        tv.mac = False
        tv.later(1.0, network=True)
        assert await tv.manager.power_on() is PowerOnResult.ON
        return tv

    assert [kind for kind, _ in run_virtual(scenario()).log] == ["tecla"]


# --- uma TV que se diz desligada ------------------------------------------------------------------


def test_a_tv_in_standby_gets_the_key_as_soon_as_the_session_opens() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv()
        assert await tv.manager.power_on() is PowerOnResult.ON
        return tv

    tv = run_virtual(scenario())
    assert tv.times("pacote") == []
    assert len(tv.times("tecla")) == 1
    assert tv.times("tecla")[0] <= 0.5


def test_the_power_is_read_before_the_session_opens() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(open_seconds=0.6)
        await tv.manager.power_on()
        return tv

    assert run_virtual(scenario()).reads[0] == 0.0


def test_a_session_that_takes_more_than_a_second_gives_way_to_the_packet() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(open_seconds=6.0)
        tv.on_packet = lambda: tv.later(3.0, on=True)
        assert await tv.manager.power_on() is PowerOnResult.WAKING
        await tv.manager.settle()
        return tv

    tv = run_virtual(scenario())
    assert 1.0 <= tv.times("pacote")[0] <= 1.3
    # O pacote ligou a TV: nenhuma tecla, e a abertura que já corria foi até o fim, sem outra.
    assert tv.times("tecla") == []
    assert tv.connects == 1
    assert tv.manager.snapshot().power == "on"


def test_a_slow_session_still_gets_the_key_when_no_packet_can_be_sent() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(open_seconds=3.0)
        tv.mac = False
        assert await tv.manager.power_on() is PowerOnResult.ON
        return tv

    assert [kind for kind, _ in run_virtual(scenario()).log] == ["tecla"]


def test_a_tv_that_is_on_and_slow_to_open_gets_nothing() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(on=True, open_seconds=3.0)
        assert await tv.manager.power_on() is PowerOnResult.ALREADY_ON
        return tv

    assert run_virtual(scenario()).log == []


def test_a_tv_without_a_pairing_still_says_so() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv()
        tv.connect_errors = [TvNotPaired("sem par")]
        with pytest.raises(TvSessionError):
            await tv.manager.power_on()
        return tv

    assert run_virtual(scenario()).log == []


def test_a_cancelled_request_does_not_cut_the_opening() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(on=True, open_seconds=3.0)
        asked = asyncio.create_task(tv.manager.power_on())
        await asyncio.sleep(1.5)
        asked.cancel()
        await asyncio.gather(asked, return_exceptions=True)
        await tv.manager.settle()
        assert tv.manager.snapshot().connection == "hot"
        return tv

    assert run_virtual(scenario()).log == []


def test_a_new_request_does_not_wait_for_the_offline_cooldown() -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv()
        tv.connect_errors = [TvUnreachable("recusada") for _ in range(4)]
        with pytest.raises(TvSessionError) as failed:
            await tv.manager.send_key("HOME")
        assert failed.value.code == TV_UNREACHABLE
        asked = tv.now()
        assert await tv.manager.power_on() is PowerOnResult.ON
        assert tv.times("tecla")[0] - asked <= 0.5
        return tv

    assert run_virtual(scenario()).times("pacote") == []


# --- depois do pacote -----------------------------------------------------------------------------


def after_the_packet(**tv_changes: object) -> SlowTv:
    async def scenario() -> SlowTv:
        tv = SlowTv(network=False)
        for name, value in tv_changes.items():
            setattr(tv, name, value)
        tv.on_packet = lambda: tv.later(0.1, network=True)
        assert await tv.manager.power_on() is PowerOnResult.WAKING
        await tv.manager.settle()
        return tv

    return run_virtual(scenario())


@pytest.mark.parametrize("off_for", [4.0, 4.2, 4.4, 4.6])
def test_a_tv_that_says_off_for_four_seconds_and_then_on_gets_no_key(off_for: float) -> None:
    async def scenario() -> tuple[SlowTv, float]:
        tv = SlowTv(network=False)
        ready = 0.0

        def starts() -> None:
            nonlocal ready
            if not ready:
                ready = tv.now() + off_for
                tv.later(0.1, network=True)
                tv.later(off_for, on=True)

        tv.on_packet = starts
        await tv.manager.power_on()
        await tv.manager.settle()
        return tv, ready

    tv, ready = run_virtual(scenario())
    assert tv.times("tecla") == []
    # Vista e publicada logo, e não na leitura de um segundo depois.
    assert tv.published("on") - ready <= 0.6


def test_a_tv_that_stays_off_after_the_packet_waits_five_seconds_for_its_only_key() -> None:
    tv = after_the_packet()
    opened = tv.published("off")
    assert len(tv.times("tecla")) == 1
    assert tv.times("tecla")[0] - opened >= 4.9
    assert not tv.turned_off_by_key


@pytest.mark.parametrize("starts_in", [tenth / 10 for tenth in range(0, 50, 3)])
@pytest.mark.parametrize("open_seconds", [0.2, 1.5, 4.0])
def test_a_tv_the_packet_turns_on_is_never_turned_off_by_the_key(
    starts_in: float, open_seconds: float
) -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv(open_seconds=open_seconds)
        tv.on_packet = lambda: tv.later(starts_in, on=True)
        await tv.manager.power_on()
        await tv.manager.settle()
        return tv

    tv = run_virtual(scenario())
    assert not tv.turned_off_by_key
    assert tv.times("pacote") == [] or tv.times("tecla") == []


# --- a confirmação --------------------------------------------------------------------------------


@pytest.mark.parametrize("takes", [2.1, 2.3, 2.5, 2.7])
def test_turning_on_is_confirmed_within_a_second_of_the_tv_saying_so(takes: float) -> None:
    async def scenario() -> SlowTv:
        tv = SlowTv()
        tv.turns_on_after = takes
        await tv.manager.power_on()
        return tv

    tv = run_virtual(scenario())
    assert tv.published("on") - (tv.times("tecla")[0] + takes) <= 0.6


@pytest.mark.parametrize("takes", [2.1, 2.3, 2.5, 2.7])
def test_turning_off_is_confirmed_within_a_second_of_the_tv_saying_so(takes: float) -> None:
    async def scenario() -> tuple[SlowTv, float]:
        tv = SlowTv(on=True)
        tv.turns_on_after = takes
        assert await tv.manager.power_off() is PowerOffResult.OFF
        return tv, tv.now()

    tv, answered = run_virtual(scenario())
    assert answered - (tv.times("tecla")[0] + takes) <= 0.6


def test_a_key_without_confirmation_still_ends_at_five_seconds() -> None:
    async def scenario() -> tuple[SlowTv, float]:
        tv = SlowTv()
        tv.turns_on_after = 60
        assert await tv.manager.power_on() is PowerOnResult.UNCERTAIN
        return tv, tv.now()

    tv, answered = run_virtual(scenario())
    assert answered - tv.times("tecla")[0] == pytest.approx(5.0, abs=0.3)
    assert len(tv.times("tecla")) == 1


# --- a linha dos tempos ---------------------------------------------------------------------------


def timing_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [line for line in caplog.messages if line.startswith("tempos de ")]


def seconds(line: str, mark: str) -> float:
    found = re.search(rf"\b{mark}=([\d.]+)", line)
    assert found is not None, line
    return float(found[1])


def test_turning_on_by_the_key_leaves_one_line_with_each_step(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def scenario() -> None:
        await asyncio.sleep(100)
        await SlowTv().manager.power_on()

    with caplog.at_level(logging.INFO):
        run_virtual(scenario())
    [line] = timing_lines(caplog)
    assert line.startswith("tempos de ligar a TV em s: desfecho=on pacote=- ")
    steps = [seconds(line, mark) for mark in ("rede", "leu_desligada", "sessao", "tecla")]
    assert steps == sorted(steps)
    assert seconds(line, "tecla") <= 0.5
    assert seconds(line, "leu_ligada") == seconds(line, "publicado")


def test_turning_on_by_the_packet_leaves_its_line_when_the_tv_is_on(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.INFO):
        tv = after_the_packet()
    [line] = timing_lines(caplog)
    assert "desfecho=on" in line
    assert seconds(line, "pacote") <= 0.5
    assert seconds(line, "publicado") == pytest.approx(tv.published("on"), abs=0.01)


def test_turning_off_leaves_one_line(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO):
        run_virtual(turn_off_a_tv())
    [line] = timing_lines(caplog)
    assert line.startswith("tempos de desligar a TV em s: desfecho=off pacote=- ")
    assert seconds(line, "leu_ligada") <= seconds(line, "tecla") <= seconds(line, "leu_desligada")


async def turn_off_a_tv() -> None:
    await SlowTv(on=True).manager.power_off()


@pytest.mark.parametrize("says_off", [True, False])
def test_the_plain_power_key_waits_for_the_published_state_but_not_forever(
    caplog: pytest.LogCaptureFixture, says_off: bool
) -> None:
    async def scenario() -> None:
        tv = SlowTv(on=True)
        tv.on_connect = lambda: tv.push_power(True)
        watching = asyncio.create_task(tv.manager.watch())
        await tv.manager.send_key("POWER")
        assert timing_lines(caplog) == []
        if says_off:
            await asyncio.sleep(2)
            tv.push_power(False)
        await asyncio.sleep(20)
        watching.cancel()

    with caplog.at_level(logging.INFO):
        run_virtual(scenario())
    [line] = timing_lines(caplog)
    assert line.startswith("tempos de apertar POWER em s: desfecho=enviado")
    assert ("publicado=-" in line) is not says_off


def test_two_requests_at_once_leave_two_lines(caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        tv = SlowTv(network=False)
        await asyncio.gather(tv.manager.power_on(), tv.manager.power_on())
        await tv.manager.settle()

    with caplog.at_level(logging.INFO):
        run_virtual(scenario())
    assert len(timing_lines(caplog)) == 2
