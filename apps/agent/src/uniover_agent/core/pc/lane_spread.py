"""O salto grande do ponteiro em passos curtos e espaçados (`PointerSpread`).

A fila e o aviso de chegada são da `PcLane`: aqui eles só são consultados, no laço dela.
"""

import asyncio
import contextlib
import math
from collections.abc import Awaitable, Callable, Sized
from dataclasses import dataclass, replace

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.handlers import POINTER_TYPE


@dataclass(frozen=True, slots=True)
class PointerSpread:
    """Como um salto grande do ponteiro vira passos curtos: o cursor anda em vez de teleportar.

    O app (ou o canal direto) entrega o movimento em lotes: um lote de 60 px sai num `SendInput`
    só e o cursor "pula". Acima de `min_pixels` (no maior eixo) o salto vira de 2 a `max_steps`
    passos, espalhados em `total_seconds`. Só quando nada mais espera na fila, e na hora em que
    qualquer outro comando chega o resto sai de uma vez: o espaçamento nunca atrasa a ordem.
    """

    min_pixels: int = 12
    max_steps: int = 4
    total_seconds: float = 0.016


def spread_steps(dx: int, dy: int, spread: PointerSpread) -> list[tuple[int, int]]:
    """Os passos de um salto: a soma é exatamente `(dx, dy)`, e cada um é o menor possível."""
    biggest = max(abs(dx), abs(dy))
    if biggest <= spread.min_pixels or spread.max_steps < 2:  # noqa: PLR2004
        return [(dx, dy)]
    count = min(spread.max_steps, max(2, math.ceil(biggest / spread.min_pixels)))
    steps: list[tuple[int, int]] = []
    done_x = done_y = 0
    for index in range(1, count + 1):
        target_x = round(dx * index / count)
        target_y = round(dy * index / count)
        steps.append((target_x - done_x, target_y - done_y))
        done_x, done_y = target_x, target_y
    return steps


def _spread_parts(command: Command, spread: PointerSpread | None, queue: Sized) -> list[Command]:
    """O salto grande do ponteiro em passos; o comando como veio se não vale espalhar.

    Só movimento sem rolagem, só com nada mais esperando na fila (um lote atrasado sai de
    uma vez: espalhar o atraso o aumentaria) e só acima do mínimo de pixels."""
    body = command.body
    if (
        spread is None
        or command.type != POINTER_TYPE
        or queue
        or body.get("scrollX")
        or body.get("scrollY")
    ):
        return [command]
    dx, dy = int(body.get("dx", 0)), int(body.get("dy", 0))
    steps = spread_steps(dx, dy, spread)
    if len(steps) < 2:  # noqa: PLR2004
        return [command]
    return [replace(command, body={"dx": sx, "dy": sy}) for sx, sy in steps]


async def run_spread(
    command: Command,
    spread: PointerSpread | None,
    queue: Sized,
    arrival: asyncio.Event,
    run: Callable[[Command], Awaitable[CommandResult | None]],
) -> CommandResult | None:
    """Roda o comando; um salto grande do ponteiro sai em passos espaçados (`PointerSpread`)."""
    parts = _spread_parts(command, spread, queue)
    if len(parts) == 1 or spread is None:
        return await run(command)
    spacing = spread.total_seconds / (len(parts) - 1)
    result: CommandResult | None = None
    for index, part in enumerate(parts):
        if index:
            await _spread_wait(spacing, queue, arrival)
        result = await run(part)
        if result is None or result.status is not ResultStatus.OK:
            break  # recusado ou descartado: o resto do salto não segue
    return result


async def _spread_wait(seconds: float, queue: Sized, arrival: asyncio.Event) -> None:
    """Espera o espaçamento entre dois passos, a menos que algo chegue à fila (então não espera:
    a ordem e o caminho são os mesmos, só o espaçamento se perde)."""
    if queue:
        return
    arrival.clear()
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(arrival.wait(), seconds)
