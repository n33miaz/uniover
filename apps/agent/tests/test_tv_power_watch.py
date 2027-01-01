"""O vigia da energia: a TV ligada ou desligada por fora aparece logo, e nada é enviado a ela.

O relógio é o virtual (`support_tv_time`). Os cenários de ponta a ponta montam o agente da Samsung
inteiro, com a TV trocada por uma falsa que só tem o REST e o canal do controle.
"""

import asyncio
import contextlib
import logging
from collections.abc import Callable, Coroutine
from typing import Any

import pytest

from uniover_agent.adapters import tv_locate, tv_samsung
from uniover_agent.adapters.fakes import FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, PowerOffResult
from uniover_agent.core.domain import TvState
from uniover_agent.core.tv.session import PowerOnResult

from .support import AGENT_ID
from .support_tv_samsung import FakeSamsungClient
from .support_tv_time import LoopClock, SlowTv, run_virtual

HOST = "192.0.2.11"
TV_ID = "tv-de-teste"


# --- o agente da Samsung inteiro ------------------------------------------------------------------


class House:
    """O agente montado e a TV falsa: `power` é o que o REST diz, `None` é a TV fora da rede."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.power: str | None = "on"
        self.gets: list[float] = []
        self.flying = 0
        self.most_flying = 0
        self.clients: list[FakeSamsungClient] = []
        self.states: list[tuple[float, TvState]] = []
        real = SamsungTvDriver

        def client(host: str, token: str | None, name: str) -> FakeSamsungClient:
            del host, name
            self.clients.append(FakeSamsungClient(token))
            return self.clients[-1]

        monkeypatch.setattr(
            tv_module, "SamsungTvDriver", lambda *a, **kw: real(*a, **kw, factory=client)
        )
        monkeypatch.setattr(tv_module, "build_liveness", lambda *_: self.alive)
        monkeypatch.setattr(tv_module, "update_config", lambda *_: None, raising=False)
        monkeypatch.setattr(tv_samsung, "fetch_samsung_info", self.answer)
        monkeypatch.setattr(tv_locate, "http_json", self.watched_get)
        clock = LoopClock()
        store = FakeSecretStore()
        store.set(samsung_token_name("sala"), "token-guardado")
        setup = build_tv(
            Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala", tv_id_hint=TV_ID),
            clock,
            FakeTransport(),
            EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
            store,
        )
        assert setup is not None
        self.setup: TvSetup = setup
        self.setup.manager.subscribe(lambda state: self.states.append((self.now(), state)))

    @staticmethod
    def now() -> float:
        return asyncio.get_running_loop().time()

    async def alive(self) -> bool:
        await asyncio.sleep(0.01)
        return self.power is not None

    async def answer(self, _address: str) -> dict[str, Any] | None:
        await asyncio.sleep(0.05 if self.power is not None else 2.0)
        if self.power is None:
            return None
        return {"device": {"duid": TV_ID, "type": "Samsung SmartTV", "PowerState": self.power}}

    async def watched_get(self, url: str) -> dict[str, Any] | None:
        self.gets.append(self.now())
        self.flying += 1
        self.most_flying = max(self.most_flying, self.flying)
        try:
            return await self.answer(url)
        finally:
            self.flying -= 1

    async def open_control(self) -> None:
        await self.setup.handlers["tv.wake.v1"](Command("1", "tv.wake.v1", {}))

    def shows(self) -> str:
        """O que o app mostraria agora."""
        state = self.setup.manager.snapshot()
        if state.power == "off" or state.mode in {"off", "standby"}:
            return "desligada"
        return "sumida" if state.connection == "disconnected" else "ligada"

    async def seconds_until(self, shown: str, limit: float = 90.0) -> float:
        started = self.now()
        while self.shows() != shown:
            assert self.now() - started < limit, f"o app não mostrou a TV {shown}"
            await asyncio.sleep(0.05)
        return self.now() - started

    @property
    def keys(self) -> list[tuple[str, str]]:
        return [key for client in self.clients for key in client.keys]


def in_house(
    monkeypatch: pytest.MonkeyPatch, scenario: Callable[[House], Coroutine[Any, Any, None]]
) -> House:
    async def live() -> House:
        house = House(monkeypatch)
        jobs = [
            asyncio.ensure_future(job())
            for job in (house.setup.manager.watch, *house.setup.background)
        ]
        try:
            await scenario(house)
        finally:
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            for close in house.setup.closers:
                await close()
            await house.setup.manager.aclose()
        return house

    return run_virtual(live())


@pytest.mark.parametrize("after", [10.0, 11.0, 12.5, 149.0])
@pytest.mark.parametrize("power", ["standby", "off"])
def test_a_tv_turned_off_by_its_own_remote_shows_within_four_seconds_with_the_control_open(
    monkeypatch: pytest.MonkeyPatch, after: float, power: str
) -> None:
    async def scenario(house: House) -> None:
        await house.open_control()
        await asyncio.sleep(after)
        assert house.shows() == "ligada"
        house.power = power
        assert await house.seconds_until("desligada") <= 4
        house.power = "on"
        assert await house.seconds_until("ligada") <= 4 or after > 140

    assert in_house(monkeypatch, scenario).keys == []


def test_a_tv_turned_off_by_its_own_remote_shows_within_twenty_seconds_with_no_one_there(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario(house: House) -> None:
        await house.open_control()
        await asyncio.sleep(200)
        house.power = "standby"
        assert await house.seconds_until("desligada") <= 21
        house.power = "on"
        assert await house.seconds_until("ligada") <= 21

    assert in_house(monkeypatch, scenario).keys == []


def test_a_tv_turned_off_by_its_own_remote_closes_the_session_and_none_reopens(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario(house: House) -> None:
        await house.open_control()
        await asyncio.sleep(10)
        house.states.clear()
        house.power = "standby"
        await asyncio.sleep(120)
        # Uma mudança, uma publicação; e nenhuma abertura (a que faria a TV perguntar de novo).
        assert [state.mode for _, state in house.states] == ["standby"]
        assert len(house.clients) == 1
        assert house.clients[0].closes == 1

    assert in_house(monkeypatch, scenario).keys == []


def test_opening_the_control_shortens_a_wait_that_already_began(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario(house: House) -> None:
        await asyncio.sleep(22)
        house.gets.clear()
        await house.open_control()
        await asyncio.sleep(3.2)
        assert house.gets

    in_house(monkeypatch, scenario)


def test_the_watch_reads_one_at_a_time_and_does_not_keep_the_session_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario(house: House) -> None:
        await house.open_control()
        await asyncio.sleep(290)
        assert house.setup.manager.snapshot().connection == "hot"
        await asyncio.sleep(20)
        assert house.setup.manager.snapshot().connection == "hibernating"
        # 150 s a cada 3 e o resto a cada 20.
        assert 45 <= len(house.gets) <= 62

    house = in_house(monkeypatch, scenario)
    assert house.most_flying == 1
    assert house.keys == []


def test_a_silent_tv_is_read_once_a_minute_when_no_one_watches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario(house: House) -> None:
        house.power = None
        await asyncio.sleep(20 * 22 + 10)
        house.gets.clear()
        await asyncio.sleep(600)
        assert 9 <= len(house.gets) <= 11
        await house.open_control()
        house.gets.clear()
        await asyncio.sleep(60)
        assert len(house.gets) >= 10

    in_house(monkeypatch, scenario)


def test_a_power_command_is_followed_closely_for_a_minute(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario(house: House) -> None:
        await asyncio.sleep(100)
        await house.setup.handlers["tv.power.on.v1"](Command("1", "tv.power.on.v1", {}))
        house.gets.clear()
        await asyncio.sleep(60)
        assert 15 <= len(house.gets) <= 21

    assert in_house(monkeypatch, scenario).keys == []


def test_a_tv_that_left_the_network_and_returns_on_shows_within_four_seconds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario(house: House) -> None:
        await house.open_control()
        await asyncio.sleep(10)
        house.power = None
        await house.seconds_until("sumida")
        await asyncio.sleep(40)
        house.power = "on"
        assert await house.seconds_until("ligada") <= 6

    assert in_house(monkeypatch, scenario).keys == []


# --- a sessão e cada leitura ----------------------------------------------------------------------


async def note(tv: SlowTv, read: Any) -> None:
    tv.manager.note_power_read(read, tv.manager.epoch)
    await asyncio.sleep(0.5)


def quiet_tv(**options: Any) -> SlowTv:
    from uniover_agent.core.tv.session_defaults import PowerPace  # noqa: PLC0415

    return SlowTv(pace=PowerPace(silent_reads=2), **options)


def test_one_lost_answer_changes_nothing_and_two_in_a_row_do() -> None:
    async def scenario() -> None:
        tv = quiet_tv()
        await note(tv, "on")
        tv.states.clear()
        for read in ("unreachable", "on", "unreachable", "on", "unreachable"):
            await note(tv, read)
        assert tv.states == []
        await note(tv, "unreachable")
        await note(tv, "unreachable")
        assert [state.connection for _, state in tv.states] == ["disconnected"]

    run_virtual(scenario())


def test_silence_while_the_packet_is_turning_the_tv_on_does_not_count() -> None:
    async def scenario() -> None:
        tv = quiet_tv(network=False)
        assert await tv.manager.power_on() is PowerOnResult.WAKING
        before = tv.manager.snapshot()
        for _ in range(5):
            await note(tv, "unreachable")
        assert tv.manager.snapshot() == before
        await note(tv, "standby")
        assert tv.manager.snapshot().mode == "standby"
        await tv.manager.aclose()

    run_virtual(scenario())


def test_an_open_session_survives_a_silent_rest_while_the_network_answers() -> None:
    async def scenario() -> SlowTv:
        tv = quiet_tv(on=True)
        await tv.manager.wake()
        for _ in range(5):
            await note(tv, "unreachable")
        assert tv.manager.snapshot().connection == "hot"
        tv.network = False
        await note(tv, "unreachable")
        await asyncio.sleep(4)
        assert tv.manager.snapshot().connection == "disconnected"
        await tv.manager.settle()
        return tv

    assert run_virtual(scenario()).log == []


def test_a_read_older_than_what_the_session_knows_is_ignored() -> None:
    async def scenario() -> None:
        tv = quiet_tv(on=True)
        await tv.manager.wake()
        epoch = tv.manager.epoch
        assert await tv.manager.power_off() is PowerOffResult.OFF
        tv.states.clear()
        tv.manager.note_power_read("on", epoch)
        await asyncio.sleep(1)
        assert tv.states == []

    run_virtual(scenario())


def test_a_read_during_a_power_command_does_not_close_the_session_under_the_key() -> None:
    async def scenario() -> SlowTv:
        tv = quiet_tv()
        await tv.manager.wake()
        tv.turns_on_after = 3.0
        asked = asyncio.create_task(tv.manager.power_on())
        await asyncio.sleep(0.5)
        await note(tv, "standby")
        await note(tv, "unreachable")
        await note(tv, "unreachable")
        assert await asked is PowerOnResult.ON
        assert tv.disconnects == 0
        return tv

    assert len(run_virtual(scenario()).times("tecla")) == 1


def test_a_tv_turned_on_during_a_session_that_showed_it_off_publishes_it() -> None:
    async def scenario() -> None:
        tv = quiet_tv()
        tv.on_connect = lambda: tv.push_power(False)
        await tv.manager.wake()
        await note(tv, "on")
        await note(tv, "on")
        assert [state.power for _, state in tv.states][-1] == "on"
        assert sum(state.power == "on" for _, state in tv.states) == 1

    run_virtual(scenario())


def test_a_returned_tv_is_reopened_once_and_not_after_it_dropped_an_unattended_session() -> None:
    async def scenario() -> None:
        tv = quiet_tv(on=True, network=False)
        with contextlib.suppress(Exception):
            await tv.manager.wake()
        for _ in range(2):
            await note(tv, "unreachable")
        tv.network = True
        await note(tv, "on")
        assert tv.manager.snapshot().connection == "hot"
        opened = tv.connects
        for _ in range(4):
            tv.drop()
            await asyncio.sleep(1)
            await note(tv, "standby")
            await note(tv, "on")
        assert tv.connects - opened <= 1

    run_virtual(scenario())


def test_a_read_that_breaks_is_logged_without_details_and_the_watch_goes_on(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def broken(_host: str, _known: object) -> None:
        raise RuntimeError("segredo")

    async def scenario(house: House) -> None:
        monkeypatch.setattr(tv_module, "read_samsung", broken)
        await asyncio.sleep(70)

    with caplog.at_level(logging.WARNING):
        in_house(monkeypatch, scenario)
    lines = [line for line in caplog.messages if "energia da TV" in line]
    assert lines == ["falha ao ler a energia da TV (RuntimeError)"] * 3


def test_what_the_watch_reads_while_the_tv_starts_goes_into_the_timing_line(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def scenario() -> None:
        tv = quiet_tv(network=False)
        await tv.manager.power_on()
        await note(tv, "standby")
        await tv.manager.aclose()

    with caplog.at_level(logging.INFO):
        run_virtual(scenario())
    [line] = [line for line in caplog.messages if line.startswith("tempos de ")]
    assert "leu_desligada=0.40" in line
