"""The closed list of roots of the file manager."""

import os
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_store
from uniover_agent.adapters.pc_files_store import MANAGER_IDS, Limits, manager_roots, open_root
from uniover_agent.core.pc.files.paths import FileRefusedError, Places

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
NAMES = ["desktop", "documents", "downloads", "pictures", "music", "videos"]


@pytest.fixture
def known(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    """The answers of the known-folder API, by the id of the root."""
    folders = {name: f"C:\\Users\\me\\{name}" for name in NAMES}
    by_guid = {guid: name for name, (_, guid) in pc_files_store._MANAGED.items()}
    monkeypatch.setattr(pc_files_store, "_known_folder", lambda guid: folders[by_guid[guid]])
    return folders


@pytest.fixture
def opened(known: dict[str, str], monkeypatch: pytest.MonkeyPatch) -> dict[str, Exception]:
    """Stores that only have a place; the ones here fail to open."""
    failures: dict[str, Exception] = {}

    def open_store(root: Path, _places: object, _limits: object) -> Any:
        if str(root) in failures:
            raise failures[str(root)]
        return SimpleNamespace(place=str(root))

    monkeypatch.setattr(pc_files_store, "PcFilesStore", open_store)
    monkeypatch.setattr(pc_files_store, "system_places", lambda _: None)
    monkeypatch.setattr(
        pc_files_store, "open_inbox", lambda *_: SimpleNamespace(place="C:\\Users\\me\\inbox")
    )
    return failures


def ids() -> list[str]:
    return [root.id for root in manager_roots(Limits(), ())]


def test_the_list_has_the_inbox_and_the_folders_of_the_user(opened: dict[str, Exception]) -> None:
    roots = manager_roots(Limits(), ())
    assert [root.id for root in roots] == ["inbox", *NAMES] == list(MANAGER_IDS)
    assert roots[0].label == "Arquivos recebidos"
    assert all("\\" not in root.label for root in roots)


def test_a_folder_that_cannot_be_served_never_stops_the_others(
    known: dict[str, str], opened: dict[str, Exception]
) -> None:
    known["desktop"] = ""
    opened[known["documents"]] = FileRefusedError("place")
    opened[known["pictures"]] = OSError("gone")
    known["music"] = known["videos"].upper()
    assert ids() == ["inbox", "downloads", "music"]


def test_only_an_id_of_the_list_opens_a_root(opened: dict[str, Exception]) -> None:
    assert open_root("music", Limits(), ()).place.endswith("music")
    assert open_root("inbox", Limits(), ()).place.endswith("inbox")
    for identifier in ("", "Music", "C:\\Users\\me\\music", "..", "other"):
        with pytest.raises(FileRefusedError, match="missing"):
            open_root(identifier, Limits(), ())


@windows_only
def test_the_real_folders_pass_the_same_judgement_as_the_inbox(
    known: dict[str, str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import _winapi  # noqa: PLC0415 - only exists on Windows

    home = Path(os.path.realpath(tmp_path)) / "Users" / "me"
    for name in NAMES:
        known[name] = str(home / name)
    for name in ("desktop", "downloads", "AppData/videos"):
        (home / name).mkdir(parents=True)
    _winapi.CreateJunction(str(home / "desktop"), str(home / "pictures"))
    # Moved by the user to a place that is never served, and to the same place as another one.
    known["videos"] = str(home / "AppData" / "videos")
    known["music"] = str(home / "Desktop")
    places = Places(str(home.parent), str(home), (str(home.parent.parent / "Windows"),))
    monkeypatch.setattr(pc_files_store, "system_places", lambda _: places)
    try:
        assert ids() == ["inbox", "desktop", "downloads"]
        assert (home / "downloads" / "uniover").is_dir()
        assert not (home / "documents").exists()
    finally:
        (home / "pictures").unlink()
