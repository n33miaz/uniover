"""Install and desktop setup cases for the prelogon installer."""

import json
import sys
from pathlib import Path

import pytest

from tests.support_presence_script import junction
from tests.support_unlock_step import _icacls
from tests.test_install_prelogon_script import (
    ADMINS,
    FIRST,
    OFF,
    ON,
    SECOND,
    SYSTEM,
    USERS,
    VPN,
    Pc,
    _open,
)
from uniover_agent.adapters import presence_elevation
from uniover_agent.core.pc.prelogon import PRELOGON_SID

pytest_plugins = ("tests.test_install_prelogon_script",)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")


def grants(path: Path) -> dict[str, int]:
    """Who has access, without the test account (it stands for Administrators)."""
    me = presence_elevation._current_user_sid()
    found: dict[str, int] = {}
    for sid, mask in presence_elevation._read_security(path).grants:
        if sid != me:
            found[sid] = found.get(sid, 0) | mask
    return found


# --- Install ---


def test_an_install_without_a_credential_finishes_off(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    assert pc.mode == OFF
    assert not pc.file.exists()
    service = pc.state["service"]
    assert service["account"] == r"NT AUTHORITY\LocalService"
    assert service["binary"] == f'"{pc.python}" -I -m uniover_agent.main prelogon-service'
    assert "sidtype UniOverPrelogon unrestricted" in service["settings"]
    assert "privs UniOverPrelogon SeChangeNotifyPrivilege" in service["settings"]
    assert "start" not in pc.calls
    assert not [call for call in pc.calls if call.startswith("sc config") and "auto" in call]


def test_an_install_with_a_credential_finishes_off_and_keeps_it(pc: Pc) -> None:
    assert pc.run("install", FIRST, ranges=VPN) == "ok"
    assert pc.mode == OFF
    assert pc.credential == FIRST
    data = json.loads(pc.file.read_bytes())
    assert (data["api_url"], data["agent_id"]) == ("https://api.example.com", "sala-pc")
    assert data["extra_ranges"] == [VPN]
    assert sorted(path.name for path in pc.data.iterdir()) == ["logs", "prelogon.json"]


def test_only_the_service_reads_the_file_and_writes_only_its_logs(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    writes = presence_elevation._WRITE_RIGHTS
    for path in (pc.data, pc.file, pc.data / "logs"):
        found = grants(path)
        assert set(found) == {ADMINS, SYSTEM, PRELOGON_SID}, path
        assert bool(found[PRELOGON_SID] & writes) is (path.name == "logs"), path


def test_an_install_closes_a_data_folder_that_was_left_open(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    _icacls(pc.data, "/grant", f"*{USERS}:(OI)(CI)(M)")
    assert USERS in grants(pc.data)
    assert pc.run("install", SECOND) == "ok"
    assert USERS not in grants(pc.data)
    assert USERS not in grants(pc.file)


def test_a_data_folder_that_is_a_link_is_refused(pc: Pc) -> None:
    elsewhere = pc.root / "elsewhere"
    elsewhere.mkdir()
    junction(pc.data, elsewhere)
    assert "e um link" in pc.run("install", FIRST)
    assert list(elsewhere.iterdir()) == []
    assert pc.state["service"] is None


@pytest.mark.parametrize("credential", ["", SECOND])
def test_a_reinstall_turns_the_mode_off(on: Pc, credential: str) -> None:
    assert on.run("install", credential) == "ok"
    assert on.mode == OFF
    # Without a new one the stored one stays: the API does not issue another over it.
    assert on.credential == (credential or FIRST)
    assert sorted(path.name for path in on.data.iterdir()) == ["logs", "prelogon.json"]


@pytest.mark.parametrize(
    "fail", ["sc sdset", "cim Change", "sc sidtype", "sc privs", "rule rename", "rule new"]
)
def test_a_failed_reinstall_restores_the_mode_and_the_credential(on: Pc, fail: str) -> None:
    before = on.snapshot
    assert on.run("install", SECOND, fail=fail).startswith("failed: failed on purpose")
    state, stored, names = on.snapshot
    assert (stored, names) == before[1:]
    assert on.mode == ON
    assert state["rule"] == before[0]["rule"]
    assert state["service"]["binary"] == before[0]["service"]["binary"]


def test_a_failed_reinstall_ignores_what_an_earlier_run_left_aside(on: Pc) -> None:
    stale = on.data / "prelogon.json.previous"
    stale.write_text("{}", "ascii")
    assert on.run("install", SECOND, fail="cim Change").startswith("failed: failed on purpose")
    assert on.credential == FIRST
    assert on.mode == ON


def test_a_refused_credential_leaves_no_copy_behind(on: Pc) -> None:
    before = on.snapshot
    assert "credencial" in on.run("install", SECOND, api="http://api.example.com")
    assert on.snapshot[1:] == before[1:]
    assert on.mode == ON


def test_a_reinstall_does_not_use_a_credential_left_half_way(on: Pc) -> None:
    (on.data / "prelogon.json.new").write_bytes(on.file.read_bytes())
    assert on.run("install") == "ok"
    assert sorted(path.name for path in on.data.iterdir()) == ["logs", "prelogon.json"]


def test_new_ranges_reach_the_stored_credential(on: Pc) -> None:
    assert on.run("install", ranges=VPN) == "ok"
    assert on.credential == FIRST
    assert json.loads(on.file.read_bytes())["extra_ranges"] == VPN.split(",")


def test_an_install_that_cannot_read_the_state_changes_nothing(on: Pc) -> None:
    before = on.snapshot
    assert on.run("install", SECOND, fail="rule read").startswith("failed: failed on purpose")
    assert on.snapshot == before
    assert not {"stop", "rule disable"} & set(on.calls)


def test_a_reinstall_is_closed_before_the_code_runs(on: Pc) -> None:
    before = on.snapshot
    assert on.run("install", SECOND, fail="python importa").startswith("failed: failed on purpose")
    first = next(i for i, call in enumerate(on.calls) if call.startswith("python"))
    assert {"stop", "rule disable"} <= set(on.calls[:first])
    assert on.snapshot == before


@pytest.mark.parametrize("fail", ["cim Create", "sc sidtype", "rule new"])
def test_a_failed_first_install_leaves_nothing(pc: Pc, fail: str) -> None:
    assert pc.run("install", FIRST, fail=fail).startswith("failed: failed on purpose")
    assert (pc.state["service"], pc.state["rule"]) == (None, None)
    assert not pc.data.exists()
    assert pc.python.exists()  # the folder belongs to the lock screen service
    assert "failed on purpose" in pc.log.read_text("utf-8")


@pytest.mark.parametrize(("action", "fail"), [("install", "!cim Change"), ("enable", "!start")])
def test_a_restore_that_fails_leaves_the_mode_off(on: Pc, action: str, fail: str) -> None:
    assert on.run(action, SECOND, fail=fail).startswith("failed: failed on purpose")
    assert on.mode == OFF
    assert "nao voltou por inteiro" in on.log.read_text("utf-8")


def _set_mode(pc: Pc, start: str, state: str, rule: bool) -> None:
    found = pc.state
    pc.change(
        service=found["service"] | {"start": start, "state": state},
        rule=found["rule"] | {"enabled": rule},
    )


@pytest.mark.parametrize(
    "mode",
    [
        ("Manual", "Stopped", False),
        ("Manual", "Stopped", True),
        ("Manual", "Running", False),
        ("Auto", "Stopped", False),
        ("Disabled", "Running", True),
        ON,
    ],
)
def test_a_failed_desktop_setup_returns_the_state_it_found(
    on: Pc, mode: tuple[str, str, bool]
) -> None:
    _set_mode(on, *mode)
    before = on.snapshot
    assert on.run("desktop update") == "failed: the desktop failed"
    closed = on.calls[: on.calls.index("desktop install")]
    assert {"rule disable", "sc config UniOverPrelogon start= disabled"} <= set(closed)
    assert on.mode == mode
    assert on.snapshot == before
    if mode == ("Manual", "Stopped", False):
        assert not {"start", "rule enable"} & set(on.calls)  # not even for a moment


def test_a_desktop_setup_that_cannot_close_the_access_returns_its_state(on: Pc) -> None:
    _set_mode(on, "Manual", "Running", False)
    before = on.snapshot
    fail = "sc config UniOverPrelogon start= disabled"
    assert on.run("desktop update", fail=f"!{fail}").startswith("failed: ")
    assert "desktop install" not in on.calls
    assert on.snapshot == before


def test_a_state_that_cannot_be_read_stops_the_desktop_setup(on: Pc) -> None:
    before = on.snapshot
    assert on.run("desktop update", fail="rule read").startswith("failed: failed on purpose")
    assert on.snapshot == before
    assert on.calls == ["script disable"]


@pytest.mark.parametrize("spoil", ["lock", "program"])
def test_a_failed_desktop_setup_does_not_open_what_it_cannot_trust(on: Pc, spoil: str) -> None:
    if spoil == "lock":
        on.lock.unlink()
    else:
        _open(on.shared / "app", "M")
    assert on.run("desktop update") == "failed: the desktop failed"
    assert on.mode == OFF


def test_a_failed_return_leaves_the_access_off(on: Pc) -> None:
    assert on.run("desktop update", fail="!start") == "failed: the desktop failed"
    assert on.mode == OFF
    assert "nao voltou por inteiro" in on.log.read_text("utf-8")
