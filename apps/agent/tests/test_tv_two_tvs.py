"""Two TVs of one home, for every brand: what happens to the first never changes the second.

The name (`tv_name`) is the id of a TV in the agent: its folder, its keys in the vault and its
memory go by it. So a TV must keep its name when the PC goes to another TV and comes back.
"""

import tomllib
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import (
    FakeClock,
    FakeSecretStore,
    FakeTransport,
    FakeTvAdb,
    FakeTvRemote,
)
from uniover_agent.adapters.known_tvs import load_known_tvs, remember_tvs
from uniover_agent.adapters.tv_discovery import DiscoveredTv, TvKindName
from uniover_agent.adapters.tv_nearby import (
    SharedSearch,
    build_finder,
    build_selector,
    opaque_id,
)
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.system import EXIT_OK
from uniover_agent.composition.tv import TvSetup, build_tv, tv_find
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.tv.locator import TvKnown
from uniover_agent.core.tv.memory import TvMemories, TvMemory
from uniover_agent.core.tv.permission import SamsungAccess
from uniover_agent.ports import LaunchableApp, TvUnreachable

from .support import AGENT_ID
from .support_tv import write_certificate
from .test_tv_adb_composition import enable_adb

BRANDS: tuple[TvKindName, ...] = ("android", "samsung", "roku")
COMMAND_ID = "01a2af0f-8c85-723a-ba8e-3c54aab77658"
FIRST_HOST = "192.168.0.41"
SECOND_HOST = "192.168.0.42"
FIRST_MAC = "02:00:5E:10:00:01"
SECOND_MAC = "02:00:5E:10:00:02"


def tv(kind: TvKindName, number: int, host: str) -> DiscoveredTv:
    mac = FIRST_MAC if number == 1 else SECOND_MAC
    return DiscoveredTv(host, kind, (f"{kind}-{number}", mac), f"TV {number}")


def configure(config: Path, chosen: DiscoveredTv, name: str | None) -> None:
    lines = [f'tv_kind = "{chosen.kind}"', f'tv_host = "{chosen.host}"']
    lines += [f'tv_id_hint = "{chosen.id_hint}"', f'tv_mac = "{chosen.mac}"']
    lines += [f'tv_name = "{name}"'] if name else []
    config.write_text("\n".join(lines) + "\n", encoding="utf-8")


def slot(config: Path) -> dict[str, str]:
    return tomllib.loads(config.read_text(encoding="utf-8"))


async def choose(
    monkeypatch: pytest.MonkeyPatch, config: Path, chosen: DiscoveredTv, *found: DiscoveredTv
) -> None:
    """The app picks `chosen`; the agent that answers has just started with the saved TV."""

    async def scan() -> list[DiscoveredTv]:
        return [chosen, *found]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    now = slot(config)
    known = TvKnown(now.get("tv_id_hint"), now.get("tv_mac"))
    search = SharedSearch()
    await build_finder(now["tv_host"], known, networks=list, search=search)()
    select = build_selector(
        now["tv_host"],
        known,
        config,
        lambda: None,
        networks=lambda: [("192.168.0.5", 24)],
        search=search,
    )
    assert await select(opaque_id(chosen)) == "switched"


# --- the id of a TV, across the switches ------------------------------------------------------


@pytest.mark.parametrize("brand", BRANDS)
@pytest.mark.parametrize("name", [None, "sala"], ids=["default-name", "own-name"])
async def test_a_tv_keeps_its_name_when_the_app_goes_to_another_and_back(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, brand: TvKindName, name: str | None
) -> None:
    config = tmp_path / "agent.toml"
    first, second = tv(brand, 1, FIRST_HOST), tv(brand, 2, SECOND_HOST)
    configure(config, first, name)

    await choose(monkeypatch, config, second, first)
    name_of_second = slot(config)["tv_name"]
    assert name_of_second != (name or "tv")

    await choose(monkeypatch, config, first, second)
    assert slot(config)["tv_name"] == (name or "tv")
    await choose(monkeypatch, config, second, first)
    assert slot(config)["tv_name"] == name_of_second


