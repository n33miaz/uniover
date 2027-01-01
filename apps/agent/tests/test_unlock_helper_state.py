"""What the agent declares and signs for follows the helper that is running, not files or caches."""

import asyncio
import hashlib
import json
import logging
import os
import socket
import threading
import time
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from websockets.asyncio.server import ServerConnection

from tests.support_pc_composition import FakeInput, FakeLauncher, FakePower
from tests.test_unlock_broker import DEVICE, OWNER_KEY, SESSION
from tests.test_unlock_client import Helper, _prove
from tests.test_unlock_pinned import FakeGuard, _encoded
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.adapters.unlock_candidates import (
    LOCK_CHANGE_FILE,
    LOCK_OFF,
    LOCK_UP_TO_DATE,
    PinnedLock,
    UnlockCandidates,
    UnlockCandidatesError,
    read_pinned,
)
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition import pc as pc_module
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers
from uniover_agent.config import Settings
from uniover_agent.core.pc.unlock_exchange import PC_UNLOCK_CAPABILITY

from .support import AGENT_ID, TOKEN, FakeApi, FakeAudio


def _pin(folder: Path, key: Ed25519PrivateKey, device: object = DEVICE, *, at: float = 100) -> None:
    path = folder / secure_desktop.UNLOCK_FILE
    path.write_text(json.dumps({"device": device, "keys": [_encoded(key)]}), encoding="utf-8")
    os.utime(path, (at, at))


def _started_helper(folder: Path, *, at: float = 200) -> Helper:
    """A helper that loaded the key file of `folder` and wrote its session secret at `at`."""
    helper = Helper()
    helper.gate = secure_desktop._pinned_gate(
        folder, SESSION, monotonic=helper.clock, guard=FakeGuard()
    )
    assert helper.gate is not None
    helper.gate.arm()
    secret = folder / "secret.key"
    secret.write_text("00", encoding="ascii")
    os.utime(secret, (at, at))
    return helper


@pytest.fixture
def pinned(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Callable[[Helper], list[str]]:
    """The keys the agent names to the API after asking `helper` for a code."""
    monkeypatch.setattr(win, "own_session", lambda: SESSION, raising=False)
    monkeypatch.setattr(win, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(win, "secret_path", lambda _session: tmp_path / "secret.key")

    def read(helper: Helper) -> list[str]:
        client = helper.client()
        monkeypatch.setattr(bridge, "shared_client", lambda: client)
        client.unlock_codes(frames=False)
        session, keys = pc_module._pinned_keys()
        assert session == SESSION
        return list(keys)

    return read


def _named(key: Ed25519PrivateKey) -> list[str]:
    return [hashlib.sha256(key.public_key().public_bytes_raw()).hexdigest()[:16]]


def test_a_clock_set_back_does_not_hide_the_keys_the_helper_loaded(
    tmp_path: Path, pinned: Callable[[Helper], list[str]]
) -> None:
    _pin(tmp_path, OWNER_KEY, at=500)
    assert pinned(_started_helper(tmp_path, at=200)) == _named(OWNER_KEY)


def test_a_key_file_replaced_under_a_running_helper_changes_nothing_yet(
    tmp_path: Path, pinned: Callable[[Helper], list[str]]
) -> None:
    _pin(tmp_path, OWNER_KEY)
    helper = _started_helper(tmp_path)
    _pin(tmp_path, Ed25519PrivateKey.generate())  # restored with its old date
    assert pinned(helper) == _named(OWNER_KEY)


def test_a_key_file_the_helper_refused_names_no_key(
    tmp_path: Path, pinned: Callable[[Helper], list[str]]
) -> None:
    _pin(tmp_path, OWNER_KEY, device="")
    helper = _started_helper(tmp_path)
    assert pinned(helper) == []
    assert not bridge.helper_supports_unlock(helper.open)


@pytest.mark.parametrize("desktop", ["Default", "Winlogon", "Other", None])
def test_a_helper_without_the_gate_never_counts_as_support(desktop: str | None) -> None:
    helper = Helper(gated=False)
    helper.desktop.name = desktop
    assert not bridge.helper_supports_unlock(helper.open)


def test_a_code_revoked_out_of_sight_is_not_offered_to_the_next_approval() -> None:
    helper = Helper()
    client = helper.client()
    dead = client.unlock_codes(frames=True)
    assert helper.gate is not None
    helper.gate.revoke()  # unlocked and locked again at the keyboard: nothing passed by here
    codes = client.unlock_codes(frames=True)
    assert not set(codes) & set(dead)
    assert client.unlock_present([_prove(code) for code in codes]) == [True, True]


@pytest.fixture
def quiet() -> Iterator[None]:
    silence_noisy_loggers()
    yield


async def _declarations(
    monkeypatch: pytest.MonkeyPatch, probe: Callable[[], bool], until: list[bool]
) -> list[bool]:
    """Runs the whole agent against a fake API; whether each `hello` declares the approval."""

    async def api_features(base_url: str, wait_seconds: float = 10.0) -> frozenset[str]:
        return frozenset({PC_UNLOCK_CAPABILITY})

    monkeypatch.setattr(connection_module, "fetch_api_features", api_features)
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
            unlock_pinned=lambda: (SESSION, ("0123456789abcdef",)),
            unlock_probe=probe,
        ),
    )
    declared: list[bool] = []

    async def script(connection: ServerConnection) -> None:
        try:
            async with asyncio.timeout(5):
                while declared[-len(until) :] != until:
                    received: dict[str, Any] = json.loads(await connection.recv())
                    if received["type"] == "agent.hello.v1":
                        declared.append(PC_UNLOCK_CAPABILITY in received["body"]["capabilities"])
        except TimeoutError:
            pass
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=True
        )
        assert await connection_module.run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED
    return declared


