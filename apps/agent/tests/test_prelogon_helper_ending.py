"""Keys and images in flight when the access to the sign-in screen ends."""

import threading
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from tests.support_prelogon_helper import (
    ENDINGS,
    KEYS,
    SCREEN,
    TYPING,
    Bench,
    FakeWin,
    _sign_in,
    windows_only,
)
from tests.support_prelogon_helper import bench as bench  # noqa: PLC0414 - fixture
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.composition import secure_desktop
from uniover_agent.core.pc.secure_desktop import (
    capture_message,
    encode_message,
)


@ENDINGS
def test_keys_being_prepared_when_the_access_ends_are_not_typed(
    bench: Bench, ending: Callable[[Bench], None]
) -> None:
    bench.greet()
    bench.prove()
    bench.meanwhile = lambda: ending(bench)
    assert bench.ask(TYPING)[0] == {"ok": False, "error": "unlock_required"}
    assert bench.typed == []


@windows_only
def test_the_native_batch_is_dropped_when_someone_signs_in_while_it_is_built(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    sent: list[int] = []
    convert = pc_windows.to_native

    def slow(raw: Any) -> Any:
        bench.meanwhile()
        return convert(raw)

    def send_input(count: int, *_: Any) -> int:
        sent.append(count)
        return count

    monkeypatch.setattr(pc_windows, "to_native", slow)
    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(bench.worker, "_send", win.send_events)
    bench.greet()
    bench.prove()
    assert bench.ask(TYPING)[0] == {"ok": True, "sent": 2}
    bench.meanwhile = lambda: _sign_in(bench)
    assert bench.ask(TYPING)[0]["ok"] is False
    assert sent == [2]


@windows_only
@pytest.mark.parametrize("ending", ["revoke", "close"])
def test_an_ending_waits_for_the_batch_that_is_leaving(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    ended = threading.Event()
    over_while_sending: list[bool] = []

    def end() -> None:
        bench.gate.revoke() if ending == "revoke" else bench.broker.close()
        ended.set()

    def send_input(count: int, *_: Any) -> int:
        threading.Thread(target=end, daemon=True).start()
        over_while_sending.append(ended.wait(0.2))
        return count

    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(bench.worker, "_send", win.send_events)
    bench.greet()
    bench.prove()
    assert bench.ask(TYPING)[0]["ok"] is True
    assert ended.wait(5)
    assert bench.ask(TYPING)[0] == {"ok": False, "error": "unlock_required"}
    assert over_while_sending == [False]


@windows_only
@pytest.mark.parametrize("release_taken", [True, False])
def test_a_batch_taken_in_part_leaves_no_key_down(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, release_taken: bool
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    calls: list[list[tuple[int, int]]] = []
    revoked = threading.Event()
    revoked_before_the_release: list[bool] = []

    def revoke() -> None:
        bench.gate.revoke()
        revoked.set()

    def send_input(count: int, array: Any, _size: int) -> int:
        calls.append([(raw.union.ki.wVk, raw.union.ki.dwFlags) for raw in array])
        if len(calls) == 1:
            threading.Thread(target=revoke, daemon=True).start()
            return 1  # the key went down and its release was not taken
        revoked_before_the_release.append(revoked.wait(0.1))
        return count if release_taken else 0

    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(pc_windows, "diagnose_refusal", lambda _error: ("unknown", ""))
    monkeypatch.setattr(bench.worker, "_send", win.send_events)
    bench.greet()
    bench.prove()
    assert bench.ask(TYPING)[0] == {"ok": True, "sent": 1}
    assert calls[0] == [(0x41, 0), (0x41, 2)]
    assert calls[1:] == [[(0x41, 2)]] * (1 if release_taken else pc_windows.LET_GO_TRIES)
    assert not any(revoked_before_the_release)
    assert revoked.wait(5)


@windows_only
def test_without_a_hold_a_batch_taken_in_part_is_only_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    calls: list[int] = []

    def send_input(count: int, *_: Any) -> int:
        calls.append(count)
        return 1

    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(pc_windows, "diagnose_refusal", lambda _error: ("unknown", ""))
    assert win.send_events(KEYS) == 1  # the lock screen: who asked releases, as before
    assert calls == [2]


@ENDINGS
def test_an_image_being_copied_when_the_access_ends_does_not_leave(
    bench: Bench, ending: Callable[[Bench], None]
) -> None:
    bench.greet()
    bench.prove()
    bench.meanwhile = lambda: ending(bench)
    reply, body, _keep = bench.broker.handle(SCREEN)
    assert bench.grabs == 1
    assert (reply["ok"], body) == (False, b"")


def test_an_image_ready_to_leave_is_dropped_when_the_access_is_revoked(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bench.greet()
    bench.prove()
    channel = FakeWin(tmp_path)
    channel.requests = [encode_message(SCREEN)]

    def encode(reply: dict[str, Any], body: bytes = b"") -> bytes:
        if body:
            bench.gate.revoke()
        return encode_message(reply, body)

    monkeypatch.setattr(secure_desktop, "encode_message", encode)
    slots = threading.BoundedSemaphore(1)
    assert slots.acquire()
    secure_desktop._serve(channel, bench.broker, threading.Lock(), slots)
    assert bench.grabs == 1
    assert channel.replies == [{"ok": False, "error": "unlock_required"}]


@windows_only
@ENDINGS
def test_an_image_stops_between_two_writes_when_the_access_ends(
    bench: Bench,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    ending: Callable[[Bench], None],
) -> None:
    written: list[int] = []

    def write_file(_handle: int, chunk: bytes, size: int, done: Any, _overlapped: None) -> bool:
        written.append(len(chunk))
        done._obj.value = size
        ending(bench)
        return True

    closed: list[int] = []
    kernel = SimpleNamespace(WriteFile=write_file, CloseHandle=closed.append)
    monkeypatch.setattr(win, "_kernel32", kernel)
    side = 1024
    pixels = bytes(side * side * 3)
    monkeypatch.setattr(bench.worker, "_grab", lambda _request: (side, side, pixels))
    bench.greet()
    bench.prove()
    requests = FakeWin(tmp_path)
    requests.requests = [encode_message(capture_message((0, 0, side, side)))]
    channel = win.PipeChannel(7)
    monkeypatch.setattr(channel, "read_exact", requests.read_exact)
    slots = threading.BoundedSemaphore(1)
    assert slots.acquire()
    secure_desktop._serve(channel, bench.broker, threading.Lock(), slots)
    assert written == [1 << 20]
    assert closed == [7]
