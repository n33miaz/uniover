"""O estado da trava da tela de bloqueio que o agente deixa em `runtime` para o ícone da bandeja:
confere o fixado contra o oferecido pela API. Só lê e escreve o arquivo do aviso; nunca muda a
trava nem pede elevação."""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Final, Literal

from uniover_agent.adapters.unlock_candidates import (
    LOCK_CHANGE_FILE,
    LOCK_OFF,
    LOCK_UP_TO_DATE,
    PinnedLock,
    UnlockCandidates,
    UnlockCandidatesError,
    load_candidates,
    lock_change,
    read_pinned,
)

# O nome do log continua o da composição do desktop seguro.
_log: Final = logging.getLogger("uniover_agent.composition.secure_desktop")

LoadCandidates = Callable[[], Awaitable[UnlockCandidates | None]]


def _leave_change(path: Path, change: str | None) -> None:
    if change is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(change, encoding="ascii")


def _tell_tray(state: Literal["on", "off"]) -> None:
    """O item da bandeja acompanha a trava sem esperar a próxima conferência. Só troca o que uma
    conferência já deixou: sem o arquivo, ninguém sabe se o servidor oferece a trava."""
    from uniover_agent.adapters.installation import installation_base  # noqa: PLC0415

    path = installation_base() / "runtime" / LOCK_CHANGE_FILE
    try:
        if path.exists():
            _leave_change(path, LOCK_UP_TO_DATE if state == "on" else LOCK_OFF)
    except OSError as exc:  # a trava já mudou: a próxima conferência acerta o item
        _log.info("item da bandeja sem a trava nova (%s)", type(exc).__name__)


async def check_lock(
    runtime: Path,
    *,
    read: Callable[[], PinnedLock | None] = read_pinned,
    load: LoadCandidates = load_candidates,
) -> None:
    """Deixa em `LOCK_CHANGE_FILE` a diferença entre o fixado e o oferecido, ou `LOCK_OFF` com
    a trava desligada. Com o recurso desligado na API (404), o arquivo sai; sem resposta, fica o que
    já se sabia."""
    pinned = await asyncio.to_thread(read)
    if pinned is None:
        return
    path = runtime / LOCK_CHANGE_FILE
    try:
        candidates = await load()
        offered = candidates is not None
    except UnlockCandidatesError as exc:
        _log.info("trava da tela de bloqueio sem conferência: %s", exc)
        if pinned.key_ids:
            return
        # Desligada, a diferença antiga já não vale; que o servidor a oferece, sim.
        candidates, offered = None, await asyncio.to_thread(path.exists)
    change = LOCK_OFF if offered else None
    if candidates is not None and pinned.key_ids:
        change = lock_change(pinned, candidates)
    await asyncio.to_thread(_leave_change, path, change)
