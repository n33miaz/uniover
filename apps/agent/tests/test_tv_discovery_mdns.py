"""TV discovery: the mDNS listener (zeroconf replaced by doubles, no packet leaves)."""

import asyncio
from collections.abc import Iterator
from typing import Any, ClassVar

import pytest
from zeroconf import ServiceStateChange
from zeroconf import asyncio as zeroconf_asyncio

from uniover_agent.adapters import tv_discovery
from uniover_agent.adapters.tv_discovery import (
    MDNS_SERVICE_TYPE,
    discover_android_tvs,
)

from .support_tv_discovery import Journal

# --- mDNS (zeroconf trocado por dublês: nenhum pacote sai pela rede) -----------------------------

ANNOUNCED = {
    "Sala._androidtvremote2._tcp.local.": ["10.9.9.20"],
    "Quarto._androidtvremote2._tcp.local.": ["10.1.2.31", "fe80::1"],
    "Muda._androidtvremote2._tcp.local.": [],
}


class FakeAsyncZeroconf:
    instances: ClassVar[list[FakeAsyncZeroconf]] = []

    def __init__(self, **kwargs: Any) -> None:
        self.zeroconf = object()
        self.closed = False
        FakeAsyncZeroconf.instances.append(self)

    async def async_close(self) -> None:
        self.closed = True


class FakeBrowser:
    cancelled = False

    def __init__(self, zeroconf: Any, service_type: str, handlers: list[Any]) -> None:
        assert service_type == MDNS_SERVICE_TYPE
        for name in ANNOUNCED:
            # Como a biblioteca real: tudo por nome.
            handlers[0](
                zeroconf=zeroconf,
                service_type=service_type,
                name=name,
                state_change=ServiceStateChange.Added,
            )
        handlers[0](
            zeroconf=zeroconf,
            service_type=service_type,
            name="Sala._x.local.",
            state_change=ServiceStateChange.Removed,
        )

    async def async_cancel(self) -> None:
        FakeBrowser.cancelled = True


class FakeInfo:
    def __init__(self, service_type: str, name: str) -> None:
        self.name = name

    async def async_request(self, zeroconf: Any, timeout: int) -> bool:  # noqa: ASYNC109
        return bool(ANNOUNCED[self.name])

    def parsed_addresses(self, version: Any) -> list[str]:
        return [a for a in ANNOUNCED[self.name] if ":" not in a]


