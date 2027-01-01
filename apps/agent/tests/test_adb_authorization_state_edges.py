from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import adb_authorization as module
from uniover_agent.adapters.adb_authorization import (
    GRANTED,
    MAX_TIMEOUT_ATTEMPTS,
    STATE_FILE,
    VERIFIED,
    AdbAuthRecord,
)

from .support_adb_authorization import (
    ENDPOINT,
    Setup,
    make_setup,
)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return make_setup(tmp_path)


# --- leitura defensiva do arquivo de estado --------------------------------------------------


@pytest.mark.parametrize("content", ["", "não é json", "[1, 2]", "null", '"texto"', "42", "{"])
def test_a_state_file_that_is_not_an_object_starts_clean(setup: Setup, content: str) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_text(content, encoding="utf-8")
    assert setup.auth().record == AdbAuthRecord()


def test_a_state_path_that_is_a_directory_starts_clean(setup: Setup) -> None:
    (setup.state / STATE_FILE).mkdir(parents=True)
    assert setup.auth().record == AdbAuthRecord()


def test_a_state_file_with_invalid_utf8_starts_clean(setup: Setup) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_bytes(b"\xff\xfe{")
    assert setup.auth().record == AdbAuthRecord()


def test_an_unknown_state_name_falls_back_to_none(setup: Setup) -> None:
    setup.write_state(state="admin", fingerprint="abc", endpoint=ENDPOINT)
    record = setup.auth().record
    assert record.state == ""
    assert record.fingerprint == "abc"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [(-5, 0), (0, 0), (2, 2), (99, MAX_TIMEOUT_ATTEMPTS), ("2", 2), (2.9, 2), (True, 1)],
)
def test_timeout_attempts_is_clamped_into_range(setup: Setup, raw: Any, expected: int) -> None:
    setup.write_state(state=GRANTED, timeout_attempts=raw)
    assert setup.auth().record.timeout_attempts == expected


@pytest.mark.parametrize("raw", ["muitas", None, [3], {"n": 1}])
def test_a_timeout_attempts_of_the_wrong_type_discards_the_whole_record(
    setup: Setup, raw: Any
) -> None:
    setup.write_state(state=VERIFIED, fingerprint="abc", timeout_attempts=raw)
    assert setup.auth().record == AdbAuthRecord()


@pytest.mark.parametrize("raw", [1, "true", "True", 1.0, None, [True]])
def test_timeout_disabled_is_only_true_for_a_json_true(setup: Setup, raw: Any) -> None:
    setup.write_state(state=GRANTED, timeout_disabled=raw)
    assert setup.auth().record.timeout_disabled is False


def test_timeout_disabled_true_is_kept(setup: Setup) -> None:
    setup.write_state(state=GRANTED, timeout_disabled=True)
    assert setup.auth().record.timeout_disabled is True


def test_long_text_fields_are_truncated(setup: Setup) -> None:
    setup.write_state(
        state=GRANTED,
        fingerprint="f" * 100,
        endpoint="e" * 100,
        mac="m" * 100,
        serial="s" * 100,
    )
    record = setup.auth().record
    assert len(record.fingerprint) == module.FINGERPRINT_LENGTH
    assert len(record.endpoint) == 64
    assert len(record.mac) == 32
    assert len(record.serial) == 64


@pytest.mark.parametrize("text", ["1e400", "NaN", "Infinity", "-Infinity"])
def test_non_finite_times_become_zero_and_keep_the_rest(setup: Setup, text: str) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_text(
        f'{{"state": "granted", "granted_at": {text}, "last_handshake_at": {text}}}',
        encoding="utf-8",
    )
    record = setup.auth().record
    assert (record.state, record.granted_at, record.last_handshake_at) == (GRANTED, 0.0, 0.0)


@pytest.mark.parametrize("raw", ['"ontem"', "null", "[1]", "{}"])
def test_non_numeric_times_discard_the_record(setup: Setup, raw: str) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_text(
        f'{{"state": "granted", "granted_at": {raw}}}', encoding="utf-8"
    )
    assert setup.auth().record == AdbAuthRecord()


def test_a_numeric_string_time_is_accepted(setup: Setup) -> None:
    setup.write_state(state=GRANTED, granted_at="12.5", last_handshake_at=7)
    record = setup.auth().record
    assert (record.granted_at, record.last_handshake_at) == (12.5, 7.0)


def test_missing_fields_use_the_defaults(setup: Setup) -> None:
    setup.write_state(state=VERIFIED)
    assert setup.auth().record == AdbAuthRecord(state=VERIFIED)
