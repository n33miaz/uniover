"""Adopting the state files of earlier versions: hostile names, two TVs after the same file, and a
failure between the steps. The everyday adoption is in `test_tv_state_per_tv`."""

import logging
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_state_files import (
    LIGHT_FILE,
    LIVRE_FILE,
    SHARED_LIGHT_OWNER,
    claim_shared_light_file,
    light_state_path,
    livre_state_path,
)
from uniover_agent.config import tv_cert_dir

from .test_tv_composition import TV_HOST
from .test_tv_state_per_tv import (
    FACTORY_STATE,
    MAC_A,
    MAC_B,
    light_state,
    new_light,
    new_livre,
    old_light,
    old_livre,
    read,
    refuse_renames,
    write,
)

LIGHT = light_state("1.25")
VERY_LONG = "x" * 5000


def light(name: str, *macs: str) -> Path:
    """Where the light settings of this TV are, as asked by an agent that just started."""
    return light_state_path(installation_base(), tv_cert_dir(name), name, macs)


def livre(name: str, *macs: str, host: str = TV_HOST) -> Path:
    """Where the TV Livre state of this TV is, as asked by an agent that just started."""
    return livre_state_path(installation_base(), tv_cert_dir(name), host, macs)


def aside(path: Path, mac: str) -> Path:
    return path.with_name(f"{path.stem}.{mac.replace(':', '').lower()}.json")


def owner_mark() -> Path:
    return installation_base() / SHARED_LIGHT_OWNER


def of(mac: str, data: dict[str, Any]) -> dict[str, Any]:
    return {**data, "mac": mac}


def files_in(folder: Path) -> list[str]:
    return sorted(path.name for path in folder.iterdir())


# --- hostile names ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name",
    [
        pytest.param("..", id="parent"),
        pytest.param("../../outside", id="slashes"),
        pytest.param("..\\..\\outside", id="backslashes"),
        pytest.param("C:\\outside", id="drive"),
        pytest.param("a\0b", id="null-character"),
        pytest.param("CON", id="con"),
        pytest.param("NUL", id="nul"),
        pytest.param("COM1", id="com1"),
        pytest.param("aux.txt", id="aux-with-extension"),
        pytest.param(VERY_LONG, id="very-long"),
    ],
)
def test_a_hostile_tv_name_neither_loses_the_old_file_nor_leaves_the_base(name: str) -> None:
    """Windows may refuse a folder with a reserved name: the old file then stays in use."""
    write(old_light(), LIGHT)

    path = light(name, MAC_A)

    assert path == old_light() or path.parent.parent == installation_base() / "tv"
    assert path.parent.name not in {"", ".", ".."}
    assert read(path) == of(MAC_A, LIGHT)
    assert old_light().exists() == (path == old_light())
    assert light(name, MAC_A) == path
    assert read(path) == of(MAC_A, LIGHT)


@pytest.mark.parametrize(
    ("host", "old_name"),
    [
        pytest.param("..", "tv-livre-...json", id="parent"),
        pytest.param("/../outside", "tv-livre-_.._outside.json", id="slashes"),
        pytest.param("\\..\\outside", "tv-livre-_.._outside.json", id="backslashes"),
        pytest.param("a\0b", "tv-livre-a_b.json", id="null-character"),
        pytest.param("CON", "tv-livre-CON.json", id="con"),
        pytest.param("fe80::1%12", "tv-livre-fe80__1_12.json", id="ipv6-zone"),
    ],
)
def test_a_hostile_address_only_names_a_file_of_the_base(host: str, old_name: str) -> None:
    outside = [
        write(installation_base() / "outside.json", {"factory": "x/.Y"}),
        write(installation_base().parent / "outside.json", {"factory": "x/.Y"}),
    ]
    old = write(installation_base() / old_name, FACTORY_STATE)

    path = livre("tv", MAC_A, host=host)

    assert path == new_livre()
    assert read(path) == of(MAC_A, FACTORY_STATE)
    assert not old.exists()
    assert [read(file) for file in outside] == [{"factory": "x/.Y"}] * 2


@pytest.mark.parametrize("length", [300, 5000])
def test_an_address_too_long_for_a_file_name_keeps_the_state_of_the_tv(length: int) -> None:
    host = "h" * length
    assert livre("tv", MAC_A, host=host) == new_livre()
    assert not new_livre().exists()

    write(new_livre(), FACTORY_STATE)

    assert livre("tv", MAC_A, host=host) == new_livre()
    assert read(new_livre()) == of(MAC_A, FACTORY_STATE)


