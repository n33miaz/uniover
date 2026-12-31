"""Failure contracts of the Authenticode check; Windows trust libraries are faked."""

import ctypes
import sys
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters.android_signature import ProvisionError, verify_google_signature

_ADB = Path("adb.exe")
_VERIFY = 1
_CLOSE = 2


class _Trust:
    """Stands in for `wintrust` and `crypt32`, recording each state action sent to the verifier."""

    def __init__(self, **answers: Any) -> None:
        self.actions: list[int] = []
        self.files: list[str] = []
        self.libraries: list[str] = []
        status: int = answers.get("status", 0)
        provider: int | None = answers.get("provider", 11)
        signer: int | None = answers.get("signer", 22)
        has_cert: bool = answers.get("cert", True)
        organization: str = answers.get("organization", "Google LLC")
        read_error: OSError | None = answers.get("read_error")

        def verify(_window: None, _action: Any, data_ref: Any) -> int:
            data = data_ref._obj
            self.actions.append(data.state_action)
            self.files.append(data.file.contents.file_path)
            return status if data.state_action == _VERIFY else 0

        def provider_data(_state: Any) -> int | None:
            if read_error is not None:
                raise read_error
            return provider

        def signer_of(*_args: Any) -> int | None:
            return signer

        def cert_of(*_args: Any) -> SimpleNamespace | None:
            return SimpleNamespace(contents=SimpleNamespace(cert=33)) if has_cert else None

        def name_of(*args: Any) -> int:
            args[4].value = organization
            return len(organization) + 1

        self._libraries: dict[str, SimpleNamespace] = {
            "wintrust": SimpleNamespace(
                WinVerifyTrust=verify,
                WTHelperProvDataFromStateData=provider_data,
                WTHelperGetProvSignerFromChain=signer_of,
                WTHelperGetProvCertFromChain=cert_of,
            ),
            "crypt32": SimpleNamespace(CertGetNameStringW=name_of),
        }

    def load(self, name: str) -> SimpleNamespace:
        self.libraries.append(name)
        return self._libraries[name]


Install = Callable[[_Trust], _Trust]


@pytest.fixture
def install(monkeypatch: pytest.MonkeyPatch) -> Install:
    def _install(trust: _Trust) -> _Trust:
        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(ctypes, "WinDLL", trust.load, raising=False)
        return trust

    return _install


@pytest.mark.parametrize("platform", ["linux", "darwin", "cygwin"])
def test_other_systems_are_refused_before_any_library_is_loaded(
    monkeypatch: pytest.MonkeyPatch, platform: str
) -> None:
    trust = _Trust()
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(ctypes, "WinDLL", trust.load, raising=False)

    with pytest.raises(ProvisionError) as raised:
        verify_google_signature(_ADB)

    assert raised.value.reason == "a assinatura do adb só pode ser conferida no Windows"
    assert trust.libraries == []


def test_a_google_signature_is_accepted_and_the_state_is_closed(install: Install) -> None:
    trust = install(_Trust())

    verify_google_signature(_ADB)

    assert trust.actions == [_VERIFY, _CLOSE]
    assert trust.files == [str(_ADB), str(_ADB)]


@pytest.mark.parametrize(
    "organization", ["", "Google", "google llc", "Google LLC ", "Example Corp"]
)
def test_any_other_organization_is_refused(install: Install, organization: str) -> None:
    trust = install(_Trust(organization=organization))

    with pytest.raises(ProvisionError) as raised:
        verify_google_signature(_ADB)

    assert raised.value.reason == "o adb baixado não está assinado pela Google"
    assert trust.actions == [_VERIFY, _CLOSE]


@pytest.mark.parametrize(
    ("status", "code"),
    [(1, "0x00000001"), (-2146762496, "0x800B0100"), (-2146869232, "0x80096010")],
)
def test_an_invalid_signature_reports_the_unsigned_status_code(
    install: Install, status: int, code: str
) -> None:
    trust = install(_Trust(status=status))

    with pytest.raises(ProvisionError) as raised:
        verify_google_signature(_ADB)

    assert raised.value.reason == f"assinatura do adb inválida (código {code})"
    assert str(raised.value) == raised.value.reason
    assert trust.actions == [_VERIFY, _CLOSE]


@pytest.mark.parametrize(
    "trust",
    [
        pytest.param({"provider": None}, id="no-provider-data"),
        pytest.param({"signer": None}, id="no-signer"),
        pytest.param({"cert": False}, id="no-certificate"),
    ],
)
def test_an_unreadable_signer_is_refused_and_the_state_is_closed(
    install: Install, trust: dict[str, Any]
) -> None:
    fake = install(_Trust(**trust))

    with pytest.raises(ProvisionError) as raised:
        verify_google_signature(_ADB)

    assert raised.value.reason == "não foi possível ler quem assinou o adb"
    assert fake.actions == [_VERIFY, _CLOSE]


def test_an_os_failure_while_reading_the_signer_propagates_after_closing(
    install: Install,
) -> None:
    failure = OSError("access violation")
    trust = install(_Trust(read_error=failure))

    with pytest.raises(OSError, match="access violation") as raised:
        verify_google_signature(_ADB)

    assert raised.value is failure
    assert trust.actions == [_VERIFY, _CLOSE]


def test_a_missing_trust_library_is_not_treated_as_a_valid_signature(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def missing(_name: str) -> None:
        raise FileNotFoundError("wintrust")

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "WinDLL", missing, raising=False)

    with pytest.raises(FileNotFoundError, match="wintrust"):
        verify_google_signature(_ADB)