@pytest.mark.parametrize("brand", BRANDS)
async def test_a_new_address_of_the_first_tv_keeps_both_names(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, brand: TvKindName
) -> None:
    config = tmp_path / "agent.toml"
    first, second = tv(brand, 1, FIRST_HOST), tv(brand, 2, SECOND_HOST)
    configure(config, first, None)
    await choose(monkeypatch, config, second, first)
    before = slot(config)

    moved = tv(brand, 1, "192.168.0.77")
    await choose(monkeypatch, config, moved, second)
    assert (slot(config)["tv_name"], slot(config)["tv_host"]) == ("tv", "192.168.0.77")
    await choose(monkeypatch, config, second, moved)

    assert slot(config) == before


@pytest.mark.parametrize("brand", BRANDS)
async def test_the_search_command_never_drives_a_known_tv_under_the_name_of_another(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path, brand: TvKindName
) -> None:
    first, second = tv(brand, 1, FIRST_HOST), tv(brand, 2, SECOND_HOST)
    configure(isolated_env, first, None)
    await choose(monkeypatch, isolated_env, second, first)

    async def find(_kind: TvKindName | None) -> list[DiscoveredTv]:
        return [first]

    assert await tv_find(find=find) == EXIT_OK

    assert slot(isolated_env)["tv_name"] == "tv"


async def test_the_search_command_leaves_the_name_of_the_tv_in_use_as_it_is(
    isolated_env: Path,
) -> None:
    """No name in the file: one from the variables must not be replaced by the default."""
    first = tv("roku", 1, FIRST_HOST)
    configure(isolated_env, first, None)

    async def find(_kind: TvKindName | None) -> list[DiscoveredTv]:
        return [first]

    assert await tv_find(find=find) == EXIT_OK
    assert "tv_name" not in slot(isolated_env)


