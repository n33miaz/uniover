"""Bordas da fila de diagnóstico em arquivo: arquivo ausente ou corrompido, retenção e erro de E/S.

Só dados sintéticos; os erros de E/S são injetados em `os.replace` e na compactação, sem depender do
sistema de arquivos.
"""

import json
import os
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import diagnostics_file
from uniover_agent.adapters.diagnostics_file import FileDiagnosticStore
from uniover_agent.core.diagnostics import DETAIL_LIMIT, MAX_COUNT
from uniover_agent.core.redaction import scrub_personal

from .test_diagnostics import make_event


def raw_line(**fields: Any) -> str:
    base: dict[str, Any] = {"kind": "check.failed", "severity": "warn", "detail": "x"}
    return json.dumps({**base, **fields})


def refuse_replace(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(src: object, dst: object) -> None:
        raise PermissionError(13, "arquivo em uso")

    monkeypatch.setattr(os, "replace", refuse)


# --- arquivo ausente --------------------------------------------------------------------------


def test_an_empty_runtime_folder_yields_nothing_and_changes_nothing(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)

    assert store.take(10) == []
    assert store.has_kind("check.failed") is False
    store.confirm([make_event(1)])

    assert list(tmp_path.iterdir()) == []


def test_a_runtime_folder_that_does_not_exist_yet_is_created_by_the_first_append(
    tmp_path: Path,
) -> None:
    runtime = tmp_path / "ainda" / "nao" / "existe"
    store = FileDiagnosticStore(runtime)

    assert store.take(10) == []
    assert store.append_confirmed(make_event(1)) is True
    assert [e.detail for e in store.take(10)] == ["falha 1"]


def test_giving_back_to_a_missing_sending_file_recreates_it(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)

    store.put_back([make_event(1), make_event(2)])

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["falha 1", "falha 2"]


# --- arquivo corrompido -----------------------------------------------------------------------


def test_a_byte_order_mark_and_invalid_utf8_do_not_hide_the_valid_lines(tmp_path: Path) -> None:
    good = raw_line(detail="primeira").encode("utf-8")
    broken = b'{"kind":"check.failed","severity":"warn","detail":"\xff\xfe\xfd"}'
    after = raw_line(detail="ultima").encode("utf-8")
    (tmp_path / "diagnostics.jsonl").write_bytes(
        b"\xef\xbb\xbf" + good + b"\n" + broken + b"\n" + after + b"\n"
    )

    details = [e.detail for e in FileDiagnosticStore(tmp_path).take(10)]

    assert details[0] == "primeira"
    assert details[-1] == "ultima"
    assert len(details) == 3


def test_a_file_of_binary_garbage_is_discarded_without_raising(tmp_path: Path) -> None:
    (tmp_path / "diagnostics.jsonl").write_bytes(bytes(range(256)) * 8)
    store = FileDiagnosticStore(tmp_path)

    assert store.take(10) == []
    assert store.append_confirmed(make_event(1)) is True
    assert [e.detail for e in store.take(10)] == ["falha 1"]


def test_a_line_cut_in_half_by_a_crash_loses_only_itself(tmp_path: Path) -> None:
    complete = raw_line(detail="inteira")
    cut = raw_line(detail="cortada")[:-9]
    (tmp_path / "diagnostics.jsonl").write_text(complete + "\n" + cut, encoding="utf-8")

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["inteira"]


def test_wrong_typed_fields_are_replaced_by_safe_defaults(tmp_path: Path) -> None:
    lines = [
        raw_line(count=True),
        raw_line(count=-3),
        raw_line(count="5"),
        raw_line(count=10**9),
        raw_line(id="curto", at="ontem", component="Com Espaço"),
        raw_line(detail="y" * (DETAIL_LIMIT * 3)),
        raw_line(detail=123),
        raw_line(kind=None),
    ]
    (tmp_path / "diagnostics.jsonl").write_text("\n".join(lines), encoding="utf-8")

    events = FileDiagnosticStore(tmp_path).take(20)

    assert [e.count for e in events[:4]] == [1, 1, 1, MAX_COUNT]
    assert events[4].component is None
    assert events[4].id != "curto" and len(events[4].id) == 36
    assert events[4].at.endswith("Z") and events[4].at != "ontem"
    assert len(events[5].detail) == DETAIL_LIMIT
    assert len(events) == 6


def test_a_corrupt_file_in_the_sending_slot_does_not_block_new_events(tmp_path: Path) -> None:
    (tmp_path / "diagnostics.sending.jsonl").write_bytes(b"\x00\x00nao e json\n[1,2\n")
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))

    assert [e.detail for e in store.take(10)] == ["falha 1"]


