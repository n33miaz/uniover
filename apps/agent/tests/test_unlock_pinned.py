"""Pinned confirmer keys for the unlock gate: no file keeps ADR 0036, a broken file fails closed."""

import base64
import json
import logging
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from uniover_agent.adapters.diagnostics_file import DiagnosticsLogHandler, FileDiagnosticStore
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.composition import secure_desktop
from uniover_agent.core.diagnostics import DiagnosticsRecorder
from uniover_agent.core.pc.unlock_gate import UnlockGate, encode_proof, proof_message

DEVICE = "pc-sala"
SESSION = 3
OWNER_KEY = Ed25519PrivateKey.generate()


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class FakeGuard:
    """Answers who may write the file without touching its real access list."""

    def __init__(self, answer: str | OSError | None = None) -> None:
        self.answer = answer
        self.asked: list[Path] = []

    def refusal(self, path: Path) -> str | None:
        self.asked.append(path)
        if isinstance(self.answer, OSError):
            raise self.answer
        return self.answer


@pytest.fixture(autouse=True)
def stray_log(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    """The diagnostics log handler that `run` tests earlier in the process leave behind: every
    refusal logged here opens its queue file, in a folder that is not the test's."""
    store = FileDiagnosticStore(tmp_path_factory.mktemp("stray-log"))
    handler = DiagnosticsLogHandler(DiagnosticsRecorder(store, SystemClock()))
    log = logging.getLogger("uniover_agent")
    log.addHandler(handler)
    yield
    log.removeHandler(handler)


def _spy_on_opens(
    monkeypatch: pytest.MonkeyPatch, folder: Path, answer: Callable[..., Any] = Path.open
) -> list[Path]:
    """Records, and hands to `answer`, what `Path.open` is asked for inside `folder`. Any other
    file, such as a log handler's own, opens as usual and is not recorded."""
    opened: list[Path] = []
    real_open = Path.open

    def spy(path: Path, *args: Any, **options: Any) -> Any:
        # A junction's target read back from the link carries the `\\?\` prefix on Windows.
        if not Path(str(path).removeprefix("\\\\?\\")).is_relative_to(folder):
            return real_open(path, *args, **options)
        opened.append(path)
        return answer(path, *args, **options)

    monkeypatch.setattr(Path, "open", spy)
    return opened


def _pinned(
    folder: Path, session: int = SESSION, guard: FakeGuard | None = None
) -> UnlockGate | None:
    return secure_desktop._pinned_gate(
        folder, session, monotonic=Clock(), guard=guard or FakeGuard()
    )


def _encoded(key: Ed25519PrivateKey) -> str:
    raw = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return base64.b64encode(raw).decode()


def _write(folder: Path, document: object) -> None:
    text = document if isinstance(document, str) else json.dumps(document)
    (folder / secure_desktop.UNLOCK_FILE).write_text(text, encoding="utf-8")


def _opens(gate: UnlockGate, key: Ed25519PrivateKey = OWNER_KEY) -> bool:
    gate.arm()
    nonce = gate.challenge()
    assert nonce is not None
    signature = key.sign(proof_message(DEVICE, SESSION, nonce, 60))
    return gate.authorize(encode_proof(nonce, 60, signature), object())


def test_no_pinned_file_means_no_gate(tmp_path: Path) -> None:
    guard = FakeGuard("anyone can write it")
    assert _pinned(tmp_path, guard=guard) is None
    assert _pinned(tmp_path / "missing", guard=guard) is None
    assert guard.asked == []


def test_pinned_keys_verify_proofs_for_this_pc_and_session(tmp_path: Path) -> None:
    other = Ed25519PrivateKey.generate()
    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(other), _encoded(OWNER_KEY)]})
    gate = _pinned(tmp_path)
    assert gate is not None
    assert _opens(gate)
    assert not _opens(gate, Ed25519PrivateKey.generate())
    wrong_session = _pinned(tmp_path, SESSION + 1)
    assert wrong_session is not None
    assert not _opens(wrong_session)


