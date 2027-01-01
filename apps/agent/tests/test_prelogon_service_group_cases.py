"""The local side of the pre-logon service: its file, the helper client and the command."""

import asyncio
import json
import logging
import os
import subprocess
import sys
import threading
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.test_prelogon_rules import FakeGuard
from tests.test_prelogon_service import (
    AGENT,
    CREDENTIAL,
    GOOD,
    SETTINGS,
    Windows,
    _seal,
    _unseal,
    _write,
)
from uniover_agent import main as main_module
from uniover_agent.adapters import prelogon_channel as channel
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.composition import prelogon as composition
from uniover_agent.composition import system
from uniover_agent.composition.secure_desktop import UNLOCK_FILE
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SID,
    SessionReading,
    StartLog,
)
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_HIGH,
    LOCAL_SERVICE_SID,
    PeerFacts,
    service_refusal,
)
from uniover_agent.core.prelogon_service import (
    ApiLink,
    PrelogonSettings,
    SettingsUnavailable,
)

# --- the file ---------------------------------------------------------------------------------


def test_everything_comes_from_the_protected_file(tmp_path: Path) -> None:
    _write(tmp_path, GOOD | {"extra_ranges": ["100.64.0.0/10"]})
    loaded = channel.load_settings(tmp_path, FakeGuard(), _unseal)
    assert (loaded.api_url, loaded.agent_id) == (GOOD["api_url"], AGENT)
    assert loaded.credential == CREDENTIAL
    assert [str(net) for net in loaded.extra_ranges] == ["100.64.0.0/10"]
    assert CREDENTIAL not in repr(loaded)
    url = channel.build_prelogon_url(loaded.api_url, loaded.agent_id)
    assert url == f"wss://uniover.example.com/api/v1/devices/agents/{AGENT}/prelogon"


@pytest.mark.parametrize(
    "document",
    [
        None,
        "",
        "not json",
        [],
        {},
        GOOD | {"credential": None},
        GOOD | {"credential": "***"},
        GOOD | {"credential": _seal("short")},
        GOOD | {"api_url": "http://uniover.example.com"},
        GOOD | {"api_url": "http://127.0.0.1", "allow_insecure": True},
        GOOD | {"agent_id": "../other"},
        GOOD | {"extra_ranges": ["0.0.0.0/0"]},
        GOOD | {"extra_ranges": "10.0.0.0/8"},
        json.dumps(GOOD) + " " * channel.MAX_SETTINGS_BYTES,
    ],
)
def test_a_missing_or_broken_file_is_waited_for_and_never_quoted(
    tmp_path: Path, document: Any
) -> None:
    if document is not None:
        _write(tmp_path, document)
    with pytest.raises(SettingsUnavailable) as refused:
        channel.load_settings(tmp_path, FakeGuard(), _unseal)
    assert _seal("short") not in str(refused.value)


@pytest.mark.parametrize("answer", ["another account can write it", PermissionError(5, "denied")])
def test_a_file_other_accounts_may_change_is_never_used(
    tmp_path: Path, answer: str | OSError
) -> None:
    _write(tmp_path, GOOD)

    def decrypt(_blob: bytes) -> str:
        raise AssertionError("never read")

    with pytest.raises(SettingsUnavailable):
        channel.load_settings(tmp_path, FakeGuard(answer), decrypt)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows permissions")
def test_the_real_guard_refuses_a_file_of_an_ordinary_account(tmp_path: Path) -> None:
    _write(tmp_path, GOOD)
    with pytest.raises(SettingsUnavailable, match="recusado"):
        channel.load_settings(tmp_path)


# --- the helper client ------------------------------------------------------------------------


def test_why_the_screen_is_closed() -> None:
    windows = Windows()
    client = channel.HelperClient(windows.open, windows.sessions)
    assert client.look() is None
    assert client.look() is None
    assert windows.connections == 1  # one connection for the state, kept open
    windows.alone = False
    assert client.look() == "signed_in"
    assert client.look() == "signed_in"
    windows.alone, windows.up = True, False
    assert client.look() == "unavailable"

    def failing() -> list[SessionReading]:
        raise OSError(5, "denied")

    assert channel.HelperClient(windows.open, failing).look() == "unknown"
    assert channel.HelperClient(windows.open, lambda: None).look() == "unknown"
    client.close()


