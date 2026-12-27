"""The pipe that carries the sealed token to the elevated step."""

import sys
import threading
from pathlib import Path

import pytest

from uniover_agent.adapters import presence_pipe
from uniover_agent.adapters.presence_pipe import PIPE_PREFIX, PipeHandoffStore

if sys.platform == "win32":
    import _winapi

needs_windows = pytest.mark.skipif(sys.platform != "win32", reason="named pipes of Windows")


@needs_windows
def test_the_sealed_token_is_delivered_once_and_the_pipe_ends_with_the_request() -> None:
    store = PipeHandoffStore()
    path = store.write(b"sealed")
    assert str(path).startswith(PIPE_PREFIX)
    with open(path, "rb", buffering=0) as reader:
        assert reader.read(64) == b"sealed"
        with pytest.raises(OSError):
            open(path, "rb")
    store.discard(path)
    with pytest.raises(FileNotFoundError):
        open(path, "rb")


@needs_windows
def test_a_request_nobody_answers_leaves_no_pipe_and_no_thread() -> None:
    before = threading.active_count()
    store = PipeHandoffStore()
    path = store.write(b"sealed")
    store.discard(path)
    store.discard(path)
    assert threading.active_count() == before
    with pytest.raises(FileNotFoundError):
        open(path, "rb")


@needs_windows
def test_a_write_stuck_on_a_reader_leaves_no_pipe_and_no_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_write = _winapi.WriteFile

    def write_past_the_buffer(handle: int, blob: bytes, overlapped: bool) -> object:
        return real_write(handle, blob * 1_000_000, overlapped=overlapped)

    monkeypatch.setattr(_winapi, "WriteFile", write_past_the_buffer)
    monkeypatch.setattr(presence_pipe, "_JOIN_SECONDS", 0.2)
    before = threading.active_count()
    store = PipeHandoffStore()
    path = store.write(b"sealed")
    with open(path, "rb", buffering=0) as reader:
        assert reader.read(1) == b"s"  # the write started and cannot finish
        store.discard(path)
        assert threading.active_count() == before
    with pytest.raises(FileNotFoundError):
        open(path, "rb")


@needs_windows
def test_two_requests_do_not_share_a_name() -> None:
    store = PipeHandoffStore()
    paths = [store.write(b"one"), store.write(b"two")]
    try:
        assert len(set(paths)) == 2
        with open(paths[1], "rb", buffering=0) as reader:
            assert reader.read(64) == b"two"
    finally:
        for path in paths:
            store.discard(path)


@pytest.mark.skipif(sys.platform == "win32", reason="other platforms have no elevated step")
def test_other_platforms_have_no_handoff() -> None:
    store = PipeHandoffStore()
    with pytest.raises(OSError, match="Windows"):
        store.write(b"sealed")
    store.discard(Path("anything"))
