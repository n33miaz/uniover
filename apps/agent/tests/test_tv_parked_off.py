"""Turning off a TV this PC drove and is not driving now, with the permission already saved.

The network is the table of `test_tv_parked`, the Samsung client and the Android driver are fakes.
"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any

import pytest
from samsungtvws.exceptions import UnauthorizedError

from uniover_agent.adapters import tv_samsung
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport, FakeTvRemote
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.adapters.tv_remote_v2 import CERT_FILE, KEY_FILE
from uniover_agent.composition import tv_parked_off, tv_search
from uniover_agent.composition.connection_capabilities import API_LISTED_CAPABILITIES
from uniover_agent.composition.samsung_access import samsung_client_name_key
from uniover_agent.composition.samsung_tokens import (
    KeptPermission,
    keep_phone_permission,
    read_phone_permission,
    samsung_identity_of,
    save_samsung_token,
)
from uniover_agent.composition.tv import build_tv
from uniover_agent.composition.tv_parked import ParkedTvs
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import Command, CommandResult, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.domain import ResultStatus
from uniover_agent.core.tv.access import PhonePermission
from uniover_agent.ports.tv_channel import TvNotPaired

from .support import AGENT_ID
from .support_tv_samsung import FakeSamsungClient
from .test_tv_parked import (
    BEDROOM,
    COMMAND_ID,
    KITCHEN,
    LIVING,
    LIVING_HOST,
    NEW_HOST,
    Network,
    drive,
    id_of,
    network,
)

__all__ = ["network"]

POWER_OFF = "tv.power.off.v1"


class Client(FakeSamsungClient):
    """The channel of the TV at `host`: a key turns it off, unless the TV stays as it is."""

    def __init__(self, tvs: Tvs, host: str, token: str | None) -> None:
        super().__init__(token)
        self.tvs, self.host = tvs, host

    def open(self) -> object:
        opened = super().open()
        if self.tvs.refuses:
            raise UnauthorizedError("unauthorized")
        if self.tvs.renews:
            self.token = self.tvs.renews
        return opened

    def send_key(self, *args: Any, **kwargs: Any) -> None:
        super().send_key(*args, **kwargs)
        if self.tvs.obeys:
            tv, _power = self.tvs.network.at[self.host]
            self.tvs.network.put(tv, self.host, power="standby")


@dataclass
class Tvs:
    """Every Samsung client that was created: none means nothing was sent to any TV."""

    network: Network
    obeys: bool = True
    refuses: bool = False
    renews: str | None = None
    created: list[tuple[str, str | None, str]] = field(default_factory=list)
    clients: list[Client] = field(default_factory=list)

    def client(self, host: str, token: str | None, name: str) -> Client:
        self.created.append((host, token, name))
        self.clients.append(Client(self, host, token))
        return self.clients[-1]

    @property
    def keys(self) -> list[str]:
        return [client.host for client in self.clients for _key in client.keys]


@pytest.fixture
def tvs(network: Network, monkeypatch: pytest.MonkeyPatch) -> Tvs:
    async def info(host: str) -> dict[str, Any] | None:
        return await network.json(f"http://{host}:8001/api/v2/")

    fake = Tvs(network)
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", info)
    monkeypatch.setattr(tv_parked_off, "brief_client", fake.client)
    drive(BEDROOM, LIVING)
    network.put(BEDROOM)
    network.put(LIVING)
    return fake


def allow(
    secrets: FakeSecretStore,
    tv: Any,
    *,
    certificate: str | None = "cert",
    name: str | None = "UniOver",
) -> None:
    """The permission this PC keeps for a TV it drove."""
    tv_name = tv["tv_name"]
    identity = samsung_identity_of(tv["tv_id_hint"], tv["tv_mac"])
    save_samsung_token(secrets, tv_name, identity, f"token-{tv_name}", certificate)
    if name:
        secrets.set(samsung_client_name_key(tv_name), name)


def allow_phone(secrets: FakeSecretStore, tv: Any) -> None:
    permission = PhonePermission(
        name="Phone", token="token-phone", device="a phone", certificate="cert-phone"
    )
    keep_phone_permission(secrets, (), KeptPermission(id_of(tv), permission, False, "d1"))


def vault(secrets: FakeSecretStore) -> dict[str, str]:
    return dict(secrets._data)  # the whole vault is what must not change


class Pc:
    """A PC that drives the bedroom; what reaches the handler of that TV is only noted."""

    def __init__(self, secrets: FakeSecretStore, *, noted: bool = True) -> None:
        self.reached: list[str] = []
        self.clock = FakeClock()
        driven: dict[str, Any] = dict(BEDROOM)
        settings = Settings(**driven)
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock)
        setup = build_tv(settings, self.clock, FakeTransport(), envelopes, secrets)
        assert setup is not None
        self.setup = setup
        if noted:
            setup.handlers[POWER_OFF] = self._note
            tv_search.attach_discovery(setup, settings, self.clock, secrets)

    async def _note(self, command: Command) -> CommandResult:
        self.reached.append(command.type)
        return CommandResult(command.id, ResultStatus.OK)

    async def off(self, **body: Any) -> CommandResult:
        return await self.setup.handlers[POWER_OFF](Command(COMMAND_ID, POWER_OFF, body))


@asynccontextmanager
async def running(secrets: FakeSecretStore, *, noted: bool = True) -> AsyncIterator[Pc]:
    pc = Pc(secrets, noted=noted)
    try:
        yield pc
    finally:
        for close in pc.setup.closers:
            await close()
        await pc.setup.manager.aclose()


def outcome(result: CommandResult) -> tuple[ResultStatus, str | None]:
    return result.status, result.code


OFF = (ResultStatus.OK, "")
NO_PERMISSION = (ResultStatus.FAILED, "tv_permission_needed")


def failed(code: str) -> tuple[ResultStatus, str]:
    return ResultStatus.FAILED, code


@pytest.mark.parametrize("noted", [True, False])
async def test_only_the_named_tv_gets_one_power(tvs: Tvs, noted: bool) -> None:
    """The living room is asked while the PC drives the bedroom."""
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    allow(secrets, BEDROOM)
    async with running(secrets, noted=noted) as pc:
        before = vault(secrets)
        assert outcome(await pc.off(tvId=id_of(LIVING))) == OFF
        assert pc.reached == []
    assert tvs.created == [(LIVING_HOST, "token-living", "UniOver")]
    assert tvs.keys == [LIVING_HOST]
    assert tvs.clients[0].closes == 1
    assert vault(secrets) == before


@pytest.mark.parametrize(("power", "code"), [("off", "already_off"), ("standby", "already_off")])
async def test_a_tv_that_is_off_gets_no_channel(tvs: Tvs, power: str, code: str) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    tvs.network.put(LIVING, power=power)
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == failed(code)
    assert tvs.created == []


@pytest.mark.parametrize("missing", ["token", "certificate", "client name"])
async def test_without_a_whole_permission_nothing_is_sent(tvs: Tvs, missing: str) -> None:
    secrets = FakeSecretStore()
    allow(secrets, BEDROOM)
    if missing != "token":
        allow(
            secrets,
            LIVING,
            certificate=None if missing == "certificate" else "cert",
            name=None if missing == "client name" else "UniOver",
        )
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == NO_PERMISSION
    assert tvs.created == []
    assert tvs.network.asked == []


@pytest.mark.parametrize("where", ["samsung-permission:living", "samsung-permission:other"])
async def test_a_marked_permission_is_not_offered(tvs: Tvs, where: str) -> None:
    """The mark counts for the copies of the token under the other names of this PC too."""
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    if where.endswith("other"):
        drive(BEDROOM, {**KITCHEN, "tv_name": "other"}, {**LIVING, "tv_name": "unused"})
    secrets.set(f"{where}@duid-living", "needed")
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == NO_PERMISSION
    assert tvs.created == []


async def test_the_permission_of_the_phone_serves(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow_phone(secrets, LIVING)
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == OFF
    assert tvs.created == [(LIVING_HOST, "token-phone", "Phone")]
    assert tvs.keys == [LIVING_HOST]


async def test_another_tv_at_the_address_gets_nothing(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    tvs.network.put(KITCHEN, LIVING_HOST)
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == failed("offline")
    assert tvs.created == []


async def test_a_tv_that_moved_is_turned_off_where_it_is(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    tvs.network.put(KITCHEN, LIVING_HOST)
    tvs.network.moved(LIVING, NEW_HOST)
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == OFF
    assert tvs.keys == [NEW_HOST]


async def test_a_tv_off_the_network_is_offline(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    del tvs.network.at[LIVING_HOST]
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == failed("offline")
    assert tvs.created == []


async def test_an_unconfirmed_power_off_is_not_repeated(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    tvs.obeys = False
    async with running(secrets) as pc:
        for _ in range(2):
            assert outcome(await pc.off(tvId=id_of(LIVING))) == failed("uncertain")
    assert tvs.keys == [LIVING_HOST]


async def test_two_requests_at_once_send_one_key(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    tvs.obeys = False
    async with running(secrets) as pc:
        results = await asyncio.gather(*(pc.off(tvId=id_of(LIVING)) for _ in range(2)))
    assert [result.code for result in results] == ["uncertain", "uncertain"]
    assert tvs.keys == [LIVING_HOST]


async def test_a_session_that_takes_too_long_is_closed(
    tvs: Tvs, monkeypatch: pytest.MonkeyPatch
) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)

    async def stuck(_host: str) -> None:
        await asyncio.Event().wait()

    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", stuck)
    monkeypatch.setattr(tv_parked_off, "PARKED_OFF_SECONDS", 0.2)
    async with running(secrets) as pc:
        assert outcome(await pc.off(tvId=id_of(LIVING))) == failed("uncertain")
    assert tvs.keys == []
    assert [client.closes for client in tvs.clients] == [1]


@pytest.mark.parametrize("source", ["pc", "phone"])
async def test_a_refusal_is_asked_once_and_keeps_the_token(tvs: Tvs, source: str) -> None:
    secrets = FakeSecretStore()
    (allow if source == "pc" else allow_phone)(secrets, LIVING)
    tvs.refuses = True
    async with running(secrets) as pc:
        for _ in range(2):
            assert outcome(await pc.off(tvId=id_of(LIVING))) == NO_PERMISSION
    assert len(tvs.created) == 1
    assert tvs.keys == []
    assert tvs.clients[0].closes >= 1
    if source == "pc":
        assert secrets.get("samsung:living") == "token-living"
        assert secrets.get("samsung:living@duid-living") == "token-living"
        assert secrets.get("samsung-permission:living@duid-living")
    else:
        kept = read_phone_permission(secrets, id_of(LIVING))
        assert kept is not None
        assert (kept.permission.token, kept.mark is not None) == ("token-phone", True)


async def test_a_renewed_token_is_kept_for_that_tv_only(tvs: Tvs) -> None:
    secrets = FakeSecretStore()
    allow(secrets, LIVING)
    allow(secrets, BEDROOM)
    tvs.renews = "token-renewed"
    async with running(secrets) as pc:
        before = vault(secrets)
        assert outcome(await pc.off(tvId=id_of(LIVING))) == OFF
    after = vault(secrets)
    changed = {key for key in {*before, *after} if before.get(key) != after.get(key)}
    assert changed
    assert all("living" in key and after[key] == "token-renewed" for key in changed)


async def test_a_name_shared_with_the_driven_tv_leaves_its_slot(tvs: Tvs) -> None:
    living = {**LIVING, "tv_name": "bedroom"}
    drive(BEDROOM, living)
    secrets = FakeSecretStore()
    allow(secrets, living)
    allow(secrets, BEDROOM)
    tvs.refuses = True
    async with running(secrets) as pc:
        slot = {key: secrets.get(key) for key in ("samsung:bedroom", "samsung-owner:bedroom")}
        assert outcome(await pc.off(tvId=id_of(LIVING))) == NO_PERMISSION
        assert {key: secrets.get(key) for key in slot} == slot
        assert secrets.get("samsung-permission:bedroom") is None


async def test_an_unknown_tv_is_refused(tvs: Tvs) -> None:
    async with running(FakeSecretStore()) as pc:
        result = await pc.off(tvId="0123456789abcdef")
        assert outcome(result) == (ResultStatus.REJECTED, "tv_not_selected")
        assert pc.reached == []
    assert tvs.created == []


@pytest.mark.parametrize("body", [{}, {"tvId": id_of(BEDROOM)}])
async def test_the_tv_driven_now_goes_on_as_before(tvs: Tvs, body: dict[str, str]) -> None:
    async with running(FakeSecretStore()) as pc:
        assert outcome(await pc.off(**body)) == OFF
        assert pc.reached == [POWER_OFF]
    assert tvs.created == []


async def test_while_changing_tv_nothing_is_turned_off(
    tvs: Tvs, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scan() -> list[DiscoveredTv]:
        return [DiscoveredTv(LIVING_HOST, "samsung", ("duid-living",))]

    nearby = "uniover_agent.adapters.tv_nearby"
    monkeypatch.setattr(RuntimeFlagSignals, "request_restart", lambda _self: None)
    monkeypatch.setattr(f"{nearby}.find_tvs", scan)
    monkeypatch.setattr(f"{nearby}.scan_targets", lambda: [("192.168.0.5", 24)])
    monkeypatch.setattr(f"{nearby}.on_searched_network", lambda *_: True)
    async with running(FakeSecretStore()) as pc:
        discover = pc.setup.handlers["tv.discover.v1"]
        await discover(Command(COMMAND_ID, "tv.discover.v1", {"requestId": COMMAND_ID}))
        select = pc.setup.handlers["tv.select.v1"]
        chosen = await select(Command(COMMAND_ID, "tv.select.v1", {"tvId": id_of(LIVING)}))
        assert chosen.status is ResultStatus.OK
        assert outcome(await pc.off()) == failed("agent_stopping")
        assert pc.reached == []


async def test_a_parked_roku_has_no_such_command(tvs: Tvs) -> None:
    roku: Any = {**LIVING, "tv_kind": "roku"}
    drive(BEDROOM, roku)
    async with running(FakeSecretStore()) as pc:
        tv_id = opaque_id(DiscoveredTv(LIVING_HOST, "roku", ("duid-living",)))
        assert outcome(await pc.off(tvId=tv_id)) == failed("failed")
    assert tvs.created == []


def android_tv(
    monkeypatch: pytest.MonkeyPatch, *, paired: bool, refuses: bool = False
) -> tuple[str, list[FakeTvRemote], Callable[[], Awaitable[CommandResult]]]:
    tv: Any = {**LIVING, "tv_kind": "android"}
    drive(BEDROOM, tv)
    if paired:
        folder = tv_cert_dir("living")
        folder.mkdir(parents=True, exist_ok=True)
        for file in (CERT_FILE, KEY_FILE):
            (folder / file).write_text("made up", encoding="utf-8")
    remotes: list[FakeTvRemote] = []

    def create(*_args: Any) -> FakeTvRemote:
        remote = FakeTvRemote()

        def power(on: bool) -> None:
            for callback in remote._power:  # what the TV pushes
                callback(on)

        async def send_key(key: str, *_args: Any, **_kwargs: Any) -> None:
            remote.keys.append(key)
            power(False)

        remote.on_connect = lambda: power(True)
        remote.send_key = send_key  # type: ignore[method-assign]
        if refuses:
            remote.connect_errors = [TvNotPaired("refused")]
        remotes.append(remote)
        return remote

    async def is_at(_self: ParkedTvs, _host: str, _record: Any) -> bool:
        return True

    monkeypatch.setattr(tv_parked_off, "AndroidTvRemoteV2", create)
    monkeypatch.setattr(ParkedTvs, "_is_at", is_at)
    tv_id = opaque_id(DiscoveredTv(LIVING_HOST, "android", ("duid-living",)))

    async def ask() -> CommandResult:
        async with running(FakeSecretStore()) as pc:
            return await pc.off(tvId=tv_id)

    return tv_id, remotes, ask


async def test_a_parked_android_tv_is_turned_off_with_its_certificate(
    tvs: Tvs, monkeypatch: pytest.MonkeyPatch
) -> None:
    _tv_id, remotes, ask = android_tv(monkeypatch, paired=True)
    assert outcome(await ask()) == OFF
    assert [(remote.keys, remote.connected) for remote in remotes] == [(["POWER"], False)]


async def test_an_android_tv_without_its_certificate_gets_nothing(
    tvs: Tvs, monkeypatch: pytest.MonkeyPatch
) -> None:
    _tv_id, remotes, ask = android_tv(monkeypatch, paired=False)
    assert outcome(await ask()) == NO_PERMISSION
    assert remotes == []


async def test_an_android_tv_that_refuses_the_certificate_says_so(
    tvs: Tvs, monkeypatch: pytest.MonkeyPatch
) -> None:
    _tv_id, remotes, ask = android_tv(monkeypatch, paired=True, refuses=True)
    assert outcome(await ask()) == NO_PERMISSION
    assert [remote.keys for remote in remotes] == [[]]


def test_the_client_of_a_parked_tv_keeps_no_question_open() -> None:
    client = tv_samsung.brief_client("192.168.0.22", "token", "UniOver")
    assert getattr(client, "keep_pending", None) is False


async def test_the_target_waits_for_the_api_to_list_it(tvs: Tvs) -> None:
    async with running(FakeSecretStore()) as pc:
        assert "tv.power.off.target.v1" in pc.setup.capabilities
    assert "tv.power.off.target.v1" in API_LISTED_CAPABILITIES