def test_without_the_lock_the_screen_is_closed_because_of_it() -> None:
    windows, missing = Windows(), [True]
    client = channel.HelperClient(windows.open, windows.sessions, lock_missing=lambda: missing[0])
    assert client.look() is None  # the helper is the authority while it answers
    windows.up = False
    assert client.look() == "lock_invalid"
    windows.alone = False  # the lock comes before the sessions
    assert client.look() == "lock_invalid"
    missing[0] = False
    assert client.look() == "signed_in"
    windows.alone = True
    assert client.look() == "unavailable"
    client.close()


def test_only_an_absent_lock_file_counts_as_missing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(win, "data_dir", lambda: tmp_path)
    lock = tmp_path / UNLOCK_FILE
    assert composition.lock_missing()
    lock.write_text("not a lock", encoding="utf-8")  # the service cannot read it
    assert not composition.lock_missing()

    def denied(_path: Path) -> os.stat_result:
        raise PermissionError(5, "denied")

    monkeypatch.setattr(os, "lstat", denied)
    assert not composition.lock_missing()


def test_the_service_tells_the_api_that_the_lock_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    given: list[dict[str, Any]] = []

    class Service:
        def __init__(self, **parts: Any) -> None:
            given.append(parts)

        async def run(self, _stop: asyncio.Event) -> None:
            return

    monkeypatch.setattr(composition, "PrelogonService", Service)
    monkeypatch.setattr(composition, "lock_missing", lambda: True)
    asyncio.run(composition._serve(Path(), threading.Event(), StartLog(lambda: 0.0)))
    assert given[0]["helper"]._why() == "lock_invalid"


def test_a_passing_refusal_of_the_helper_does_not_close_the_screen_at_once() -> None:
    windows, now = Windows(), [0.0]
    client = channel.HelperClient(windows.open, windows.sessions, monotonic=lambda: now[0])
    assert client.look() is None
    desktop = ["Winlogon"]
    windows.current = lambda: desktop[0]  # type: ignore[method-assign]
    desktop[0] = ""  # it is changing
    assert client.look() is None
    now[0] += channel.PATIENCE_SECONDS
    assert client.look() == "unavailable"
    desktop[0] = "Winlogon"
    assert client.look() is None
    windows.alone = False  # a sign-in has no patience
    assert client.look() == "signed_in"
    client.close()


def test_closing_a_link_ends_a_request_in_progress() -> None:
    windows = Windows()
    link = channel.HelperClient(windows.open, windows.sessions).open()
    pipe: Any = link._channel
    waiting, cancelled = threading.Event(), threading.Event()

    def read(_size: int) -> bytes:
        waiting.set()
        assert cancelled.wait(5)
        raise EOFError

    pipe.read_exact, pipe.cancel = read, cancelled.set
    outcomes: list[str] = []

    def ask() -> None:
        try:
            link.state()
        except Exception as exc:
            outcomes.append(type(exc).__name__)

    asking = threading.Thread(target=ask)
    asking.start()
    assert waiting.wait(5)
    link.close()
    asking.join(5)
    assert outcomes == ["HelperGone"]


# --- the command ------------------------------------------------------------------------------


