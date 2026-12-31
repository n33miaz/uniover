"""O reenvio do `hello`: de novo quando a API responde, e nunca duas vezes pelo mesmo motivo."""

import asyncio
import logging
from collections.abc import Callable, Iterable
from typing import Any

import pytest

from uniover_agent.adapters import bitlocker
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.local_networks import WakeTarget
from uniover_agent.composition.connection_hello import HelloAnnouncer
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.api_features import (
    HELLO_STARTUP_PROTECTOR_FEATURE,
    HELLO_UPTIME_FEATURE,
    HELLO_WAKE_MAC_FEATURE,
    ApiFeatures,
)
from uniover_agent.core.connection import ConnectionSupervisor

UPTIME = frozenset({HELLO_UPTIME_FEATURE})
WAKE = frozenset({HELLO_WAKE_MAC_FEATURE})
TARGET = WakeTarget("AA:BB:CC:00:00:01", wired=True)
OTHER = "agent.restart.v1"


class Session:
    """Uma conexão aberta: cada `hello` enviado guarda o tempo ligado que levou."""

    def __init__(
        self,
        answers: Iterable[frozenset[str]] = (),
        *,
        known: frozenset[str] = frozenset(),
        uptime: float | None = 5400.75,
        read_wake_target: Callable[[], WakeTarget | None] = lambda: TARGET,
    ) -> None:
        self.clock = FakeClock()
        self.hellos: list[int | None] = []
        self.wake_macs: list[str | None] = []
        self.failure: Exception | None = None
        self._answers = list(answers)
        self.features = ApiFeatures(self._fetch, self.clock, known=known)
        self.greeting = HelloAnnouncer(
            self.features, lambda: uptime, read_wake_target, self.hello_now
        )
        self.features.on_added = self.hello_now
        self.features.on_change(self.greeting.on_api_answered)
        self.features.on_confirmed(self.greeting.on_api_answered)

    async def _fetch(self) -> frozenset[str]:
        # A última resposta vale para as consultas seguintes.
        return self._answers.pop(0) if len(self._answers) > 1 else self._answers[0]

    async def hello_now(self) -> None:
        if self.failure is not None:
            raise self.failure
        self.hellos.append(self.greeting.hello_uptime_seconds())
        self.wake_macs.append(self.greeting.hello_wake_mac())

    async def reconnect(self) -> None:
        """A conexão caiu e voltou: o primeiro `hello` sai antes de a API responder."""
        self.features.connection_lost()
        await self.hello_now()


async def settle() -> None:
    """Deixa rodar as tarefas já criadas, sem esperar tempo nenhum."""
    for _ in range(10):
        await asyncio.sleep(0)


@pytest.mark.parametrize(
    "answer",
    [
        pytest.param(UPTIME | {OTHER}, id="same-list"),
        pytest.param(UPTIME, id="shorter-list"),
    ],
)
async def test_greets_again_with_the_uptime_after_the_api_answers(answer: frozenset[str]) -> None:
    session = Session([answer], known=UPTIME | {OTHER})
    await session.reconnect()
    assert session.hellos == [None]

    await session.features.refresh()
    await settle()

    assert session.hellos == [None, 5400]


async def test_periodic_checks_with_nothing_new_send_no_second_greeting() -> None:
    session = Session([UPTIME], known=UPTIME)
    await session.reconnect()

    checks = asyncio.create_task(session.features.run())
    await settle()
    checks.cancel()
    with pytest.raises(asyncio.CancelledError):
        await checks
    await settle()

    # O relógio de teste andou por várias consultas, todas com a mesma lista.
    assert len(session.clock.sleeps) >= 3
    assert session.hellos == [None, 5400]


async def test_an_answer_after_a_complete_greeting_sends_nothing() -> None:
    session = Session([UPTIME], known=UPTIME)
    await session.hello_now()

    session.greeting.on_api_answered()
    await settle()

    assert session.hellos == [5400]


async def test_a_new_feature_and_the_held_back_uptime_share_one_greeting() -> None:
    session = Session([UPTIME | {OTHER}], known=UPTIME)
    await session.reconnect()

    await session.features.refresh()
    await settle()

    assert session.hellos == [None, 5400]


@pytest.mark.parametrize(
    ("known", "answer"),
    [
        pytest.param(frozenset({OTHER}), frozenset({OTHER}), id="never-listed"),
        pytest.param(UPTIME, frozenset(), id="no-longer-listed"),
    ],
)
async def test_an_api_without_the_field_gets_no_second_greeting(
    known: frozenset[str], answer: frozenset[str]
) -> None:
    session = Session([answer], known=known)
    await session.reconnect()

    await session.features.refresh()
    await settle()

    assert session.hellos == [None]


async def test_no_reading_leaves_the_field_out_and_does_not_greet_again() -> None:
    session = Session([UPTIME], known=UPTIME, uptime=None)
    await session.hello_now()

    session.greeting.on_api_answered()
    await settle()

    assert session.hellos == [None]


async def test_each_change_on_this_pc_greets_once_without_blocking_the_caller() -> None:
    session = Session(known=UPTIME)

    session.greeting.hello_soon()
    assert session.hellos == []
    await settle()

    assert session.hellos == [5400]


async def test_a_failed_change_greeting_waits_for_the_periodic_one(
    caplog: pytest.LogCaptureFixture,
) -> None:
    session = Session(known=UPTIME)
    session.failure = OSError("detalhe interno")

    with caplog.at_level(logging.INFO, logger="uniover_agent"):
        session.greeting.hello_soon()
        await settle()

    assert caplog.record_tuples == [
        (
            "uniover_agent",
            logging.INFO,
            "hello com a mudança fica para o periódico (OSError)",
        )
    ]


