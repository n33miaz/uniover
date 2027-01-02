"""A entrada remota fica fora da tela enquanto o dono responde a uma pergunta de permissão.

A janela de permissão abre no mesmo desktop em que o agente injeta o mouse e o teclado do app: sem
isto, um aparelho que já controla o PC poderia clicar em "Permitir" sozinho. Uma trava por processo
(um desktop só): a janela a segura e o adaptador de entrada recusa todo lote remoto enquanto isso.
A soltura do que ficou apertado ainda sai (nada fica preso no PC), mas qualquer entrada que chegou à
tela durante a janela anula a resposta.

Quem quer contar ao app que o PC espera uma resposta escuta por `listen`. O aviso sai numa thread só
dele: um ouvinte lento, preso ou com erro não atrasa a pergunta nem muda o que a trava recusa.
"""

import contextlib
import logging
import threading
from collections.abc import Callable

from uniover_agent.ports.pc import CAUSE_ACCEPT_ON_PC, PcInputRefused

_log = logging.getLogger(__name__)


class InputGuard:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._holds = 0
        self._sent = 0
        self._listeners: list[Callable[[], None]] = []

    @property
    def asking(self) -> bool:
        """Há uma pergunta aberta agora. Sem a trava: um envio lento não prende quem só pergunta."""
        return self._holds > 0

    def listen(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Chama `listener` (sem o estado: ele lê `asking`) quando a primeira pergunta abre e quando
        a última fecha, em outra thread. Devolve a função que deixa de escutar."""
        with self._lock:
            self._listeners = [*self._listeners, listener]

        def leave() -> None:
            with self._lock:
                self._listeners = [other for other in self._listeners if other is not listener]

        return leave

    def hold(self) -> int:
        """A pergunta abriu: a entrada remota passa a ser recusada. Devolve a marca de `release`."""
        with self._lock:
            self._holds += 1
            first, mark = self._holds == 1, self._sent
        if first:
            self._notify()
        return mark

    def release(self, mark: int) -> bool:
        """A pergunta fechou. `True` se nenhuma entrada remota chegou à tela desde o `hold`."""
        with self._lock:
            self._holds -= 1
            last, untouched = self._holds == 0, self._sent == mark
        if last:
            self._notify()
        return untouched

    def _notify(self) -> None:
        listeners = self._listeners
        if not listeners:
            return

        def tell() -> None:
            for listener in listeners:
                try:
                    listener()
                except Exception:
                    _log.warning("um ouvinte da pergunta de permissão falhou", exc_info=True)

        # Sem thread livre o app só fica sem o aviso: a trava já mudou e não depende dele.
        with contextlib.suppress(RuntimeError):
            threading.Thread(target=tell, name="uniover-consent-notice", daemon=True).start()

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
