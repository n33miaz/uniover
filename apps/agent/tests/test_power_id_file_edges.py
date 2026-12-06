"""Casos de borda do `PowerIdFile`: entradas vazias, truncadas, limites e erros de E/S."""

import json
import logging
import os
from pathlib import Path

import pytest

from uniover_agent.adapters import power_id_file
from uniover_agent.adapters.power_id_file import POWER_IDS_FILE, PowerIdFile

MAX_BYTES = 256 * 1024
MAX_ID = 128
STAMP = 1_800_000_000.0


def write(tmp_path: Path, text: str, encoding: str = "utf-8") -> Path:
    path = tmp_path / POWER_IDS_FILE
    path.write_bytes(text.encode(encoding))
    return path


def padded_payload(size: int) -> bytes:
    """JSON válido de exatamente `size` bytes (espaços depois do objeto)."""
    body = b'{"ids": {"a": 1}}'
    return body + b" " * (size - len(body))


# --- load: arquivo ausente e conteúdo vazio ou truncado -------------------------------------


def test_a_missing_file_is_empty_without_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    assert PowerIdFile(tmp_path).load() == {}
    assert caplog.records == []


def test_a_missing_runtime_folder_is_empty_without_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    assert PowerIdFile(tmp_path / "nao" / "existe").load() == {}
    assert caplog.records == []


@pytest.mark.parametrize(
    "text",
    ["", " ", "\n", '{"ids": {"a": 1', '{"ids": {"a": 1}', '{"ids"', "{", "nul"],
    ids=[
        "empty",
        "space",
        "newline",
        "cut-in-value",
        "cut-before-close",
        "cut-in-key",
        "brace",
        "word",
    ],
)
def test_an_empty_or_truncated_file_is_empty_with_a_warning(
    tmp_path: Path, text: str, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, text)

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING and "POWER" in r.message for r in caplog.records)


@pytest.mark.parametrize(
    "text", ["null", "true", "1", '"ids"', "[]", '{"ids": null}', '{"ids": 3}']
)
def test_a_json_that_is_not_the_expected_object_is_empty_with_a_warning(
    tmp_path: Path, text: str, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, text)

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_an_empty_ids_object_is_empty_without_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, '{"ids": {}}')

    assert PowerIdFile(tmp_path).load() == {}
    assert caplog.records == []


# --- load: quebra de linha, BOM e codificação -----------------------------------------------


@pytest.mark.parametrize("tail", ["\n", "\r\n", "\n\n", "  \n"])
def test_trailing_whitespace_and_newlines_are_accepted(tmp_path: Path, tail: str) -> None:
    write(tmp_path, '{"ids": {"a": 1.5}}' + tail)

    assert PowerIdFile(tmp_path).load() == {"a": 1.5}


def test_a_file_pretty_printed_with_crlf_is_accepted(tmp_path: Path) -> None:
    write(tmp_path, '{\r\n  "ids": {\r\n    "a": 1\r\n  }\r\n}\r\n')

    assert PowerIdFile(tmp_path).load() == {"a": 1.0}


def test_a_utf8_bom_is_accepted(tmp_path: Path) -> None:
    write(tmp_path, '{"ids": {"a": 2}}', encoding="utf-8-sig")

    assert PowerIdFile(tmp_path).load() == {"a": 2.0}


def test_a_utf16_file_is_empty_with_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, '{"ids": {"a": 2}}', encoding="utf-16")

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_a_non_ascii_id_within_the_limit_is_kept(tmp_path: Path) -> None:
    write(tmp_path, json.dumps({"ids": {"id-ç-日本": 3}}, ensure_ascii=False))

    assert PowerIdFile(tmp_path).load() == {"id-ç-日本": 3.0}


# --- load: limite de tamanho do arquivo -----------------------------------------------------


def test_a_file_of_exactly_the_size_limit_is_read(tmp_path: Path) -> None:
    (tmp_path / POWER_IDS_FILE).write_bytes(padded_payload(MAX_BYTES))

    assert PowerIdFile(tmp_path).load() == {"a": 1.0}


def test_a_file_one_byte_over_the_size_limit_is_empty_with_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / POWER_IDS_FILE).write_bytes(padded_payload(MAX_BYTES + 1))

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


# --- load: limites do tamanho do id ---------------------------------------------------------