@pytest.mark.parametrize(
    ("recorded", "kept_name"),
    [
        pytest.param("../../outside", "tv-livre.outside.json", id="slashes"),
        pytest.param("..\\..\\outside", "tv-livre.outside.json", id="backslashes"),
        pytest.param("..", "tv-livre..json", id="parent"),
        pytest.param("CON", "tv-livre.con.json", id="con"),
    ],
)
def test_a_hostile_recorded_mac_is_set_aside_in_the_same_folder(
    recorded: str, kept_name: str
) -> None:
    write(new_livre(), of(recorded, FACTORY_STATE))

    path = livre("tv", MAC_A)

    assert path == new_livre()
    assert files_in(path.parent) == [kept_name]
    assert read(path.with_name(kept_name)) == of(recorded, FACTORY_STATE)


def test_a_recorded_mac_too_long_for_a_file_name_is_left_alone_and_not_applied() -> None:
    foreign = write(new_livre(), of(VERY_LONG, FACTORY_STATE))

    path = livre("tv", MAC_A)

    assert path == aside(new_livre(), MAC_A)
    assert not path.exists()
    assert read(foreign) == of(VERY_LONG, FACTORY_STATE)


# --- two TVs after the same old file ----------------------------------------------------------


def test_the_file_of_an_address_goes_only_to_the_first_of_two_tvs() -> None:
    write(old_livre(), FACTORY_STATE)

    first, second = livre("tv-a", MAC_A), livre("tv-b", MAC_B)

    assert read(first) == of(MAC_A, FACTORY_STATE)
    assert second == new_livre("tv-b")
    assert not second.exists()
    assert livre("tv-a", MAC_A) == first
    assert read(first) == of(MAC_A, FACTORY_STATE)


def test_an_old_file_that_did_not_move_still_belongs_to_the_tv_that_used_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write(old_livre(), FACTORY_STATE)
    with monkeypatch.context() as broken:
        refuse_renames(broken, old_livre().name)
        assert livre("tv-a", MAC_A) == old_livre()

    second = livre("tv-b", MAC_B)

    assert second == new_livre("tv-b")
    assert not second.exists()
    assert read(old_livre()) == of(MAC_A, FACTORY_STATE)
    assert livre("tv-a", MAC_A) == new_livre("tv-a")
    assert read(new_livre("tv-a")) == of(MAC_A, FACTORY_STATE)


def test_long_names_that_share_a_folder_do_not_share_the_state() -> None:
    first, second = f"{VERY_LONG}-a", f"{VERY_LONG}-b"
    assert tv_cert_dir(first) == tv_cert_dir(second)
    write(old_light(), LIGHT)
    assert claim_shared_light_file(installation_base(), first)
    assert not claim_shared_light_file(installation_base(), second)

    assert not light(second, MAC_B).exists()
    assert read(light(first, MAC_A)) == of(MAC_A, LIGHT)
    write(light(second, MAC_B), of(MAC_B, light_state("0.75")))

    assert read(light(first, MAC_A)) == of(MAC_A, LIGHT)
    assert read(light(second, MAC_B)) == of(MAC_B, light_state("0.75"))


@pytest.mark.parametrize("damage", ["not-text", "folder"])
def test_a_mark_that_cannot_be_read_gives_the_shared_file_to_nobody(damage: str) -> None:
    write(old_light(), LIGHT)
    if damage == "folder":
        owner_mark().mkdir()
    else:
        owner_mark().write_bytes(b"\xff\xfe")

    for name, mac in (("tv-a", MAC_A), ("tv-b", MAC_B)):
        path = light(name, mac)
        assert path == new_light(name)
        assert not path.exists()

    assert read(old_light()) == LIGHT


# --- a failure between the steps --------------------------------------------------------------


def test_a_mark_half_written_by_an_interrupted_start_does_not_count() -> None:
    write(old_light(), LIGHT)
    half = owner_mark().with_name(owner_mark().name + ".tmp")
    half.write_text("tv-b", encoding="utf-8")

    assert claim_shared_light_file(installation_base(), "tv-a")

    assert not half.exists()
    assert not claim_shared_light_file(installation_base(), "tv-b")
    assert read(light("tv-a", MAC_A)) == of(MAC_A, LIGHT)