def test_the_command_starts_the_component_before_anything_of_the_user(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[Any] = []

    def run_service(*, console: bool, data_dir: Path | None) -> int:
        calls.append((console, data_dir))
        return 0

    def refuse() -> Any:
        raise AssertionError("the settings of the user are not read")

    monkeypatch.setattr(composition, "run_service", run_service)
    monkeypatch.setattr(main_module, "_load_settings", refuse)
    monkeypatch.setattr(main_module, "migrate_layout", refuse)
    folder = str(tmp_path)
    assert main_module.main(["prelogon-service", "--console", "--data-dir", folder]) == 0
    assert calls == [(True, tmp_path)]


OWN = PeerFacts(7, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH, service=True)


def _own_identity(monkeypatch: pytest.MonkeyPatch, facts: PeerFacts | OSError) -> list[str]:
    asked: list[str] = []

    def own_facts(sid: str) -> PeerFacts:
        asked.append(sid)
        if isinstance(facts, OSError):
            raise facts
        return facts

    monkeypatch.setattr(win, "own_facts", own_facts, raising=False)
    return asked


@pytest.mark.parametrize("console", [False, True])
@pytest.mark.parametrize(
    "facts",
    [
        replace(OWN, user_sid="S-1-5-18"),  # LocalSystem, the default account of a service
        replace(OWN, user_sid=None),
        replace(OWN, session=1),
        replace(OWN, service=False),  # another service of the same account
        OSError(5, "unreadable"),
    ],
)
def test_with_another_identity_neither_the_credential_nor_the_network_is_touched(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, facts: PeerFacts | OSError, *, console: bool
) -> None:
    from uniover_agent.adapters import windows_service  # noqa: PLC0415

    touched: list[str] = []

    class Links:
        def __call__(self, _settings: PrelogonSettings) -> ApiLink:
            touched.append("network")
            raise RuntimeError("no network in this test")

    def load(_folder: Path) -> PrelogonSettings:
        touched.append("credential")
        return SETTINGS

    asked = _own_identity(monkeypatch, facts)
    monkeypatch.setattr(composition, "load_settings", load)
    monkeypatch.setattr(composition, "_Links", Links)
    monkeypatch.setattr(windows_service, "run_as_service", lambda _, body: body(threading.Event()))
    monkeypatch.setattr(system, "configure_logging", lambda *_: None)
    code = composition.run_service(console=console, data_dir=tmp_path)
    assert (touched, code) == ([], system.EXIT_FAILURE)
    assert asked == [PRELOGON_SID]


@pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")
def test_the_identity_of_this_process_is_read_and_refused() -> None:
    facts = win.own_facts(PRELOGON_SID)
    assert (facts.pid, facts.session) == (os.getpid(), win.own_session())
    assert facts.user_sid is not None and facts.user_sid.startswith("S-1-5-")
    assert facts.integrity is not None
    assert not facts.service
    assert service_refusal(facts) is not None


def test_the_service_runs_stops_and_logs_its_start(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    from uniover_agent.adapters import windows_service  # noqa: PLC0415

    _own_identity(monkeypatch, OWN)
    names: list[str] = []

    def run(name: str, body: Callable[[threading.Event], int]) -> int:
        names.append(name)
        stop = threading.Event()
        threading.Timer(0.05, stop.set).start()
        return body(stop)

    monkeypatch.setattr(windows_service, "run_as_service", run)
    monkeypatch.setattr(system, "configure_logging", lambda *_: None)
    with caplog.at_level(logging.INFO, logger="uniover_agent"):
        assert composition.run_service(data_dir=tmp_path) == 0
    assert names == ["UniOverPrelogon"]
    assert any(line.startswith("partida: peça de rede") for line in caplog.messages)
    assert any("à espera da credencial" in line for line in caplog.messages)


def test_it_loads_nothing_of_files_commands_tv_clipboard_or_sound() -> None:
    script = (
        "import sys, uniover_agent.composition.prelogon as p; p._version();"
        "print(*(m for m in sys.modules if m.startswith('uniover_agent')))"
    )
    done = subprocess.run(  # noqa: S603 - this Python, a fixed script
        [sys.executable, "-c", script], capture_output=True, text=True, check=True, timeout=60
    )
    loaded = set(done.stdout.split())
    assert "uniover_agent.adapters.prelogon_direct" in loaded
    forbidden = (
        "adapters.pc_files",
        "adapters.pc_clipboard",
        "adapters.pc_audio",
        "adapters.pc_media",
        "adapters.pc_windows",
        "adapters.secret_store_keyring",
        "adapters.tv_adb.",
        "adapters.tv_samsung",
        "adapters.tv_roku",
        "adapters.vacuum",
        "composition.connection",
        "composition.pc",
        "composition.tv",
        "core.command_runner",
        "core.handle_command",
        "core.pc.apps",
        "core.pc.files",
        "core.pc.handlers",
        "core.tv.session",
    )
    found = [
        m for m in loaded if f"{m}.".startswith(tuple(f"uniover_agent.{f}" for f in forbidden))
    ]
    assert found == []