# --- retenção ---------------------------------------------------------------------------------


def test_lines_written_by_the_supervisor_beyond_the_cap_keep_only_the_newest(
    tmp_path: Path,
) -> None:
    (tmp_path / "diagnostics.jsonl").write_text(
        "\n".join(raw_line(detail=f"linha {index}") for index in range(10)), encoding="utf-8"
    )

    taken = FileDiagnosticStore(tmp_path, max_events=4).take(100)

    assert [e.detail for e in taken] == ["linha 6", "linha 7", "linha 8", "linha 9"]


def test_giving_back_more_than_the_cap_keeps_the_front_of_the_queue(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path, max_events=3)
    store.put_back([make_event(index) for index in range(5)])

    assert [e.detail for e in store.take(10)] == ["falha 0", "falha 1", "falha 2"]


def test_giving_back_an_event_already_on_disk_does_not_duplicate_it(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append(make_event(1))
    batch = store.take(10)

    store.put_back(batch)
    store.put_back(batch)

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["falha 1"]


def test_take_with_a_zero_limit_lends_nothing(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append(make_event(1))

    assert store.take(0) == []
    assert [e.detail for e in store.take(10)] == ["falha 1"]


# --- erro de E/S ------------------------------------------------------------------------------


def test_an_unusable_runtime_folder_makes_append_report_the_failure(tmp_path: Path) -> None:
    blocker = tmp_path / "runtime"
    blocker.write_text("um arquivo no lugar da pasta", encoding="utf-8")
    store = FileDiagnosticStore(blocker)

    assert store.append_confirmed(make_event(1)) is False
    assert store.take(10) == []


def test_a_failure_to_swap_the_files_keeps_the_queue_and_recovers_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))

    with monkeypatch.context() as patch:
        refuse_replace(patch)
        assert store.take(10) == []

    assert (tmp_path / "diagnostics.jsonl").exists()
    assert [e.detail for e in store.take(10)] == ["falha 1"]


def test_a_failure_to_confirm_leaves_the_batch_to_be_sent_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))
    store.append_confirmed(make_event(2))
    [first] = store.take(1)

    with monkeypatch.context() as patch:
        refuse_replace(patch)
        store.confirm([first])

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["falha 1", "falha 2"]


def test_a_failure_to_give_back_does_not_raise_and_writes_nothing_partial(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))
    store.take(10)

    with monkeypatch.context() as patch:
        refuse_replace(patch)
        store.put_back([make_event(9)])

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["falha 1"]


def test_a_failure_to_compact_after_the_write_still_counts_as_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FileDiagnosticStore(tmp_path)
    monkeypatch.setattr(diagnostics_file, "_COMPACT_BYTES", 1)
    refuse_replace(monkeypatch)

    assert store.append_confirmed(make_event(1)) is True

    monkeypatch.undo()
    assert [e.detail for e in store.take(10)] == ["falha 1"]


def test_an_unreadable_pending_file_does_not_stop_the_sending_file_from_being_lent(
    tmp_path: Path,
) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.put_back([make_event(1)])
    # Uma pasta no lugar do arquivo vivo: ler falha com erro de E/S, e o `has_kind` segue.
    (tmp_path / "diagnostics.jsonl").mkdir()

    assert [e.detail for e in store.take(10)] == ["falha 1"]
    assert store.has_kind("background.failed") is True
    assert os.path.isdir(tmp_path / "diagnostics.jsonl")


# --- entradas vazias ou nulas -----------------------------------------------------------------


