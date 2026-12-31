"""Ligar a TV pelo computador (`tv.power.on.v1`): o sinal pela rede ou uma tecla, nunca às cegas.

`POWER` é um interruptor em muitas TVs. O que mais se confere aqui é o que o agente **não** faz: não
manda tecla sem ler que a TV está desligada, não repete a tecla e não junta a tecla com o sinal de
ligar pela rede. O pré-aquecimento (`tv.wake.v1`) segue sem enviar nada em todos os casos.
"""

import asyncio
from collections.abc import Awaitable, Callable

import httpx
import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvRemote
from uniover_agent.adapters.tv_roku import RokuDriver, fetch_roku_info
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.tv import build_tv
from uniover_agent.config import Settings
from uniover_agent.core import (
    Command,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    ResultStatus,
    TvSessionManager,
)
from uniover_agent.core.domain import CommandResult
from uniover_agent.core.process_message import ORDERED_TYPES
from uniover_agent.core.tv.cleanup_schedule import is_user_activity
from uniover_agent.core.tv.handlers import (
    tv_key_handler,
    tv_power_off_handler,
    tv_power_on_handler,
    tv_wake_handler,
)
from uniover_agent.core.tv.session import (
    DEFAULT_POWER_OFF_CONFIRMATION_TIMEOUT_SECONDS,
    POWER_REPEAT_SECONDS,
)
from uniover_agent.core.tv.session_types import TV_NOT_PAIRED, TV_UNREACHABLE
from uniover_agent.ports import TvNotPaired, TvUnreachable

from .support import AGENT_ID

POWER_ON = "tv.power.on.v1"


class TurnsOnOnPower(FakeTvRemote):
    """A TV na rede e desligada que, ao receber `POWER`, avisa que ligou."""

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        self.push_power(True)


class ReopensOnPower(FakeTvRemote):
    """A TV que derruba a sessão ao ligar e só avisa que ligou na sessão seguinte."""

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        self.on_connect = lambda: self.push_power(True)
        self.drop()


class LosesTheKey(FakeTvRemote):
    """O canal cai no envio: a tecla pode ou não ter chegado."""

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        self._connected = False
        raise TvUnreachable("canal fechado")


class Rig:
    def __init__(
        self,
        remote: FakeTvRemote | None = None,
        *,
        on: bool | None = False,
        network: bool = True,
        power_reader: Callable[[], Awaitable[bool | None]] | None = None,
        packet_sent: bool = True,
    ) -> None:
        self.clock = FakeClock()
        self.remote = remote or TurnsOnOnPower()
        self.network = network
        self.packets = 0
        if on is not None:
            self.remote.on_connect = lambda: self.remote.push_power(on)

        async def alive() -> bool:
            return self.network

        async def wake_on_lan() -> bool:
            self.packets += 1
            return packet_sent

        self.manager = TvSessionManager(
            self.clock,
            self.remote,
            liveness=alive,
            wake_on_lan=wake_on_lan,
            power_reader=power_reader,
        )
        self.handler = HandleCommand(
            {
                POWER_ON: tv_power_on_handler(self.manager),
                "tv.power.off.v1": tv_power_off_handler(self.manager),
                "tv.wake.v1": tv_wake_handler(self.manager),
                "tv.key.v2": tv_key_handler(self.manager),
            },
            self.clock,
        )

    async def send(self, message: str = POWER_ON) -> CommandResult:
        return await self.handler(Command("1", message, {}))

    async def outcome(self) -> str:
        result = await self.send()
        return "on" if result.status is ResultStatus.OK else result.code

    @property
    def sent(self) -> tuple[int, list[str]]:
        """Pacotes de ligar pela rede e teclas que saíram."""
        return self.packets, self.remote.keys


# --- os quatro desfechos --------------------------------------------------------------------------


async def test_off_the_network_sends_one_wake_and_no_key_and_answers_at_once() -> None:
    rig = Rig(network=False)
    before = rig.clock.monotonic()
    assert await rig.outcome() == "waking"
    assert rig.sent == (1, [])
    # Só a repetição do teste de vida: a espera pela TV corre fora da fila de comandos.
    assert rig.clock.monotonic() - before <= 2
    await rig.manager.settle()
    assert rig.remote.keys == []


