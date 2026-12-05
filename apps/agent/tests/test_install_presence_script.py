"""O script com elevação de verdade, no Windows PowerShell, numa pasta de teste.

O script é carregado com `.` (só define as funções) e as pastas do sistema são trocadas por pastas
dentro de `tmp_path`. Ficam falsas só as funções que falam com o Gerenciador de Serviços e o `uv`;
mover, guardar, devolver e apagar rodam como no PC.
"""

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "install-presence.ps1"
OLD_BINARY = '"C:\\velho\\python.exe" -I -m uniover_agent.main presence-service'

# Carrega o script, troca as pastas do sistema pelas do teste (e confere que todas ficaram lá dentro
# antes de qualquer coisa) e troca o Gerenciador de Serviços e o `uv` por falsos que anotam o que
# foi pedido. `$FailAt` diz em que passo a instalação falha.
HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
. $env:UNIOVER_TEST_SCRIPT -Action $env:UNIOVER_TEST_ACTION
$ProgramFilesRoot = Join-Path $root 'pf'
$ProgramDataRoot = Join-Path $root 'pd'
$ProgramParent = Join-Path $ProgramFilesRoot 'UniOver'
$ProgramRoot = Join-Path $ProgramParent 'presence'
$DataParent = Join-Path $ProgramDataRoot 'UniOver'
$DataRoot = Join-Path $DataParent 'presence'
$DataLogs = Join-Path $DataRoot 'logs'
$LogFile = $env:UNIOVER_TEST_LOG
$Source = Join-Path $root 'source'
foreach ($path in @($ProgramParent, $ProgramRoot, $DataParent, $DataRoot, $DataLogs, $Source)) {
    if (-not $path.StartsWith($root + '\')) { throw "fora da pasta do teste: $path" }
}
Assert-ProgramPaths
$TrustedOwners += [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$FailAt = $env:UNIOVER_TEST_FAIL_AT
$FakeBinary = $env:UNIOVER_TEST_BINARY
if (-not $FakeBinary) { $FakeBinary = $null }
$Calls = New-Object System.Collections.Generic.List[string]

function Assert-InstallArguments { }
function Get-PresenceService { if ($FakeBinary) { return [pscustomobject]@{ Status = 'Running' } } }
function Get-ServiceBinary { return $FakeBinary }
function Set-ServiceBinary([string]$Binary) { $Calls.Add("set-binary:$Binary") }
function Stop-PresenceService { $Calls.Add('stop') }
function Start-PreviousService { $Calls.Add('start-previous') }
function Remove-PresenceServiceEntry { $Calls.Add('delete-service') }
function Register-PresenceService([string]$Python) { $Calls.Add('register') }
function Start-PresenceService {
    $Calls.Add('start-new')
    if ($FailAt -eq 'start') { throw 'o servico novo nao subiu' }
}
function Install-Data {
    foreach ($folder in @($DataParent, $DataRoot, $DataLogs)) {
        Assert-TrustedFolder $folder
        if (-not (Test-Path -LiteralPath $folder)) {
            New-Item -ItemType Directory -Path $folder | Out-Null
        }
    }
    Write-NewFile (Join-Path $DataRoot 'presence.json') ([Text.Encoding]::ASCII.GetBytes('new'))
    Write-NewFile (Join-Path $DataRoot 'token.bin') ([Text.Encoding]::ASCII.GetBytes('new'))
}
function Invoke-Checked([string]$What, [string]$Exe, [string[]]$Arguments) {
    $Calls.Add("run:$What")
    $python = Join-Path $ProgramRoot 'python'
    switch ($What) {
        'uv python install' {
            New-Item -ItemType Directory -Force -Path $python | Out-Null
            [IO.File]::WriteAllText((Join-Path $python 'marker.txt'), 'new')
            return ''
        }
        'uv python find' {
            $py = Join-Path $python 'cpython\python.exe'
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $py) | Out-Null
            [IO.File]::WriteAllText($py, '')
            return $py
        }
        'uv pip install' {
            if ($FailAt -eq 'pip') { throw 'uv pip install falhou (codigo 2)' }
            return ''
        }
        'site-packages' {
            $lib = Join-Path $python 'cpython\Lib\site-packages'
            New-Item -ItemType Directory -Force -Path $lib | Out-Null
            return $lib
        }
        default { return '' }
    }
}

try {
    switch ($env:UNIOVER_TEST_ACTION) {
        'install' { Install-Presence }
        'uninstall' { Uninstall-Presence }
    }
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
foreach ($call in $Calls) { Write-Output "CALL $call" }
Write-Output "RESULT $result"
"""

LOG_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$LogFile = $env:UNIOVER_TEST_LOG
Write-Log 'linha de teste'
Write-Output 'RESULT ok'
"""


@dataclass
class Layout:
    root: Path

    @property
    def program(self) -> Path:
        return self.root / "pf" / "UniOver" / "presence"

    @property
    def data(self) -> Path:
        return self.root / "pd" / "UniOver" / "presence"

    @property
    def log(self) -> Path:
        return self.root / "usuario" / "logs" / "presence-install.log"


@dataclass
class Run:
    result: str
    calls: list[str]


def powershell() -> str:
    from uniover_agent.adapters.presence_elevation import powershell_path  # noqa: PLC0415

    return str(powershell_path())


def run_harness(  # noqa: PLR0913 - o roteiro e o que muda em cada teste, todos por nome
    layout: Layout,
    harness: str,
    *,
    action: str = "install",
    fail_at: str = "",
    binary: str = OLD_BINARY,
    script: Path = SCRIPT,
) -> Run:
    path = layout.root / "harness.ps1"
    path.write_text(harness, encoding="utf-8-sig")
    # Sem o `PSModulePath` de quem chamou (um PowerShell 7 põe os módulos dele ali, e o Windows
    # PowerShell não os carrega): o passo elevado de verdade nasce com o ambiente limpo.
    env = {
        **{k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"},
        "UNIOVER_TEST_ROOT": str(layout.root),
        "UNIOVER_TEST_SCRIPT": str(script),
        "UNIOVER_TEST_ACTION": action,
        "UNIOVER_TEST_FAIL_AT": fail_at,
        "UNIOVER_TEST_BINARY": binary,
        "UNIOVER_TEST_LOG": str(layout.log),
    }
    completed = subprocess.run(  # noqa: S603 - o PowerShell do sistema, com um script do teste
        [
            powershell(),
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(path),
        ],
        capture_output=True,
        text=True,
        env=env,
        check=False,
        timeout=120,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    lines = completed.stdout.splitlines()
    results = [line[len("RESULT ") :] for line in lines if line.startswith("RESULT ")]
    assert results, f"o roteiro não terminou: {completed.stdout}\n{completed.stderr}"
    calls = [line[len("CALL ") :] for line in lines if line.startswith("CALL ")]
    return Run(results[-1], calls)


def junction(link: Path, target: Path) -> None:
    subprocess.run(  # noqa: S603 - o cmd do sistema, só para criar a junção do teste
        ["cmd", "/c", "mklink", "/J", str(link), str(target)],  # noqa: S607
        capture_output=True,
        check=True,
        timeout=30,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="ascii")


def read(path: Path) -> str:
    return path.read_text(encoding="ascii")


@pytest.fixture
def layout(tmp_path: Path) -> Layout:
    """Fonte do agente e uma instalação anterior completa (programa e dados marcados `old`)."""
    lay = Layout(tmp_path)
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# novo\n")
    write(tmp_path / "source" / "pyproject.toml", "[project]\nversion = '9.9.9'\n")
    write(tmp_path / "source" / "uv.lock", "")
    write(lay.program / "app" / "marker.txt", "old")
    write(lay.program / "python" / "marker.txt", "old")
    write(lay.data / "presence.json", "old")
    write(lay.data / "token.bin", "old")
    (lay.data / "logs").mkdir()
    return lay


def assert_previous_is_back(lay: Layout) -> None:
    assert read(lay.program / "app" / "marker.txt") == "old"
    assert read(lay.program / "python" / "marker.txt") == "old"
    assert not (lay.program / "app" / "uniover_agent").exists()
    assert read(lay.data / "presence.json") == "old"
    assert read(lay.data / "token.bin") == "old"
    leftovers = [p.name for p in (*lay.program.iterdir(), *lay.data.iterdir())]
    assert not [name for name in leftovers if name.endswith(".previous")]


def test_a_reinstall_that_fails_after_replacing_app_brings_the_previous_service_back(
    layout: Layout,
) -> None:
    run = run_harness(layout, HARNESS, fail_at="pip")
    assert run.result.startswith("failed: uv pip install falhou")
    assert_previous_is_back(layout)
    assert run.calls[-2:] == [f"set-binary:{OLD_BINARY}", "start-previous"]
    assert "start-new" not in run.calls


def test_a_reinstall_that_fails_to_start_also_brings_the_previous_token_back(
    layout: Layout,
) -> None:
    run = run_harness(layout, HARNESS, fail_at="start")
    assert run.result.startswith("failed: o servico novo nao subiu")
    assert_previous_is_back(layout)
    assert run.calls[-2:] == [f"set-binary:{OLD_BINARY}", "start-previous"]


def test_a_successful_reinstall_drops_the_previous_copy_without_following_links(
    layout: Layout,
) -> None:
    victim = layout.root / "fora" / "importante.txt"
    write(victim, "nao apagar")
    junction(layout.program / "app" / "link", victim.parent)
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert (layout.program / "app" / "uniover_agent" / "main.py").is_file()
    assert read(layout.program / "python" / "marker.txt") == "new"
    assert read(layout.data / "token.bin") == "new"
    assert not (layout.program / "app.previous").exists()
    assert not (layout.program / "python.previous").exists()
    assert not (layout.data / "token.bin.previous").exists()
    assert read(victim) == "nao apagar"
    assert "start-previous" not in run.calls


def test_a_leftover_from_an_interrupted_run_does_not_block_the_reinstall(layout: Layout) -> None:
    write(layout.program / "app.previous" / "marker.txt", "older")
    write(layout.data / "token.bin.previous", "older")
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not (layout.program / "app.previous").exists()
    assert not (layout.data / "token.bin.previous").exists()


def test_a_first_install_that_fails_leaves_nothing_half_done(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# novo\n")
    write(tmp_path / "source" / "pyproject.toml", "")
    write(tmp_path / "source" / "uv.lock", "")
    run = run_harness(lay, HARNESS, fail_at="pip", binary="")
    assert run.result.startswith("failed: uv pip install falhou")
    assert not lay.program.exists()
    assert "set-binary" not in " ".join(run.calls)


def test_uninstall_removes_the_known_files_of_trusted_folders(layout: Layout) -> None:
    write(layout.data / "logs" / "presence.log", "log")
    run = run_harness(layout, HARNESS, action="uninstall")
    assert run.result == "ok"
    assert not layout.data.exists()
    assert not layout.program.exists()
    assert "delete-service" in run.calls


def test_uninstall_never_deletes_through_a_planted_link(layout: Layout) -> None:
    victim = layout.root / "fora" / "presence.log"
    write(victim, "de outra conta")
    (layout.data / "logs").rmdir()
    junction(layout.data / "logs", victim.parent)
    run = run_harness(layout, HARNESS, action="uninstall")
    assert run.result == "ok"
    assert read(victim) == "de outra conta"
    assert read(layout.data / "token.bin") == "old"  # pasta suspeita: os dados ficam
    assert not layout.program.exists()  # o programa sai mesmo assim


def test_the_elevated_log_is_never_written_through_a_link(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    victim = tmp_path / "protegida"
    victim.mkdir()
    lay.log.parent.parent.mkdir(parents=True)
    junction(lay.log.parent, victim)
    assert run_harness(lay, LOG_HARNESS).result == "ok"
    assert list(victim.iterdir()) == []


def test_the_elevated_log_is_written_to_a_plain_folder(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    assert run_harness(lay, LOG_HARNESS).result == "ok"
    assert "linha de teste" in lay.log.read_text(encoding="utf-8")
