"""O atraso do ponteiro na fila do PC: soma os movimentos vizinhos ou descarta o mais antigo.

A fila e os ids do canal direto são da `PcLane`: aqui eles só são mexidos no lugar, no laço dela.
"""

import logging
from collections import deque
from collections.abc import Callable
from typing import Final

from uniover_agent.core.domain import Command
from uniover_agent.core.pc.absolute import ABS_POINTER_TYPE
from uniover_agent.core.pc.handlers import POINTER_TYPE, merge_pointer_commands

_log = logging.getLogger("uniover_agent.core.pc.lane")

# Movimentos atrasados somados num só que merecem uma linha de registro (uma parada curta do
# laço soma dois ou três; quarenta é uma parada séria).
COALESCE_WARNING: Final = 20


class PointerBacklog:
    """Reduz o ponteiro que espera na fila sem mudar o caminho nem atravessar outro comando."""

    def __init__(
        self,
        queue: deque[tuple[Command, float]],
        direct_ids: set[str],
        *,
        silent_types: frozenset[str],
        pointer_stale: Callable[[Command], bool] | None,
        limit: int,
    ) -> None:
        self._queue = queue
        self._direct_ids = direct_ids
        self._silent_types = silent_types
        # O movimento já velho demais para valer (o handler o descarta) não entra na soma. Sem este
        # predicado a faixa não soma movimentos vizinhos ao executar (só quando a fila enche).
        self._pointer_stale = pointer_stale
        self._limit = limit
        self._overflowing = False

    def emptied(self) -> None:
        """A fila esvaziou: a próxima vez que ela encher merece um aviso novo."""
        self._overflowing = False

    def shrink(self) -> None:
        """Tira uma vaga da fila: soma o par de movimentos vizinhos mais novo que se possa somar.

        Só vizinhos: entre dois movimentos não há clique, tecla nem texto, então somar não muda o
        que acontece antes de nenhum deles. Se nenhum par se soma, descarta o movimento mais
        antigo; se nem movimento há (a fila só tem comandos com resposta), passa do teto por
        esta vez.
        """
        queue = self._queue
        silent = self._silent_types
        for index in range(len(queue) - 2, -1, -1):
            (older, older_at), (newer, _) = queue[index], queue[index + 1]
            if older.type == ABS_POINTER_TYPE == newer.type:
                # Posição absoluta: a mais nova vale pelas duas (nada fica entre elas).
                del queue[index]
                self._direct_ids.discard(older.id)
                self._warn_overflow("somando")
                return
            if older.type == POINTER_TYPE == newer.type and older.type in silent:
                merged = merge_pointer_commands(older, newer)
                if merged is not None:
                    # O movimento somado conta desde o mais antigo (é o que esperou mais).
                    queue[index + 1] = (merged, older_at)
                    del queue[index]
                    self._direct_ids.discard(older.id)
                    self._warn_overflow("somando")
                    return
        for index, (queued, _) in enumerate(queue):
            if queued.type in silent:
                del queue[index]
                self._direct_ids.discard(queued.id)
                self._warn_overflow("descartando")
                return

    def _warn_overflow(self, action: str) -> None:
        if not self._overflowing:
            self._overflowing = True
            _log.warning(
                "faixa do PC cheia (%d comandos esperando): %s movimentos do mouse",
                self._limit,
                action,
            )

    def coalesce(self, first: Command) -> Command:
        """Soma ao movimento que vai sair os movimentos vizinhos que já esperam atrás dele.

        Depois de uma parada (a fila encheu enquanto o laço do agente ou a rede engasgou), o
        deslocamento atrasado não se perde nem sai em mil passinhos: vira um só, o mesmo caminho
        (o movimento é relativo). Só o que ainda vale entra na soma (o que passou do prazo o
        handler descarta, calado), só vizinhos do mesmo tipo e da mesma origem (nunca atravessa
        um clique ou tecla) e o resultado leva o `id` e o `ts` do mais novo.
        """
        if first.type == ABS_POINTER_TYPE:
            return self._newest_position(first)
        stale = self._pointer_stale
        if stale is None or first.type != POINTER_TYPE or stale(first):
            return first
        merged, count = first, 1
        from_direct = first.id in self._direct_ids
        while self._queue:
            candidate, _ = self._queue[0]
            if (
                candidate.type != POINTER_TYPE
                or (candidate.id in self._direct_ids) != from_direct
                or stale(candidate)
            ):
                break
            combined = merge_pointer_commands(merged, candidate)
            if combined is None:
                break
            self._queue.popleft()
            self._direct_ids.discard(merged.id)
            merged, count = combined, count + 1
        if count >= COALESCE_WARNING:
            _log.info("faixa do PC: %d movimentos atrasados somados num só", count)
        return merged

    def _newest_position(self, first: Command) -> Command:
        """Das posições absolutas vizinhas que já esperam, só a mais nova sai: o ponteiro vai ao
        último ponto do dedo de uma vez (nunca atravessa um toque, que leva o ponto dele)."""
        newest = first
        while self._queue:
            candidate, _ = self._queue[0]
            if candidate.type != ABS_POINTER_TYPE:
                break
            self._queue.popleft()
            self._direct_ids.discard(newest.id)
            newest = candidate
        return newest