async def test_on_the_network_and_off_sends_one_key_and_waits_for_the_tv_to_say_on() -> None:
    rig = Rig()
    assert await rig.outcome() == "on"
    assert rig.sent == (0, ["POWER"])
    assert rig.remote.sent == [("POWER", "SHORT")]


async def test_a_tv_that_is_on_gets_nothing() -> None:
    rig = Rig(on=True)
    assert await rig.outcome() == "already_on"
    assert rig.sent == (0, [])


async def test_an_unknown_power_is_uncertain_and_gets_nothing() -> None:
    rig = Rig(on=None)
    assert await rig.outcome() == "uncertain"
    assert rig.sent == (0, [])


async def test_a_tv_that_never_says_on_is_uncertain_after_five_seconds_and_one_key() -> None:
    rig = Rig(FakeTvRemote())
    before = rig.clock.monotonic()
    assert await rig.outcome() == "uncertain"
    assert rig.sent == (0, ["POWER"])
    assert rig.clock.monotonic() - before == pytest.approx(
        DEFAULT_POWER_OFF_CONFIRMATION_TIMEOUT_SECONDS
    )


async def test_a_session_that_reopens_while_the_tv_turns_on_still_confirms_it() -> None:
    rig = Rig(ReopensOnPower())
    # A reabertura roda em segundo plano; o relógio falso não cede a vez sozinho.
    assert await rig.outcome() == "on"
    assert rig.sent == (0, ["POWER"])
    await rig.manager.settle()


async def test_a_key_lost_with_the_channel_is_not_repeated() -> None:
    rig = Rig(LosesTheKey())
    assert await rig.outcome() == "uncertain"
    await rig.manager.settle()
    assert rig.sent == (0, ["POWER"])


async def test_a_power_reader_decides_and_confirms() -> None:
    remote = FakeTvRemote()

    async def read() -> bool | None:
        return bool(remote.keys)

    rig = Rig(remote, on=None, power_reader=read)
    assert await rig.outcome() == "on"
    assert await rig.outcome() == "already_on"
    assert rig.sent == (0, ["POWER"])


# --- as guardas de 10 s e de 60 s -----------------------------------------------------------------


async def test_a_second_request_within_ten_seconds_sends_no_second_key() -> None:
    rig = Rig(FakeTvRemote())
    assert await rig.outcome() == "uncertain"
    # Mesmo com um aviso novo de "desligada": a tecla de antes ainda pode estar fazendo efeito.
    rig.remote.push_power(False)
    assert await rig.outcome() == "uncertain"
    assert rig.sent == (0, ["POWER"])
    rig.clock.advance(POWER_REPEAT_SECONDS)
    rig.remote.push_power(False)
    await rig.outcome()
    assert rig.sent == (0, ["POWER", "POWER"])


async def test_an_old_reading_does_not_authorize_another_key_after_the_guard() -> None:
    rig = Rig(FakeTvRemote())
    assert await rig.outcome() == "uncertain"
    rig.clock.advance(POWER_REPEAT_SECONDS + 1)
    assert await rig.outcome() == "uncertain"
    assert rig.sent == (0, ["POWER"])


async def test_two_requests_together_send_one_key() -> None:
    rig = Rig()
    assert sorted(await asyncio.gather(rig.outcome(), rig.outcome())) == ["already_on", "on"]
    assert rig.sent == (0, ["POWER"])


async def test_a_second_request_while_the_tv_wakes_sends_neither_wake_nor_key() -> None:
    rig = Rig(network=False)
    assert await rig.outcome() == "waking"
    assert await rig.outcome() == "waking"
    assert rig.sent == (1, [])
    # A TV voltou à rede desligada: a tecla sai uma vez, e o pedido seguinte já a encontra ligada.
    rig.network = True
    await rig.manager.settle()
    assert await rig.outcome() == "already_on"
    assert rig.sent == (1, ["POWER"])


async def test_a_tv_that_came_up_after_the_wake_is_already_on() -> None:
    rig = Rig(network=False, on=True)
    assert await rig.outcome() == "waking"
    rig.network = True
    await rig.manager.settle()
    assert await rig.outcome() == "already_on"
    assert rig.sent == (1, [])


