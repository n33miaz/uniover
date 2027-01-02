"""Apoio dos testes de "um agente só" do supervisor `run-agent.ps1`: os processos que fazem o
papel de agente e o roteiro que roda só as rotinas de parada."""

import shutil
import subprocess
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest

from .test_supervisor_guardrails import POWERSHELL, RUNNER, SYSTEM32

windows_only = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")

SYNCHRONIZE = 0x00100000
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
WAIT_OBJECT_0 = 0x0
WAIT_TIMEOUT = 0x102


@contextmanager
def held_process(pid: int) -> Iterator[Callable[[], bool]]:
    """Diz se o processo `pid` de agora segue vivo, pelo handle aberto enquanto ele vive.

    Depois da saída o Windows pode dar o mesmo PID a outro processo; o handle aberto segura o
    número e continua apontando para o processo original. Abra só enquanto o processo vive."""
    import ctypes  # noqa: PLC0415 - só existe no Windows
    from ctypes import wintypes  # noqa: PLC0415

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())

    def alive() -> bool:
        result = kernel32.WaitForSingleObject(handle, 0)
        if result not in (WAIT_OBJECT_0, WAIT_TIMEOUT):
            raise ctypes.WinError(ctypes.get_last_error())
        return bool(result == WAIT_TIMEOUT)

    try:
        assert alive(), f"o processo {pid} já tinha saído quando o teste o abriu"
        yield alive
    finally:
        kernel32.CloseHandle(handle)


def pids_with(token: str) -> list[int]:
    """Os processos vivos cuja linha de comando traz `token` (o que faz o papel do agente)."""
    script = (
        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and "
        f"$_.CommandLine.Contains('{token}') -and $_.Name -in 'cmd.exe', 'uniover-agent.exe' }} | "
        "ForEach-Object { $_.ProcessId }"
    )
    result = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema, consulta só de leitura
        [str(POWERSHELL), "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True,
        text=True,
        check=False,
        creationflags=0x08000000,
        timeout=60,
    )
    return [int(line) for line in result.stdout.split() if line.strip().isdigit()]


def start_lookalike(command: str) -> subprocess.Popen[bytes]:
    """Um processo de verdade com a linha de comando dada, que só espera (o teste o encerra)."""
    return subprocess.Popen(  # noqa: S603 - cmd do sistema, só espera
        f'cmd.exe /d /c "ping -n 300 127.0.0.1 > nul & rem {command}"',
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=0x08000000,
    )


def agent_entry(app: Path) -> Path:
    """Uma cópia do `cmd` como ponto de entrada do agente dentro de `app`: o que o processo roda é
    desta instalação, não só o texto da linha de comando."""
    entry = app / ".venv" / "Scripts" / "uniover-agent.exe"
    entry.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(SYSTEM32 / "cmd.exe", entry)
    return entry


def escaping_agent(token: str) -> list[str]:
    """Agente falso: na primeira subida deixa um `run` desta instalação fora da própria árvore.

    O `cmd` intermediário sai logo depois do `start`, e o neto fica sem pai: o `taskkill /T` do
    processo acompanhado não o alcança, como um agente que sobreviveu ao encerramento."""
    escaped = '"%UNIOVER_TEST_AGENTS%.escaped"'
    return [
        f"if exist {escaped} goto stay",
        f"echo x> {escaped}",
        'cmd /d /c start "" /b "%~3\\.venv\\Scripts\\uniover-agent.exe" /d /c '
        f'"ping -n 300 127.0.0.1 > nul & rem uniover-agent run {token}"',
        ":stay",
        "ping -n 300 127.0.0.1 > nul",
        "exit /b 0",
    ]


def ps_quote(value: object) -> str:
    """O valor como literal de aspas simples do PowerShell (aspas internas dobradas)."""
    return "'" + str(value).replace("'", "''") + "'"


def supervisor_routines(base: Path) -> str:
    """As rotinas de parada e as de leitura do ponteiro do supervisor, sem o laço, para uma
    instalação em `base`."""
    source = RUNNER.read_text(encoding="ascii")
    stopping = source[
        source.index("function Get-ProcessTreeItems") : source.index("function Get-RunDescription")
    ]
    ownership = source[source.index("function Get-Tail") : source.index("function Stop-VenvUsers")]
    pointer = source[
        source.index("function Read-JsonFile") : source.index("function Update-Layout")
    ]
    return (
        ownership
        + stopping
        + pointer
        + f"""
$base = {ps_quote(base)}
$runtime = Join-Path $base 'runtime'
$script:currentSlot = $null
$script:previousSlot = $null
"""
    )


def run_routines(
    tmp_path: Path, name: str, body: str, base: Path | None = None
) -> subprocess.CompletedProcess[bytes]:
    """Roda `body` com as rotinas de uma instalação em `base` (`UniOver` se faltar)."""
    script = tmp_path / name
    # Com BOM, o Windows PowerShell lê o script como UTF-8 e um caminho acentuado sobrevive.
    routines = supervisor_routines(base or tmp_path / "UniOver")
    script.write_text(routines + body, encoding="utf-8-sig")
    return subprocess.run(  # noqa: S603 - PowerShell do sistema com as funções do repositório
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        capture_output=True,
        check=False,
        timeout=60,
    )


# Dublês das consultas: o inventário é a lista `$entries` (ou falha a partir da consulta
# `$failFrom`), e a parada da árvore só conta as vezes em que foi pedida.
FAKE_INVENTORY = r"""
$ErrorActionPreference = 'Stop'
$log = New-Object System.Collections.ArrayList
function Write-SupLog($Level, $Message) { $null = $log.Add($Message) }
$queries = 0
$failFrom = 0
$entries = @()
function Get-CimInstance {
    $script:queries++
    if ($script:failFrom -and $script:queries -ge $script:failFrom) { throw 'CIM indisponivel' }
    return $script:entries
}
$stops = 0
function Stop-ProcessTrees($Roots, $What, $ExitedParent) { $script:stops++; return $true }
$created = (Get-Date).AddMinutes(-5)
function New-Run([int]$Id, [string]$Place) {
    return [pscustomobject]@{
        ProcessId = $Id; ParentProcessId = 0; CreationDate = $created
        CommandLine = '"C:\uv\uv.exe" run --project "' + $Place + '" --no-dev uniover-agent run'
    }
}
"""
