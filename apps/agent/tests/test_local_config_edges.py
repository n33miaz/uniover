"""Casos de borda do `agent.toml` (`local_config`): entradas vazias, truncadas, E/S e limites."""

import os
import tomllib
from math import inf, nan
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest

from uniover_agent.adapters import local_config
from uniover_agent.adapters.local_config import ConfigValue, save_agent_config, update_config


def _load(path: Path) -> dict[str, Any]:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def _temporary(path: Path) -> Path:
    return path.with_name(path.name + ".tmp")


# --- entradas vazias e nulas -------------------------------------------------------------------


def test_no_values_on_a_missing_file_creates_an_empty_valid_file(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {})

    assert path.read_bytes().strip() == b""
    assert _load(path) == {}


@pytest.mark.parametrize("content", [b"", b"\n", b"\r\n\r\n", b"# so um comentario\n"])
def test_an_empty_or_comment_only_file_is_accepted(tmp_path: Path, content: bytes) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(content)

    update_config(path, {"tv_host": "tv.local"})

    assert _load(path) == {"tv_host": "tv.local"}


def test_deleting_a_key_that_does_not_exist_is_a_noop(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"pc_control = true\n")

    update_config(path, {"tv_host": None})

    assert _load(path) == {"pc_control": True}


def test_deleting_a_key_on_a_missing_file_creates_an_empty_file(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"tv_host": None})

    assert _load(path) == {}


def test_deleting_every_key_leaves_a_file_that_still_loads(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b'api_url = "https://a.test"\nagent_id = "pc-1"\n')

    update_config(path, {"api_url": None, "agent_id": None})

    assert _load(path) == {}


@pytest.mark.parametrize(
    "value",
    ["", [], False, 0, 0.0],
    ids=["empty-string", "empty-list", "false", "zero", "zero-float"],
)
def test_falsy_values_are_written_and_not_dropped(tmp_path: Path, value: ConfigValue) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"k": value})

    assert _load(path) == {"k": value}


def test_none_does_not_become_the_text_none(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b'k = "v"\n')

    update_config(path, {"k": None})

    assert b"None" not in path.read_bytes()
    assert _load(path) == {}


def test_save_agent_config_accepts_empty_strings(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"

    save_agent_config(path, api_url="", agent_id="")

    assert _load(path) == {"api_url": "", "agent_id": ""}


def test_a_list_with_something_other_than_text_is_written_as_given(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b'api_url = "https://a.test"\n')
    mixed: Any = ["a", 1]

    update_config(path, {"tv_cleanup_keep": mixed})

    assert _load(path) == {"api_url": "https://a.test", "tv_cleanup_keep": ["a", 1]}


# --- arquivo com quebra de linha final, CRLF, sem quebra ---------------------------------------


@pytest.mark.parametrize("ending", [b"", b"\n", b"\r\n", b"\n\n\n"], ids=repr)
def test_trailing_line_breaks_of_the_old_file_do_not_matter(tmp_path: Path, ending: bytes) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b'api_url = "https://a.test"' + ending)

    update_config(path, {"agent_id": "pc-1"})

    assert _load(path) == {"api_url": "https://a.test", "agent_id": "pc-1"}


def test_the_rewritten_file_ends_with_exactly_one_line_break(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"a = 1\n\n\n")

    update_config(path, {"b": 2})

    text = path.read_bytes().decode("utf-8").replace("\r\n", "\n")
    assert text == "a = 1\nb = 2\n"


def test_a_value_with_line_breaks_stays_one_line_and_round_trips(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    value = "linha 1\nlinha 2\r\n"

    update_config(path, {"k": value})

    assert len(path.read_text(encoding="utf-8").splitlines()) == 1
    assert _load(path) == {"k": value}


def test_rewriting_twice_is_stable(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    update_config(path, {"a": "x", "b": ["y"], "c": 3, "d": True})
    first = path.read_bytes()

    update_config(path, {})

    assert path.read_bytes() == first


# --- arquivo truncado ou inválido --------------------------------------------------------------


@pytest.mark.parametrize(
    "content",
    [b'api_url = "https://a.te', b"api_url =", b"api_url", b"[", b'k = ["a", '],
    ids=["open-string", "no-value", "no-equals", "open-table", "open-list"],
)
def test_a_truncated_file_fails_and_is_left_untouched(tmp_path: Path, content: bytes) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(content)

    with pytest.raises(tomllib.TOMLDecodeError):
        update_config(path, {"tv_host": "tv.local"})

    assert path.read_bytes() == content
    assert list(tmp_path.iterdir()) == [path]


def test_a_file_that_is_not_utf8_fails_and_is_left_untouched(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    content = b'k = "\xff\xfe"\n'
    path.write_bytes(content)

    with pytest.raises(UnicodeDecodeError):
        update_config(path, {"tv_host": "tv.local"})

    assert path.read_bytes() == content


def test_a_utf8_bom_at_the_start_is_rejected_and_left_untouched(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    content = b'\xef\xbb\xbfk = "v"\n'
    path.write_bytes(content)

    with pytest.raises(tomllib.TOMLDecodeError):
        update_config(path, {"tv_host": "tv.local"})

    assert path.read_bytes() == content


def test_a_failed_update_does_not_keep_the_lock(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"k =")
    with pytest.raises(tomllib.TOMLDecodeError):
        update_config(path, {"a": "b"})
    path.write_bytes(b"k = 1\n")

    assert local_config._WRITE_LOCK.acquire(timeout=1)
    local_config._WRITE_LOCK.release()
    update_config(path, {"a": "b"})
    assert _load(path) == {"k": 1, "a": "b"}


# --- valores limite ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    [
        2**63 - 1,
        2**63,
        -(2**63),
        2**70,
        1e308,
        -1e308,
        5e-324,
        -0.0,
        0.1,
    ],
)
def test_numbers_at_the_limits_round_trip(tmp_path: Path, value: int | float) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"k": value})

    assert _load(path) == {"k": value}