def test_a_mark_that_cannot_be_written_does_not_stop_the_move(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    write(old_light(), LIGHT)
    with monkeypatch.context() as broken, caplog.at_level(logging.WARNING):
        refuse_renames(broken, owner_mark().name + ".tmp")
        assert light("tv-a", MAC_A) == new_light("tv-a")

    assert owner_mark().name in caplog.text
    assert read(new_light("tv-a")) == of(MAC_A, LIGHT)
    assert not old_light().exists()
    assert not light("tv-b", MAC_B).exists()


def test_a_mark_left_behind_after_the_move_changes_nothing(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    write(old_light(), LIGHT)
    real = Path.unlink

    def unlink(path: Path, missing_ok: bool = False) -> None:
        if path.name == SHARED_LIGHT_OWNER:
            raise PermissionError(13, "in use")
        real(path, missing_ok=missing_ok)

    with monkeypatch.context() as broken, caplog.at_level(logging.WARNING):
        broken.setattr(Path, "unlink", unlink)
        assert light("tv-a", MAC_A) == new_light("tv-a")

    assert "PermissionError" in caplog.text
    assert owner_mark().exists()
    assert not light("tv-b", MAC_B).exists()
    assert light("tv-a", MAC_A) == new_light("tv-a")
    assert read(new_light("tv-a")) == of(MAC_A, LIGHT)


def test_a_tv_folder_that_cannot_be_created_delays_the_move() -> None:
    """What was saved in the old file meanwhile goes along when the folder can be created."""
    write(old_livre(), FACTORY_STATE)
    write(old_light(), LIGHT)
    blocker = installation_base() / "tv"
    blocker.write_text("a file where the folder should be", encoding="utf-8")

    assert livre("tv-a", MAC_A) == old_livre()
    assert light("tv-a", MAC_A) == old_light()
    assert read(old_livre()) == of(MAC_A, FACTORY_STATE)
    write(old_light(), of(MAC_A, light_state("1.5")))
    blocker.unlink()

    assert livre("tv-a", MAC_A) == new_livre("tv-a")
    assert light("tv-a", MAC_A) == new_light("tv-a")
    assert read(new_livre("tv-a")) == of(MAC_A, FACTORY_STATE)
    assert read(new_light("tv-a")) == of(MAC_A, light_state("1.5"))
    assert files_in(installation_base()) == ["tv"]


def test_a_mac_not_recorded_after_the_move_is_recorded_at_the_next_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write(old_livre(), FACTORY_STATE)
    write(old_light(), LIGHT)
    with monkeypatch.context() as broken:
        refuse_renames(broken, LIVRE_FILE + ".tmp", LIGHT_FILE + ".tmp")
        assert read(livre("tv-a", MAC_A)) == FACTORY_STATE
        assert read(light("tv-a", MAC_A)) == LIGHT

    assert read(livre("tv-a", MAC_A)) == of(MAC_A, FACTORY_STATE)
    assert read(light("tv-a", MAC_A)) == of(MAC_A, LIGHT)
    assert files_in(tv_cert_dir("tv-a")) == [LIGHT_FILE, LIVRE_FILE]


def test_a_state_set_aside_that_cannot_come_back_is_used_where_it_is(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kept = write(aside(new_livre(), MAC_A), of(MAC_A, FACTORY_STATE))
    with monkeypatch.context() as broken:
        refuse_renames(broken, kept.name)
        assert livre("tv", MAC_A) == kept
    assert read(kept) == of(MAC_A, FACTORY_STATE)

    assert livre("tv", MAC_A) == new_livre()
    assert read(new_livre()) == of(MAC_A, FACTORY_STATE)
    assert not kept.exists()


def test_a_state_already_set_aside_is_never_overwritten() -> None:
    earlier = write(aside(new_livre(), MAC_A), of(MAC_A, {"factory": "x/.Y"}))
    write(new_livre(), of(MAC_A, FACTORY_STATE))

    second = livre("tv", MAC_B)
    assert second == aside(new_livre(), MAC_B)
    assert not second.exists()
    write(second, of(MAC_B, {"factory": "z/.W"}))

    assert read(livre("tv", MAC_B)) == of(MAC_B, {"factory": "z/.W"})
    assert read(livre("tv", MAC_A)) == of(MAC_A, FACTORY_STATE)
    assert read(earlier) == of(MAC_A, {"factory": "x/.Y"})