@pytest.mark.parametrize(
    "document",
    [
        "{not json",
        [],
        {"device": DEVICE},
        {"device": DEVICE, "keys": []},
        {"device": DEVICE, "keys": "AAAA"},
        {"device": DEVICE, "keys": ["not-base64!"]},
        {"device": DEVICE, "keys": [base64.b64encode(b"short").decode()]},
        {"device": "", "keys": [_encoded(OWNER_KEY)]},
        {"device": 7, "keys": [_encoded(OWNER_KEY)]},
        {"keys": [_encoded(OWNER_KEY)]},
        # Valid even when cut at the limit: only the size check can refuse it.
        pytest.param(
            json.dumps({"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
            + " " * secure_desktop.MAX_UNLOCK_FILE_BYTES,
            id="over-the-size-limit",
        ),
    ],
)
def test_a_broken_pinned_file_gives_a_gate_that_refuses_every_proof(
    tmp_path: Path, document: object
) -> None:
    _write(tmp_path, document)
    gate = _pinned(tmp_path)
    assert gate is not None  # never falls back to the ungated bridge
    assert not _opens(gate)


def test_an_unreadable_pinned_file_fails_closed(tmp_path: Path) -> None:
    (tmp_path / secure_desktop.UNLOCK_FILE).mkdir()  # exists, but reading it raises
    gate = _pinned(tmp_path)
    assert gate is not None
    assert not _opens(gate)


@pytest.mark.parametrize(
    "answer",
    ["another account can write it", PermissionError(5, "denied"), FileNotFoundError(2, "gone")],
    ids=["writable", "unreadable-permissions", "vanished"],
)
def test_a_pinned_file_others_may_write_gives_a_gate_that_refuses_every_proof(
    tmp_path: Path, answer: str | OSError
) -> None:
    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
    guard = FakeGuard(answer)
    gate = _pinned(tmp_path, guard=guard)
    assert gate is not None  # a failed check never falls back to the ungated bridge
    assert guard.asked == [tmp_path / secure_desktop.UNLOCK_FILE]
    assert not _opens(gate)


def _link(link: Path, target: Path) -> None:
    """A link any account can create: a junction on Windows, a symbolic link elsewhere."""
    if sys.platform == "win32":
        import _winapi  # noqa: PLC0415 - Windows only

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target)


@pytest.mark.parametrize("state", ["dangling", "empty", "with-the-file"])
@pytest.mark.parametrize("below", ["", "UniOver/desktop"], ids=["folder", "above"])
def test_a_link_in_the_folders_of_the_pinned_file_closes_the_gate(
    tmp_path: Path, state: str, below: str
) -> None:
    target = tmp_path / "target"
    target.mkdir()
    _link(tmp_path / "link", target)
    folder = tmp_path / "link" / below
    if state == "with-the-file":
        folder.mkdir(parents=True, exist_ok=True)
        _write(folder, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
    elif state == "dangling":
        target.rmdir()
    guard = FakeGuard()
    gate = _pinned(folder, guard=guard)
    assert gate is not None  # hiding the file behind a link never turns the gate off
    assert not _opens(gate)
    assert guard.asked == []


@pytest.mark.parametrize("dangling", [True, False], ids=["dangling", "live"])
def test_a_link_in_place_of_the_pinned_file_closes_the_gate_unopened(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dangling: bool
) -> None:
    target = tmp_path / "target"
    target.mkdir()
    _link(tmp_path / secure_desktop.UNLOCK_FILE, target)
    if dangling:
        target.rmdir()
    opened = _spy_on_opens(monkeypatch, tmp_path)
    gate = _pinned(tmp_path)
    assert gate is not None  # the entry exists: never the ungated bridge
    assert not _opens(gate)
    assert opened == []


def test_a_refused_pinned_file_is_never_opened(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
    opened = _spy_on_opens(monkeypatch, tmp_path)
    gate = _pinned(tmp_path, guard=FakeGuard("the folder can be swapped"))
    assert gate is not None
    assert opened == []


def test_only_a_regular_file_is_checked_and_opened(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / secure_desktop.UNLOCK_FILE).mkdir()
    opened = _spy_on_opens(monkeypatch, tmp_path)
    guard = FakeGuard()
    gate = _pinned(tmp_path, guard=guard)
    assert gate is not None
    assert not _opens(gate)
    assert guard.asked == []
    assert opened == []


def test_a_pinned_file_refused_once_open_closes_the_gate(tmp_path: Path) -> None:
    class ChangedGuard(FakeGuard):
        def refusal(self, path: Path) -> str | None:
            super().refusal(path)
            return None if len(self.asked) == 1 else "another account can write it now"

    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
    guard = ChangedGuard()
    gate = _pinned(tmp_path, guard=guard)
    assert gate is not None
    assert guard.asked == [tmp_path / secure_desktop.UNLOCK_FILE] * 2
    assert not _opens(gate)


def test_a_file_swapped_only_while_it_was_opened_closes_the_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The checked path is back in place, but the open file is another one.
    other = tmp_path / "other"
    other.mkdir()
    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(Ed25519PrivateKey.generate())]})
    _write(other, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
    real_open = Path.open
    opened = _spy_on_opens(
        monkeypatch,
        tmp_path,
        lambda _path, *args: real_open(other / secure_desktop.UNLOCK_FILE, *args),
    )
    gate = _pinned(tmp_path)
    assert gate is not None
    assert opened == [tmp_path / secure_desktop.UNLOCK_FILE]
    assert not _opens(gate)


def test_a_pinned_file_that_vanishes_after_being_seen_closes_the_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})

    def gone(_path: Path, *_args: Any) -> Any:
        raise FileNotFoundError(2, "gone")

    opened = _spy_on_opens(monkeypatch, tmp_path, gone)
    gate = _pinned(tmp_path)
    assert gate is not None
    assert opened == [tmp_path / secure_desktop.UNLOCK_FILE]
    assert not _opens(gate)


def test_a_pinned_file_of_an_ordinary_account_is_refused_without_a_fake(tmp_path: Path) -> None:
    _write(tmp_path, {"device": DEVICE, "keys": [_encoded(OWNER_KEY)]})
    gate = secure_desktop._pinned_gate(tmp_path, SESSION, monotonic=Clock())
    assert gate is not None
    assert not _opens(gate)
