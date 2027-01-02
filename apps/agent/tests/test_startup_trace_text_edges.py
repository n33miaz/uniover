"""Bordas do texto do rastro de partida: higienização, descrição, motivo e corte."""

from pathlib import Path

import pytest

from tests.support_crash_startup import queued
from uniover_agent.adapters.startup_trace import (
    LOG_FILE,
    describe_exception,
    record_startup_failure,
    sanitize,
)
from uniover_agent.core.diagnostics import DETAIL_LIMIT

# --- startup_trace: higienização e descrição -----------------------------------------------------


def test_sanitize_of_nothing_is_nothing() -> None:
    assert sanitize("") == ""
    assert sanitize("   \n\t ") == ""


def test_sanitize_collapses_every_kind_of_whitespace_into_one_line() -> None:
    assert sanitize("a\r\nb\t\tc   d") == "a b c d"


def test_an_opaque_sequence_is_redacted_from_24_characters_and_not_before() -> None:
    short, long = "Abcdefghijklmnopqrstuvw", "Abcdefghijklmnopqrstuvwx"
    assert (len(short), len(long)) == (23, 24)
    assert sanitize(short) == short
    assert sanitize(long) != long and "Abcdefghij" not in sanitize(long)


def test_keep_exempts_only_the_exact_field_name() -> None:
    name = "tv_power_off_confirmation_timeout_seconds"
    assert sanitize(name, keep=[name]) == name
    assert sanitize(name + "x", keep=[name]) != name + "x"
    assert sanitize(name, keep=[name[:-1]]) != name
    assert sanitize(name, keep=()) != name


def test_sanitize_with_empty_user_and_computer_names_changes_nothing_else(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("USERNAME", "")
    monkeypatch.setenv("COMPUTERNAME", "")
    assert sanitize("falha ao abrir o cofre") == "falha ao abrir o cofre"


def test_describe_exception_without_a_traceback_is_only_the_type() -> None:
    assert describe_exception(ValueError("segredo")) == "ValueError"


def test_describe_exception_names_the_innermost_raise_and_never_the_message() -> None:
    def inner() -> None:
        raise PermissionError("senha=hunter2")

    def outer() -> None:
        inner()

    try:
        outer()
    except PermissionError as error:
        text = describe_exception(error)
    assert text.startswith("PermissionError em test_startup_trace_text_edges.py:")
    assert text.endswith("(inner)")
    assert "hunter2" not in text


# --- startup_trace: motivo ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "reason",
    ["", "a" * 33, "Cofre", "co-fre", "a/b", "cofre\n", "..", "cofre.txt", "cofre ", "çofre"],
)
def test_an_invalid_reason_is_refused_without_touching_the_disk(
    tmp_path: Path, reason: str
) -> None:
    assert record_startup_failure(reason, "x", base=tmp_path) is False
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("reason", ["a", "a" * 32, "_", "0_9"])
def test_a_reason_of_one_to_32_valid_characters_is_accepted(tmp_path: Path, reason: str) -> None:
    assert record_startup_failure(reason, "x", base=tmp_path, clock=lambda: 1000.0) is True


def test_reasons_that_share_a_prefix_do_not_block_each_other(tmp_path: Path) -> None:
    assert record_startup_failure("cofre_x", "a", base=tmp_path, clock=lambda: 1000.0)
    assert record_startup_failure("cofre", "b", base=tmp_path, clock=lambda: 1000.0)
    assert not record_startup_failure("cofre", "c", base=tmp_path, clock=lambda: 1000.0)


# --- startup_trace: texto gravado ---------------------------------------------------------------


def test_an_empty_detail_records_just_the_reason(tmp_path: Path) -> None:
    assert record_startup_failure("cofre", "", base=tmp_path, clock=lambda: 1000.0)

    [event] = queued(tmp_path)
    assert event.detail == "cofre:"
    assert (
        (tmp_path / "logs" / LOG_FILE)
        .read_text(encoding="utf-8")
        .endswith("ERROR startup: cofre:\n")
    )


def test_the_recorded_text_is_cut_exactly_at_the_diagnostic_limit(tmp_path: Path) -> None:
    prefix = "cofre: "
    exact = ("wxyz " * 100)[: DETAIL_LIMIT - len(prefix)]
    assert not exact.endswith(" ")
    assert record_startup_failure("cofre", exact, base=tmp_path, clock=lambda: 1000.0)
    assert record_startup_failure("outro", exact + "z", base=tmp_path, clock=lambda: 1000.0)

    cofre, outro = queued(tmp_path)
    assert cofre.detail == prefix + exact
    assert len(cofre.detail) == DETAIL_LIMIT
    assert len(outro.detail) == DETAIL_LIMIT