async def test_turning_off_and_on_again_within_the_guard_sends_no_second_key() -> None:
    class TurnsOff(FakeTvRemote):
        async def send_key(
            self,
            key: str,
            direction: str = "SHORT",
            *,
            before_send: Callable[[], None] | None = None,
        ) -> None:
            await super().send_key(key, direction, before_send=before_send)
            self.push_power(False)

    rig = Rig(TurnsOff(), on=True)
    assert (await rig.send("tv.power.off.v1")).status is ResultStatus.OK
    assert await rig.outcome() == "uncertain"
    assert rig.sent == (0, ["POWER"])


# --- depois do sinal pela rede: a tela também liga ------------------------------------------------


async def test_a_tv_that_brings_up_only_its_network_gets_one_key_and_confirms() -> None:
    rig = Rig(network=False)
    assert await rig.outcome() == "waking"
    rig.network = True
    await rig.manager.settle()
    assert rig.sent == (1, ["POWER"])
    assert rig.manager.snapshot().power == "on"


async def test_a_tv_that_says_on_while_it_starts_gets_no_key() -> None:
    remote = FakeTvRemote()
    readings = [False, False, True]

    async def read() -> bool | None:
        return readings.pop(0) if len(readings) > 1 else readings[0]

    # Ao subir, a TV ainda se diz desligada por instantes: a tecla a desligaria.
    rig = Rig(remote, on=None, network=False, power_reader=read)
    assert await rig.outcome() == "waking"
    rig.network = True
    await rig.manager.settle()
    assert rig.sent == (1, [])
    assert rig.manager.snapshot().power == "on"


async def test_a_tv_back_on_the_network_that_tells_no_power_gets_no_key() -> None:
    rig = Rig(on=None, network=False)
    assert await rig.outcome() == "waking"
    rig.network = True
    await rig.manager.settle()
    assert rig.sent == (1, [])


async def test_a_key_after_the_wake_without_confirmation_is_not_repeated_nor_called_on() -> None:
    rig = Rig(FakeTvRemote(), network=False)
    assert await rig.outcome() == "waking"
    rig.network = True
    await rig.manager.settle()
    assert rig.sent == (1, ["POWER"])
    assert rig.manager.snapshot().power != "on"
    # A espera acabou sem a TV confirmar: um pedido novo não ouve que ela está ligando.
    assert await rig.outcome() == "uncertain"
    assert rig.sent == (1, ["POWER"])


async def test_a_session_that_opens_late_after_the_wake_still_turns_the_tv_on() -> None:
    rig = Rig(network=False)
    assert await rig.outcome() == "waking"
    rig.remote.connect_errors = [TvUnreachable("subindo") for _ in range(4)]
    rig.network = True
    await rig.manager.settle()
    assert rig.remote.keys == ["POWER"]
    assert rig.packets > 1
    assert rig.manager.snapshot().power == "on"


async def test_a_tv_in_standby_that_refuses_the_session_is_woken_by_the_network() -> None:
    remote = FakeTvRemote()
    remote.connect_errors = [TvUnreachable("recusada") for _ in range(4)]

    async def read() -> bool | None:
        return bool(remote.keys)

    rig = Rig(remote, on=None, power_reader=read)
    assert await rig.outcome() == "waking"
    await rig.manager.settle()
    assert rig.packets >= 1
    assert remote.keys == ["POWER"]


async def test_a_session_refused_by_a_tv_that_is_not_read_as_off_is_still_a_failure() -> None:
    async def read() -> bool | None:
        return None

    rig = Rig(on=None, power_reader=read)
    rig.remote.connect_errors = [TvUnreachable("recusada") for _ in range(4)]
    assert await rig.outcome() == TV_UNREACHABLE
    assert rig.sent == (0, [])


async def test_the_power_key_that_became_a_wake_is_not_followed_by_another() -> None:
    rig = Rig(network=False)
    await rig.handler(Command("2", "tv.key.v2", {"key": "POWER"}))
    rig.network = True
    await rig.manager.settle()
    assert rig.sent == (1, [])


