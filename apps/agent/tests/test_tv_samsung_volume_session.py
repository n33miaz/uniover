"""Samsung Tizen: when the session reads and publishes the volume."""

import asyncio

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_samsung import (
    SamsungTvDriver,
)
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume
from uniover_agent.core import (
    TvSessionManager,
)

from .support_tv_samsung import (
    FakeSamsungClient,
    factory,
    power_on,
    upnp_tv,
)


def samsung_with_volume(client: FakeSamsungClient, reader: SamsungVolume) -> TvSessionManager:
    driver = SamsungTvDriver(
        "192.168.0.11",
        "token-anterior",
        "UniOver",
        factory=factory(client),
        fetch_power=power_on,
        volume=reader,
    )
    return TvSessionManager(
        FakeClock(), driver, hibernate_seconds=10, volume_reader=driver.read_volume
    )


class CountingVolume(SamsungVolume):
    """Leitor que devolve uma sequência de níveis e conta as consultas."""

    def __init__(self, levels: list[int | None], *, has_service: bool = True) -> None:
        super().__init__("192.168.0.11")
        self.levels = levels
        self.reads = 0
        self.resets = 0
        self.has_service = has_service

    @property
    def available(self) -> bool | None:
        return self.has_service if self.reads else None

    def reset(self) -> None:
        self.resets += 1

    async def read(self) -> int | None:
        self.reads += 1
        return self.levels.pop(0) if self.levels else None


async def test_samsung_volume_is_published_on_open_and_after_a_volume_key_only() -> None:
    reader = CountingVolume([22, 23, 22])
    manager = samsung_with_volume(FakeSamsungClient(), reader)
    await manager.wake()
    await manager.settle()
    assert manager.snapshot().volume == 22
    assert reader.resets == 1

    await manager.send_key("VOLUME_UP")
    await manager.settle()
    assert manager.snapshot().volume == 23

    await manager.send_key("MUTE")
    await manager.settle()
    assert manager.snapshot().volume == 22
    # Teclas que não mexem no volume não consultam a TV na hora: só o acompanhamento, espaçado.
    reads = reader.reads
    await manager.send_key("UP")
    await manager.settle()
    assert reader.reads == reads
    await manager.aclose()


async def test_samsung_reads_the_volume_once_when_the_session_opens() -> None:
    reader = CountingVolume([10])
    manager = samsung_with_volume(FakeSamsungClient(), reader)
    await manager.wake()
    await manager.settle()
    for _ in range(50):
        await asyncio.sleep(0.01)
    assert reader.reads == 1
    await manager.aclose()


async def test_samsung_without_the_volume_service_costs_no_traffic_per_key() -> None:
    reader = SamsungVolume(
        "192.168.0.11", transport=upnp_tv(None, renderer=False), discover=lambda _host: []
    )
    manager = samsung_with_volume(FakeSamsungClient(), reader)
    await manager.wake()
    await manager.settle()
    # A primeira falha não é veredito, mas abre a espera: as teclas logo depois não vão à rede.
    assert reader.available is None
    assert manager.snapshot().volume is None
    searches: list[str] = []

    def spy(host: str) -> list[str]:
        searches.append(host)
        return []

    reader._discover = spy
    for _ in range(5):
        await manager.send_key("VOLUME_DOWN")
    await manager.settle()
    assert searches == []
    await manager.aclose()


async def test_samsung_keeps_volume_unknown_when_the_service_answers_nothing() -> None:
    reader = CountingVolume([None])
    manager = samsung_with_volume(FakeSamsungClient(), reader)
    await manager.wake()
    await manager.settle()
    assert manager.snapshot().volume is None
    await manager.aclose()
