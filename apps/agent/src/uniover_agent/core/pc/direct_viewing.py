"""A visualização da tela do canal direto: a identidade que atravessa as renovações e o pedido do
dono de pará-la.

Saiu de `direct.py` sem mudar o comportamento; o processo da tela é do `PcDirectService`."""

import asyncio
import logging
import secrets
from collections.abc import Callable

from uniover_agent.core.pc.direct_session import ViewingState, keep_nothing
from uniover_agent.ports.pc_direct import ScreenPeer, ScreenStopKeeper, ScreenViewing

_log = logging.getLogger(__name__)


class ScreenViewings:
    """No máximo uma visualização: a em curso, ou a recém-encerrada que ainda pode ser renovada."""

    def __init__(
        self,
        *,
        keeper: ScreenStopKeeper,
        renewal_seconds: Callable[[], float],
        monotonic: Callable[[], float],
    ) -> None:
        self._keeper = keeper
        self._renewal_seconds = renewal_seconds
        self._monotonic = monotonic
        self.current: ViewingState | None = None

    def begin(
        self, parent_id: str, device_id: str | None, device_name: str | None
    ) -> ScreenViewing:
        """A visualização desta oferta: a mesma da sessão anterior quando é a renovação dela (mesmo
        canal e aparelho, logo depois do fim), senão uma nova."""
        current = self.current
        if (
            current is not None
            and current.parent == parent_id
            and current.device == device_id
            and current.ended is not None
            and self._monotonic() <= self._renewal_deadline(current)
        ):
            if current.expiry is not None:
                current.expiry.cancel()
                current.expiry = None
            current.ended = None
        else:
            self.release()
            viewing_id = secrets.token_hex(16)
            try:
                hold = self._keeper(viewing_id)
            except Exception:
                # Sem o pedido guardado, a parada ainda vale para o processo da tela em curso.
                _log.warning("não foi possível guardar o pedido de parar a tela", exc_info=True)
                hold = keep_nothing(viewing_id)
            current = ViewingState(viewing_id, parent_id, device_id, hold)
            self.current = current
        return ScreenViewing(current.id, device_name=device_name)

    def follow(self, parent_id: str) -> None:
        """A tela aberta passou a outro canal de controle: a visualização é a mesma."""
        if self.current is not None:
            self.current.parent = parent_id

    def _renewal_deadline(self, viewing: ViewingState) -> float:
        start = viewing.stop_reported_at
        if start is None:
            start = viewing.ended if viewing.ended is not None else self._monotonic()
        return start + self._renewal_seconds()

    def end(self, *, stop_reported: bool) -> None:
        """A sessão de tela acabou: a visualização espera a renovação por um instante e se solta."""
        current = self.current
        if current is None or current.ended is not None:
            return
        current.ended = self._monotonic()
        if stop_reported:
            self._count_stop_report(current)
        self._schedule_expiry(current)

    def _count_stop_report(self, current: ViewingState) -> None:
        """O processo da tela entregou ao canal o aviso da parada do dono: o prazo da visualização
        passa a contar do fim desta sessão. O app pode não tê-lo ouvido, então o pedido fica."""
        try:
            if current.stop_reported_at is None and current.hold.asked():
                current.stop_reported_at = current.ended
        except Exception as error:
            _log.debug(
                "não foi possível consultar o pedido de parar a tela (%s)", type(error).__name__
            )

    def _schedule_expiry(self, current: ViewingState) -> None:
        if current.expiry is not None:
            current.expiry.cancel()
            current.expiry = None
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        delay = max(0.0, self._renewal_deadline(current) - self._monotonic())
        current.expiry = loop.call_later(delay, self._expire, current)

    async def reap(self, peer: ScreenPeer, viewing: ViewingState | None, *, counted: bool) -> None:
        """Espera o processo da tela sair. O aviso `stopped` que só foi lido depois da parada (a API
        fechou antes da leitura) ainda conta, se a visualização segue à espera da renovação."""
        await peer.wait()
        if (
            not counted
            and peer.stop_reported()
            and viewing is not None
            and viewing is self.current
            and viewing.ended is not None
        ):
            self._count_stop_report(viewing)

    def _expire(self, viewing: ViewingState) -> None:
        if self.current is viewing and viewing.ended is not None:
            self.release()

    def release(self) -> None:
        current, self.current = self.current, None
        if current is None:
            return
        if current.expiry is not None:
            current.expiry.cancel()
        try:
            current.hold.release()
        except Exception:
            _log.warning("não foi possível soltar o pedido de parar a tela", exc_info=True)

    def stop_asked(self) -> bool:
        """O dono já parou a visualização: a sessão em curso só entrega `stopped`, sem quadro."""
        current = self.current
        if current is None:
            return False
        try:
            return bool(current.hold.asked())
        except Exception:
            return True  # estado ilegível: tratar como parado, nunca liberar o toque