@pytest.mark.parametrize(
    "value",
    [
        "a\x00b",
        "a\x1fb",
        "a\x7fb",
        'aspas " e \\ barra',
        "ação, ñ, 日本語",
        "# nao e comentario",
        "x" * 100_000,
        "linha\ttab",
    ],
    ids=["nul", "unit-sep", "del", "quote-backslash", "unicode", "hash", "huge", "tab"],
)
def test_text_values_round_trip(tmp_path: Path, value: str) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"k": value})

    assert _load(path) == {"k": value}


def test_a_long_list_round_trips(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    packages = [f"com.example.app{n}" for n in range(2_000)]

    update_config(path, {"tv_cleanup_keep": packages})

    assert _load(path) == {"tv_cleanup_keep": packages}


def test_a_bool_is_not_written_as_a_number(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"on": True, "off": False})

    data = _load(path)
    assert data["on"] is True
    assert data["off"] is False


# --- o que o TOML aceita e o que recusa --------------------------------------------------------


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_non_finite_floats_leave_a_readable_file(tmp_path: Path, value: float) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"k": value})

    assert repr(_load(path)["k"]) == repr(value)


def test_non_finite_floats_already_in_the_file_survive_a_rewrite(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"a = nan\nb = [inf, -inf]\nc = {d = [nan]}\n")

    update_config(path, {"tv_host": "tv.local"})

    expected = {"a": nan, "b": [inf, -inf], "c": {"d": [nan]}, "tv_host": "tv.local"}
    assert repr(_load(path)) == repr(expected)


def test_a_character_outside_the_basic_plane_leaves_a_readable_file(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"k": "tv 😀"})

    assert _load(path) == {"k": "tv 😀"}


@pytest.mark.parametrize(
    "value",
    ["\ud800", "\udfff", ["\ud800"]],
    ids=["high-surrogate", "low-surrogate", "surrogate-in-list"],
)
def test_a_value_toml_cannot_hold_fails_and_keeps_the_old_file(
    tmp_path: Path, value: ConfigValue
) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b'api_url = "https://a.test"\n')

    with pytest.raises(ValueError):
        update_config(path, {"k": value})

    assert path.read_bytes() == b'api_url = "https://a.test"\n'
    assert list(tmp_path.iterdir()) == [path]


def test_text_that_reads_back_different_never_replaces_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b'api_url = "https://a.test"\n')
    monkeypatch.setattr(local_config, "_toml_value", lambda value: '"other"')

    with pytest.raises(ValueError):
        update_config(path, {"k": "v"})

    assert path.read_bytes() == b'api_url = "https://a.test"\n'
    assert list(tmp_path.iterdir()) == [path]


def test_every_character_toml_can_hold_round_trips(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    value = "".join(map(chr, range(0x3000))) + "\ue000\uffff\U00010000\U0010ffff"

    update_config(path, {"k": value, "tv_cleanup_keep": [value]})

    assert _load(path) == {"k": value, "tv_cleanup_keep": [value]}


@pytest.mark.parametrize("key", ["a b", "", "chave-ação"])
def test_keys_that_need_quoting_leave_a_readable_file(tmp_path: Path, key: str) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {key: "x"})

    assert _load(path) == {key: "x"}