def test_blank_null_and_non_object_lines_are_skipped(tmp_path: Path) -> None:
    lines = ["", "   ", "\t", "null", "[]", '""', "0", "{}", raw_line(detail="valida")]
    (tmp_path / "diagnostics.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["valida"]


def test_a_detail_made_only_of_whitespace_is_dropped(tmp_path: Path) -> None:
    lines = [raw_line(detail=" \t\n\r "), raw_line(detail=""), raw_line(detail="  meio  ")]
    (tmp_path / "diagnostics.jsonl").write_text("\n".join(lines), encoding="utf-8")

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["meio"]


def test_a_zero_byte_queue_file_lends_nothing_and_leaves_no_debris(tmp_path: Path) -> None:
    (tmp_path / "diagnostics.jsonl").write_bytes(b"")

    assert FileDiagnosticStore(tmp_path).take(10) == []
    assert list(tmp_path.iterdir()) == []


def test_empty_batches_to_confirm_or_give_back_change_nothing(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))
    [lent] = store.take(10)
    before = (tmp_path / "diagnostics.sending.jsonl").read_bytes()

    store.confirm([])
    store.put_back([])

    assert (tmp_path / "diagnostics.sending.jsonl").read_bytes() == before
    store.confirm([lent])
    assert FileDiagnosticStore(tmp_path).take(10) == []


def test_has_kind_with_an_empty_prefix_matches_any_detail(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))

    assert store.has_kind("background.failed", "") is True
    assert store.has_kind("background.failed", "falha 1") is True
    assert store.has_kind("background.failed", "outra") is False
    assert store.has_kind("", "") is False


# --- limites ----------------------------------------------------------------------------------


def test_the_contract_limits_are_kept_exactly_at_the_boundary(tmp_path: Path) -> None:
    lines = [
        raw_line(detail="d" * DETAIL_LIMIT, count=MAX_COUNT, at="2026-10-31T12:00:00.123456Z"),
        raw_line(count=MAX_COUNT + 1, at="2026-10-31T12:00:00.1234567Z"),
        raw_line(count=1, at="2026-10-31T12:00:00Z"),
    ]
    (tmp_path / "diagnostics.jsonl").write_text("\n".join(lines), encoding="utf-8")

    first, second, third = FileDiagnosticStore(tmp_path).take(10)

    assert len(first.detail) == DETAIL_LIMIT
    assert first.count == MAX_COUNT
    assert first.at == "2026-10-31T12:00:00.123456Z"
    assert second.count == MAX_COUNT
    assert second.at != "2026-10-31T12:00:00.1234567Z"
    assert third.at == "2026-10-31T12:00:00Z"


def test_a_queue_capped_at_one_keeps_only_the_newest(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path, max_events=1)
    for index in range(3):
        store.append_confirmed(make_event(index))

    assert [e.detail for e in store.take(10)] == ["falha 2"]


class FakeMonotonic:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_a_lease_is_held_until_exactly_the_lease_time(tmp_path: Path) -> None:
    clock = FakeMonotonic()
    store = FileDiagnosticStore(tmp_path, monotonic=clock)
    store.append_confirmed(make_event(1))
    store.take(10)

    clock.now += diagnostics_file.LEASE_SECONDS - 0.001
    assert store.take(10) == []

    clock.now += 0.001
    assert [e.detail for e in store.take(10)] == ["falha 1"]


def test_past_the_hard_limit_a_new_event_is_refused_without_touching_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))
    store.append_confirmed(make_event(2))
    pending = tmp_path / "diagnostics.jsonl"
    before = pending.read_bytes()
    monkeypatch.setattr(diagnostics_file, "_HARD_LIMIT_BYTES", len(before) - 1)
    monkeypatch.setattr(diagnostics_file, "_COMPACT_BYTES", 10**9)
    refuse_replace(monkeypatch)

    assert store.append_confirmed(make_event(3)) is False
    assert pending.read_bytes() == before


def test_past_the_hard_limit_a_successful_compaction_makes_room(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))
    store.append_confirmed(make_event(2))
    size = (tmp_path / "diagnostics.jsonl").stat().st_size
    monkeypatch.setattr(diagnostics_file, "_HARD_LIMIT_BYTES", size - 1)
    monkeypatch.setattr(diagnostics_file, "_COMPACT_BYTES", 10**9)

    assert store.append_confirmed(make_event(3)) is True
    # A compactação levou os dois primeiros ao arquivo de envio; o novo ficou no arquivo vivo.
    first = store.take(10)
    store.confirm(first)
    assert [e.detail for e in first] == ["falha 1", "falha 2"]
    assert [e.detail for e in store.take(10)] == ["falha 3"]


# --- compactação que falha (arquivo de envio trancado) ----------------------------------------


