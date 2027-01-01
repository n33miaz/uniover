import logging
from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import (
    GATE_ADDRESS_CHANGED,
    GATE_DEVICE_CHANGED,
    GATE_KEY_CHANGED,
    GATE_MAC_UNKNOWN,
    GATE_NEVER,
    GATE_OTHER,
    GATE_TV_REFUSED,
    GATE_UNPROVEN,
    KEY_FILE,
    NEEDS_USER,
    VERIFIED,
)

from .support_adb_authorization import (
    ENDPOINT,
    MAC,
    OTHER_ENDPOINT,
    OTHER_MAC,
    Setup,
    granted_record,
    make_setup,
    pem,
)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return make_setup(tmp_path)


# --- perguntas de identidade -----------------------------------------------------------------


def test_verified_for_needs_every_condition(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    assert auth.verified_for(MAC) is True
    assert auth.verified_for(OTHER_MAC) is False
    assert auth.verified_for(None) is False
    assert auth.verified_for("") is False
    assert setup.auth(OTHER_ENDPOINT).verified_for(MAC) is False
    setup.write_key(pem("outra-chave"))
    assert auth.verified_for(MAC) is False
    (setup.android / KEY_FILE).unlink()
    assert auth.verified_for(MAC) is False


def test_verified_for_is_false_when_the_record_has_no_mac(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED, mac="")
    assert auth.verified_for(MAC) is False
    assert auth.verified_for("") is False


def test_keeps_channel_needs_the_expiry_switched_off(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    assert auth.keeps_channel(MAC) is False
    auth.mark_timeout_disabled()
    assert auth.keeps_channel(MAC) is True
    assert auth.keeps_channel(OTHER_MAC) is False
    assert auth.keeps_channel(None) is False


def test_keeps_channel_is_false_for_a_granted_record_even_with_the_expiry_off(
    setup: Setup,
) -> None:
    auth = granted_record(setup, timeout_disabled=True)
    assert auth.keeps_channel(MAC) is False


@pytest.mark.parametrize(
    ("record_mac", "mac", "expected"),
    [
        (MAC, MAC, True),
        (MAC, None, True),
        (MAC, "", True),
        ("", MAC, True),
        ("", "", True),
        (MAC, OTHER_MAC, False),
    ],
)
def test_granted_for_treats_an_unknown_mac_as_compatible(
    setup: Setup, record_mac: str, mac: str | None, expected: bool
) -> None:
    assert granted_record(setup, mac=record_mac).granted_for(mac) is expected


def test_granted_for_is_only_for_the_granted_state(setup: Setup) -> None:
    assert granted_record(setup, state=VERIFIED).granted_for(MAC) is False
    assert granted_record(setup, state=NEEDS_USER).granted_for(MAC) is False
    assert granted_record(setup, state="").granted_for(MAC) is False


def test_granted_for_fails_on_another_key_or_endpoint(setup: Setup) -> None:
    auth = granted_record(setup)
    assert setup.auth(OTHER_ENDPOINT).granted_for(MAC) is False
    setup.write_key(pem("outra"))
    assert auth.granted_for(MAC) is False


@pytest.mark.parametrize(
    ("record_mac", "mac", "expected"),
    [
        (MAC, MAC, True),
        (MAC, "", True),
        (MAC, None, True),
        ("", "", True),
        ("", None, True),
        ("", MAC, False),
        (MAC, OTHER_MAC, False),
    ],
)
def test_proven_for_mac_matrix(
    setup: Setup, record_mac: str, mac: str | None, expected: bool
) -> None:
    assert granted_record(setup, state=VERIFIED, mac=record_mac).proven_for(mac) is expected


def test_proven_for_is_false_for_granted_and_for_another_endpoint(setup: Setup) -> None:
    assert granted_record(setup).proven_for(MAC) is False
    verified = granted_record(setup, state=VERIFIED)
    assert setup.auth(OTHER_ENDPOINT).proven_for(MAC) is False
    assert verified.proven_for(MAC) is True


def test_can_adopt_needs_grant_key_and_a_recorded_mac(setup: Setup) -> None:
    granted_record(setup)
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is True
    assert setup.auth().can_adopt() is False  # mesmo endereço: nada a adotar
    granted_record(setup, state=VERIFIED)
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is True
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    granted_record(setup, mac="")
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    granted_record(setup, endpoint="")
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    granted_record(setup)
    setup.write_key(pem("outra"))
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    (setup.android / KEY_FILE).unlink()
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False


@pytest.mark.parametrize(
    ("record_mac", "mac", "expected"),
    [
        (MAC, OTHER_MAC, True),
        (MAC, MAC, False),
        (MAC, "", False),
        (MAC, None, False),
        ("", OTHER_MAC, False),
    ],
)
def test_another_device_at_needs_two_read_macs(
    setup: Setup, record_mac: str, mac: str | None, expected: bool
) -> None:
    assert granted_record(setup, mac=record_mac).another_device_at(mac) is expected


def test_another_device_at_ignores_needs_user_and_a_changed_key(setup: Setup) -> None:
    assert granted_record(setup, state=NEEDS_USER).another_device_at(OTHER_MAC) is False
    auth = granted_record(setup)
    setup.write_key(pem("outra"))
    assert auth.another_device_at(OTHER_MAC) is False


# --- adopt_endpoint --------------------------------------------------------------------------


def test_adopt_endpoint_carries_the_whole_record(
    setup: Setup, caplog: pytest.LogCaptureFixture
) -> None:
    granted_record(setup, state=VERIFIED, serial="SER1", timeout_disabled=True, granted_at=5.0)
    moved = setup.auth(OTHER_ENDPOINT)
    with caplog.at_level(logging.INFO):
        assert moved.adopt_endpoint(MAC) is True
    record = moved.record
    assert record.endpoint == OTHER_ENDPOINT
    assert (record.state, record.serial, record.timeout_disabled) == (VERIFIED, "SER1", True)
    assert record.granted_at == 5.0
    assert MAC not in caplog.text
    assert moved.verified_for(MAC) is True


@pytest.mark.parametrize(
    "mac",
    [None, "", OTHER_MAC],
)
def test_adopt_endpoint_refuses_an_unread_or_different_mac(setup: Setup, mac: str | None) -> None:
    granted_record(setup)
    moved = setup.auth(OTHER_ENDPOINT)
    assert moved.adopt_endpoint(mac) is False
    assert moved.record.endpoint == ENDPOINT


def test_adopt_endpoint_refuses_every_other_precondition(setup: Setup) -> None:
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False  # sem registro
    granted_record(setup)
    assert setup.auth().adopt_endpoint(MAC) is False  # mesmo endereço
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False
    granted_record(setup, mac="")
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False
    granted_record(setup)
    setup.write_key(pem("outra"))
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False


# --- gate_reason -----------------------------------------------------------------------------


def test_gate_reason_covers_every_reason(setup: Setup) -> None:
    assert setup.auth().gate_reason(MAC) == GATE_NEVER
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth().gate_reason(MAC) == GATE_TV_REFUSED
    granted_record(setup)
    assert setup.auth().gate_reason(MAC) == GATE_UNPROVEN
    assert setup.auth().gate_reason(None) == GATE_UNPROVEN
    assert setup.auth().gate_reason(OTHER_MAC) == GATE_DEVICE_CHANGED
    assert setup.auth(OTHER_ENDPOINT).gate_reason(MAC) == GATE_ADDRESS_CHANGED
    assert setup.auth(OTHER_ENDPOINT).gate_reason(None) == GATE_ADDRESS_CHANGED
    assert setup.auth(OTHER_ENDPOINT).gate_reason("") == GATE_MAC_UNKNOWN
    assert setup.auth(OTHER_ENDPOINT).gate_reason(OTHER_MAC) == GATE_DEVICE_CHANGED
    granted_record(setup, state=VERIFIED)
    assert setup.auth().gate_reason(MAC) == GATE_OTHER
    assert setup.auth().gate_reason(None) == GATE_MAC_UNKNOWN
    assert setup.auth().gate_reason("") == GATE_MAC_UNKNOWN
    granted_record(setup, state=VERIFIED, mac="")
    assert setup.auth().gate_reason(MAC) == GATE_MAC_UNKNOWN


def test_gate_reason_key_change_wins_over_a_refusal_and_a_missing_key_counts_too(
    setup: Setup,
) -> None:
    auth = granted_record(setup, state=NEEDS_USER)
    setup.write_key(pem("outra"))
    assert auth.gate_reason(MAC) == GATE_KEY_CHANGED
    (setup.android / KEY_FILE).unlink()
    assert auth.gate_reason(MAC) == GATE_KEY_CHANGED
