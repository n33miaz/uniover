"""As entradas da TV: a lista (`tv.inputs.refresh.v1`) e a troca (`tv.input.select.v1`).

Igual para toda família: quem sabe como a TV lista e troca é o adaptador (`TvInputDriver`). Os nomes
que a TV dá só vão à API, nunca ao registro.
"""

import logging
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Final, Protocol

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.handlers import INVALID_TARGET, failed_result
from uniover_agent.core.tv.session import TV_NOT_PAIRED, TV_UNREACHABLE, TvSessionError
from uniover_agent.ports import AdbError, Transport, TransportError, TvChannelError, TvNotPaired
from uniover_agent.ports.tv_inputs import TvInputDriver

_log = logging.getLogger(__name__)

# Declarada no `agent.hello.v1` por quem lê a lista na TV: Roku, Android TV (pelo ADB) e a Samsung
# que já respondeu uma lista com itens (com `tv_samsung_inputs` ligado, ver o ADR 0049).
INPUTS_CAPABILITY: Final = "tv.inputs.v1"
SEND_FAILED: Final = "send_failed"


class Wakeable(Protocol):
    async def wake(self) -> None: ...


async def _ask[T](tv: Wakeable, action: Callable[[], Awaitable[T]]) -> T:
    try:
        await tv.wake()
    except TvSessionError as exc:
        # O canal da lista é outro (ADB ou HTTP): se a TV não responde, é ele quem diz.
        _log.info("controle remoto indisponível (%s); seguindo para as entradas", exc.code)
    try:
        return await action()
    except AdbError as exc:
        raise TvSessionError(exc.code, exc.message) from None
    except TvNotPaired as exc:
        raise TvSessionError(TV_NOT_PAIRED, str(exc)) from None
    except TvChannelError as exc:
        raise TvSessionError(TV_UNREACHABLE, str(exc)) from None


def tv_inputs_refresh_handler(
    tv: Wakeable, driver: TvInputDriver, transport: Transport, envelopes: EnvelopeFactory
) -> Handler:
    """`tv.inputs.refresh.v1`: manda `tv.inputs.v1` com o que a TV listou agora."""

    async def handle(command: Command) -> CommandResult:
        request_id = command.body.get("requestId")
        if not isinstance(request_id, str):
            return CommandResult(command.id, ResultStatus.REJECTED, "campo 'requestId' inválido")
        try:
            inputs = await _ask(tv, driver.list_inputs)
            await transport.send(envelopes.tv_inputs(request_id, command.id, inputs))
        except TvSessionError as exc:
            return failed_result(command, exc)
        except TransportError:
            return CommandResult(
                command.id, ResultStatus.FAILED, "não consegui enviar a lista à API", SEND_FAILED
            )
        return CommandResult(command.id, ResultStatus.OK)

    return handle


def tv_input_select_handler(tv: Wakeable, driver: TvInputDriver) -> Handler:
    """`tv.input.select.v1`: troca para uma entrada que a TV lista agora."""

    async def handle(command: Command) -> CommandResult:
        input_id = command.body.get("inputId")
        try:
            if not isinstance(input_id, str):
                raise ValueError("entrada inválida")
            await _ask(tv, partial(driver.select_input, input_id))
        except ValueError:
            return CommandResult(
                command.id, ResultStatus.REJECTED, "a TV não tem essa entrada", INVALID_TARGET
            )
        except TvSessionError as exc:
            return failed_result(command, exc)
        return CommandResult(command.id, ResultStatus.OK)

    return handle
