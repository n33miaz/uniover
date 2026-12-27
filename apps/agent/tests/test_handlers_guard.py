"""A guarda dos comandos `pc.*`: cada falha do sistema vira um resultado, e a rajada, uma linha."""

import logging

import pytest

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.handlers_guard import UNSUPPORTED, RefusalBurst, guarded
from uniover_agent.ports.pc import PcInputRefused, PcUnsupported

LOGGER = "uniover_agent.core.pc.handlers"
COMMAND = Command("1", "pc.key.v1", {"key": "ENTER"})


class System:
    """O sistema de mentira: aceita, ou levanta a falha da vez."""

    def __init__(self, error: Exception | None = None) -> None:
        self.error = error

    def __call__(self, command: Command) -> CommandResult:
        if self.error is not None:
            raise self.error
        return CommandResult(command.id, ResultStatus.OK)


class Ticks:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


async def test_a_success_goes_through_untouched() -> None:
    assert await guarded(System())(COMMAND) == CommandResult("1", ResultStatus.OK)


@pytest.mark.parametrize(
    ("error", "status", "code"),
    [
        (PcUnsupported("sem suporte"), ResultStatus.REJECTED, UNSUPPORTED),
        (ValueError("fora da lista"), ResultStatus.REJECTED, "invalid_message"),
        (PcInputRefused("recusou", "session_locked"), ResultStatus.FAILED, "session_locked"),
        (OSError("falhou"), ResultStatus.FAILED, "failed"),
    ],
)
async def test_each_system_failure_becomes_its_result(
    error: Exception, status: ResultStatus, code: str
) -> None:
    result = await guarded(System(error))(COMMAND)

    assert result == CommandResult("1", status, str(error), code)


async def test_an_unexpected_error_is_not_hidden() -> None:
    with pytest.raises(RuntimeError):
        await guarded(System(RuntimeError("erro nosso")))(COMMAND)


@pytest.mark.parametrize("error", [PcInputRefused("recusou", "failed"), OSError("falhou")])
@pytest.mark.parametrize(("noisy", "level"), [(True, logging.WARNING), (False, logging.DEBUG)])
async def test_only_a_noisy_command_warns_of_its_failure(
    error: Exception, noisy: bool, level: int, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger=LOGGER):
        await guarded(System(error), noisy=noisy)(COMMAND)

    assert [(r.name, r.levelno) for r in caplog.records] == [(LOGGER, level)]


async def test_an_accepted_command_closes_the_burst_and_the_next_one_counts_from_zero(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ticks = Ticks()
    system = System()
    handler = guarded(system, noisy=False, burst=RefusalBurst("toques", monotonic=ticks))

    with caplog.at_level(logging.WARNING, logger=LOGGER):
        for refusals in (3, 2):
            system.error = PcInputRefused("recusou", "elevated_window")
            for _ in range(refusals):
                await handler(COMMAND)
                ticks.now += 0.5
            system.error = None
            await handler(COMMAND)
            await handler(COMMAND)  # sem rajada aberta não há linha

    assert [r.getMessage() for r in caplog.records] == [
        "3 toques recusados em 1.0 s (causa elevated_window; sem detalhe)",
        "2 toques recusados em 0.5 s (causa elevated_window; sem detalhe)",
    ]
