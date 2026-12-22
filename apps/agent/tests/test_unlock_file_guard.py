"""Who may write the pinned keys file: only SYSTEM and Administrators, or it is refused."""

import subprocess
import sys
from pathlib import Path

import pytest

from uniover_agent.adapters import presence_elevation
from uniover_agent.adapters.file_guard_windows import AdminFileGuard
from uniover_agent.adapters.presence_elevation import PathSecurity

ADMINS = "S-1-5-32-544"
SYSTEM = "S-1-5-18"
USERS = "S-1-5-32-545"
USER = "S-1-5-21-1-2-3-1001"
FULL = 0x1F01FF
READ_EXECUTE = 0x1200A9
CLOSED = ((ADMINS, FULL), (SYSTEM, FULL))


def _refusal(monkeypatch: pytest.MonkeyPatch, security: PathSecurity) -> str | None:
    monkeypatch.setattr(presence_elevation, "_read_security", lambda _path: security)
    return AdminFileGuard().refusal(Path("unlock.json"))


@pytest.mark.parametrize("owner", [ADMINS, SYSTEM], ids=["admins", "system"])
def test_a_file_only_the_system_and_admins_write_is_accepted(
    monkeypatch: pytest.MonkeyPatch, owner: str
) -> None:
    security = PathSecurity(False, owner, (*CLOSED, (USERS, READ_EXECUTE)))
    assert _refusal(monkeypatch, security) is None


@pytest.mark.parametrize(
    "right",
    [0x2, 0x4, 0x10, 0x10000, 0x40000, 0x80000, 0x10000000, 0x40000000],
    ids=[
        "write-data",
        "append",
        "write-ea",
        "delete",
        "write-dac",
        "write-owner",
        "generic-all",
        "generic-write",
    ],
)
def test_a_file_another_account_can_change_is_refused(
    monkeypatch: pytest.MonkeyPatch, right: int
) -> None:
    refusal = _refusal(monkeypatch, PathSecurity(False, ADMINS, (*CLOSED, (USERS, right))))
    assert refusal is not None
    assert USERS in refusal


def test_a_file_another_account_owns_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    refusal = _refusal(monkeypatch, PathSecurity(False, USER, CLOSED))
    assert refusal is not None
    assert USER in refusal


def test_a_link_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refusal(monkeypatch, PathSecurity(True, ADMINS, CLOSED)) is not None


@pytest.mark.skipif(sys.platform != "win32", reason="real access lists only exist on Windows")
def test_a_file_created_by_this_account_is_refused_by_its_real_access_list(tmp_path: Path) -> None:
    file = tmp_path / "unlock.json"
    file.write_text("{}", encoding="utf-8")
    grant = ["icacls", str(file), "/grant", f"*{USERS}:(M)"]
    subprocess.run(grant, check=True, capture_output=True)  # noqa: S603 - fixed command, own file
    assert AdminFileGuard().refusal(file) is not None
