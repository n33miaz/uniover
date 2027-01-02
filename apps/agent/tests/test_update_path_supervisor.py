import os
import subprocess
import time
from pathlib import Path

from .launcher_isolation import isolated_launcher
from .support_update_path import POWERSHELL, TOOLS


def test_the_updated_supervisor_starts_the_agent_and_the_tray_with_a_fake_uv(
    tmp_path: Path,
) -> None:
    """O run-agent.ps1 novo, no Windows PowerShell 5.1, com um `uv` falso: sobe tudo, sem janela."""
    base = tmp_path / "Pasta com espaco" / "UniOver"
    (base / "app" / "tools").mkdir(parents=True)
    (base / "runtime").mkdir()
    (base / "runtime" / "tray-start-request").write_text("", encoding="ascii")
    (base / "app" / ".version").write_text("a" * 40, encoding="ascii")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    record = tmp_path / "uv-calls.txt"
    (bin_dir / "uv.cmd").write_text(
        "@echo off\r\n"
        'if "%~1"=="sync" echo %*>"%UNIOVER_TEST_RECORD%.sync"\r\n'
        'if "%~6"=="run" echo %*>"%UNIOVER_TEST_RECORD%.run"\r\n'
        'if "%~6"=="tray" echo %*>"%UNIOVER_TEST_RECORD%.tray"\r\n'
        'if "%~6"=="run" ping -n 120 127.0.0.1 >nul\r\n'
        'if "%~6"=="tray" ping -n 120 127.0.0.1 >nul\r\n'
        "exit /b 0\r\n",
        encoding="ascii",
    )
    environment = os.environ | {
        "LOCALAPPDATA": str(tmp_path / "Pasta com espaco"),
        "PATH": f"{bin_dir};{os.environ['PATH']}",
        "UNIOVER_TEST_RECORD": str(record),
        # O runner de CI pode não ter explorer.exe: fixa um logon anterior ao pedido da bandeja.
        "UNIOVER_SUPERVISOR_LOGON_AT": time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 60)
        ),
    }
    process = subprocess.Popen(  # noqa: S603 - executáveis do sistema; scripts do repositório
        [
            POWERSHELL,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(TOOLS / "run-agent.ps1"),
        ],
        env=environment,
        creationflags=0x08000000,
    )
    try:
        for _ in range(300):
            if Path(str(record) + ".run").exists() and Path(str(record) + ".tray").exists():
                break
            time.sleep(0.1)
        app = base / "app"
        assert f'run --project "{app}" --no-dev uniover-agent run' in Path(
            str(record) + ".run"
        ).read_text(encoding="utf-8")
        assert f'run --project "{app}" --no-dev uniover-agent tray' in Path(
            str(record) + ".tray"
        ).read_text(encoding="utf-8")
        # O grupo `dev` do pyproject nunca vai para o PC: o sync e cada `uv run` levam `--no-dev`.
        sync = Path(str(record) + ".sync").read_text(encoding="utf-8")
        assert "sync" in sync
        assert "--no-dev" in sync
    finally:
        subprocess.run(  # noqa: S603 - taskkill do sistema, só para encerrar o que o teste abriu
            [
                os.path.join(os.environ["SystemRoot"], "System32", "taskkill.exe"),
                "/PID",
                str(process.pid),
                "/T",
                "/F",
            ],
            check=False,
            capture_output=True,
            creationflags=0x08000000,
        )
        process.wait(timeout=10)


def test_the_launcher_only_stops_processes_of_its_own_base(tmp_path: Path) -> None:
    """Rodar o lançador numa pasta de teste não pode derrubar o agente de OUTRA instalação."""
    other = tmp_path / "outra instalacao" / "UniOver"
    mine = tmp_path / "minha"
    (mine / "UniOver").mkdir(parents=True)
    marker = tmp_path / "fallback.txt"
    (mine / "UniOver" / "run-agent.fallback.ps1").write_text(
        "Set-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value ok\n", encoding="ascii"
    )
    # Um processo cuja linha de comando parece a de um agente da outra instalação (a "real").
    decoy = subprocess.Popen(  # noqa: S603 - executável do sistema; script do próprio teste
        [
            POWERSHELL,
            "-NoProfile",
            "-Command",
            f"# {other / 'app' / 'tools' / 'run-agent.ps1'} {other / 'runtime' / 'venv'} "
            f"{other / 'agent-src'}\nStart-Sleep -Seconds 120",
        ],
        creationflags=0x08000000,
    )
    launcher = subprocess.Popen(  # noqa: S603 - executável do sistema; script do repositório
        [
            POWERSHELL,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(isolated_launcher(tmp_path)),
        ],
        env=os.environ | {"LOCALAPPDATA": str(mine), "UNIOVER_TEST_MARKER": str(marker)},
        creationflags=0x08000000,
    )
    try:
        for _ in range(200):
            if marker.exists():
                break
            time.sleep(0.1)
        assert marker.exists(), "o lançador de teste deveria ter chegado ao supervisor de reserva"
        assert decoy.poll() is None, "o lançador derrubou um processo de outra pasta"
    finally:
        launcher.terminate()
        decoy.kill()
        launcher.wait(timeout=10)
        decoy.wait(timeout=10)