async def test_the_answer_of_the_helper_is_declared_without_waiting_for_the_periodic_hello(
    monkeypatch: pytest.MonkeyPatch, quiet: None
) -> None:
    def probe() -> bool:
        time.sleep(0.3)  # a pipe to another process: after the burst of `hello`s of the start
        return True

    declared = await _declarations(monkeypatch, probe, [False, True])
    assert declared[-1:] == [True]


async def test_a_helper_that_goes_away_withdraws_the_declaration_at_once(
    monkeypatch: pytest.MonkeyPatch, quiet: None
) -> None:
    helper = Helper()
    client = helper.client()
    monkeypatch.setattr(bridge, "shared_client", lambda: client)
    client.unlock_codes(frames=False)
    asked: list[bool] = []

    def probe() -> bool:
        asked.append(bridge.helper_supports_unlock(helper.open))
        if asked.count(True) == 2:  # declared: from here on the helper runs without the gate
            helper.gate = None
            helper.channels[0].close()
            assert client.desktop() is None  # the agent notices on its own connection
        return asked[-1]

    declared = await _declarations(monkeypatch, probe, [True, False])
    assert declared[-2:] == [True, False]


class SocketChannel:
    """One end of a real byte stream, so the helper's own serving thread answers."""

    def __init__(self, end: socket.socket) -> None:
        self.end = end

    def read_exact(self, size: int) -> bytes:
        data = b""
        while len(data) < size:
            chunk = self.end.recv(size - len(data))
            if not chunk:
                raise EOFError
            data += chunk
        return data

    def write(self, data: bytes) -> None:
        self.end.sendall(data)

    def close(self) -> None:
        self.end.close()


def _served(helper: Helper) -> bridge.Opener:
    def open_channel() -> tuple[SocketChannel, bytes]:
        channel, secret = helper.open()
        mine, theirs = socket.socketpair()
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        threading.Thread(
            target=secure_desktop._serve,
            args=(SocketChannel(theirs), channel.session, threading.Lock(), slots),
            daemon=True,
        ).start()
        return SocketChannel(mine), secret

    return open_channel


def test_the_helper_names_the_pc_and_the_keys_it_pinned(tmp_path: Path) -> None:
    _pin(tmp_path, OWNER_KEY)
    opener = _served(_started_helper(tmp_path))
    assert read_pinned(opener) == PinnedLock(DEVICE, tuple(_named(OWNER_KEY)))


def test_a_helper_with_the_lock_off_or_refused_names_nothing(tmp_path: Path) -> None:
    assert read_pinned(_served(Helper(gated=False))) == PinnedLock(None, ())
    _pin(tmp_path, OWNER_KEY, device="")
    assert read_pinned(_served(_started_helper(tmp_path))) == PinnedLock(None, ())