def test_id_length_limits(tmp_path: Path) -> None:
    ok_min, ok_max = "a", "b" * MAX_ID
    payload = {"ids": {"": 1, ok_min: 2, ok_max: 3, "c" * (MAX_ID + 1): 4}}
    write(tmp_path, json.dumps(payload))

    assert PowerIdFile(tmp_path).load() == {ok_min: 2.0, ok_max: 3.0}


# --- load: valores limite do carimbo --------------------------------------------------------


def test_zero_negative_and_fractional_stamps_are_kept_as_floats(tmp_path: Path) -> None:
    write(tmp_path, '{"ids": {"zero": 0, "neg": -5, "frac": 0.25, "exp": 1e3, "int": 7}}')

    loaded = PowerIdFile(tmp_path).load()

    assert loaded == {"zero": 0.0, "neg": -5.0, "frac": 0.25, "exp": 1000.0, "int": 7.0}
    assert all(isinstance(value, float) for value in loaded.values())


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity", "1e999", "-1e999"])
def test_non_finite_stamps_are_dropped_and_the_rest_kept(tmp_path: Path, literal: str) -> None:
    write(tmp_path, '{"ids": {"bad": ' + literal + ', "good": 1}}')

    assert PowerIdFile(tmp_path).load() == {"good": 1.0}


@pytest.mark.parametrize("literal", ['"1"', "null", "true", "false", "[]", "{}", "[1]"])
def test_non_numeric_stamps_are_dropped_and_the_rest_kept(tmp_path: Path, literal: str) -> None:
    write(tmp_path, '{"ids": {"bad": ' + literal + ', "good": 1}}')

    assert PowerIdFile(tmp_path).load() == {"good": 1.0}


def test_all_entries_bad_gives_empty_without_raising(tmp_path: Path) -> None:
    write(tmp_path, '{"ids": {"a": null, "b": "x", "": 1}}')

    assert PowerIdFile(tmp_path).load() == {}


def test_a_duplicate_key_keeps_the_last_value(tmp_path: Path) -> None:
    write(tmp_path, '{"ids": {"a": 1, "a": 2}}')

    assert PowerIdFile(tmp_path).load() == {"a": 2.0}


def test_extra_top_level_keys_are_ignored(tmp_path: Path) -> None:
    write(tmp_path, '{"version": 9, "ids": {"a": 1}}')

    assert PowerIdFile(tmp_path).load() == {"a": 1.0}


# --- load: erros de E/S ---------------------------------------------------------------------


def test_a_directory_in_place_of_the_file_is_empty_with_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / POWER_IDS_FILE).mkdir()

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_a_permission_error_on_stat_is_empty_with_a_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, '{"ids": {"a": 1}}')
    real_stat = Path.stat

    def deny(self: Path, *args: object, **kwargs: object) -> os.stat_result:
        if self.name == POWER_IDS_FILE:
            raise PermissionError("negado")
        return real_stat(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "stat", deny)

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_a_read_error_after_stat_is_empty_with_a_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, '{"ids": {"a": 1}}')

    def broken(self: Path, *args: object, **kwargs: object) -> str:
        raise OSError("erro de E/S")

    monkeypatch.setattr(Path, "read_text", broken)

    assert PowerIdFile(tmp_path).load() == {}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_a_file_that_vanishes_between_stat_and_read_is_empty_without_a_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    write(tmp_path, '{"ids": {"a": 1}}')

    def gone(self: Path, *args: object, **kwargs: object) -> str:
        raise FileNotFoundError("sumiu")

    monkeypatch.setattr(Path, "read_text", gone)

    assert PowerIdFile(tmp_path).load() == {}
    assert caplog.records == []


# --- load: defeitos reais (a lista vazia prometida no módulo não vale nestes casos) ---------


@pytest.mark.xfail(
    strict=True,
    reason=(
        "load() levanta OverflowError: um carimbo inteiro enorme (10**400) passa por "
        "math.isfinite, que converte para float; OverflowError não é capturado, ao contrário "
        "do que o módulo promete (nada levanta erro)"
    ),
    raises=OverflowError,
)
def test_a_huge_integer_stamp_is_dropped_without_raising(tmp_path: Path) -> None:
    write(tmp_path, '{"ids": {"bad": 1' + "0" * 400 + ', "good": 1}}')

    assert PowerIdFile(tmp_path).load() == {"good": 1.0}


