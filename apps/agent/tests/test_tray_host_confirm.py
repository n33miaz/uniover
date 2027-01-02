"""The tray is alive only after the host confirms the state it applied."""

import json
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from uniover_agent.adapters import pc_screen_presence, tray_host
from uniover_agent.adapters.pc_screen_presence import (
    TrayBeat,
)
from uniover_agent.adapters.tray_controller import TrayController
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import TrayView

from .support_tray_host import (
    _OLD_ID,
    _VIEW_ID,
    _Beats,
    _FakeHost,
    _TalkingHost,
    host_clock,  # noqa: F401 - autouse fixture
)


@pytest.mark.parametrize(
    ("session", "written", "lines", "beats", "acks"),
    [
        # `READY` e a gravação do estado, sozinhos, não provam que o ícone mudou.
        (None, True, ["ACTION status"], 0, []),
        (_VIEW_ID, True, ["ACTION status"], 0, []),
        (None, True, ["APPLIED  1"], 1, []),
        (_VIEW_ID, True, [f"APPLIED {_VIEW_ID} 1"], 1, [_VIEW_ID]),
        # Confirmação de outra visualização, ou de antes de ela começar, não vale.
        (_VIEW_ID, True, [f"APPLIED {_OLD_ID} 1", "APPLIED  1"], 0, []),
        (None, True, [f"APPLIED {_OLD_ID} 1"], 0, []),
        # Confirmação de uma gravação anterior (mesma visualização) também não vale.
        (None, True, ["APPLIED  0"], 0, []),
        # Estado que não chegou ao host: nenhuma confirmação vale.
        (None, False, ["APPLIED  1"], 0, []),
        (_VIEW_ID, False, [f"APPLIED {_VIEW_ID} 1"], 0, []),
    ],
    ids=[
        "ocioso-sem-confirmacao",
        "vendo-sem-confirmacao",
        "ocioso-confirmado",
        "vendo-confirmado",
        "identificador-antigo",
        "visualizacao-encerrada",
        "gravacao-antiga",
        "ocioso-estado-preso",
        "vendo-estado-preso",
    ],
)
def test_the_tray_counts_as_alive_only_after_the_host_confirms_the_state(  # noqa: PLR0913, PLR0917
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    session: str | None,
    written: bool,
    lines: list[str],
    beats: int,
    acks: list[str],
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setattr(tray_host, "popen_hidden", lambda *_, **__: _FakeHost("READY", *lines))
    monkeypatch.setattr(tray_host, "_write_state", lambda *_, **__: written)
    view = TrayView("connected", False, "UniOver", screen_session=session)
    indicator = _Beats()
    acknowledged: list[str] = []

    def acknowledge(viewing: str) -> None:
        # O carimbo vem antes: quem espera a confirmação exige a bandeja viva.
        assert indicator.calls[-1:] == ["beat"]
        acknowledged.append(viewing)

    monkeypatch.setattr(tray_host, "acknowledge_viewing", acknowledge)

    class Controller:
        def refresh(self) -> TrayView:
            return view

        def handle(self, action: str, screen_session: str | None = None) -> None:
            pass

    assert not tray_host.run_host(
        tmp_path,
        tmp_path,
        view,
        cast(TrayController, Controller()),
        lambda _: None,
        lambda _: None,
        lambda *_: None,
        cast(TrayBeat, indicator),
    )
    assert indicator.calls == ["beat"] * beats + ["suspend"]
    assert acknowledged == acks


def test_the_tray_does_not_renew_from_an_expired_applied_tick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: 20_001)
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 10.0)
    indicator = _Beats()
    acknowledged: list[str] = []
    monkeypatch.setattr(tray_host, "acknowledge_viewing", acknowledged.append)

    tray_host._confirm_applied((_VIEW_ID, 1, 10_000), (_VIEW_ID, 1), cast(TrayBeat, indicator))

    assert indicator.calls == []
    assert acknowledged == []


def test_the_tray_does_not_renew_for_an_invalid_applied_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: 1)
    indicator = _Beats()
    acknowledged: list[str] = []
    monkeypatch.setattr(tray_host, "acknowledge_viewing", acknowledged.append)

    tray_host._confirm_applied(("not-hex", 1, 1), (_VIEW_ID, 1), cast(TrayBeat, indicator))

    assert indicator.calls == []
    assert acknowledged == []


