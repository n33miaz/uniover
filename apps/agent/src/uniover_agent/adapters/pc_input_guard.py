"""A entrada remota fica fora da tela enquanto o dono responde a uma pergunta de permissão.

A janela de permissão abre no mesmo desktop em que o agente injeta o mouse e o teclado do app: sem
isto, um aparelho que já controla o PC poderia clicar em "Permitir" sozinho. Uma trava por processo
(um desktop só): a janela a segura e o adaptador de entrada recusa todo lote remoto enquanto isso.
A soltura do que ficou apertado ainda sai (nada fica preso no PC), mas qualquer entrada que chegou à
tela durante a janela anula a resposta.
"""

import threading
from collections.abc import Callable

from uniover_agent.ports.pc import CAUSE_ACCEPT_ON_PC, PcInputRefused


class InputGuard:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._holds = 0
        self._sent = 0

    def hold(self) -> int:
        """A pergunta abriu: a entrada remota passa a ser recusada. Devolve a marca de `release`."""
        with self._lock:
            self._holds += 1
            return self._sent

    def release(self, mark: int) -> bool:
        """A pergunta fechou. `True` se nenhuma entrada remota chegou à tela desde o `hold`."""
        with self._lock:
            self._holds -= 1
            return self._sent == mark

    def send(self, send: Callable[[], None], *, release: bool = False) -> None:
        """Roda `send`, salvo com uma pergunta aberta. A soltura sempre roda, e conta como entrada
        (mesmo a recusada pelo Windows: parte dela pode ter chegado)."""
        with self._lock:
            if self._holds and not release:
                raise PcInputRefused(
                    "o PC está esperando o dono responder a uma pergunta",
                    CAUSE_ACCEPT_ON_PC,
                    "entrada remota recusada com a pergunta de permissão aberta",
                )
            try:
                send()
            finally:
                self._sent += 1


GUARD = InputGuard()