async def test_a_failed_uptime_greeting_is_tried_again_on_the_next_answer(
    caplog: pytest.LogCaptureFixture,
) -> None:
    session = Session([UPTIME], known=UPTIME)
    await session.reconnect()
    session.failure = OSError("detalhe interno")

    with caplog.at_level(logging.INFO, logger="uniover_agent"):
        await session.features.refresh()
        await settle()

    assert caplog.record_tuples == [
        (
            "uniover_agent",
            logging.INFO,
            "hello com os campos novos fica para o periódico (OSError)",
        )
    ]
    session.failure = None
    session.greeting.on_api_answered()
    await settle()
    assert session.hellos == [None, 5400]


async def sent_hello(session: Session) -> dict[str, Any]:
    """O corpo do `hello` que a conexão manda, já conferido pelo contrato."""
    transport = FakeTransport([[]] * 3)

    async def process(raw: str | bytes) -> None:
        return None

    supervisor = ConnectionSupervisor(
        transport,
        process,
        EnvelopeFactory("pc-casa", EnvelopeGate("pc-casa"), session.clock),
        session.clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=["transport.keepalive.v1"],
        wake_mac=session.greeting.hello_wake_mac,
    )
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if transport.sent:
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    body: dict[str, Any] = transport.sent[0]["body"]
    return body


async def test_the_hello_carries_the_wake_address_once_confirmed() -> None:
    session = Session([WAKE])
    await session.features.refresh()

    assert (await sent_hello(session))["wakeMac"] == "aa:bb:cc:00:00:01"


@pytest.mark.parametrize(
    "known",
    [
        pytest.param(UPTIME, id="not-listed"),
        pytest.param(WAKE, id="listed-but-not-confirmed"),
    ],
)
async def test_the_wake_address_stays_out_until_this_connection_confirms(
    known: frozenset[str],
) -> None:
    session = Session(known=known)
    session.features.connection_lost()

    assert await sent_hello(session) == {
        "agentVersion": "0.1.0",
        "capabilities": ["transport.keepalive.v1"],
    }


async def test_an_api_that_confirms_without_the_feature_gets_no_wake_address() -> None:
    session = Session([UPTIME])
    await session.features.refresh()

    assert "wakeMac" not in await sent_hello(session)


@pytest.mark.parametrize(
    "target",
    [
        pytest.param(None, id="no-adapter"),
        pytest.param(WakeTarget("", wired=True), id="empty"),
        pytest.param(WakeTarget("00:00:00:00:00:00", wired=True), id="zeroed"),
    ],
)
async def test_without_a_usable_address_the_field_is_absent(target: WakeTarget | None) -> None:
    session = Session([WAKE], read_wake_target=lambda: target)
    await session.features.refresh()

    assert "wakeMac" not in await sent_hello(session)


async def test_a_failing_adapter_read_never_blocks_the_hello() -> None:
    def broken() -> WakeTarget | None:
        raise OSError("sem acesso")

    session = Session([WAKE], read_wake_target=broken)
    await session.features.refresh()

    body = await sent_hello(session)
    assert "wakeMac" not in body
    assert body["agentVersion"] == "0.1.0"


async def test_the_wake_address_is_read_again_on_each_hello() -> None:
    targets = [TARGET, WakeTarget("AA:BB:CC:00:00:02", wired=False)]
    session = Session([WAKE], known=WAKE, read_wake_target=lambda: targets.pop(0))
    session.features.connection_lost()
    await session.features.refresh()
    await settle()

    await session.hello_now()
    await session.hello_now()

    assert session.wake_macs == ["aa:bb:cc:00:00:01", "aa:bb:cc:00:00:02"]


async def test_a_held_back_wake_address_greets_once_after_the_api_answers() -> None:
    both = UPTIME | WAKE
    session = Session([both], known=both)
    await session.reconnect()

    await session.features.refresh()
    await settle()

    assert session.hellos == [None, 5400]
    assert session.wake_macs == [None, "aa:bb:cc:00:00:01"]


async def test_a_held_back_wake_address_alone_greets_again() -> None:
    session = Session([WAKE], known=WAKE)
    await session.reconnect()

    await session.features.refresh()
    await settle()

    assert session.wake_macs == [None, "aa:bb:cc:00:00:01"]


async def test_the_startup_protector_waits_for_an_api_that_accepts_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(bitlocker, "reported", lambda: "pin")
    session = Session([UPTIME, UPTIME | {HELLO_STARTUP_PROTECTOR_FEATURE}])
    assert session.greeting.startup_protector() is None
    await session.features.refresh()
    assert session.greeting.startup_protector() is None

    session.features.connection_lost()
    await session.features.refresh()
    assert session.greeting.startup_protector() == "pin"


@pytest.mark.parametrize("value", ["none", "pin", "password", "usb", "unknown"])
def test_the_hello_carries_the_startup_protector_the_contract_lists(value: str) -> None:
    factory = EnvelopeFactory("pc-casa", EnvelopeGate("pc-casa"), FakeClock())
    hello = factory.hello("1.0.0", [], startup_protector=value)
    assert hello["body"]["startupProtector"] == value
    assert "startupProtector" not in factory.hello("1.0.0", [])["body"]


def test_the_hello_refuses_anything_else_as_the_startup_protector() -> None:
    with pytest.raises(ValueError, match="startupProtector"):
        EnvelopeFactory("pc-casa", EnvelopeGate("pc-casa"), FakeClock()).hello(
            "1.0.0", [], startup_protector="111111-222222"
        )
