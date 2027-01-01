"""A new pairing, maybe of another account, never keeps the permission of the files before it."""

import tomllib
from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakePairingClient, FakeSecretStore
from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.adapters.pc_files_grant import (
    DEVICES_FILE,
    MANAGER_DEVICES_FILE,
    FilesGrantFile,
)
from uniover_agent.composition import pairing
from uniover_agent.config import Settings
from uniover_agent.ports import PairingTicket, PollApproved
from uniover_agent.ports.pc_devices import ORIGIN_GRANT, DeviceRecord

SITE = "https://api.example.test"
TICKET = PairingTicket("id", "segredo", "BCDF-GHJK", expires_in=600, interval=5)
GRANTED = DeviceRecord("approved", "A", 200.0, ORIGIN_GRANT)
ASKED = DeviceRecord("approved", "B", 200.0)


class Home:
    def __init__(self, base: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("UNIOVER_HOME", str(base))
        self.config = base / "config" / "agent.toml"
        self.page = base / "conectar.html"
        self.file = FilesGrantFile(base)
        self.runtime = base / "runtime"
        self.store = FakeSecretStore()
        client = FakePairingClient(TICKET, [PollApproved("pc-2", "uo_dev_x", "PC")])
        monkeypatch.setattr(pairing, "HttpPairingClient", lambda _: client)
        monkeypatch.setattr(pairing, "config_path", lambda: self.config)
        monkeypatch.setattr(pairing, "connection_page_path", lambda: self.page)
        # The pairing of the account before, with both lists used.
        self.file.write("on", "installation", api_url=SITE, agent_id="pc-1", at=100.0)
        for name in (DEVICES_FILE, MANAGER_DEVICES_FILE):
            JsonDeviceStore(self.runtime / name).save({"a": GRANTED, "b": ASKED})

    async def pair(self, *, if_needed: bool = False) -> int:
        return await pairing.pair(
            Settings(api_url=SITE, agent_id="pc-1"),
            lambda: self.store,
            "PC",
            no_browser=True,
            if_needed=if_needed,
        )

    def records(self) -> list[dict[str, DeviceRecord]]:
        names = (DEVICES_FILE, MANAGER_DEVICES_FILE)
        return [JsonDeviceStore(self.runtime / name).load() for name in names]


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Home:
    return Home(tmp_path, monkeypatch)


async def test_pairing_again_with_another_account_takes_the_grant_and_its_devices(
    home: Home,
) -> None:
    assert await home.pair() == 0
    grant = home.file.read()
    assert grant is not None
    assert (grant.state, grant.how, grant.agent_id) == ("ask", "pairing", "pc-2")
    assert home.records() == [{"b": ASKED}] * 2
    assert tomllib.loads(home.config.read_text(encoding="utf-8"))["agent_id"] == "pc-2"


@pytest.mark.parametrize("what", ["grant", "devices"])
async def test_a_pairing_that_cannot_take_them_fails_and_is_not_saved(
    home: Home, what: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise PermissionError("held by C:\\secret")

    method = "write" if what == "grant" else "forget_devices"
    monkeypatch.setattr(FilesGrantFile, method, refuse)
    assert await home.pair() != 0
    assert not home.config.exists()
    said = capsys.readouterr().err
    assert "Falha no pareamento" in said
    assert "secret" not in said


async def test_a_pc_already_paired_keeps_its_grant(home: Home) -> None:
    home.store.set("pc-1", "token")
    before = home.file.read()
    assert await home.pair(if_needed=True) == 0
    assert home.file.read() == before
    assert home.records() == [{"a": GRANTED, "b": ASKED}] * 2
