"""The BitLocker startup method: what the status summary says, and nothing private around it."""

import logging
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import bitlocker

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="reads the Windows registry")

ENGLISH = """BitLocker Drive Encryption: Configuration Tool version 10.0.26100
Volume C: [Private Label]
[OS Volume]
    BitLocker Version:    2.0
    Protection Status:    Protection {state}
    Lock Status:          Unlocked
    Identification Field: private-field
    Key Protectors:{protectors}
"""
PORTUGUESE = """Volume C: [Rótulo]
[Volume do SO]
    Versão do BitLocker:       2.0
    Status de Proteção:        Proteção {state}
    Status do Bloqueio:        Desbloqueado
    Protetores de Chave:{protectors}
"""


def summary(*protectors: str, state: str = "On", text: str = ENGLISH) -> str:
    listed = "".join(f"\n        {name}" for name in protectors) or "       None Found"
    return text.format(state=state, protectors=listed)


@pytest.mark.parametrize(
    ("protectors", "expected"),
    [
        (("TPM",), "none"),
        (("TPM", "Numerical Password"), "none"),
        (("TPM And PIN", "Numerical Password"), "pin"),
        (("TPM And PIN And Startup Key",), "pin"),
        (("Password", "Numerical Password"), "password"),
        (("TPM And Startup Key",), "usb"),
        (("External Key", "Numerical Password"), "usb"),
        (("Password", "External Key"), "unknown"),
        (("Something New",), "unknown"),
        (("Numerical Password",), "unknown"),
    ],
)
def test_names_the_startup_method(protectors: tuple[str, ...], expected: str) -> None:
    assert bitlocker.classify(summary(*protectors)) == expected


@pytest.mark.parametrize(
    ("protector", "expected"),
    [
        ("TPM", "none"),
        ("TPM e PIN", "pin"),
        ("TPM e PIN e Chave de Inicialização", "pin"),
        ("Senha", "password"),
        ("TPM e Chave de Inicialização", "usb"),
        ("Chave Externa", "usb"),
    ],
)
def test_reads_a_windows_in_portuguese(protector: str, expected: str) -> None:
    text = summary(protector, "Senha Numérica", state="Ativada", text=PORTUGUESE)
    assert bitlocker.classify(text) == expected


@pytest.mark.parametrize("state", ["Off", "Off (1 reboots left)"])
def test_without_protection_nothing_is_asked(state: str) -> None:
    assert bitlocker.classify(summary(state=state)) == "none"
    assert bitlocker.classify(summary("TPM And PIN", state=state)) == "none"


@pytest.mark.parametrize("text", ["", "ERROR: access denied", summary("TPM", state="Unknown")])
def test_what_cannot_be_read_is_unknown(text: str) -> None:
    assert bitlocker.classify(text) == "unknown"


def _answer(monkeypatch: pytest.MonkeyPatch, code: int, output: bytes) -> list[list[Any]]:
    calls: list[list[Any]] = []

    def run(command: list[Any], **_: Any) -> SimpleNamespace:
        calls.append(command)
        return SimpleNamespace(returncode=code, stdout=output)

    monkeypatch.setattr(subprocess, "run", run)
    return calls


@windows_only
@pytest.mark.parametrize("encoding", ["utf-8", "cp850", "cp1252"])
def test_asks_only_for_the_status_of_the_os_volume(
    monkeypatch: pytest.MonkeyPatch, encoding: str
) -> None:
    # The volume of the system, wherever Python itself is installed.
    monkeypatch.setenv("SystemRoot", r"E:\Windows")
    text = summary("TPM And PIN")
    calls = _answer(monkeypatch, 0, text.encode(encoding))
    assert bitlocker.detect() == "pin"
    # `-protectors -get` would print the IDs and the recovery password.
    assert calls[0] == [r"E:\Windows\System32\manage-bde.exe", "-status", "E:"]


@windows_only
def test_a_failed_reading_is_unknown(monkeypatch: pytest.MonkeyPatch) -> None:
    _answer(monkeypatch, 1, summary("TPM And PIN").encode())
    assert bitlocker.detect() == "unknown"

    def broken(*_: Any, **__: Any) -> None:
        raise subprocess.TimeoutExpired("manage-bde", 10)

    monkeypatch.setattr(subprocess, "run", broken)
    assert bitlocker.detect() == "unknown"


class Registry:
    """One value, in place of the key of the service."""

    HKEY_LOCAL_MACHINE = KEY_SET_VALUE = REG_SZ = 1

    def __init__(self) -> None:
        self.value: str | None = None
        self.written: list[str] = []

    def OpenKey(self, *_: Any) -> Registry:  # noqa: N802 - the name in `winreg`
        return self

    def __enter__(self) -> Registry:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def SetValueEx(self, _key: Any, _name: str, _: int, _kind: int, value: str) -> None:  # noqa: N802
        self.value = value
        self.written.append(value)

    def QueryValueEx(self, _key: Any, _name: str) -> tuple[str, int]:  # noqa: N802
        if self.value is None:
            raise FileNotFoundError
        return self.value, self.REG_SZ


@pytest.fixture
def registry(monkeypatch: pytest.MonkeyPatch) -> Registry:
    fake = Registry()
    monkeypatch.setitem(sys.modules, "winreg", fake)
    return fake


@windows_only
def test_only_the_method_leaves_the_service(
    monkeypatch: pytest.MonkeyPatch, registry: Registry, caplog: pytest.LogCaptureFixture
) -> None:
    secret = "{8A4F0C11-1111-2222-3333-444455556666}"
    password = "111111-222222-333333"
    readings = [summary("TPM"), summary("TPM And PIN"), summary("TPM And PIN")]
    readings = [text.replace("private-field", f"{secret} {password}") for text in readings]
    stop = threading.Event()

    def run(*_: Any, **__: Any) -> SimpleNamespace:
        text = readings.pop(0)
        if not readings:
            stop.set()
        return SimpleNamespace(returncode=0, stdout=text.encode())

    monkeypatch.setattr(subprocess, "run", run)
    with caplog.at_level(logging.DEBUG):
        bitlocker.monitor(stop, interval=0)

    assert [value.split(" ")[1] for value in registry.written] == ["none", "pin", "pin"]
    # A line for each change, and none for a reading that repeats.
    assert [record.getMessage() for record in caplog.records] == [
        "BitLocker startup method: none",
        "BitLocker startup method: pin",
    ]
    assert bitlocker.reported() == "pin"
    left = " ".join(registry.written) + caplog.text
    assert secret not in left
    assert password not in left
    assert "Private Label" not in left


@windows_only
@pytest.mark.parametrize(
    "value",
    [None, "", "pin", "now pin", "{now} 111111-222222", "{old} pin", "{future} pin"],
)
def test_a_value_that_is_missing_old_or_foreign_is_unknown(
    registry: Registry, value: str | None
) -> None:
    now = int(time.time())
    registry.value = value and value.format(now=now, old=now - 3600, future=now + 3600)
    assert bitlocker.reported() == "unknown"


def test_outside_windows_nothing_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bitlocker, "os", SimpleNamespace(name="posix"))
    assert bitlocker.detect() == "unknown"
    assert bitlocker.reported() == "unknown"
    bitlocker.monitor(threading.Event())
