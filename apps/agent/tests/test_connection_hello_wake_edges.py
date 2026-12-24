"""Edge cases of the wake address in the `hello`, on top of what `test_connection_hello.py` covers.

Every test reads the messages a real `ConnectionSupervisor` puts on the wire.
"""

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from types import SimpleNamespace

import pytest

from uniover_agent.adapters import local_networks
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.local_networks import AdapterRow, WakeTarget, local_wake_target
from uniover_agent.composition.connection_hello import HelloAnnouncer
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.api_features import ApiFeatures
from uniover_agent.core.connection import ConnectionSupervisor

from .test_connection_hello import UPTIME, WAKE, settle

WIRED = AdapterRow("192.168.1.2", 24, "Realtek PCIe GbE", "Ethernet", 6, True, "AA:BB:CC:00:00:01")
WIFI = AdapterRow("192.168.1.3", 24, "Intel Wi-Fi 6 AX201", "Wi-Fi", 71, True, "AA:BB:CC:00:00:02")
UNPLUGGED = AdapterRow(
    "192.168.1.2", 24, "Realtek PCIe GbE", "Ethernet", 6, False, "AA:BB:CC:00:00:01"
)
VIRTUAL = AdapterRow(
    "172.22.112.1", 20, "Hyper-V Virtual Adapter", "vEthernet", 6, True, "00:15:5D:00:00:03"
)
WITHOUT_MAC = AdapterRow("192.168.1.2", 24, "Realtek PCIe GbE", "Ethernet", 6, True)

ReadAdapters = Callable[[], list[AdapterRow] | None]
MAX_TURNS = 200


class HeldTransport(FakeTransport):
    """Each session stays open, with nothing to read, until the test drops it."""

    def __init__(self) -> None:
        super().__init__()
        self._dropped = asyncio.Event()

    def drop(self) -> None:
        self._dropped.set()

    async def connect(self) -> None:
        self._dropped.clear()
        await super().connect()

    async def incoming(self) -> AsyncIterator[str | bytes]:
        await self._dropped.wait()
        async for item in super().incoming():
            yield item


class Link:
    """The announcer, the feature list and the supervisor wired as the agent wires them."""

    def __init__(self, read_wake_target: Callable[[], WakeTarget | None]) -> None:
        clock = FakeClock()
        self.transport = HeldTransport()
        # What the API lists; `None` is an API that did not answer.
        self.listed: frozenset[str] | None = WAKE
        # Cleared, the API takes its time: the answer only arrives once it is set again.
        self.api_ready = asyncio.Event()
        self.api_ready.set()
        self.features = ApiFeatures(self._fetch, clock)
        greeting = HelloAnnouncer(self.features, lambda: 5400.75, read_wake_target, self._hello_now)
        self.supervisor = ConnectionSupervisor(
            self.transport,
            self._ignore,
            EnvelopeFactory("pc-casa", EnvelopeGate("pc-casa"), clock),
            clock,
            lambda: 0.5,
            agent_version="0.1.0",
            capabilities=["transport.keepalive.v1"],
            on_disconnected=self.features.connection_lost,
            uptime_seconds=greeting.hello_uptime_seconds,
            wake_mac=greeting.hello_wake_mac,
        )
        self.features.on_added = self.supervisor.hello_now
        self.features.on_change(greeting.on_api_answered)
        self.features.on_confirmed(greeting.on_api_answered)

    @property
    def wake_macs(self) -> list[str | None]:
        """The address each `hello` carried, in order; `None` when the field was absent."""
        return [message["body"].get("wakeMac") for message in self.transport.sent]

    async def api_answers(self, listed: frozenset[str] | None = WAKE) -> None:
        self.listed = listed
        await self.features.refresh()
        await settle()

    async def reconnect(self) -> None:
        """Drops the session and returns once the next one sent its first `hello`."""
        expected = len(self.transport.sent) + 1
        self.transport.drop()
        await self.greeted(expected)

    async def greeted(self, times: int) -> None:
        for _ in range(MAX_TURNS):
            if len(self.transport.sent) >= times:
                return
            await asyncio.sleep(0)
        pytest.fail(f"only {len(self.transport.sent)} of {times} hello messages were sent")

    async def _fetch(self) -> frozenset[str] | None:
        await self.api_ready.wait()
        return self.listed

    async def _hello_now(self) -> None:
        await self.supervisor.hello_now()

    async def _ignore(self, raw: str | bytes) -> None:
        return None


