"""A ordem de chegada das teclas da TV entre a nuvem e o canal direto.

Quem lê a conexão com a API marca cada quadro da TV assim que ele chega, na thread da leitura, e dá
a marca por resolvida quando o laço principal terminou de tratá-lo. A tecla do canal direto só segue
quando não resta marca anterior a ela. Nada aqui espera tempo: sem quadro da nuvem à frente, a tecla
direta segue na hora; com um, segue no instante em que ele é tratado ou a conexão dele fecha.
"""

import threading
from collections import deque
from collections.abc import Callable
from functools import partial
from typing import Any

Hop = Callable[..., None]


class ArrivalOrder:
    """Marcas dos quadros da nuvem ainda não tratados. Seguro de qualquer thread."""

    def __init__(self) -> None:
        # Reentrante: sem a thread da entrada do PC, a tecla liberada roda dentro da liberação.
        self._lock = threading.RLock()
        self._last = 0
        self._open: dict[int, None] = {}  # na ordem de chegada
        self._held: deque[tuple[int, Callable[[], None]]] = deque()

    def arrived(self) -> int:
        """Um quadro da TV chegou pela nuvem. Devolve a marca, para `settled`."""
        with self._lock:
            self._last += 1
            self._open[self._last] = None
            return self._last

    def settled(self, mark: int | None) -> None:
        """O quadro foi tratado (ou descartado com a conexão): libera quem só esperava por ele."""
        if mark is None:
            return
        with self._lock:
            self._open.pop(mark, None)
            # Sob a trava: uma tecla direta que chega agora não passa à frente das liberadas.
            while self._held and not self._blocks(self._held[0][0]):
                self._held.popleft()[1]()

    def behind(self, hop: Hop) -> Hop:
        """`hop` (que não pode bloquear) atrás dos quadros da nuvem que já tinham chegado."""

        def ordered(callback: Callable[..., None], *args: Any) -> None:
            with self._lock:
                if self._held or self._blocks(self._last):
                    self._held.append((self._last, partial(hop, callback, *args)))
                else:
                    hop(callback, *args)

        return ordered

    def _blocks(self, mark: int) -> bool:
        first = next(iter(self._open), None)
        return first is not None and first <= mark
