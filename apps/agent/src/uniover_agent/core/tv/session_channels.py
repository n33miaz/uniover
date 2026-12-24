"""Os canais da sessão da TV: quais acompanham a sessão, como abrem e como fecham."""

import asyncio
import logging

from uniover_agent.core.tv.session_types import _Registered
from uniover_agent.ports import TvChannel, TvChannelError

_log = logging.getLogger(__name__)


class SessionChannels:
    def __init__(self, remote: TvChannel, *, disconnect_timeout_seconds: float) -> None:
        self._registered: list[_Registered] = [_Registered(remote, required=True)]
        self._disconnect_timeout_seconds = disconnect_timeout_seconds

    def add(self, channel: TvChannel, *, required: bool, connect_on_warm: bool) -> None:
        if required and not connect_on_warm:
            raise ValueError("canal obrigatório precisa abrir junto com a sessão")
        self._registered.append(_Registered(channel, required, connect_on_warm))

    @property
    def connected(self) -> bool:
        """Todos os canais obrigatórios estão abertos."""
        return all(reg.channel.connected for reg in self._registered if reg.required)

    async def open(self) -> None:
        """Abre os canais da sessão; se um obrigatório falha, fecha os que já tinham aberto."""
        opened: list[TvChannel] = []
        for reg in self._registered:
            if not reg.connect_on_warm:
                continue
            try:
                await reg.channel.connect()
            except TvChannelError as exc:
                if reg.required:
                    for channel in opened:
                        await self._safe_disconnect(channel)
                    raise
                _log.warning("canal opcional da TV indisponível: %s", exc)
            else:
                opened.append(reg.channel)

    async def close(self) -> None:
        for reg in self._registered:
            await self._safe_disconnect(reg.channel)

    async def _safe_disconnect(self, channel: TvChannel) -> None:
        try:
            await asyncio.wait_for(channel.disconnect(), self._disconnect_timeout_seconds)
        except TimeoutError:
            _log.warning("fechar canal da TV passou do tempo maximo")
        except TvChannelError as exc:
            _log.warning("falha ao fechar canal da TV: %s", exc)
        except OSError as exc:
            # Só o tipo: a mensagem do sistema pode trazer o endereço da TV.
            _log.warning("falha ao fechar canal da TV: %s", type(exc).__name__)