@asynccontextmanager
async def connected(
    read_wake_target: Callable[[], WakeTarget | None] = local_wake_target,
) -> AsyncIterator[Link]:
    """A connection that already sent its first `hello`, before the API said what it accepts."""
    link = Link(read_wake_target)
    running = asyncio.create_task(link.supervisor.run())
    try:
        await link.greeted(1)
        yield link
    finally:
        running.cancel()
        with pytest.raises(asyncio.CancelledError):
            await running


@pytest.fixture
def use_adapters(monkeypatch: pytest.MonkeyPatch) -> Callable[[ReadAdapters], None]:
    """Replaces the Windows adapter list, so the real lookup runs on any system."""

    def use(read: ReadAdapters) -> None:
        monkeypatch.setattr(local_networks, "_read_adapters", read)

    monkeypatch.setattr(local_networks, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(local_networks, "local_ipv4", lambda: WIRED.address)
    return use


@pytest.mark.parametrize(
    "rows",
    [
        pytest.param(None, id="list-unavailable"),
        pytest.param([], id="no-adapters"),
        pytest.param([UNPLUGGED], id="only-unplugged"),
        pytest.param([VIRTUAL], id="only-virtual"),
        pytest.param([WITHOUT_MAC], id="without-address"),
    ],
)
async def test_a_pc_without_a_usable_adapter_says_hello_without_the_address(
    use_adapters: Callable[[ReadAdapters], None], rows: list[AdapterRow] | None
) -> None:
    use_adapters(lambda: rows)

    async with connected() as link:
        await link.api_answers(WAKE | UPTIME)

        body = link.transport.sent[-1]["body"]
        assert "wakeMac" not in body
        assert body["uptimeSeconds"] == 5400
        assert len(link.transport.sent) == 2


async def test_a_wired_adapter_with_a_zeroed_address_does_not_hide_the_wifi(
    use_adapters: Callable[[ReadAdapters], None],
) -> None:
    use_adapters(lambda: [replace(WIRED, mac="00:00:00:00:00:00"), WIFI])

    async with connected() as link:
        await link.api_answers()

        assert link.wake_macs == [None, "aa:bb:cc:00:00:02"]


async def test_an_adapter_that_comes_up_later_reaches_the_next_hello(
    use_adapters: Callable[[ReadAdapters], None],
) -> None:
    rows: list[AdapterRow] = []
    use_adapters(lambda: rows)

    async with connected() as link:
        await link.api_answers()
        rows.append(WIFI)
        await link.supervisor.hello_now()

        assert link.wake_macs == [None, None, "aa:bb:cc:00:00:02"]


@pytest.mark.parametrize(
    "error",
    [
        pytest.param(OSError("no access"), id="handled-by-the-lookup"),
        pytest.param(RuntimeError("unexpected"), id="handled-by-the-connection"),
    ],
)
async def test_a_lookup_that_raises_skips_only_that_hello(
    use_adapters: Callable[[ReadAdapters], None], error: Exception
) -> None:
    failures = [error]

    def read() -> list[AdapterRow] | None:
        if failures:
            raise failures.pop()
        return [WIRED]

    use_adapters(read)

    async with connected() as link:
        await link.api_answers(WAKE | UPTIME)
        failed = link.transport.sent[-1]["body"]
        await link.supervisor.hello_now()

        assert "wakeMac" not in failed
        assert failed["uptimeSeconds"] == 5400
        assert link.wake_macs == [None, None, "aa:bb:cc:00:00:01"]
        assert link.transport.connects == 1


@pytest.mark.parametrize(
    "mac",
    [
        pytest.param("00-00-00-00-00-00", id="zeroed-with-dashes"),
        pytest.param("AA:BB:CC:00:00", id="too-short"),
        pytest.param("AA:BB:CC:00:00:01:02", id="too-long"),
        pytest.param("AABBCC000001", id="no-separators"),
        pytest.param("GG:BB:CC:00:00:01", id="not-hexadecimal"),
        pytest.param("FF:FF:FF:FF:FF:FF", id="broadcast"),
        pytest.param("01:00:5E:00:00:01", id="multicast"),
    ],
)
async def test_an_address_no_neighbour_could_target_is_left_out(mac: str) -> None:
    async with connected(lambda: WakeTarget(mac, wired=True)) as link:
        await link.api_answers()

        assert link.wake_macs == [None, None]


@pytest.mark.parametrize(
    ("mac", "sent"),
    [
        pytest.param("00:00:00:00:00:01", "00:00:00:00:00:01", id="almost-zeroed"),
        pytest.param(" AA-BB-CC-00-00-01 ", "aa:bb:cc:00:00:01", id="dashes-and-spaces"),
    ],
)
async def test_an_unusual_but_valid_address_is_sent_normalized(mac: str, sent: str) -> None:
    async with connected(lambda: WakeTarget(mac, wired=True)) as link:
        await link.api_answers()

        assert link.wake_macs == [None, sent]


async def test_an_unusable_address_does_not_repeat_the_hello_on_every_answer() -> None:
    async with connected(lambda: WakeTarget("00:00:00:00:00:00", wired=True)) as link:
        await link.api_answers()
        await link.reconnect()
        for _ in range(3):
            await link.api_answers()

        # One for each connection and one after each connection's first answer.
        assert link.wake_macs == [None] * 4


@pytest.mark.parametrize(
    "listed",
    [
        pytest.param(UPTIME, id="other-features"),
        pytest.param(frozenset[str](), id="empty-list"),
        pytest.param(None, id="no-answer"),
    ],
)
async def test_the_adapters_are_not_read_for_an_api_without_the_feature(
    listed: frozenset[str] | None,
) -> None:
    reads: list[None] = []

    def read() -> WakeTarget | None:
        reads.append(None)
        return WakeTarget(WIRED.mac, wired=True)

    async with connected(read) as link:
        await link.api_answers(listed)
        await link.supervisor.hello_now()

        assert set(link.wake_macs) == {None}
        assert reads == []


async def test_the_address_goes_out_when_the_api_starts_to_announce_the_feature() -> None:
    async with connected(lambda: WakeTarget(WIRED.mac, wired=True)) as link:
        await link.api_answers(frozenset())
        await link.api_answers(WAKE)

        assert link.wake_macs == [None, "aa:bb:cc:00:00:01"]


async def test_the_address_stops_when_the_api_comes_back_without_the_feature() -> None:
    async with connected(lambda: WakeTarget(WIRED.mac, wired=True)) as link:
        await link.api_answers()
        await link.reconnect()
        await link.api_answers(frozenset())
        await link.supervisor.hello_now()

        assert link.wake_macs == [None, "aa:bb:cc:00:00:01", None, None]


@pytest.mark.parametrize(
    ("rows", "sent"),
    [
        pytest.param([WIFI], "aa:bb:cc:00:00:02", id="moved-to-wifi"),
        pytest.param([UNPLUGGED], None, id="cable-unplugged"),
    ],
)
async def test_a_reconnect_after_the_address_changed_sends_only_the_current_one(
    use_adapters: Callable[[ReadAdapters], None], rows: list[AdapterRow], sent: str | None
) -> None:
    current = [WIRED]
    use_adapters(lambda: current)

    async with connected() as link:
        await link.api_answers()
        current[:] = rows
        await link.reconnect()
        await link.api_answers()

        assert link.transport.connects == 2
        assert link.wake_macs == [None, "aa:bb:cc:00:00:01", None, sent]


async def test_an_answer_from_the_previous_connection_does_not_release_the_address() -> None:
    async with connected(lambda: WakeTarget(WIRED.mac, wired=True)) as link:
        await link.api_answers()
        link.api_ready.clear()
        asked_before_the_drop = asyncio.create_task(link.features.refresh())
        await settle()
        await link.reconnect()
        link.api_ready.set()

        assert await asked_before_the_drop is False
        await settle()
        assert link.wake_macs == [None, "aa:bb:cc:00:00:01", None]

        await link.api_answers()
        assert link.wake_macs == [None, "aa:bb:cc:00:00:01", None, "aa:bb:cc:00:00:01"]
