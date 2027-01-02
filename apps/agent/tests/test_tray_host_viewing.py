"""A screen viewing waits for the visual host to apply it."""

import asyncio
import json
import os
import threading
import time
from collections.abc import Callable, Iterator
from ctypes import wintypes
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from uniover_agent.adapters import pc_screen_presence, tray_host
from uniover_agent.adapters.pc_screen_presence import (
    TrayBeat,
    TrayUnavailableError,
    screen_indicator,
    tray_alive,
    viewing_session,
)
from uniover_agent.adapters.tray_controller import TrayController
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import TrayView

from .support_tray_host import (
    _OLD_ID,
    _TalkingHost,
    host_clock,  # noqa: F401 - autouse fixture
)

windows_only = pytest.mark.skipif(os.name != "nt", reason="objetos nomeados do Windows")


async def test_the_ack_deadline_covers_slow_state_writes_even_without_a_wake_event(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    script = tray_host.host_script().read_text(encoding="ascii")
    interval_ms = int(script.partition("$timer.Interval = ")[2].splitlines()[0])
    # Sem o evento, a gravação em curso termina e só o próximo ciclo lê a nova visualização.
    state_write_ms = round(sum(tray_host._REPLACE_DELAYS) * 1000)
    latest_ack_ms = 2 * state_write_ms + round(tray_host._REFRESH_SECONDS * 1000) + interval_ms
    elapsed_ms = 0

    def wait(_event: object, timeout_ms: int) -> int:
        nonlocal elapsed_ms
        assert 0 < timeout_ms <= round(pc_screen_presence._ACK_CHECK_INTERVAL_SECONDS * 1000)
        if elapsed_ms >= latest_ack_ms:
            return 0
        elapsed_ms += timeout_ms
        return 258

    monkeypatch.setattr(
        pc_screen_presence, "time", SimpleNamespace(monotonic=lambda: elapsed_ms / 1000)
    )
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", lambda _kernel: True)

    assert await pc_screen_presence._await_ack(
        SimpleNamespace(WaitForSingleObject=wait), wintypes.HANDLE(1)
    )
    assert latest_ack_ms / 1000 < pc_screen_presence.TRAY_ACK_TIMEOUT_SECONDS
    assert pc_screen_presence.TRAY_ACK_TIMEOUT_SECONDS <= pc_screen_presence.TRAY_STALE_SECONDS


@windows_only
@pytest.mark.usefixtures("private_screen_names")
@pytest.mark.parametrize("visual", ["travado", "identificador-antigo", "confirma"])
async def test_a_viewing_starts_only_after_the_visual_host_applies_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, visual: str
) -> None:
    """O caminho inteiro, sem processo nem ícone: a tela, o host Python e um visual falso que lê o
    arquivo de estado como o timer do script."""
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setattr(tray_host, "_REFRESH_SECONDS", 0.05)
    if visual != "confirma":
        monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 0.5)
    state = tmp_path / "runtime" / "tray-host-state.json"
    closed = threading.Event()
    received: set[str] = set()

    def timer() -> Iterator[str]:
        yield "READY\n"
        while not closed.wait(0.01):
            # Uma leitura só: a visualização e a gravação vêm do mesmo estado, e a leitura que
            # cai na troca do arquivo é refeita na volta seguinte.
            try:
                snapshot = json.loads(state.read_text(encoding="utf-8"))
            except OSError, ValueError:
                continue
            viewing = snapshot["viewing"] or ""
            revision = snapshot.get("rev")
            received.add(viewing)
            if not viewing or visual == "confirma":
                yield f"APPLIED {viewing} {revision}\n"
            elif visual == "identificador-antigo":
                yield f"APPLIED {_OLD_ID} {revision}\n"
            # travado: com a visualização no arquivo, nada mais sai.

    monkeypatch.setattr(tray_host, "popen_hidden", lambda *_, **__: _TalkingHost(timer(), closed))

    class Controller:
        def refresh(self) -> TrayView:
            return TrayView("connected", False, "UniOver", screen_session=viewing_session())

        def handle(self, action: str, screen_session: str | None = None) -> None:
            pass

    stops: list[Callable[[], None]] = []
    indicator = TrayBeat()
    host = threading.Thread(
        target=tray_host.run_host,
        args=(
            tmp_path,
            tmp_path,
            TrayView("connected", False, "UniOver"),
            cast(TrayController, Controller()),
            stops.append,
            lambda _: None,
            lambda *_: None,
            indicator,
        ),
        daemon=True,
    )
    host.start()
    try:
        deadline = time.monotonic() + 5
        # O carimbo do Windows não avisa que surgiu: só dá para conferi-lo de tempos em tempos.
        while not tray_alive() and time.monotonic() < deadline:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
        assert tray_alive()

        if visual == "confirma":
            async with screen_indicator() as must_stop:
                assert not must_stop()
        else:
            with pytest.raises(TrayUnavailableError, match="não confirmou"):
                async with screen_indicator():
                    pytest.fail("a visualização não pode começar sem o ícone aplicado")
        # A visualização chegou ao arquivo que o visual lê: a recusa é pela falta da confirmação.
        assert any(received)
    finally:
        for stop in stops:
            stop()
        host.join(timeout=10)
        closed.set()
        indicator.withdraw()
    assert not host.is_alive()


@windows_only
@pytest.mark.usefixtures("private_screen_names")
@pytest.mark.parametrize("visual", ["travado", "identificador-antigo", "confirma"])
async def test_the_visual_host_survives_a_state_file_being_replaced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, visual: str
) -> None:
    # Windows refuses a read that lands on the replace of the file. Every other read is refused
    # here, so the case does not depend on timing.
    read_text = Path.read_text
    reads = 0

    def read_during_replaces(path: Path, *args: Any, **kwargs: Any) -> str:
        nonlocal reads
        if path.name == "tray-host-state.json":
            reads += 1
            if reads % 2 == 0:
                raise PermissionError(13, "Permission denied", str(path))
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_during_replaces)
    await test_a_viewing_starts_only_after_the_visual_host_applies_it(tmp_path, monkeypatch, visual)
    assert reads >= 2