def test_a_dotted_key_comes_back_as_the_same_key(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"

    update_config(path, {"a.b": "x"})

    assert _load(path) == {"a.b": "x"}


@pytest.mark.parametrize(
    "existing",
    [
        b"[secao]\nchave = 1\n",
        b"data = 2020-01-01\n",
        b"lista = [1, 2]\n",
        b'[a."b c"]\nvazia = {}\nlista = []\n',
        b"[[item]]\nn = 1.5\n[[item]]\nligado = false\n",
        b"quando = 2020-01-01T10:30:00.5-03:00\nlocal = 1979-05-27T07:32:00\n",
        b"hora = 07:32:00\nmisturada = [1, 'a', [true]]\n",
    ],
    ids=["table", "date", "int-list", "nested", "table-list", "datetime", "mixed-list"],
)
def test_unsupported_existing_values_are_preserved(tmp_path: Path, existing: bytes) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(existing)
    before = _load(path)

    update_config(path, {"tv_host": "tv.local"})

    assert _load(path) == {**before, "tv_host": "tv.local"}


# --- erros de E/S ------------------------------------------------------------------------------


def test_a_parent_that_is_a_file_fails_without_leftovers(tmp_path: Path) -> None:
    blocker = tmp_path / "pasta"
    blocker.write_bytes(b"nao e pasta")

    with pytest.raises(OSError):
        update_config(blocker / "agent.toml", {"k": "v"})

    assert blocker.read_bytes() == b"nao e pasta"
    assert list(tmp_path.iterdir()) == [blocker]


def test_a_directory_in_place_of_the_file_fails_and_stays_a_directory(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.mkdir()

    with pytest.raises(OSError):
        update_config(path, {"k": "v"})

    assert path.is_dir()
    assert list(tmp_path.iterdir()) == [path]


def test_missing_parent_folders_are_created(tmp_path: Path) -> None:
    path = tmp_path / "a" / "b" / "c" / "agent.toml"

    update_config(path, {"k": "v"})

    assert _load(path) == {"k": "v"}


def test_a_failure_while_reading_the_old_file_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"k = 1\n")
    real_open = Path.open

    def deny_read(self: Path, *args: Any, **kwargs: Any) -> Any:
        if self == path:
            raise PermissionError("sem acesso")
        return real_open(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", deny_read)

    with pytest.raises(PermissionError):
        update_config(path, {"k": 2})

    monkeypatch.undo()
    assert path.read_bytes() == b"k = 1\n"
    assert list(tmp_path.iterdir()) == [path]


def test_a_failed_temporary_write_removes_the_partial_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"k = 1\n")
    failure = OSError(28, "disco cheio")

    def partial_write(self: Path, data: str, *args: Any, **kwargs: Any) -> int:
        self.write_bytes(data.encode("utf-8")[:3])
        raise failure

    monkeypatch.setattr(Path, "write_text", partial_write)

    with pytest.raises(OSError) as raised:
        update_config(path, {"k": 2})

    assert raised.value is failure
    monkeypatch.undo()
    assert path.read_bytes() == b"k = 1\n"
    assert list(tmp_path.iterdir()) == [path]


def test_a_non_permission_replace_error_is_not_retried_and_cleans_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"k = 1\n")
    failure = OSError(18, "outro volume")
    replace = Mock(side_effect=failure)
    sleep = Mock()
    monkeypatch.setattr(local_config, "sleep", sleep)
    monkeypatch.setattr(os, "replace", replace)

    with pytest.raises(OSError) as raised:
        update_config(path, {"k": 2})

    assert raised.value is failure
    assert replace.call_count == 1
    sleep.assert_not_called()
    monkeypatch.undo()
    assert path.read_bytes() == b"k = 1\n"
    assert list(tmp_path.iterdir()) == [path]


def test_the_original_error_wins_when_the_cleanup_also_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.toml"
    failure = OSError(18, "outro volume")
    monkeypatch.setattr(os, "replace", Mock(side_effect=failure))

    def deny_unlink(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError("temporário em uso")

    monkeypatch.setattr(Path, "unlink", deny_unlink)

    with pytest.raises(OSError) as raised:
        update_config(path, {"k": 2})

    assert raised.value is failure


def test_a_file_at_the_old_temporary_name_is_left_alone(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"k = 1\n")
    _temporary(path).write_bytes(b"keep")

    update_config(path, {"k": 2})

    assert _load(path) == {"k": 2}
    assert _temporary(path).read_bytes() == b"keep"
    assert set(tmp_path.iterdir()) == {path, _temporary(path)}


def test_a_link_at_the_old_temporary_name_is_not_written_through(tmp_path: Path) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"keep")
    path = tmp_path / "config" / "agent.toml"
    path.parent.mkdir()
    os.link(outside, _temporary(path))

    update_config(path, {"k": 2})

    assert _load(path) == {"k": 2}
    assert outside.read_bytes() == b"keep"
    assert set(path.parent.iterdir()) == {path, _temporary(path)}


def test_a_stale_temporary_file_does_not_leak_into_the_config(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    _temporary(path).write_bytes(b'intruso = "sim"\n')

    update_config(path, {"k": 2})

    assert _load(path) == {"k": 2}