@pytest.mark.xfail(
    strict=True,
    reason=(
        "load() levanta RecursionError: JSON aninhado fundo dentro do limite de 256 KB estoura "
        "a pilha em json.loads; RecursionError não é capturado, ao contrário do que o módulo "
        "promete (nada levanta erro)"
    ),
    raises=RecursionError,
)
def test_a_deeply_nested_file_is_empty_without_raising(tmp_path: Path) -> None:
    write(tmp_path, "[" * 100_000)

    assert PowerIdFile(tmp_path).load() == {}


# --- save -----------------------------------------------------------------------------------


def test_saving_an_empty_mapping_writes_a_loadable_file(tmp_path: Path) -> None:
    store = PowerIdFile(tmp_path)

    assert store.save({}) is True
    assert json.loads((tmp_path / POWER_IDS_FILE).read_text(encoding="utf-8")) == {"ids": {}}
    assert store.load() == {}


def test_save_creates_missing_parent_folders(tmp_path: Path) -> None:
    store = PowerIdFile(tmp_path / "a" / "b")

    assert store.save({"x": STAMP}) is True
    assert store.load() == {"x": STAMP}


def test_save_round_trips_limit_values_and_leaves_no_temporary_file(tmp_path: Path) -> None:
    store = PowerIdFile(tmp_path)
    ids = {"a": 0.0, "n": -1.5, "z" * MAX_ID: STAMP, "ç日": 1e-9}

    assert store.save(ids) is True

    assert store.load() == ids
    assert [p.name for p in tmp_path.iterdir()] == [POWER_IDS_FILE]


def test_save_replaces_the_previous_content_and_a_stale_temporary_file(tmp_path: Path) -> None:
    store = PowerIdFile(tmp_path)
    (tmp_path / (POWER_IDS_FILE + ".tmp")).write_text("lixo de uma queda", encoding="utf-8")
    assert store.save({"old": 1.0}) is True

    assert store.save({"new": 2.0}) is True

    assert store.load() == {"new": 2.0}
    assert [p.name for p in tmp_path.iterdir()] == [POWER_IDS_FILE]


def test_save_writes_the_snapshot_not_a_live_reference(tmp_path: Path) -> None:
    store = PowerIdFile(tmp_path)
    ids = {"a": 1.0}
    store.save(ids)
    ids["b"] = 2.0

    assert store.load() == {"a": 1.0}


def test_save_with_a_directory_in_place_of_the_file_fails_and_cleans_the_temporary_file(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / POWER_IDS_FILE).mkdir()

    assert PowerIdFile(tmp_path).save({"a": 1.0}) is False

    assert not (tmp_path / (POWER_IDS_FILE + ".tmp")).exists()
    assert any(r.levelname == "ERROR" and r.exc_info for r in caplog.records)


def test_a_disk_full_error_on_write_returns_false_and_is_logged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def full(self: Path, *args: object, **kwargs: object) -> int:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(Path, "write_text", full)

    assert PowerIdFile(tmp_path).save({"a": 1.0}) is False
    assert not (tmp_path / POWER_IDS_FILE).exists()
    errors = [r for r in caplog.records if r.levelname == "ERROR"]
    assert errors
    assert errors[0].exc_info is not None


def test_a_failed_replace_keeps_the_previous_file_and_removes_the_temporary_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = PowerIdFile(tmp_path)
    assert store.save({"old": 1.0}) is True

    def locked(source: object, target: object) -> None:
        raise PermissionError("arquivo em uso")

    monkeypatch.setattr(power_id_file.os, "replace", locked)

    assert store.save({"new": 2.0}) is False

    monkeypatch.undo()
    assert store.load() == {"old": 1.0}
    assert [p.name for p in tmp_path.iterdir()] == [POWER_IDS_FILE]


def test_a_failed_replace_and_a_failed_cleanup_still_return_false_without_raising(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def locked(source: object, target: object) -> None:
        raise PermissionError("arquivo em uso")

    def stuck(self: Path, *args: object, **kwargs: object) -> None:
        raise PermissionError("não apaga")

    monkeypatch.setattr(power_id_file.os, "replace", locked)
    monkeypatch.setattr(Path, "unlink", stuck)

    assert PowerIdFile(tmp_path).save({"a": 1.0}) is False


@pytest.mark.parametrize("value", [float("nan"), float("inf")])
def test_saving_a_non_finite_stamp_is_dropped_on_the_next_load(
    tmp_path: Path, value: float
) -> None:
    store = PowerIdFile(tmp_path)

    assert store.save({"bad": value, "good": 1.0}) is True

    assert store.load() == {"good": 1.0}
