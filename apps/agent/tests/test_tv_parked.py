"""The TVs a PC drove and is not driving now: followed on the network, and turned on when asked.

The network is a table of who answers at each address, and the wake packets are only noted.
"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

import pytest

from uniover_agent.adapters import tv_locate, wol
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.known_tvs import TvRecord, load_known_tvs, remember_tvs
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.tv_discovery import DiscoveredTv, PortState
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.composition import tv_parked, tv_search
from uniover_agent.composition.connection_capabilities import API_LISTED_CAPABILITIES
from uniover_agent.composition.tv import build_tv
from uniover_agent.composition.tv_parked import ParkedTvs
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.config import Settings, config_path
from uniover_agent.core import Command, CommandResult, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.domain import ResultStatus
from uniover_agent.core.tv.session_wake import WAKE_ON_LAN_WAIT_SECONDS

from .support import AGENT_ID

POWER_ON = "tv.power.on.v1"
REQUEST = "tv.permission.request.v1"
PAIR = "tv.pair.v1"

BEDROOM_HOST, BEDROOM_MAC = "192.168.0.11", "02:00:00:00:00:11"
LIVING_HOST, LIVING_MAC = "192.168.0.22", "02:00:00:00:00:22"
KITCHEN_HOST, KITCHEN_MAC = "192.168.0.33", "02:00:00:00:00:33"
NEW_HOST = "192.168.0.99"
COMMAND_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1"


def record(name: str, host: str, duid: str, mac: str) -> TvRecord:
    return {
        "tv_kind": "samsung",
        "tv_host": host,
        "tv_id_hint": duid,
        "tv_mac": mac,
        "tv_name": name,
    }


BEDROOM = record("bedroom", BEDROOM_HOST, "duid-bedroom", BEDROOM_MAC)
LIVING = record("living", LIVING_HOST, "duid-living", LIVING_MAC)
KITCHEN = record("kitchen", KITCHEN_HOST, "duid-kitchen", KITCHEN_MAC)


def id_of(tv: TvRecord) -> str:
    return opaque_id(DiscoveredTv(tv["tv_host"], "samsung", (tv["tv_id_hint"],)))


class Network:
    """Who answers at each address, what Windows has in its ARP table, and the wake packets."""

    def __init__(self) -> None:
        self.at: dict[str, tuple[TvRecord, str]] = {}
        self.arp: dict[str, list[str]] = {}
        self.asked: list[str] = []
        self.woken: list[tuple[str, str]] = []
        self.wake_error: OSError | None = None
        self.on_ask: Callable[[str], None] = lambda _host: None

    def put(self, tv: TvRecord, host: str | None = None, power: str = "on") -> None:
        self.at[host or tv["tv_host"]] = (tv, power)

    def moved(self, tv: TvRecord, host: str) -> None:
        self.put(tv, host)
        self.arp[tv["tv_mac"]] = [host]

    async def json(self, url: str) -> dict[str, Any] | None:
        host = url.split("/")[2].split(":", maxsplit=1)[0]
        self.asked.append(host)
        self.on_ask(host)
        if host not in self.at:
            return None
        tv, power = self.at[host]
        device = {"duid": tv["tv_id_hint"], "wifiMac": tv["tv_mac"], "PowerState": power}
        return {"device": {"type": "Samsung SmartTV", **device}}

    async def table(self) -> dict[str, list[str]]:
        return self.arp

    async def port(self, host: str, *_args: Any, **_kwargs: Any) -> PortState:
        return PortState.OPEN if host in self.at else PortState.SILENT

    async def open(self, host: str, *_args: Any, **_kwargs: Any) -> bool:
        return host in self.at

    def wake(self, mac: str, host: str) -> None:
        if self.wake_error is not None:
            raise self.wake_error
        self.woken.append((mac, host))


@pytest.fixture
def network(monkeypatch: pytest.MonkeyPatch) -> Network:
    fake = Network()
    monkeypatch.setattr(tv_locate, "http_json", fake.json)
    monkeypatch.setattr(tv_locate, "arp_table", fake.table)
    monkeypatch.setattr(tv_parked, "arp_table", fake.table)
    monkeypatch.setattr(tv_locate, "tcp_probe", fake.port)
    monkeypatch.setattr(tv_locate, "tcp_open", fake.open)
    monkeypatch.setattr(wol, "_send", fake.wake)
    return fake


def drive(tv: TvRecord, *others: TvRecord) -> None:
    """`agent.toml` names `tv`; `tvs.json` has it and the others."""
    lines = "".join(f'{field} = "{value}"\n' for field, value in tv.items())
    config_path().parent.mkdir(parents=True, exist_ok=True)
    config_path().write_text(lines, encoding="utf-8")
    remember_tvs(config_path(), tv, *others)


def hosts() -> dict[str, str]:
    return {tv["tv_name"]: tv["tv_host"] for tv in load_known_tvs(config_path())}


def parked_of(clock: FakeClock | None = None, *, leaving: bool = False) -> ParkedTvs:
    return ParkedTvs(config_path(), Settings(), clock or FakeClock(), leaving=lambda: leaving)


# --- following ------------------------------------------------------------------------------------


async def test_a_parked_tv_that_moved_gets_its_new_address(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.moved(LIVING, NEW_HOST)
    await parked_of().step()
    assert LIVING | {"tv_host": NEW_HOST} in load_known_tvs(config_path())
    assert BEDROOM in load_known_tvs(config_path())
    assert network.woken == []


async def test_another_tv_at_the_address_changes_nothing(network: Network) -> None:
    drive(BEDROOM, LIVING)
    # Windows still has the MAC at an address that is another TV's now.
    network.put(KITCHEN, NEW_HOST)
    network.arp[LIVING_MAC] = [NEW_HOST]
    await parked_of().step()
    assert NEW_HOST in network.asked
    assert hosts() == {"bedroom": BEDROOM_HOST, "living": LIVING_HOST}


async def test_a_tv_whose_old_address_is_another_tv_s_now_is_found(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.put(KITCHEN, LIVING_HOST)
    network.moved(LIVING, NEW_HOST)
    await parked_of().step()
    assert hosts() == {"bedroom": BEDROOM_HOST, "living": NEW_HOST}


async def test_the_tv_driven_now_is_left_to_its_own_search(network: Network) -> None:
    drive(BEDROOM)
    network.moved(BEDROOM, NEW_HOST)
    await parked_of().step()
    assert network.asked == []
    assert hosts() == {"bedroom": BEDROOM_HOST}


async def test_each_turn_looks_for_one_tv(network: Network) -> None:
    drive(BEDROOM, LIVING, KITCHEN)
    network.put(LIVING)
    network.put(KITCHEN)
    parked = parked_of()
    await parked.step()
    assert network.asked == [LIVING_HOST]
    await parked.step()
    assert network.asked == [LIVING_HOST, KITCHEN_HOST]


async def test_a_pc_that_is_leaving_looks_for_none(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.moved(LIVING, NEW_HOST)
    await parked_of(leaving=True).step()
    assert network.asked == []
    assert hosts()["living"] == LIVING_HOST


async def test_a_tv_chosen_during_the_search_is_not_written(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.moved(LIVING, NEW_HOST)

    def choose(host: str) -> None:
        if host == NEW_HOST:
            drive(LIVING, BEDROOM)

    network.on_ask = choose
    await parked_of().step()
    assert NEW_HOST in network.asked
    assert hosts()["living"] == LIVING_HOST


async def test_the_pace_is_the_parameter_and_a_failed_turn_does_not_stop_it(
    network: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    drive(BEDROOM, LIVING)
    turns = 0

    async def step(_self: ParkedTvs) -> None:
        nonlocal turns
        turns += 1
        if turns == 1:
            raise OSError
        raise asyncio.CancelledError

    monkeypatch.setattr(ParkedTvs, "step", step)
    clock = FakeClock()
    settings = Settings(tv_parked_check_seconds=90)
    with pytest.raises(asyncio.CancelledError):
        await ParkedTvs(config_path(), settings, clock, leaving=lambda: False).follow()
    assert clock.sleeps == [90, 90]


# --- the requests, as the setup of the TV wires them ----------------------------------------------


class Pc:
    """A PC that drives the bedroom; what reaches the handlers of that TV is only noted."""

    def __init__(self, **options: Any) -> None:
        self.reached: list[str] = []
        self.clock = FakeClock()
        values: dict[str, Any] = {**BEDROOM, "tv_samsung_cert_check": False, **options}
        settings = Settings(**values)
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock)
        setup = build_tv(settings, self.clock, FakeTransport(), envelopes, FakeSecretStore())
        assert setup is not None
        self.setup: TvSetup = setup
        self.capabilities = list(setup.capabilities)
        self.follows = sum("ParkedTvs.follow" in repr(task) for task in setup.background)
        setup.handlers.update({kind: self._note(kind) for kind in (POWER_ON, REQUEST, PAIR)})
        tv_search.attach_discovery(setup, settings, self.clock)

    def _note(self, kind: str) -> Callable[[Command], Awaitable[CommandResult]]:
        async def handle(command: Command) -> CommandResult:
            self.reached.append(kind)
            return CommandResult(command.id, ResultStatus.OK)

        return handle

    async def send(self, kind: str, **body: Any) -> CommandResult:
        return await self.setup.handlers[kind](Command(COMMAND_ID, kind, body))


@asynccontextmanager
async def running(**options: Any) -> AsyncIterator[Pc]:
    pc = Pc(**options)
    try:
        yield pc
    finally:
        for close in pc.setup.closers:
            await close()
        await pc.setup.manager.aclose()


@pytest.mark.parametrize("kind", [REQUEST, PAIR])
async def test_a_request_for_the_living_room_never_reaches_the_bedroom(
    network: Network, kind: str
) -> None:
    """The case of the two TVs: the living room is asked while the PC drives the bedroom."""
    drive(BEDROOM, LIVING)
    network.put(BEDROOM)
    async with running() as pc:
        silent = await pc.send(kind, tvId=id_of(LIVING))
        assert (silent.status, silent.code) == (ResultStatus.FAILED, "tv_unreachable")
        network.put(LIVING)
        answering = await pc.send(kind, tvId=id_of(LIVING))
        assert (answering.status, answering.code) == (ResultStatus.REJECTED, "tv_not_selected")
        assert pc.reached == []
        assert (await pc.send(kind, tvId=id_of(BEDROOM))).status is ResultStatus.OK
        assert pc.reached == [kind]
    assert network.woken == []


async def test_a_tv_that_answers_at_a_new_address_is_not_silent(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.moved(LIVING, NEW_HOST)
    async with running() as pc:
        assert (await pc.send(REQUEST, tvId=id_of(LIVING))).code == "tv_not_selected"


async def test_power_on_wakes_the_named_tv_and_not_the_driven_one(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.put(BEDROOM)
    async with running() as pc:
        result = await pc.send(POWER_ON, tvId=id_of(LIVING))
        assert (result.status, result.code) == (ResultStatus.FAILED, "waking")
        # A packet may be lost: it is sent again until the TV answers that it is on.
        for _ in range(200):
            if len(network.woken) > 2:
                break
            await asyncio.sleep(0.01)
        network.put(LIVING)
        assert len(network.woken) > 2
        assert set(network.woken) == {(LIVING_MAC, LIVING_HOST)}
        assert pc.reached == []


async def test_a_second_request_does_not_double_the_packets(
    network: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    drive(BEDROOM, LIVING)
    async with running() as pc:
        never = asyncio.Event()

        async def wait(_seconds: float) -> None:
            await never.wait()

        monkeypatch.setattr(pc.clock, "sleep", wait)
        for _ in range(2):
            assert (await pc.send(POWER_ON, tvId=id_of(LIVING))).code == "waking"
        assert network.woken == [(LIVING_MAC, LIVING_HOST)]


async def test_power_on_repeats_for_a_limited_time(network: Network) -> None:
    drive(BEDROOM, LIVING)
    clock = FakeClock()
    parked = parked_of(clock)
    await parked.power_on(LIVING)
    await asyncio.wait_for(asyncio.gather(*parked._waking.values()), 10)
    assert clock.monotonic() == WAKE_ON_LAN_WAIT_SECONDS
    sent = len(network.woken)
    await asyncio.sleep(0.05)
    assert len(network.woken) == sent
    assert parked._waking == {}


async def test_a_named_tv_that_is_on_gets_no_packet(network: Network) -> None:
    drive(BEDROOM, LIVING)
    network.put(LIVING)
    async with running() as pc:
        assert (await pc.send(POWER_ON, tvId=id_of(LIVING))).code == "already_on"
    assert network.woken == []
    assert pc.reached == []


@pytest.mark.parametrize("lost", ["mac", "packet"])
async def test_a_wake_that_cannot_leave_says_so(network: Network, lost: str) -> None:
    living = dict(LIVING)
    if lost == "mac":
        del living["tv_mac"]
    else:
        network.wake_error = OSError("no network")
    drive(BEDROOM, living)
    async with running() as pc:
        result = await pc.send(POWER_ON, tvId=id_of(LIVING))
        assert (result.status, result.code) == (ResultStatus.FAILED, "tv_unreachable")
    assert network.woken == []
    assert pc.reached == []


async def test_power_on_of_an_unknown_tv_is_refused(network: Network) -> None:
    drive(BEDROOM, LIVING)
    async with running() as pc:
        result = await pc.send(POWER_ON, tvId=id_of(KITCHEN))
        assert (result.status, result.code) == (ResultStatus.REJECTED, "tv_not_selected")
    assert network.woken == []
    assert pc.reached == []


@pytest.mark.parametrize("body", [{}, {"tvId": id_of(BEDROOM)}])
async def test_power_on_of_the_driven_tv_goes_on_as_before(
    network: Network, body: dict[str, str]
) -> None:
    drive(BEDROOM, LIVING)
    async with running() as pc:
        assert (await pc.send(POWER_ON, **body)).status is ResultStatus.OK
        assert pc.reached == [POWER_ON]
    assert network.woken == []


async def test_while_changing_tv_an_unnamed_power_on_wakes_nothing(
    network: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    drive(BEDROOM, LIVING)
    living = DiscoveredTv(LIVING_HOST, "samsung", ("duid-living",), "Living")

    async def scan() -> list[DiscoveredTv]:
        return [living]

    nearby = "uniover_agent.adapters.tv_nearby"
    monkeypatch.setattr(f"{nearby}.find_tvs", scan)
    monkeypatch.setattr(f"{nearby}.scan_targets", lambda: [("192.168.0.5", 24)])
    monkeypatch.setattr(f"{nearby}.on_searched_network", lambda *_: True)
    monkeypatch.setattr(RuntimeFlagSignals, "request_restart", lambda _self: None)
    async with running() as pc:
        await pc.send("tv.discover.v1", requestId="0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea0")
        assert (await pc.send("tv.select.v1", tvId=id_of(LIVING))).status is ResultStatus.OK
        assert (await pc.send(POWER_ON)).code == "agent_stopping"
    assert pc.reached == []
    assert network.woken == []


@pytest.mark.parametrize(("seconds", "follows"), [(600, 1), (0, 0)])
async def test_zero_turns_the_following_off(network: Network, seconds: int, follows: int) -> None:
    async with running(tv_parked_check_seconds=seconds) as pc:
        assert pc.follows == follows


async def test_the_target_waits_for_the_api_to_list_it(network: Network) -> None:
    async with running() as pc:
        assert "tv.power.on.target.v1" in pc.capabilities
    assert "tv.power.on.target.v1" in API_LISTED_CAPABILITIES