def test_an_older_helper_still_names_its_keys(tmp_path: Path) -> None:
    _pin(tmp_path, OWNER_KEY)
    helper = _started_helper(tmp_path)  # answered by the session alone: no `device`
    assert read_pinned(helper.open) == PinnedLock(None, tuple(_named(OWNER_KEY)))


def test_no_helper_is_not_a_lock_turned_off() -> None:
    def missing() -> tuple[bridge.Channel, bytes]:
        raise FileNotFoundError

    assert read_pinned(missing) is None


KEY_ID = hashlib.sha256(bytes([7]) * 32).hexdigest()[:16]
OFFERED = UnlockCandidates("pc-casa", ("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",))
PINNED = PinnedLock("pc-casa", (KEY_ID,))
OLD = PinnedLock("pc-velho", (KEY_ID,))


async def _check(
    runtime: Path, pinned: PinnedLock | None, answer: UnlockCandidates | Exception | None
) -> str | None:
    async def load() -> UnlockCandidates | None:
        if isinstance(answer, Exception):
            raise answer
        return answer

    await secure_desktop.check_lock(runtime, read=lambda: pinned, load=load)
    path = runtime / LOCK_CHANGE_FILE
    return path.read_text(encoding="ascii") if path.exists() else None


async def test_the_check_leaves_the_change_for_the_tray(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="uniover_agent")
    runtime = tmp_path / "runtime"
    assert await _check(runtime, PINNED, OFFERED) == LOCK_UP_TO_DATE
    change = await _check(runtime, OLD, OFFERED)
    assert change not in {None, LOCK_UP_TO_DATE}
    # Without an answer of the helper or of the API nothing is known: the change stays.
    assert await _check(runtime, None, AssertionError("asked the API")) == change
    assert await _check(runtime, OLD, UnlockCandidatesError("a API não respondeu")) == change
    for value in ("pc-casa", "pc-velho", KEY_ID, OFFERED.keys[0]):
        assert value not in caplog.text


UNLOCKED = PinnedLock(None, ())
NO_ANSWER = UnlockCandidatesError("a API não respondeu")


@pytest.mark.parametrize("pinned", [OLD, UNLOCKED])
async def test_a_server_without_the_feature_leaves_nothing(
    pinned: PinnedLock, tmp_path: Path
) -> None:
    await _check(tmp_path, pinned, OFFERED)
    assert await _check(tmp_path, pinned, None) is None


async def test_a_lock_turned_off_says_only_that_the_server_offers_it(tmp_path: Path) -> None:
    assert await _check(tmp_path, UNLOCKED, NO_ANSWER) is None  # nothing is known yet
    assert await _check(tmp_path, UNLOCKED, OFFERED) == LOCK_OFF
    assert await _check(tmp_path, UNLOCKED, NO_ANSWER) == LOCK_OFF
    # A change left from when the lock was on is over, even without an answer.
    await _check(tmp_path, OLD, OFFERED)
    assert await _check(tmp_path, UNLOCKED, NO_ANSWER) == LOCK_OFF


def test_the_watch_runs_beside_the_agent_and_survives_a_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = SimpleNamespace(
        secure_desktop_helper=True,
        unlock_check_start_seconds=0,
        unlock_check_interval_seconds=0.01,
    )
    monkeypatch.setattr(secure_desktop, "UnlockSettings", lambda: settings)
    asked: list[Path] = []
    twice = threading.Event()

    async def check(runtime: Path) -> None:
        asked.append(runtime)
        if len(asked) > 1:
            twice.set()
        raise OSError("disk")

    with secure_desktop.lock_watch(tmp_path, check=check):
        assert twice.wait(10)
    assert set(asked) == {tmp_path}


@pytest.mark.parametrize(
    ("name", "value"),
    [("UNIOVER_SECURE_DESKTOP_HELPER", "false"), ("UNIOVER_UNLOCK_CHECK_START_SECONDS", "x")],
)
def test_the_watch_asks_nothing_when_the_bridge_is_off_or_the_setting_is_refused(
    name: str, value: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_UNLOCK_CHECK_START_SECONDS", "0")
    monkeypatch.setenv(name, value)
    asked: list[Path] = []

    async def check(runtime: Path) -> None:
        asked.append(runtime)

    with secure_desktop.lock_watch(tmp_path, check=check):
        for thread in threading.enumerate():
            if thread.name == "unlock-check":
                thread.join(5)
                assert not thread.is_alive()
    assert asked == []
