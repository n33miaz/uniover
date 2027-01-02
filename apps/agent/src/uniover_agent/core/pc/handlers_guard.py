"""A falha do sistema num comando `pc.*` virando resultado, e as recusas seguidas numa linha só."""

import logging
import time
from collections.abc import Callable
from typing import Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.ports.pc import PcInputRefused, PcUnsupported

_log = logging.getLogger("uniover_agent.core.pc.handlers")

UNSUPPORTED: Final = "unsupported"

# Recusas seguidas do movimento do mouse (com menos de `BURST_GAP_SECONDS` entre uma e outra) são
# uma rajada: uma linha só no registro, no fim dela ou a cada `BURST_FLUSH_SECONDS` se não acaba.
BURST_GAP_SECONDS: Final = 2.0
BURST_FLUSH_SECONDS: Final = 10.0


class RefusalBurst:
    """Junta as recusas seguidas do fluxo de alta taxa (o movimento do mouse) numa linha só.

    Um PC bloqueado recusa o movimento 60 vezes por segundo: uma linha por recusa afogaria o
    registro, e nenhuma deixaria o dono sem saber por que o mouse não anda. A linha leva quantas
    foram, por quanto tempo e a causa; nunca coordenadas.
    """

    def __init__(
        self,
        label: str,
        *,
        monotonic: Callable[[], float] = time.monotonic,
        gap_seconds: float = BURST_GAP_SECONDS,
        flush_seconds: float = BURST_FLUSH_SECONDS,
    ) -> None:
        self._label = label
        self._monotonic = monotonic
        self._gap = gap_seconds
        self._flush_after = flush_seconds
        self._count = 0
        self._started = 0.0
        self._last = 0.0
        self._cause = ""
        self._detail = ""

    def refused(self, exc: PcInputRefused) -> None:
        now = self._monotonic()
        if self._count and now - self._last > self._gap:
            self._flush()  # a rajada anterior acabou faz tempo: fecha a linha dela
        if not self._count:
            self._started = now
        self._count += 1
        self._last = now
        self._cause, self._detail = exc.cause, exc.detail
        if now - self._started >= self._flush_after:
            self._flush()  # uma rajada que não acaba também aparece

    def accepted(self) -> None:
        if self._count:
            self._flush()

    def _flush(self) -> None:
        _log.warning(
            "%d %s recusados em %.1f s (causa %s; %s)",
            self._count,
            self._label,
            max(0.0, self._last - self._started),
            self._cause,
            self._detail or "sem detalhe",
        )
        self._count = 0


def guarded(
    handle: Callable[[Command], CommandResult],
    *,
    noisy: bool = True,
    burst: RefusalBurst | None = None,
) -> Handler:
    """Transforma a falha do sistema em resultado: o agente nunca cai por causa de uma tecla.

    `noisy=False` é para o fluxo de alta taxa (o movimento do mouse): uma falha repetida seria uma
    linha de registro por movimento, então vai só para o nível de depuração, e a rajada de recusas
    do sistema vira UMA linha agregada (`burst`). A recusa do sistema (`PcInputRefused`) volta ao
    app com a causa (`session_locked`, `elevated_window`, `accept_on_pc` ou `failed`), para ele
    dizer o que houve.
    """

    async def run(command: Command) -> CommandResult:
        try:
            result = handle(command)
        except PcUnsupported as exc:
            return CommandResult(command.id, ResultStatus.REJECTED, str(exc), UNSUPPORTED)
        except ValueError as exc:
            # Tecla fora das listas: o contrato já barra, isto só protege contra um erro nosso.
            return CommandResult(command.id, ResultStatus.REJECTED, str(exc), "invalid_message")
        except PcInputRefused as exc:
            if noisy:
                _log.warning(
                    "falha ao executar %s: %s (causa %s; %s)",
                    command.type,
                    exc,
                    exc.cause,
                    exc.detail or "sem detalhe",
                )
            else:
                _log.debug("falha ao executar %s: %s", command.type, exc)
                if burst is not None:
                    burst.refused(exc)
            return CommandResult(command.id, ResultStatus.FAILED, str(exc), exc.cause)
        except OSError as exc:
            (_log.warning if noisy else _log.debug)("falha ao executar %s: %s", command.type, exc)
            return CommandResult(command.id, ResultStatus.FAILED, str(exc), "failed")
        if burst is not None:
            burst.accepted()
        return result

    return run
