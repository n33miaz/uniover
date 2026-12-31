"""Direct tests of the on-disk state of the free TV."""

import json
from pathlib import Path

import pytest

from uniover_agent.core.tv.livre_state_file import LivreStateFile

MAC = "AA:BB:CC:00:00:01"
OTHER_MAC = "AA:BB:CC:00:00:02"


def read(path: Path) -> object:
    return json.loads(path.read_text(encoding="utf-8"))


def test_the_path_callable_is_resolved_once_at_the_first_use(tmp_path: Path) -> None:
    calls: list[None] = []

    def where() -> Path:
        calls.append(None)
        return tmp_path / f"state-{len(calls)}.json"

    state = LivreStateFile(where)
    assert calls == []

    state.save({"a": 1})
    assert state.load() == {"a": 1}
    state.delete()

    assert len(calls) == 1
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("first_use", ["load", "delete"])
def test_reading_and_deleting_also_resolve_the_path(tmp_path: Path, first_use: str) -> None:
    calls: list[None] = []

    def where() -> Path:
        calls.append(None)
        return tmp_path / "state.json"

    state = LivreStateFile(where)
    getattr(state, first_use)()

    assert len(calls) == 1


def test_a_missing_file_loads_empty_and_creates_nothing(tmp_path: Path) -> None:
    state = LivreStateFile(tmp_path / "absent" / "state.json")

    assert state.load() == {}
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    "content",
    [b"", b'{"a": ', b"\xff\xfe\x00", b"[1, 2]", b'"text"', b"7", b"null"],
)
def test_content_that_is_not_a_json_object_loads_empty(tmp_path: Path, content: bytes) -> None:
    path = tmp_path / "state.json"
    path.write_bytes(content)

    assert LivreStateFile(path).load() == {}
    assert path.read_bytes() == content


def test_an_unreadable_path_loads_empty(tmp_path: Path) -> None:
    assert LivreStateFile(tmp_path).load() == {}


def test_save_creates_parents_and_writes_indented_utf8(tmp_path: Path) -> None:
    path = tmp_path / "one" / "two" / "state.json"

    LivreStateFile(path).save({"name": "televisão", "disabled": ["a"]})

    text = path.read_bytes().decode("utf-8")
    assert "televisão" in text
    assert '\n  "disabled": [' in text
    assert read(path) == {"name": "televisão", "disabled": ["a"]}
    assert list(path.parent.iterdir()) == [path]


def test_save_replaces_the_whole_state(tmp_path: Path) -> None:
    state = LivreStateFile(tmp_path / "state.json")
    state.save({"old": 1})

    state.save({"new": 2})

    assert state.load() == {"new": 2}


def test_save_records_the_mac_without_changing_the_given_data(tmp_path: Path) -> None:
    state = LivreStateFile(tmp_path / "state.json", lambda: MAC)
    data = {"a": 1}

    state.save(data)

    assert state.load() == {"a": 1, "mac": MAC}
    assert data == {"a": 1}


@pytest.mark.parametrize("unknown", [None, ""])
def test_an_unknown_mac_is_not_recorded(tmp_path: Path, unknown: str | None) -> None:
    state = LivreStateFile(tmp_path / "state.json", lambda: unknown)

    state.save({"a": 1})

    assert state.load() == {"a": 1}


def test_the_mac_is_asked_at_each_save_until_one_is_known(tmp_path: Path) -> None:
    answers = iter([None, MAC])
    state = LivreStateFile(tmp_path / "state.json", lambda: next(answers))

    state.save({"a": 1})
    assert state.load() == {"a": 1}
    state.save({"a": 2})

    assert state.load() == {"a": 2, "mac": MAC}


@pytest.mark.parametrize("now", [None, OTHER_MAC])
def test_the_recorded_mac_wins_over_later_ones(tmp_path: Path, now: str | None) -> None:
    path = tmp_path / "state.json"
    LivreStateFile(path, lambda: MAC).save({"a": 1})

    LivreStateFile(path, lambda: now).save({"a": 2, "mac": OTHER_MAC})

    assert read(path) == {"a": 2, "mac": MAC}


def test_delete_forgets_the_recorded_mac(tmp_path: Path) -> None:
    path = tmp_path / "state.json"
    LivreStateFile(path, lambda: MAC).save({})
    state = LivreStateFile(path, lambda: OTHER_MAC)

    state.delete()
    state.save({})

    assert state.load() == {"mac": OTHER_MAC}


def test_delete_removes_only_the_state_file_and_can_repeat(tmp_path: Path) -> None:
    neighbour = tmp_path / "other.json"
    neighbour.write_text("{}", encoding="utf-8")
    state = LivreStateFile(tmp_path / "state.json")
    state.save({"a": 1})

    state.delete()
    state.delete()

    assert list(tmp_path.iterdir()) == [neighbour]


def test_data_that_cannot_be_serialized_keeps_the_previous_state(tmp_path: Path) -> None:
    state = LivreStateFile(tmp_path / "state.json")
    state.save({"a": 1})

    with pytest.raises(TypeError):
        state.save({"a": object()})

    assert state.load() == {"a": 1}


def test_a_failed_replace_keeps_the_previous_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = LivreStateFile(tmp_path / "state.json")
    state.save({"a": 1})

    def refuse(self: Path, target: Path) -> Path:
        raise PermissionError("in use")

    monkeypatch.setattr(Path, "replace", refuse)

    with pytest.raises(PermissionError):
        state.save({"a": 2})

    assert state.load() == {"a": 1}
    state_after_restart = LivreStateFile(tmp_path / "state.json")
    assert state_after_restart.load() == {"a": 1}