def test_a_stream_of_confirmations_does_not_hold_back_the_refresh(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setattr(tray_host, "_REFRESH_SECONDS", 0.05)
    state = tmp_path / "runtime" / "tray-host-state.json"
    refreshed = threading.Event()
    refreshes: list[None] = []

    def chatter() -> Iterator[str]:
        yield "READY\n"
        deadline = time.monotonic() + 5
        # Mais rápidas que o intervalo de atualização, até a terceira volta acontecer.
        while not refreshed.is_set() and time.monotonic() < deadline:
            time.sleep(0.005)
            try:
                revision = json.loads(state.read_text(encoding="utf-8"))["rev"]
            except OSError, ValueError:
                continue
            yield f"APPLIED  {revision}\n"

    monkeypatch.setattr(tray_host, "popen_hidden", lambda *_, **__: _TalkingHost(chatter()))
    view = TrayView("connected", False, "UniOver")
    indicator = _Beats()

    class Controller:
        def refresh(self) -> TrayView:
            refreshes.append(None)
            if len(refreshes) == 3:
                refreshed.set()
            return view

        def handle(self, action: str, screen_session: str | None = None) -> None:
            pass

    assert not tray_host.run_host(
        tmp_path,
        tmp_path,
        view,
        cast(TrayController, Controller()),
        lambda _: None,
        lambda _: None,
        lambda *_: None,
        cast(TrayBeat, indicator),
    )
    assert refreshed.is_set()
    # E cada confirmação não vira uma regravação do estado.
    assert len(refreshes) < indicator.calls.count("beat")


@pytest.mark.parametrize("finished_at", [5.0, 14.0], ids=["lento", "carimbo-vencido"])
def test_a_slow_refresh_keeps_only_the_latest_confirmation_and_preserves_actions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, finished_at: float
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    now = 1.0
    monkeypatch.setattr(tray_host, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: round(now * 1000))
    monkeypatch.setattr(tray_host, "create_tray_wake_event", lambda: None)
    refresh_started = threading.Event()
    burst_read = threading.Event()
    view = TrayView("viewing", False, "UniOver", screen_session=_VIEW_ID)
    indicator = _Beats()
    acknowledged: list[str] = []
    monkeypatch.setattr(tray_host, "acknowledge_viewing", acknowledged.append)
    stops: list[Callable[[], None]] = []
    handled: list[tuple[str, str | None]] = []
    refreshes: list[float] = []

    def lines() -> Iterator[str]:
        nonlocal now
        yield "READY\n"
        yield "ACTION status\n"
        assert refresh_started.wait(2)
        now = 2.0
        for _ in range(20):
            yield f"APPLIED {_VIEW_ID} 1\n"
        yield f"APPLIED {_OLD_ID} 1\n"
        yield f"ACTION stop_screen {_VIEW_ID}\n"
        now = 3.0
        # A gravação da atualização lenta é a 2: só a confirmação dela renova a prova de vida.
        yield f"APPLIED {_VIEW_ID} 2\n"
        yield "ACTION quit\n"
        burst_read.set()

    class Controller:
        def refresh(self) -> TrayView:
            nonlocal now
            refreshes.append(now)
            if len(refreshes) == 1:
                refresh_started.set()
                assert burst_read.wait(2)
                now = finished_at
            return view

        def handle(self, action: str, session: str | None = None) -> None:
            handled.append((action, session))
            if action == "stop_screen":
                assert refreshes == [1.0]
                assert indicator.ticks == ([3000] if finished_at == 5.0 else [])
            if action == "quit":
                stops[0]()

    monkeypatch.setattr(tray_host, "popen_hidden", lambda *_, **__: _TalkingHost(lines()))
    assert tray_host.run_host(
        tmp_path,
        tmp_path,
        view,
        cast(TrayController, Controller()),
        stops.append,
        lambda _: None,
        lambda *_: None,
        cast(TrayBeat, indicator),
    )

    assert handled == [("status", None), ("stop_screen", _VIEW_ID), ("quit", None)]
    assert refreshes == [1.0, finished_at]
    assert indicator.ticks == ([3000] if finished_at == 5.0 else [])
    assert acknowledged == ([_VIEW_ID] if finished_at == 5.0 else [])
