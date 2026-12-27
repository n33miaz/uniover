"""Quando o volume da TV Samsung é lido de novo com o canal do controle aberto.

`SamsungVolume` sabe ler o número; aqui fica a decisão de repetir a leitura: enquanto ele falta, até
as tentativas acabarem; com ele, só durante o uso do controle. O driver é o dono do objeto e da
tarefa que roda `run`, e a encerra ao fechar o canal.
"""

from collections.abc import Awaitable, Callable
from typing import Protocol

# Depois de abrir o controle: quando conferir se o volume já chegou. A TV que reabriu sozinha não
# passa pela leitura da sessão.
SAMSUNG_VOLUME_FOLLOW_UP_SECONDS = 5.0
# Com o número na tela, de quanto em quanto ele é lido para acompanhar o controle da própria TV, e
# por quanto tempo depois do último uso (abrir o controle, tecla, texto, app). Passado esse tempo
# nada é perguntado até o próximo uso: a sessão sozinha não prova que há um controle aberto.
SAMSUNG_VOLUME_FOLLOW_SECONDS = 5.0
SAMSUNG_VOLUME_FOLLOW_WINDOW_SECONDS = 60.0


class VolumeReader(Protocol):
    """O que o acompanhamento usa de `SamsungVolume`."""

    @property
    def exhausted(self) -> bool: ...

    @property
    def retry_in(self) -> float | None: ...

    @property
    def reason(self) -> str: ...

    async def read(self) -> int | None: ...

    def follows_keys(self, level: int, *, settled: bool) -> bool: ...


class SamsungVolumeFollow:
    """A memória das leituras de uma TV; sem rede e sem tarefa próprias."""

    def __init__(
        self,
        upnp: VolumeReader,
        sleep: Callable[[float], Awaitable[None]],
        *,
        connected: Callable[[], bool],
        on_unknown: Callable[[str], None],
    ) -> None:
        self._upnp = upnp
        self._sleep = sleep
        self._connected = connected
        self._on_unknown = on_unknown
        self._volume_seen = False
        self._volume_reported = False
        # Quanto resta de acompanhamento, e se a sessão acabou de ler (dispensa a próxima leitura).
        self._follow_left = 0.0
        self._volume_fresh = False
        self._volume: list[Callable[[int], None]] = []

    def on_level(self, callback: Callable[[int], None]) -> None:
        self._volume.append(callback)

    def opened(self) -> None:
        """O canal abriu: o número da sessão anterior não vale mais."""
        self._volume_seen = False

    def used(self) -> None:
        """Alguém usa o controle: acompanha o volume por mais um tempo."""
        self._follow_left = SAMSUNG_VOLUME_FOLLOW_WINDOW_SECONDS

    def tv_off(self) -> None:
        self._follow_left = 0.0

    async def read(self) -> int | None:
        """A leitura pedida pela sessão."""
        level = await self._read_level(settled=True)
        self._volume_fresh = True
        return level

    async def _read_level(self, *, settled: bool) -> int | None:
        level = await self._upnp.read()
        self._volume_seen = level is not None
        if level is None:
            self._report_unknown_volume()
            return None
        self._volume_reported = False
        return level if self._upnp.follows_keys(level, settled=settled) else None

    def _report_unknown_volume(self) -> None:
        """Um evento por sumiço do número, com o que cada caminho respondeu e sem endereço."""
        if not self._upnp.exhausted or self._volume_reported:
            return
        self._volume_reported = True
        self._on_unknown(self._upnp.reason)

    async def run(self) -> None:
        """Sem o número, repete a leitura até as tentativas acabarem; com ele, o acompanha enquanto
        durar o uso. O canal fechado encerra as duas coisas."""
        wait: float | None = SAMSUNG_VOLUME_FOLLOW_UP_SECONDS
        while wait is not None:
            await self._sleep(wait)
            if not self._connected():
                return
            if self._volume_seen:
                if self._follow_left <= 0:
                    return
                self._follow_left -= wait
            elif self._upnp.exhausted:
                # Só o uso (abrir o controle, tecla de volume) pergunta de novo.
                return
            fresh, self._volume_fresh = self._volume_fresh, False
            if not (fresh and self._volume_seen):
                level = await self._read_level(settled=False)
                if level is not None:
                    for callback in self._volume:
                        callback(level)
            wait = SAMSUNG_VOLUME_FOLLOW_SECONDS if self._volume_seen else self._upnp.retry_in