def count_redactions(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Cada linha relida e limpa por uma compactação entra na lista devolvida."""
    seen: list[str] = []

    def scrub(text: str) -> str:
        seen.append(text)
        return scrub_personal(text)

    monkeypatch.setattr(diagnostics_file, "scrub_personal", scrub)
    return seen


def test_appends_with_a_blocked_sending_file_do_not_reread_the_queue_each_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    line = len(diagnostics_file._line(make_event(0))) + 1
    monkeypatch.setattr(diagnostics_file, "_COMPACT_BYTES", 20 * line)
    monkeypatch.setattr(diagnostics_file, "_HARD_LIMIT_BYTES", 60 * line)
    redacted = count_redactions(monkeypatch)
    store = FileDiagnosticStore(tmp_path, monotonic=FakeMonotonic())
    (tmp_path / "diagnostics.sending.jsonl").mkdir()

    results = [store.append_confirmed(make_event(index)) for index in range(200)]

    # Uma tentativa só, com o que havia ao passar do limite: nem as linhas aceitas depois dela nem
    # as recusadas pelo teto duro releem o arquivo.
    assert len(redacted) <= 25
    assert results[0] is True
    assert results[-1] is False
    assert (tmp_path / "diagnostics.jsonl").stat().st_size <= 62 * line


def test_a_failed_compaction_is_tried_again_exactly_after_the_retry_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(diagnostics_file, "_COMPACT_BYTES", 1)
    monkeypatch.setattr(diagnostics_file, "_HARD_LIMIT_BYTES", 1)
    clock = FakeMonotonic()
    store = FileDiagnosticStore(tmp_path, monotonic=clock, compact_retry_seconds=4.0)
    sending = tmp_path / "diagnostics.sending.jsonl"
    sending.mkdir()
    assert store.append_confirmed(make_event(1)) is True
    # A primeira falha levou a linha ao arquivo intermediário; esta fica no arquivo vivo.
    assert store.append_confirmed(make_event(2)) is True
    sending.rmdir()

    clock.now += 3.999
    assert store.append_confirmed(make_event(3)) is False

    clock.now += 0.001
    # Uma compactação esvazia o intermediário e a seguinte leva o arquivo vivo.
    assert store.append_confirmed(make_event(4)) is False
    assert store.append_confirmed(make_event(5)) is True
    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == [
        "falha 1",
        "falha 2",
        "falha 5",
    ]


def test_a_successful_send_ends_the_wait_after_a_failed_compaction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(diagnostics_file, "_COMPACT_BYTES", 1)
    monkeypatch.setattr(diagnostics_file, "_HARD_LIMIT_BYTES", 1)
    store = FileDiagnosticStore(tmp_path, monotonic=FakeMonotonic())
    sending = tmp_path / "diagnostics.sending.jsonl"
    sending.mkdir()
    store.append_confirmed(make_event(1))
    store.append_confirmed(make_event(2))
    assert store.append_confirmed(make_event(3)) is False
    sending.rmdir()

    # O envio regravou o arquivo que estava trancado: a compactação volta sem esperar o relógio.
    assert [e.detail for e in store.take(10)] == ["falha 1"]
    assert store.append_confirmed(make_event(4)) is True


# --- valores não finitos ----------------------------------------------------------------------


def refuse_constant(name: str) -> object:
    raise AssertionError(f"constante fora do JSON padrão no arquivo: {name}")


@pytest.mark.parametrize("token", ["NaN", "Infinity", "-Infinity", "1e999", "-1e999", "1.5"])
def test_a_non_finite_or_fractional_count_becomes_one_and_is_not_written_back(
    tmp_path: Path, token: str
) -> None:
    line = '{"kind":"check.failed","severity":"warn","detail":"x","count":' + token + "}"
    (tmp_path / "diagnostics.jsonl").write_text(line + "\n", encoding="utf-8")

    [event] = FileDiagnosticStore(tmp_path).take(10)

    assert event.count == 1
    written = (tmp_path / "diagnostics.sending.jsonl").read_text(encoding="utf-8")
    for row in written.splitlines():
        json.loads(row, parse_constant=refuse_constant)


@pytest.mark.parametrize("field", ["kind", "severity", "detail"])
def test_a_non_finite_value_in_a_required_field_drops_only_that_line(
    tmp_path: Path, field: str
) -> None:
    fields = {"kind": '"check.failed"', "severity": '"warn"', "detail": '"x"', field: "NaN"}
    broken = "{" + ",".join(f'"{key}":{value}' for key, value in fields.items()) + "}"
    lines = [broken, "NaN", "Infinity", raw_line(detail="valida")]
    (tmp_path / "diagnostics.jsonl").write_text("\n".join(lines), encoding="utf-8")

    assert [e.detail for e in FileDiagnosticStore(tmp_path).take(10)] == ["valida"]


def test_non_finite_at_id_and_component_fall_back_to_safe_values(tmp_path: Path) -> None:
    line = (
        '{"kind":"check.failed","severity":"warn","detail":"x",'
        '"at":NaN,"id":Infinity,"component":-Infinity}'
    )
    (tmp_path / "diagnostics.jsonl").write_text(line, encoding="utf-8")

    [event] = FileDiagnosticStore(tmp_path).take(10)

    assert event.component is None
    assert len(event.id) == 36
    assert event.at.endswith("Z")


# --- repetição --------------------------------------------------------------------------------


def test_confirming_the_same_batch_twice_or_an_unknown_one_is_harmless(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)
    store.append_confirmed(make_event(1))
    store.append_confirmed(make_event(2))
    [first] = store.take(1)

    store.confirm([first])
    store.confirm([first])
    store.confirm([make_event(99)])

    assert [e.detail for e in store.take(10)] == ["falha 2"]


def test_many_appends_and_takes_in_a_row_lose_and_repeat_nothing(tmp_path: Path) -> None:
    store = FileDiagnosticStore(tmp_path)
    delivered: list[str] = []
    for index in range(30):
        store.append_confirmed(make_event(index))
        if index % 7 == 0:
            batch = store.take(4)
            store.confirm(batch)
            delivered += [e.detail for e in batch]
    while batch := store.take(4):
        store.confirm(batch)
        delivered += [e.detail for e in batch]

    assert sorted(delivered) == sorted(f"falha {index}" for index in range(30))
    assert len(delivered) == len(set(delivered))


# --- linhas que travam a fila (defeitos conhecidos) --------------------------------------------

POISON_REASON = (
    "{exc}: a linha é lida a cada take e a exceção, que não é ValueError nem OSError, escapa; "
    "fica em diagnostics.incoming.jsonl e trava a fila para sempre"
)


def assert_the_queue_survives(tmp_path: Path, poison: str) -> None:
    pending = tmp_path / "diagnostics.jsonl"
    pending.write_text(poison + "\n" + raw_line(detail="depois") + "\n", encoding="utf-8")
    store = FileDiagnosticStore(tmp_path)

    assert [e.detail for e in store.take(10)] == ["depois"]
    assert store.append_confirmed(make_event(1)) is True
    assert [e.detail for e in store.take(10)] == ["falha 1"]


@pytest.mark.xfail(
    strict=True, raises=TypeError, reason=POISON_REASON.format(exc="severity não hashável")
)
@pytest.mark.parametrize("severity", [["warn"], {"nivel": "warn"}])
def test_an_unhashable_severity_does_not_stall_the_queue(tmp_path: Path, severity: object) -> None:
    assert_the_queue_survives(tmp_path, raw_line(severity=severity))


@pytest.mark.xfail(
    strict=True, raises=RecursionError, reason=POISON_REASON.format(exc="JSON aninhado demais")
)
def test_a_deeply_nested_line_does_not_stall_the_queue(tmp_path: Path) -> None:
    assert_the_queue_survives(tmp_path, "[" * 10**6)


@pytest.mark.xfail(
    strict=True,
    raises=UnicodeEncodeError,
    reason=(
        "surrogate isolado (\\ud800): _line (ensure_ascii=False) e _write (UTF-8) levantam "
        "UnicodeEncodeError em _absorb, fora do except ValueError de _read; take só pega "
        "OSError, a linha fica em diagnostics.incoming.jsonl (com um .tmp pela metade) e trava "
        "a fila para sempre"
    ),
)
def test_a_lone_surrogate_escape_does_not_stall_the_queue(tmp_path: Path) -> None:
    assert_the_queue_survives(
        tmp_path, r'{"kind":"check.failed","severity":"warn","detail":"a\ud800b"}'
    )
