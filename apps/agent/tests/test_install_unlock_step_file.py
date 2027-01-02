"""The step writes `unlock.json`: its content, its access list and the values it refuses."""

import base64
import json
import sys

import pytest

from uniover_agent.adapters import presence_elevation

from .support_unlock_step import (
    ADMINS,
    DEVICE,
    KEY,
    NEXT_KEY,
    OLD,
    SYSTEM,
    USERS,
    WEAK_KEY,
    Pc,
    _icacls,
    _refusal,
    _security_as_admin,
    _users_masks,
    _write_with_old_access,
    pc_fixture,  # noqa: F401 - the `pc` fixture
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")


def test_the_harness_reads_accents_whatever_the_python_encoding_is(pc: Pc) -> None:
    assert pc.run("accent") == "failed: não"


def test_the_step_writes_a_file_the_helper_loads_and_only_admins_open(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert pc.run("set", "Sala do João", (KEY, NEXT_KEY)) == "ok"
    assert json.loads(pc.file.read_bytes()) == {"device": "Sala do João", "keys": [KEY, NEXT_KEY]}
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start"]
    log = (pc.data / "logs" / "desktop-helper.log").read_text(encoding="utf-8")
    assert "ajudante no ar" in log
    assert "unlock.json" not in log
    assert {sid for sid, _mask in _security_as_admin(pc.file).grants} == {ADMINS, SYSTEM}
    assert _refusal(pc, monkeypatch) is None


def test_the_real_file_belongs_to_admins_and_is_closed_to_users(pc: Pc) -> None:
    pc.run("none")
    assert "sddl:O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)" in pc.calls


@pytest.mark.parametrize("right", ["W", "AD", "D", "WDAC", "WO", "M"])
def test_the_guard_refuses_the_file_once_users_can_change_it(
    pc: Pc, monkeypatch: pytest.MonkeyPatch, right: str
) -> None:
    assert pc.run("set") == "ok"
    _icacls(pc.file, "/grant", f"*{USERS}:({right})")
    assert _refusal(pc, monkeypatch) is not None


@pytest.mark.parametrize(
    ("device", "keys"),
    [
        ("", (KEY,)),
        ("é" * 128, (KEY,)),
        ("lone-surrogate", (KEY,)),
        (DEVICE, ()),
        (DEVICE, (KEY, NEXT_KEY, KEY)),
        (DEVICE, (base64.b64encode(bytes(31)).decode(),)),
        (DEVICE, (KEY, WEAK_KEY)),
        (DEVICE, ("A" * 64 * 1024,)),
    ],
    ids=["empty", "256-bytes", "surrogate", "no-key", "3-keys", "31-bytes", "weak", "64-kib"],
)
def test_values_the_helper_would_refuse_change_nothing(
    pc: Pc, device: str, keys: tuple[str, ...]
) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", device, keys)
    assert result.startswith("failed: a protecao pedida para a tela de bloqueio NAO esta ligada")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == []


def test_a_device_of_255_bytes_is_accepted(pc: Pc) -> None:
    assert pc.run("set", "a" * 255) == "ok"


@pytest.mark.parametrize("fail", ["not-elevated", "no-service"])
def test_without_elevation_or_the_service_nothing_is_touched(pc: Pc, fail: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", keys=(NEXT_KEY,), fail=fail)
    assert "NAO esta ligada" in result
    assert result.endswith("nada mudou")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == []


def test_rotating_the_keys_swaps_the_file_in_one_step(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("set", keys=(NEXT_KEY, KEY)) == "ok"
    assert "old file still there: True" in pc.calls
    assert json.loads(pc.file.read_bytes())["keys"] == [NEXT_KEY, KEY]
    assert _users_masks(pc.file) == []
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start"]


def test_the_sign_in_access_is_a_field_of_the_same_protected_file(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert pc.run("access") == "ok"
    lock = {"device": DEVICE, "keys": [KEY]}
    assert json.loads(pc.file.read_bytes()) == {**lock, "prelogon": True}
    assert "access opens: Running" in pc.calls
    assert _refusal(pc, monkeypatch) is None
    assert pc.run("access-off") == "ok"
    assert json.loads(pc.file.read_bytes()) == lock
    assert pc.services == ["stop", "start"]
    assert _refusal(pc, monkeypatch) is None
    assert {sid for sid, _mask in _security_as_admin(pc.file).grants} == {ADMINS, SYSTEM}
    assert pc.run("access-off") == "ok"
    assert pc.services == []
    assert pc.names == {"logs", "unlock.json"}


def test_an_access_that_fails_brings_back_the_very_same_file(pc: Pc) -> None:
    assert pc.run("set") == "ok"
    before = (pc.file.stat().st_ino, presence_elevation._read_security(pc.file))
    result = pc.run("access", keys=(NEXT_KEY,), fail="access")
    assert result.startswith("failed: o acesso antes do logon NAO foi ligado: the access failed")
    assert json.loads(pc.file.read_bytes()) == {"device": DEVICE, "keys": [KEY]}
    assert (pc.file.stat().st_ino, presence_elevation._read_security(pc.file)) == before
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start", "stop", "start"]


def test_the_field_never_leaves_a_file_that_others_can_change(pc: Pc) -> None:
    _write_with_old_access(pc.file, users="M")
    on = json.dumps({"device": DEVICE, "keys": [KEY], "prelogon": True})
    pc.file.write_text(on, encoding="ascii")
    assert pc.run("access-off").startswith("failed: ")
    assert pc.file.read_text(encoding="ascii") == on
    assert _users_masks(pc.file)
