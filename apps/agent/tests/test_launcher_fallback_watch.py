"""O lançador diante de um supervisor que perdeu o mutex."""

import time
from pathlib import Path

import pytest

from .support_supervisor_deadlines import run_launcher, starts, stop
from .test_launcher_recovery import POWERSHELL, folder
from .test_supervisor_guardrails import CURRENT, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_a_supervisor_that_lost_the_mutex_does_not_send_the_launcher_to_the_fallback(
    tmp_path: Path,
) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text("exit 43\n", encoding="ascii")
    (base / "run-agent.fallback.ps1").write_text(
        "Add-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value 'fallback'\n", encoding="ascii"
    )
    launcher = run_launcher(tmp_path, stale="30")
    try:
        log = base / "logs" / "supervisor.log"
        assert wait_for(
            lambda: log.exists() and "ja ha um supervisor vivo" in log.read_text("utf-8"), 60
        )
        time.sleep(3)
        assert starts(tmp_path) == 0, "o fallback (copia antiga do supervisor) foi executado"
    finally:
        stop(launcher)
