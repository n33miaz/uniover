"""O script com elevação de verdade, no Windows PowerShell, numa pasta de teste.

O script é carregado com `.` (só define as funções) e as pastas do sistema são trocadas por pastas
dentro de `tmp_path`. Ficam falsas só as funções que falam com o Gerenciador de Serviços e o `uv`;
mover, guardar, devolver e apagar rodam como no PC.
"""

import hashlib
import os
import subprocess
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import pytest

from uniover_agent.adapters.elevated_inputs import inputs_digest
from uniover_agent.adapters.presence_pipe import PipeHandoffStore

SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "install-presence.ps1"
PUBLISHED_UV = "uv"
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
$Uv = Join-Path $root 'uv\uv.exe'
$paths = @($ProgramParent, $ProgramRoot, $DataParent, $DataRoot, $DataLogs, $Source, $Uv)
foreach ($path in $paths) {
    if (-not $path.StartsWith($root + '\')) { throw "fora da pasta do teste: $path" }
}
$InputsDigest = $env:UNIOVER_TEST_DIGEST
foreach ($name in @('AMD64', 'ARM64')) {
    $UvBuilds[$name] = @{ Target = $name; Sha256 = $env:UNIOVER_TEST_UV_SHA256 }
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
# Pôr administradores como dono pede elevação: a ACL protegida só é anotada.
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    $granted = $Rules | ForEach-Object { $_.IdentityReference.Value + '=' + $_.FileSystemRights }
    $Calls.Add('acl:' + $Path + '|' + ($granted -join ';'))
    # A dos scripts e conferida logo depois: vale de verdade, com a conta do teste no lugar do dono.
    if (-not $Path.EndsWith('\app\tools')) { return }
    $me = New-Rule ([Security.Principal.WindowsIdentity]::GetCurrent().User) 'FullControl'
    (Get-Item -LiteralPath $Path).SetAccessControl((New-ProtectedAcl ($Rules + $me)))
}
function Start-PresenceService {
    $Calls.Add('start-new')
    if ($FailAt -eq 'start') { throw 'o servico novo nao subiu' }
}
function Get-UvArchive([string]$Address) {
    $Calls.Add("download:$Address")
    return New-Object IO.MemoryStream(, [IO.File]::ReadAllBytes((Join-Path $root 'published.zip')))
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
    $Calls.Add("exe:$What=$Exe|" + (Test-Path -LiteralPath $Exe -PathType Leaf))
    if ($What -like 'uv *') { $Calls.Add('bytes:' + [IO.File]::ReadAllText($Exe)) }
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
Write-Output "CALL code:$ExitCode"
Write-Output "RESULT $result"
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
    code: int = 0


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
    uv: str = PUBLISHED_UV,
    script: Path = SCRIPT,
    extra: dict[str, str] | None = None,
    change: Callable[[], object] | None = None,
) -> Run:
    path = layout.root / "harness.ps1"
    path.write_text(harness, encoding="utf-8-sig")
    digest = ""
    if action == "install" and "UNIOVER_TEST_DIGEST" in harness:
        # O resumo vem do processo do usuário; `change` mexe nos arquivos depois dele.
        write(layout.root / "uv" / "uv.exe", uv)
        digest = inputs_digest(layout.root / "source")
    if change is not None:
        change()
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
        "UNIOVER_TEST_DIGEST": digest,
        "UNIOVER_TEST_UV_SHA256": hashlib.sha256(PUBLISHED_UV.encode()).hexdigest(),
        **(extra or {}),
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
    codes = [int(call[len("code:") :]) for call in calls if call.startswith("code:")]
    calls = [call for call in calls if not call.startswith("code:")]
    return Run(results[-1], calls, *codes)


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


@pytest.fixture(name="layout")
def layout_fixture(tmp_path: Path) -> Layout:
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


@contextmanager
def handed_over(blob: bytes) -> Iterator[Path]:
    store = PipeHandoffStore()
    path = store.write(blob)
    try:
        yield path
    finally:
        store.discard(path)
