"""O reenvio do `hello`: de novo quando a API responde, e nunca duas vezes pelo mesmo motivo."""

import asyncio
import logging
from collections.abc import Iterable

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.composition.connection_hello import HelloAnnouncer
from uniover_agent.core.api_features import HELLO_UPTIME_FEATURE, ApiFeatures

UPTIME = frozenset({HELLO_UPTIME_FEATURE})
OTHER = "agent.restart.v1"


class Session:
    """Uma conexão aberta: cada `hello` enviado guarda o tempo ligado que levou."""

    def __init__(
        self,
        answers: Iterable[frozenset[str]] = (),
        *,
        known: frozenset[str] = frozenset(),
        uptime: float | None = 5400.75,
    ) -> None:
        self.clock = FakeClock()
        self.hellos: list[int | None] = []
        self.failure: Exception | None = None
        self._answers = list(answers)
        self.features = ApiFeatures(self._fetch, self.clock, known=known)
        self.greeting = HelloAnnouncer(self.features, lambda: uptime, self.hello_now)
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
            "hello com o tempo ligado fica para o periódico (OSError)",
        )
    ]
    session.failure = None
    session.greeting.on_api_answered()
    await settle()
    assert session.hellos == [None, 5400]
