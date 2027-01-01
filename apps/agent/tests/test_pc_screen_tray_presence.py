"""What counts as a live tray: fresh beats, the owning process and the same installation."""

import asyncio
import json
import mmap
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import pc_screen_presence
from uniover_agent.adapters.pc_screen_presence import (
    STOP_OWNER,
    TrayBeat,
    TrayUnavailableError,
    screen_indicator,
    tray_alive,
    viewing_session,
)

from .support_pc_screen_tray import windows_only

# Uma bandeja em outro processo: grava um carimbo, diz quem é e espera ser morta (ou o pai sumir).
_OTHER_TRAY = """
import os, sys
from uniover_agent.adapters.pc_screen_presence import TrayBeat
tray = TrayBeat()
tray.beat()
print(os.getpid(), flush=True)
sys.stdin.readline()
"""


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_without_a_tray_nothing_is_published() -> None:
    assert not tray_alive()
    with pytest.raises(TrayUnavailableError):
        async with screen_indicator():
            pytest.fail("a visualização não pode começar sem a bandeja")
    assert viewing_session() is None


@windows_only
@pytest.mark.usefixtures("private_screen_names")
def test_a_killed_tray_process_stops_counting_at_once() -> None:
    other = subprocess.Popen(  # noqa: S603 - o próprio interpretador dos testes
        [sys.executable, "-c", _OTHER_TRAY],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert other.stdout is not None
        # O número vem do próprio processo: o `python.exe` do ambiente pode ser só um lançador.
        pid = int(other.stdout.readline())
        assert tray_alive()

        os.kill(pid, 9)  # no Windows, `TerminateProcess`: nenhuma limpeza do lado dele
        other.wait(timeout=30)

        # O carimbo ainda seria recente; quem some é o objeto, junto com o processo.
        assert not tray_alive()
    finally:
        other.kill()
        other.communicate(timeout=30)


@windows_only
async def test_only_the_same_installation_can_see_and_signal_the_view(
    tmp_path: Path, live_tray: TrayBeat
) -> None:
    probe = """
import json, sys
from uniover_agent.adapters import pc_screen_presence as p
viewing = sys.argv[1]
print(json.dumps([p.tray_alive(), p.viewing_session(), p.wake_tray(),
                  p.acknowledge_viewing(viewing), p.request_screen_stop(viewing)]))
"""
    async with screen_indicator() as must_stop:
        viewing = viewing_session()
        assert viewing is not None
        for home, same in ((tmp_path / "copia", False), (tmp_path, True)):
            result = await asyncio.to_thread(
                subprocess.run,  # o próprio interpretador dos testes
                [sys.executable, "-c", probe, viewing],
                env={**os.environ, "UNIOVER_HOME": str(home)},
                capture_output=True,
                text=True,
                check=True,
                timeout=30,
            )
            assert json.loads(result.stdout) == [same, viewing if same else None, same, same, same]
            assert (must_stop() == STOP_OWNER) is same


@windows_only
def test_an_old_beat_does_not_count(monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat) -> None:
    assert tray_alive()
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 0.05)
    # O relógio do Windows anda em passos de uns 16 ms.
    time.sleep(0.2)
    assert not tray_alive()
    live_tray.beat()
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 10.0)
    assert tray_alive()


@windows_only
def test_a_delayed_beat_expires_from_when_it_was_received(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat
) -> None:
    now = 19_000
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: now)
    live_tray.beat(10_000)
    assert tray_alive()
    now = 20_001
    assert not tray_alive()


@windows_only
def test_leftover_files_and_an_empty_mapping_are_not_a_tray(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    private_screen_names: str,
) -> None:
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    for name in ("tray-status.json", "tray-host-state.json", "tray-start-request"):
        (runtime / name).write_text("{}", encoding="utf-8")
    assert not tray_alive()

    with mmap.mmap(-1, 8, tagname=private_screen_names):
        assert not tray_alive()  # criado e nunca carimbado


@windows_only
@pytest.mark.usefixtures("private_screen_names")
def test_a_late_beat_never_revives_a_withdrawn_tray() -> None:
    quitting, other = TrayBeat(), TrayBeat()
    try:
        quitting.beat()
        quitting.suspend()
        assert not tray_alive()
        quitting.beat()
        assert tray_alive()
        quitting.withdraw()
        quitting.beat()
        assert not tray_alive()
        # Outro ícone vivo (um novo que já abriu) vale por si.
        other.beat()
        quitting.withdraw()
        assert tray_alive()
    finally:
        quitting.withdraw()
        other.withdraw()
