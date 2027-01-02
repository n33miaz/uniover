"""Supervisor `run-agent.ps1`: as proteções que mantêm o agente de pé e dizem por que ele caiu.

O laço de verdade (Windows PowerShell 5.1) com um `uv` falso, numa instalação falsa em pasta
temporária (`LOCALAPPDATA` trocado, nada toca a instalação real). Os tempos do pulso são
encurtados pelas variáveis `UNIOVER_SUPERVISOR_*`, que o script lê (sem elas valem os de produção).

Aqui fica só a base; os casos estão em `test_supervisor_guardrails_<assunto>.py`. Ela continua
neste módulo porque outros testes importam daqui e trocam `RUNNER` e `time` nele.
"""

import json
import os
import subprocess
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from .support_job import ProcessJob

SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"
TASKKILL = SYSTEM32 / "taskkill.exe"
RUNNER = Path(__file__).parents[1] / "tools" / "run-agent.ps1"

CURRENT = "a" * 40
FAST = {
    "UNIOVER_SUPERVISOR_LAP_SECONDS": "0.3",
    "UNIOVER_SUPERVISOR_HANG_LAPS": "4",
    "UNIOVER_SUPERVISOR_HANG_GRACE_SECONDS": "1",
    "UNIOVER_SUPERVISOR_CONFIRM_SECONDS": "1",
}


class Pc:
    """Instalação falsa com `app` na versão atual e um `uv` falso que decide o que o agente faz."""

    def __init__(self, tmp_path: Path) -> None:
        self.local = tmp_path / "local"
        self.base = self.local / "UniOver"
        self.runtime = self.base / "runtime"
        self.logs = self.base / "logs"
        self.bin = tmp_path / "bin"
        self.agents = tmp_path / "agentes.txt"
        self.trays = tmp_path / "icones.txt"
        self.roaming = tmp_path / "roaming"
        self.bin.mkdir()
        (self.base / "app").mkdir(parents=True)
        (self.base / "app" / ".version").write_text(CURRENT + "\n", encoding="ascii")
        self.runtime.mkdir()
        (self.runtime / "tray-start-request").write_text("", encoding="ascii")
        self.alive = self.runtime / "last-alive"

    def uv(
        self,
        agent_lines: list[str],
        sync_lines: list[str] | None = None,
        tray_lines: list[str] | None = None,
        update_lines: list[str] | None = None,
    ) -> None:
        """`self-update` termina logo, `tray` fica vivo, `sync` e `run` seguem as linhas dadas."""
        lines = [
            "@echo off",
            'if "%~1"=="--version" goto version',
            'if "%~1"=="sync" goto sync',
            'if "%~6"=="self-update" goto update',
            'if "%~6"=="tray" goto tray',
            'if "%~6"=="run" goto agent',
            "exit /b 0",
            ":version",
            "if defined UNIOVER_TEST_UV_VERSION echo uv %UNIOVER_TEST_UV_VERSION% (fake)",
            "exit /b 0",
            ":update",
            *(update_lines or ["exit /b 0"]),
            ":tray",
            'echo x>>"%UNIOVER_TEST_TRAYS%"',
            *(tray_lines or ["ping -n 300 127.0.0.1 > nul", "exit /b 0"]),
            ":sync",
            *(sync_lines or ["exit /b 0"]),
            ":agent",
            'echo x>>"%UNIOVER_TEST_AGENTS%"',
            *agent_lines,
            "",
        ]
        (self.bin / "uv.cmd").write_text("\n".join(lines), encoding="ascii")

    def starts(self) -> int:
        text = self.agents.read_text(encoding="ascii") if self.agents.exists() else ""
        return len(text.splitlines())

    def tray_starts(self) -> int:
        text = self.trays.read_text(encoding="ascii") if self.trays.exists() else ""
        return len(text.splitlines())

    def diagnostics(self) -> list[dict[str, str]]:
        path = self.runtime / "diagnostics.jsonl"
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]

    def supervisor_log(self) -> str:
        path = self.logs / "supervisor.log"
        return path.read_text(encoding="utf-8") if path.exists() else ""

    @contextmanager
    def running(self, **extra: str) -> Iterator[subprocess.Popen[bytes]]:
        environment = (
            os.environ
            | FAST
            | {
                "LOCALAPPDATA": str(self.local),
                "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
                "UNIOVER_TEST_AGENTS": str(self.agents),
                "UNIOVER_TEST_TRAYS": str(self.trays),
                "APPDATA": str(self.roaming),
                "UNIOVER_SUPERVISOR_LOGON_AT": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
            }
            | extra
        )
        process = subprocess.Popen(  # noqa: S603 - Windows PowerShell do sistema; script do repositório
            [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(RUNNER)],
            env=environment,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=0x08000000,
        )
        # O PowerShell demora bem mais que isto para abrir o primeiro filho: todos nascem no job.
        job = ProcessJob(process.pid)
        try:
            yield process
        finally:
            job.end()
            process.wait(timeout=10)


def wait_for(check: Callable[[], bool], seconds: float) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.2)
    return check()


@contextmanager
def heartbeat(path: Path) -> Iterator[None]:
    """Faz o papel do agente vivo: regrava o `last-alive` o tempo todo."""
    stop = threading.Event()

    def beat() -> None:
        while not stop.is_set():
            path.write_text(str(time.time()), encoding="ascii")
            stop.wait(0.2)

    thread = threading.Thread(target=beat, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=5)


@pytest.fixture(name="pc")
def pc_fixture(tmp_path: Path) -> Pc:
    return Pc(tmp_path)


def trial_with_previous(pc: Pc) -> None:
    previous = pc.base / "app.previous"
    (previous / "tools").mkdir(parents=True)
    (previous / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    (previous / "tools" / "run-agent.ps1").write_text("exit 0\n", encoding="ascii")
    (previous / ".version").write_text("c" * 40 + "\n", encoding="ascii")
    (pc.runtime / "update-trial.txt").write_text(CURRENT + "|0", encoding="ascii")
