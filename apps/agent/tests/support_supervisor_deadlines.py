# ruff: noqa: E501 - scripts de PowerShell em texto
"""Apoio dos testes de prazo do supervisor e do lançador: nenhuma espera sem prazo e nenhum travamento sem quem reinicie.

O defeito de 05/11/2026: o supervisor ficou preso horas num `uv run ... self-update` sem filhos (disco
cheio), sem sinal de vida, e ninguém o reiniciou. Aqui os scripts de verdade (Windows PowerShell 5.1)
rodam numa instalação falsa em pasta temporária, com um `uv` falso que trava (`ping` longo), e se
confere: o filho é morto no prazo, o sinal de vida segue, o estado não fica em "atualizando" e um
supervisor mudo é reiniciado pelo lançador. Nada toca a instalação real; só se encerra o que o próprio
teste abriu (pela árvore do PID dele).
"""

import json
import os
import random
import subprocess
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from .launcher_isolation import isolated_launcher
from .support import read_text_retrying
from .test_launcher_recovery import POWERSHELL, TASKKILL
from .test_supervisor_guardrails import Pc, wait_for

LAUNCHER_TOOLS = Path(__file__).parents[1] / "tools"


@pytest.fixture(name="pc")
def pc_fixture(tmp_path: Path) -> Pc:
    return Pc(tmp_path)


def status(pc: Pc) -> dict[str, object]:
    """O `update-status.json` de agora; vazio só enquanto ele não existe. Uma leitura negada ou um
    instante sem o destino enquanto o `.tmp` está no lugar é repetida: não vale como estado vazio."""
    path = pc.runtime / "update-status.json"
    tmp = pc.runtime / "update-status.json.tmp"
    end = time.monotonic() + 10.0
    while True:
        try:
            loaded: dict[str, object] = json.loads(read_text_retrying(path))
        except FileNotFoundError:
            if tmp.exists() and time.monotonic() < end:
                time.sleep(0.05)
                continue
            return {}
        except OSError, ValueError:
            return {}
        return loaded


def wait_for_outcome(pc: Pc, wanted: str, seconds: float) -> dict[str, object]:
    """Espera `outcome == wanted` e devolve a mesma leitura (o arquivo muda logo em seguida)."""
    captured: dict[str, object] = {}

    def matches() -> bool:
        nonlocal captured
        captured = status(pc)
        return captured.get("outcome") == wanted

    assert wait_for(matches, seconds), pc.supervisor_log()
    return captured


def pulse(pc: Pc) -> float:
    try:
        return (pc.runtime / "supervisor-alive").stat().st_mtime
    except OSError:
        return 0.0


# O silêncio que o lançador tolera antes de dar o supervisor por travado (`$staleSeconds`).
MUTE_SECONDS = 900.0
# Voltas do supervisor (batimentos novos) que bastam para qualquer passo destes testes.
MAX_LAPS = 100


def wait_on_supervisor(
    pc: Pc, supervisor: subprocess.Popen[bytes], check: Callable[[], bool]
) -> bool:
    """Espera `check` enquanto o supervisor vive e bate. O limite são as voltas dele, não um prazo do
    teste: numa máquina carregada elas demoram mais, mas não mudam de número."""
    last = pulse(pc)
    beat_at = time.monotonic()
    laps = 0
    while not check():
        if supervisor.poll() is not None:
            return check()
        beat = pulse(pc)
        if beat != last:
            last, beat_at = beat, time.monotonic()
            laps += 1
        if laps > MAX_LAPS or time.monotonic() - beat_at > MUTE_SECONDS:
            return False
        time.sleep(0.2)
    return True


def write_clock_skew(path: Path, seconds: int) -> None:
    """Grava o avanço do relógio. O supervisor lê o arquivo logo depois do batimento que libera esta
    escrita, e o `ReadAllText` dele não deixa ninguém escrever enquanto lê: espera ele fechar."""
    end = time.monotonic() + 10.0
    while True:
        try:
            path.write_text(str(seconds), encoding="ascii")
        except PermissionError:
            if time.monotonic() >= end:
                raise
            time.sleep(0.05)
        else:
            return


def new_marker() -> int:
    """Um `ping -n` só deste teste: a contagem é da máquina inteira, onde outra suíte pode rodar junto."""
    return random.randrange(1_000_000, 1_000_000_000)  # noqa: S311 - identificador, não segredo


def hung_children(marker: int) -> int:
    """Quantos `ping -n <marker>` (o filho preso do teste) ainda existem."""
    script = (
        "(Get-CimInstance Win32_Process -Filter \"Name='ping.exe'\" | "
        f"Where-Object {{ $_.CommandLine -like '*-n {marker} *' }} | Measure-Object).Count"
    )
    done = subprocess.run(  # noqa: S603 - PowerShell do sistema; consulta só de leitura
        [str(POWERSHELL), "-NoProfile", "-Command", script],
        capture_output=True,
        text=True,
        check=False,
        creationflags=0x08000000,
    )
    return int(done.stdout.strip() or 0)


def run_launcher(
    tmp_path: Path, stale: str, extra: dict[str, str] | None = None, script: Path | None = None
) -> subprocess.Popen[bytes]:
    return subprocess.Popen(  # noqa: S603 - Windows PowerShell do sistema; script do repositório
        [
            str(POWERSHELL),
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script or isolated_launcher(tmp_path)),
        ],
        env=os.environ
        | {
            "LOCALAPPDATA": str(tmp_path),
            "UNIOVER_TEST_MARKER": str(tmp_path / "started.txt"),
            "UNIOVER_LAUNCHER_STALE_SECONDS": stale,
        }
        | (extra or {}),
        creationflags=0x08000000,
    )


def stop(launcher: subprocess.Popen[bytes]) -> None:
    subprocess.run(  # noqa: S603 - taskkill do sistema, só para encerrar o que o teste abriu
        [str(TASKKILL), "/PID", str(launcher.pid), "/T", "/F"],
        check=False,
        capture_output=True,
        creationflags=0x08000000,
    )
    launcher.wait(timeout=10)


def counting_supervisor(*, touches: bool) -> str:
    """Supervisor de mentira: anota cada partida; o travado nunca dá sinal, o sadio o renova."""
    body = "Add-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value 'x'\n"
    if touches:
        body += (
            "$alive = Join-Path $env:LOCALAPPDATA 'UniOver\\runtime\\supervisor-alive'\n"
            "while ($true) { [System.IO.File]::WriteAllText($alive, 'x'); Start-Sleep -Milliseconds 500 }\n"
        )
    else:
        # O texto cita `supervisor-alive`: é um supervisor que dá sinal (e, aqui, parou de dar).
        body = "# supervisor-alive\n" + body + "Start-Sleep -Seconds 300\n"
    return body


def starts(tmp_path: Path) -> int:
    marker = tmp_path / "started.txt"
    try:
        return len(marker.read_text(encoding="utf-8-sig").split())
    except OSError:  # inexistente, ou aberto para escrita naquele instante
        return 0
