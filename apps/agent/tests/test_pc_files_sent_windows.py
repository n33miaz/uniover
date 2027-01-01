"""The removal of a delivered copy by the real store: only the very file the agent placed."""

import os
import sys
from pathlib import Path

import pytest

from uniover_agent.adapters.pc_files_sent import SentCopies
from uniover_agent.adapters.pc_files_store import Limits, PcFilesStore
from uniover_agent.core.pc.files.paths import FileRefusedError, Places

if sys.platform != "win32":
    pytest.skip("precisa do Windows", allow_module_level=True)

NAME = ("report.pdf",)


@pytest.fixture
def store(tmp_path: Path) -> PcFilesStore:
    home = Path(os.path.realpath(tmp_path)) / "Users" / "me"
    root = home / "Downloads"
    root.mkdir(parents=True)
    (root / NAME[0]).write_bytes(b"copy")
    places = Places(str(home.parent), str(home), (str(home.parent.parent / "Windows"),))
    return PcFilesStore(root, places, Limits())


def test_a_downloaded_copy_is_removed_after_the_delay(store: PcFilesStore, tmp_path: Path) -> None:
    now = 1000.0
    sent = SentCopies(tmp_path / "records", lambda: store, 60, now=lambda: now)
    sent.note(NAME)
    sent.downloaded(store, NAME)
    assert sent.expire() == 0
    now += 60
    assert sent.expire() == 1
    assert not store.taken(NAME)


def test_another_file_with_the_same_name_stays(store: PcFilesStore) -> None:
    identity = store.identity(NAME)
    path = Path(store.place) / NAME[0]
    path.unlink()
    path.write_bytes(b"mine")
    assert not store.discard(NAME, identity)
    assert path.read_bytes() == b"mine"


def test_a_copy_open_for_writing_stays(store: PcFilesStore) -> None:
    identity = store.identity(NAME)
    path = Path(store.place) / NAME[0]
    with path.open("r+b"), pytest.raises(FileRefusedError) as error:
        store.discard(NAME, identity)
    assert error.value.reason == "busy"
    assert path.read_bytes() == b"copy"


def test_a_copy_with_a_second_name_stays(store: PcFilesStore) -> None:
    identity = store.identity(NAME)
    path = Path(store.place) / NAME[0]
    os.link(path, path.with_name("second.pdf"))
    with pytest.raises(FileRefusedError) as error:
        store.discard(NAME, identity)
    assert error.value.reason == "link"
    assert path.exists()