async def test_a_record_of_an_earlier_version_has_no_name_and_gets_its_own(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config = tmp_path / "agent.toml"
    first, second = tv("samsung", 1, FIRST_HOST), tv("samsung", 2, SECOND_HOST)
    configure(config, second, "tv-second")
    remember_tvs(config, {"tv_kind": "samsung", "tv_host": FIRST_HOST, "tv_mac": FIRST_MAC})

    await choose(monkeypatch, config, first, second)

    assert slot(config)["tv_name"] == f"tv-{opaque_id(first)}"
    names = {record["tv_host"]: record["tv_name"] for record in load_known_tvs(config)}
    assert names == {FIRST_HOST: f"tv-{opaque_id(first)}", SECOND_HOST: "tv-second"}


# --- what the agent remembers, with both TVs in one store -------------------------------------


class Remote(FakeTvRemote):
    """The control of a TV of any brand; `access` is what the Samsung driver writes to."""

    hardware = (None, None)

    def __init__(self) -> None:
        super().__init__()
        self.access = SamsungAccess()
        self.apps = [{"appId": "111", "name": "Videos"}]

    @property
    def permission_needed(self) -> bool:
        return self.access.needed

    @property
    def permission_granted(self) -> bool:
        return not self.access.needed

    def on_permission(self, _callback: Any) -> None: ...

    def record_with(self, _recorder: Any) -> None: ...

    async def app_list(self) -> list[dict[str, Any]]:
        return self.apps

    async def read_volume(self) -> int | None:
        return None

    async def read_power(self) -> bool | None:
        return None

    async def aclose(self) -> None: ...


class Home:
    """Two TVs of one brand, driven through the same store."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, brand: TvKindName) -> None:
        self.brand = brand
        self.memories = TvMemories()
        self.clock = FakeClock()
        self.secrets = FakeSecretStore()
        self.remotes: dict[str, Remote] = {}
        self.adbs: dict[str, FakeTvAdb] = {}

        def remote(host: str, *_args: Any, **options: Any) -> Remote:
            made = self.remotes[host] = Remote()
            made.access = options.get("access") or made.access
            return made

        def adb(_path: Any, host: str, *_args: Any, **_options: Any) -> FakeTvAdb:
            made = self.adbs[host] = FakeTvAdb()
            made.apps = [LaunchableApp("com.example.video", ".Main", user_installed=True)]
            return made

        async def alive() -> bool:
            return True

        enable_adb(monkeypatch, tmp_path, FakeTvAdb())
        monkeypatch.setattr(tv_module, "AdbTv", adb)
        for driver in ("AndroidTvRemoteV2", "SamsungTvDriver", "RokuDriver"):
            monkeypatch.setattr(tv_module, driver, remote)
        monkeypatch.setattr(tv_module, "build_liveness", lambda *_args: alive)
        for name in ("tv-1", "tv-2"):
            write_certificate(tv_cert_dir(name), "UniOver")
            self.secrets.set(samsung_token_name(name), f"token-{name}")

    def start(self, number: int, host: str) -> TvSetup:
        settings = Settings(
            tv_kind=self.brand,
            tv_name=f"tv-{number}",
            tv_host=host,
            tv_id_hint=f"{self.brand}-{number}",
            tv_mac=FIRST_MAC if number == 1 else SECOND_MAC,
            tv_samsung_cert_check=False,
        )
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock)
        setup = build_tv(
            settings,
            self.clock,
            FakeTransport(),
            envelopes,
            self.secrets,
            memories=self.memories,
        )
        assert setup is not None
        return setup

    def memory(self, number: int, host: str) -> TvMemory:
        mac = FIRST_MAC if number == 1 else SECOND_MAC
        return self.memories.of(f"tv-{number}", host, TvKnown(f"{self.brand}-{number}", mac))


async def send(setup: TvSetup, kind: str, **body: Any) -> ResultStatus:
    return (await setup.handlers[kind](Command(COMMAND_ID, kind, body))).status


async def use(setup: TvSetup) -> None:
    """A key, the list of apps and, where the TV can ask something, a phone on the wait screen."""
    assert await send(setup, "tv.key.v1", key="HOME") is ResultStatus.OK
    assert await send(setup, "tv.apps.refresh.v1") is ResultStatus.OK
    if setup.leases is not None:
        await send(setup, "tv.permission.lease.v1", leaseId="screen", seconds=30)


@pytest.fixture
def home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, request: pytest.FixtureRequest) -> Home:
    return Home(monkeypatch, tmp_path, request.param)


@pytest.mark.parametrize("event", ["command", "failure", "new-address", "removal"])
@pytest.mark.parametrize("home", BRANDS, indirect=True)
async def test_nothing_of_the_first_tv_reaches_the_second(home: Home, event: str) -> None:
    first, second = home.start(1, FIRST_HOST), home.start(2, SECOND_HOST)
    await use(second)
    if event != "command":
        await use(first)
    memory = home.memory(2, SECOND_HOST)
    before, seen = deepcopy(memory), second.manager.snapshot()
    assert memory.apps.listed

    if event == "command":
        await use(first)
        assert home.memory(1, FIRST_HOST).apps.listed
    elif event == "failure":
        remote = home.remotes[FIRST_HOST]
        remote.drop()
        remote.connect_errors = [TvUnreachable("no answer") for _ in range(9)]
        assert await send(first, "tv.key.v1", key="HOME") is ResultStatus.FAILED
        assert first.manager.offline
        assert home.memory(1, FIRST_HOST).opening.count > 0
    elif event == "new-address":
        home.start(1, "192.168.0.77")
        assert home.memory(1, "192.168.0.77").apps.listed is None
    else:
        home.memories.forget("tv-1")
        assert home.memory(1, FIRST_HOST).apps.listed is None

    assert home.memory(2, SECOND_HOST) is memory
    assert memory == before
    assert (second.manager.snapshot(), second.manager.offline) == (seen, False)
    assert await send(second, "tv.key.v1", key="BACK") is ResultStatus.OK
    assert home.remotes[SECOND_HOST].keys == ["HOME", "BACK"]
    for setup in (first, second):
        await setup.manager.aclose()
        for close in setup.closers:
            await close()


def test_the_memory_of_a_tv_starts_once_and_ends_with_its_address_or_its_device() -> None:
    memories = TvMemories()
    first = memories.of("tv", FIRST_HOST, TvKnown("one", FIRST_MAC))

    assert memories.of("tv", FIRST_HOST, TvKnown("one", FIRST_MAC)) is first
    assert memories.of("tv", FIRST_HOST, TvKnown()) is first
    other = memories.of("tv", FIRST_HOST, TvKnown("two", SECOND_MAC))
    assert other is not first
    moved = memories.of("tv", SECOND_HOST, TvKnown("two", SECOND_MAC))
    assert moved is not other
    memories.forget("tv")
    memories.forget("tv")
    assert memories.of("tv", SECOND_HOST, TvKnown("two", SECOND_MAC)) is not moved


def test_the_token_never_shows_in_the_text_of_a_memory() -> None:
    memory = TvMemory(FIRST_HOST, TvKnown())
    memory.access.token = "synthetic-token"
    assert "synthetic-token" not in repr(memory)
