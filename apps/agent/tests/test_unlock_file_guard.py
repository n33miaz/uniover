"""Who may write the pinned keys file: only SYSTEM and Administrators, or it is refused."""

import os
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from uniover_agent.adapters import presence_elevation
from uniover_agent.adapters.file_guard_windows import AdminFileGuard
from uniover_agent.adapters.presence_elevation import PathSecurity

ADMINS = "S-1-5-32-544"
SYSTEM = "S-1-5-18"
USERS = "S-1-5-32-545"
AUTHENTICATED = "S-1-5-11"
USER = "S-1-5-21-1-2-3-1001"
FULL = 0x1F01FF
READ_EXECUTE = 0x1200A9
CLOSED = ((ADMINS, FULL), (SYSTEM, FULL))
SAFE = PathSecurity(False, ADMINS, CLOSED)
TRUSTED_INSTALLER = presence_elevation._TRUSTED_INSTALLER
# <root>/ProgramData/UniOver/desktop/unlock.json
FILE = Path(os.path.abspath("/ProgramData/UniOver/desktop/unlock.json"))
FOLDER, PARENT, PROGRAM_DATA, ROOT = FILE.parents
# A normal Windows: anyone may create in these two, nobody may swap what is already there.
NORMAL = {
    ROOT: PathSecurity(
        False, TRUSTED_INSTALLER, (*CLOSED, (USERS, READ_EXECUTE), (AUTHENTICATED, 0x4))
    ),
    PROGRAM_DATA: PathSecurity(
        False, SYSTEM, (*CLOSED, (USERS, READ_EXECUTE), (USERS, 0x2 | 0x4 | 0x10 | 0x100))
    ),
}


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


def _reader(changes: dict[Path, PathSecurity]) -> Callable[[Path], PathSecurity]:
    known = {**NORMAL, **changes}
    return lambda path: known.get(path, SAFE)


def _chain_refusal(
    monkeypatch: pytest.MonkeyPatch, changes: dict[Path, PathSecurity]
) -> str | None:
    monkeypatch.setattr(presence_elevation, "_read_security", _reader(changes))
    return AdminFileGuard().refusal(FILE)


def test_the_folders_of_a_normal_windows_are_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _chain_refusal(monkeypatch, {}) is None


@pytest.mark.parametrize("right", [0x2, 0x4, 0x10, 0x40, 0x10000, 0x40000, 0x80000, 0x10000000])
def test_a_folder_another_account_can_write_is_refused(
    monkeypatch: pytest.MonkeyPatch, right: int
) -> None:
    security = PathSecurity(False, ADMINS, (*CLOSED, (USERS, right)))
    refusal = _chain_refusal(monkeypatch, {FOLDER: security})
    assert refusal is not None
    assert f"'{FOLDER}'" in refusal


@pytest.mark.parametrize("path", [PARENT, PROGRAM_DATA, ROOT], ids=["parent", "data", "root"])
@pytest.mark.parametrize("right", [0x40, 0x10000, 0x40000, 0x80000, 0x10000000, 0x40000000])
def test_a_folder_above_another_account_can_swap_is_refused(
    monkeypatch: pytest.MonkeyPatch, path: Path, right: int
) -> None:
    security = PathSecurity(False, SYSTEM, (*CLOSED, (USERS, right)))
    refusal = _chain_refusal(monkeypatch, {path: security})
    assert refusal is not None
    assert f"'{path}'" in refusal


@pytest.mark.parametrize("path", [FOLDER, PARENT, PROGRAM_DATA, ROOT])
@pytest.mark.parametrize(
    "security",
    [PathSecurity(True, ADMINS, CLOSED), PathSecurity(False, USER, CLOSED)],
    ids=["link", "owner"],
)
def test_a_folder_that_is_a_link_or_of_another_account_is_refused(
    monkeypatch: pytest.MonkeyPatch, path: Path, security: PathSecurity
) -> None:
    refusal = _chain_refusal(monkeypatch, {path: security})
    assert refusal is not None
    assert f"'{path}'" in refusal


@pytest.mark.parametrize(
    "sid", ["S-1-15-2-1", "S-1-15-3-1024-1-2-3"], ids=["package", "capability"]
)
@pytest.mark.parametrize("path", [FILE, FOLDER, PARENT, PROGRAM_DATA, ROOT])
def test_an_app_identifier_that_can_change_a_level_is_refused(
    monkeypatch: pytest.MonkeyPatch, path: Path, sid: str
) -> None:
    security = PathSecurity(False, SYSTEM, (*CLOSED, (sid, 0x10000)))
    refusal = _chain_refusal(monkeypatch, {path: security})
    assert refusal is not None
    assert sid in refusal


@pytest.mark.parametrize("path", [FILE, FOLDER], ids=["file", "folder"])
def test_the_trusted_installer_only_counts_above_the_folder(
    monkeypatch: pytest.MonkeyPatch, path: Path
) -> None:
    security = PathSecurity(False, TRUSTED_INSTALLER, CLOSED)
    assert _chain_refusal(monkeypatch, {path: security}) is not None


def test_a_folder_whose_access_list_cannot_be_read_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def read(path: Path) -> PathSecurity:
        if path == PARENT:
            raise PermissionError(5, "denied")
        return SAFE

    monkeypatch.setattr(presence_elevation, "_read_security", read)
    with pytest.raises(PermissionError):
        AdminFileGuard().refusal(FILE)


@pytest.mark.skipif(sys.platform != "win32", reason="real access lists only exist on Windows")
def test_the_real_drive_and_program_data_are_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    # Read only: nothing is created; only the two UniOver levels, which may not exist, are fake.
    file = Path(os.environ["ProgramData"]) / "UniOver" / "desktop" / "unlock.json"
    real, asked = presence_elevation._read_security, []

    def read(path: Path) -> PathSecurity:
        if path in (file, file.parent, file.parents[1]):
            return SAFE
        asked.append(path)
        return real(path)

    monkeypatch.setattr(presence_elevation, "_read_security", read)
    assert AdminFileGuard().refusal(file) is None
    assert asked == list(file.parents)[2:]
    assert len(asked) >= 2


@pytest.mark.skipif(sys.platform != "win32", reason="real access lists only exist on Windows")
def test_a_file_created_by_this_account_is_refused_by_its_real_access_list(tmp_path: Path) -> None:
    file = tmp_path / "unlock.json"
    file.write_text("{}", encoding="utf-8")
    grant = ["icacls", str(file), "/grant", f"*{USERS}:(M)"]
    subprocess.run(grant, check=True, capture_output=True)  # noqa: S603 - fixed command, own file
    assert AdminFileGuard().refusal(file) is not None