@pytest.fixture
def fake_zeroconf(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeAsyncZeroconf.instances.clear()
    FakeBrowser.cancelled = False
    monkeypatch.setattr(zeroconf_asyncio, "AsyncZeroconf", FakeAsyncZeroconf)
    monkeypatch.setattr(zeroconf_asyncio, "AsyncServiceBrowser", FakeBrowser)
    monkeypatch.setattr(zeroconf_asyncio, "AsyncServiceInfo", FakeInfo)


async def test_mdns_lists_the_announced_android_tvs_by_address(fake_zeroconf: None) -> None:
    found = await discover_android_tvs(0.01)
    assert [(tv.host, tv.kind, tv.name) for tv in found] == [
        ("10.1.2.31", "android", "Quarto"),
        ("10.9.9.20", "android", "Sala"),
    ]
    # Fecha o que abriu, para não deixar soquete de multicast para trás.
    assert FakeBrowser.cancelled
    assert all(zc.closed for zc in FakeAsyncZeroconf.instances)


async def test_mdns_that_cannot_start_is_just_an_empty_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(**kwargs: Any) -> None:
        raise OSError("sem multicast")

    monkeypatch.setattr(zeroconf_asyncio, "AsyncZeroconf", broken)
    assert await discover_android_tvs(0.01) == []


async def test_mdns_failing_halfway_still_closes_what_it_opened(
    monkeypatch: pytest.MonkeyPatch, fake_zeroconf: None
) -> None:
    class Exploding(FakeBrowser):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            raise RuntimeError("falha do zeroconf")

    monkeypatch.setattr(zeroconf_asyncio, "AsyncServiceBrowser", Exploding)
    assert await discover_android_tvs(0.01) == []
    assert all(zc.closed for zc in FakeAsyncZeroconf.instances)


async def test_announcements_waiting_for_inspection_are_capped(
    monkeypatch: pytest.MonkeyPatch, fake_zeroconf: None
) -> None:
    names = [f"Tv{index}.{MDNS_SERVICE_TYPE}" for index in range(200)]
    asked: list[str] = []

    class Info(FakeInfo):
        async def async_request(self, zeroconf: Any, timeout: int) -> bool:  # noqa: ASYNC109
            asked.append(self.name)
            return True

        def parsed_addresses(self, version: Any) -> list[str]:
            return [f"10.1.2.{names.index(self.name) + 1}"]

    monkeypatch.setattr(zeroconf_asyncio, "AsyncServiceInfo", Info)
    monkeypatch.setitem(globals(), "ANNOUNCED", {name: ["10.1.2.1"] for name in names})

    found = await discover_android_tvs(0.05)

    assert asked == names[: tv_discovery.MDNS_MAX_WAITING]
    assert len(found) == tv_discovery.MDNS_MAX_WAITING


def closing_doubles(monkeypatch: pytest.MonkeyPatch, journal: Journal) -> None:
    """Anúncio que chega durante o `async_cancel` e uma leitura que nunca termina sozinha."""

    class Zeroconf(FakeAsyncZeroconf):
        async def async_close(self) -> None:
            # Ao fechar os soquetes, nenhuma leitura pode continuar viva.
            journal.events.append(f"zeroconf.close(reading={journal.reading})")
            await super().async_close()

    class Browser(FakeBrowser):
        def __init__(self, zeroconf: Any, service_type: str, handlers: list[Any]) -> None:
            self._zeroconf, self._type, self._handler = zeroconf, service_type, handlers[0]
            self._announce("Trava._androidtvremote2._tcp.local.")

        def _announce(self, name: str) -> None:
            self._handler(
                zeroconf=self._zeroconf,
                service_type=self._type,
                name=name,
                state_change=ServiceStateChange.Added,
            )

        async def async_cancel(self) -> None:
            journal.events.append("browser.cancel")
            self._announce("Tarde._androidtvremote2._tcp.local.")  # chegou no meio do encerramento

    class Info(FakeInfo):
        async def async_request(self, zeroconf: Any, timeout: int) -> bool:  # noqa: ASYNC109
            journal.started.append(self.name)
            journal.reading += 1
            try:
                await asyncio.Event().wait()
            finally:
                journal.reading -= 1
            return True

    ANNOUNCED["Trava._androidtvremote2._tcp.local."] = ["10.1.2.77"]
    ANNOUNCED["Tarde._androidtvremote2._tcp.local."] = ["10.1.2.78"]
    monkeypatch.setattr(zeroconf_asyncio, "AsyncZeroconf", Zeroconf)
    monkeypatch.setattr(zeroconf_asyncio, "AsyncServiceBrowser", Browser)
    monkeypatch.setattr(zeroconf_asyncio, "AsyncServiceInfo", Info)


@pytest.fixture
def announced_cleanup() -> Iterator[None]:
    yield
    ANNOUNCED.pop("Trava._androidtvremote2._tcp.local.", None)
    ANNOUNCED.pop("Tarde._androidtvremote2._tcp.local.", None)


async def test_mdns_closing_cancels_the_browser_then_the_reads_and_only_then_the_sockets(
    monkeypatch: pytest.MonkeyPatch, announced_cleanup: None
) -> None:
    journal = Journal()
    closing_doubles(monkeypatch, journal)
    assert await discover_android_tvs(0.05) == []
    # O navegador parou primeiro; a leitura pendurada foi cancelada antes do fechamento; o anúncio
    # que chegou durante o encerramento não abriu leitura nova.
    assert journal.events == ["browser.cancel", "zeroconf.close(reading=0)"]
    assert journal.started == ["Trava._androidtvremote2._tcp.local."]


async def test_mdns_cancelled_from_outside_still_closes_everything(
    monkeypatch: pytest.MonkeyPatch, announced_cleanup: None
) -> None:
    journal = Journal()
    closing_doubles(monkeypatch, journal)
    task = asyncio.create_task(discover_android_tvs(30))
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert journal.events == ["browser.cancel", "zeroconf.close(reading=0)"]
