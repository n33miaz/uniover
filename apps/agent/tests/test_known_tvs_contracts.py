"""Invalid input and failed I/O in `adapters/known_tvs.py`; the file system is faked."""

import io
import json
from pathlib import Path
from unittest.mock import Mock

import pytest

from uniover_agent.adapters import known_tvs

MODULE = "uniover_agent.adapters.known_tvs"
CONFIG = Path("fake") / "agent.toml"
RECORD = {"tv_kind": "roku", "tv_id_hint": "X1"}


def _fake_read(monkeypatch: pytest.MonkeyPatch, result: str | OSError) -> None:
    read = Mock(side_effect=result) if isinstance(result, OSError) else Mock(return_value=result)
    monkeypatch.setattr(Path, "read_text", read)


@pytest.mark.parametrize(
    "content", [FileNotFoundError(), PermissionError(), "tv_host = "], ids=repr
)
def test_an_unreadable_agent_toml_names_no_tv(
    monkeypatch: pytest.MonkeyPatch, content: str | OSError
) -> None:
    _fake_read(monkeypatch, content)
    assert known_tvs.current_tv(CONFIG) == {}
    assert known_tvs.restart_slot(CONFIG) == {}


@pytest.mark.parametrize("content", ["", 'tv_kind = "roku"', "tv_host = 7"])
def test_a_file_without_a_text_address_has_no_restart_slot(
    monkeypatch: pytest.MonkeyPatch, content: str
) -> None:
    _fake_read(monkeypatch, content)
    assert known_tvs.restart_slot(CONFIG) == {}
    assert "tv_name" not in known_tvs.current_tv(CONFIG)


def test_values_that_are_not_text_are_dropped_from_the_current_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_read(monkeypatch, 'tv_host = "h"\ntv_kind = 1\ntv_name = true\ntv_mac = []\n')
    assert known_tvs.current_tv(CONFIG) == {"tv_host": "h", "tv_name": "tv"}
    assert known_tvs.restart_slot(CONFIG) == {"tv_host": "h", "tv_id_hint": None, "tv_mac": None}


@pytest.mark.parametrize(
    "content",
    [
        FileNotFoundError(),
        PermissionError(),
        "{",
        "{}",
        "[]",
        "null",
        '{"tvs": null}',
        '{"tvs": "roku"}',
        '{"tvs": {"tv_host": "h"}}',
    ],
    ids=repr,
)
def test_an_unusable_tvs_json_holds_no_tv(
    monkeypatch: pytest.MonkeyPatch, content: str | OSError
) -> None:
    _fake_read(monkeypatch, content)
    assert known_tvs.load_known_tvs(CONFIG) == []


def test_bad_entries_and_fields_in_tvs_json_are_dropped(monkeypatch: pytest.MonkeyPatch) -> None:
    items: list[object] = [None, "tv", 3, [], {"tv_host": "h", "tv_mac": 5, "token": "extra"}]
    _fake_read(monkeypatch, json.dumps({"tvs": items}))
    assert known_tvs.load_known_tvs(CONFIG) == [{"tv_host": "h"}]


def test_no_name_is_given_for_a_tv_no_record_identifies(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_read(monkeypatch, FileNotFoundError())
    assert known_tvs.name_of(CONFIG, RECORD) is None


class _Stream(io.StringIO):
    """Keeps what was written once the writer closes it."""

    saved = ""

    def close(self) -> None:
        self.saved = self.getvalue()
        super().close()


def _fake_writer(monkeypatch: pytest.MonkeyPatch) -> dict[str, Mock]:
    """Every call that touches the disk while a record is saved."""
    fakes = {
        "mkdir": Mock(),
        "mkstemp": Mock(return_value=(99, "fake/tvs.json.tmp")),
        "fdopen": Mock(return_value=_Stream()),
        "replace": Mock(),
        "unlink": Mock(),
    }
    _fake_read(monkeypatch, FileNotFoundError())
    monkeypatch.setattr(Path, "mkdir", fakes["mkdir"])
    monkeypatch.setattr(Path, "unlink", fakes["unlink"])
    monkeypatch.setattr(f"{MODULE}.tempfile.mkstemp", fakes["mkstemp"])
    monkeypatch.setattr(f"{MODULE}.os.fdopen", fakes["fdopen"])
    monkeypatch.setattr(f"{MODULE}.os.replace", fakes["replace"])
    return fakes


@pytest.mark.parametrize("step", ["mkdir", "mkstemp"])
def test_a_failure_before_the_temporary_file_exists_is_raised(
    monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    fakes = _fake_writer(monkeypatch)
    fakes[step].side_effect = PermissionError(step)
    with pytest.raises(PermissionError, match=step):
        known_tvs.remember_tvs(CONFIG, RECORD)
    fakes["replace"].assert_not_called()
    fakes["unlink"].assert_not_called()


def test_a_full_disk_keeps_the_previous_file_and_removes_the_temporary_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fakes = _fake_writer(monkeypatch)
    stream = fakes["fdopen"].return_value
    monkeypatch.setattr(stream, "write", Mock(side_effect=OSError("disk full")))
    with pytest.raises(OSError, match="disk full"):
        known_tvs.remember_tvs(CONFIG, RECORD)
    fakes["replace"].assert_not_called()
    fakes["unlink"].assert_called_once_with(missing_ok=True)


@pytest.mark.parametrize(
    "record", [{}, {"tv_host": "h"}, {"tv_id_hint": "", "tv_mac": ""}], ids=repr
)
def test_a_record_that_identifies_no_tv_is_not_saved(
    monkeypatch: pytest.MonkeyPatch, record: dict[str, str]
) -> None:
    fakes = _fake_writer(monkeypatch)
    known_tvs.remember_tvs(CONFIG, record)
    assert json.loads(fakes["fdopen"].return_value.saved) == {"tvs": []}