# --- falhas ---------------------------------------------------------------------------------------


async def test_a_wake_that_cannot_be_sent_is_a_failure_and_arms_no_guard() -> None:
    rig = Rig(network=False, packet_sent=False)
    assert await rig.outcome() == TV_UNREACHABLE
    assert await rig.outcome() == TV_UNREACHABLE
    assert rig.sent == (2, [])


async def test_a_tv_that_was_on_and_left_the_network_is_woken_by_the_network() -> None:
    rig = Rig(on=True)
    await rig.send("tv.wake.v1")
    rig.clock.advance(400)
    assert await rig.manager.hibernate_if_idle()
    rig.network = False
    assert await rig.outcome() == "waking"
    assert rig.sent == (1, [])
    await rig.manager.settle()


async def test_a_tv_that_asks_for_pairing_is_a_failure_with_its_own_code() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvNotPaired("sem par")]
    assert await rig.outcome() == TV_NOT_PAIRED
    assert rig.sent == (0, [])


async def test_a_send_that_breaks_is_a_failure() -> None:
    class Breaks(FakeTvRemote):
        async def send_key(
            self,
            key: str,
            direction: str = "SHORT",
            *,
            before_send: Callable[[], None] | None = None,
        ) -> None:
            raise RuntimeError("defeito")

    result = await Rig(Breaks()).send()
    assert (result.status, result.code) == (ResultStatus.FAILED, TV_UNREACHABLE)


# --- só a mensagem liga ---------------------------------------------------------------------------


@pytest.mark.parametrize("network", [True, False])
@pytest.mark.parametrize("on", [True, False, None])
async def test_the_periodic_wake_still_sends_nothing(on: bool | None, network: bool) -> None:
    rig = Rig(on=on, network=network)
    for _ in range(3):
        await rig.send("tv.wake.v1")
        await rig.manager.settle()
        rig.clock.advance(90)
    assert rig.sent == (0, [])


def test_the_message_keeps_its_place_in_the_queue_and_counts_as_use() -> None:
    assert POWER_ON in ORDERED_TYPES
    assert is_user_activity(POWER_ON)


# --- Roku: `PowerOn`, com a energia lida no próprio aparelho --------------------------------------


@pytest.mark.parametrize(
    ("mode", "outcome", "expected"),
    [
        ("Ready", "on", ["/keypress/PowerOn"]),
        ("PowerOn", "already_on", []),
        (None, "uncertain", []),
    ],
)
async def test_a_roku_gets_power_on_only_when_it_says_it_is_off(
    monkeypatch: pytest.MonkeyPatch, mode: str | None, outcome: str, expected: list[str]
) -> None:
    posts: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        nonlocal mode
        if request.method == "POST":
            posts.append(request.url.path)
            mode = "PowerOn"
            return httpx.Response(200)
        if request.url.path != "/query/device-info":
            return httpx.Response(200, content=b"<active-app/>")
        power = f"<power-mode>{mode}</power-mode>" if mode else ""
        return httpx.Response(200, content=f"<device-info>{power}</device-info>".encode())

    transport = httpx.MockTransport(answer)

    async def info(host: str) -> dict[str, str] | None:
        async with httpx.AsyncClient(transport=transport) as client:

            async def call(url: str) -> tuple[int, bytes]:
                response = await client.get(url)
                return response.status_code, response.content

            return await fetch_roku_info(host, call=call)

    async def alive() -> bool:
        return True

    monkeypatch.setattr(
        tv_module, "RokuDriver", lambda host, **kw: RokuDriver(host, transport=transport, **kw)
    )
    monkeypatch.setattr(tv_module, "fetch_roku_info", info)
    monkeypatch.setattr(tv_module, "build_liveness", lambda _kind, _host: alive)
    clock = FakeClock()
    setup = build_tv(
        Settings(tv_kind="roku", tv_host="192.0.2.10"),
        clock,
        FakeTransport(),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
    )
    assert setup is not None
    assert POWER_ON in setup.capabilities
    result = await setup.handlers[POWER_ON](Command("1", POWER_ON, {}))
    assert ("on" if result.status is ResultStatus.OK else result.code) == outcome
    assert posts == expected
