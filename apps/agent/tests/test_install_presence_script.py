"""O script com elevação de verdade, no Windows PowerShell, numa pasta de teste.

O script é carregado com `.` (só define as funções) e as pastas do sistema são trocadas por pastas
dentro de `tmp_path`. Ficam falsas só as funções que falam com o Gerenciador de Serviços e o `uv`;
mover, guardar, devolver e apagar rodam como no PC.
"""

import hashlib
import os
import shutil
import subprocess
import sys
import zipfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import pytest

from uniover_agent.adapters.elevated_inputs import EXIT_CHANGED, inputs_digest
from uniover_agent.adapters.presence_pipe import PIPE_PREFIX, PipeHandoffStore

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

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

# O log do passo elevado: a pasta de dados vai para dentro do teste e a ACL protegida (que pede
# administrador para pôr o dono) só é anotada. `$LogFile` é o caminho que o usuário escolheria.
LOG_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
. $env:UNIOVER_TEST_SCRIPT -Action install
$DataParent = Join-Path (Join-Path $root 'pd') 'UniOver'
if (-not $DataParent.StartsWith($root + '\')) { throw "fora da pasta do teste: $DataParent" }
$TrustedOwners += [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$LogFile = $env:UNIOVER_TEST_LOG
$Calls = New-Object System.Collections.Generic.List[string]
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    $granted = $Rules | ForEach-Object { $_.IdentityReference.Value + '=' + $_.FileSystemRights }
    $Calls.Add('acl:' + $Path + '|' + ($granted -join ';'))
}
function New-ProtectedFolder([string]$Path, [object[]]$Rules) {
    $granted = $Rules | ForEach-Object { $_.IdentityReference.Value + '=' + $_.FileSystemRights }
    $Calls.Add('new:' + $Path + '|' + ($granted -join ';'))
    New-Item -ItemType Directory -Path $Path | Out-Null
}
if (Get-Command Initialize-InstallLog -ErrorAction SilentlyContinue) { Initialize-InstallLog }
Write-Log 'linha de teste'
foreach ($call in $Calls) { Write-Output "CALL $call" }
Write-Output 'RESULT ok'
"""

# A conferência dos argumentos de verdade, com a fonte, o `uv` e a passagem numa pasta do teste.
# `UNIOVER_TEST_PROTECT` troca a ACL de um caminho por uma só do usuário, administradores e SYSTEM
# (sem a herança e sem o OWNER RIGHTS que o Python põe nas pastas temporárias do pytest);
# `UNIOVER_TEST_OPEN` abre outro a "Usuários autenticados: modificar", como uma pasta escolhida na
# raiz de um disco herda; `UNIOVER_TEST_READ` deixa "Usuários autenticados" lerem outro.
# `UNIOVER_TEST_HANDOFF` é a passagem que o agente entrega.
ARGS_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$arguments = @{
    Action = 'install'; Source = (Join-Path $root 'source'); Uv = (Join-Path $root 'uv\uv.exe')
    Handoff = $env:UNIOVER_TEST_HANDOFF; AgentId = 'sala-pc'; ApiUrl = $env:UNIOVER_TEST_API
    AllowInsecure = $true
}
. $env:UNIOVER_TEST_SCRIPT @arguments
$Rule = 'System.Security.AccessControl.FileSystemAccessRule'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ($env:UNIOVER_TEST_PROTECT) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($me, $AdminsSid, $SystemSid)) {
        $acl.AddAccessRule((New-Rule $sid 'FullControl'))
    }
    (Get-Item -LiteralPath $env:UNIOVER_TEST_PROTECT -Force).SetAccessControl($acl)
}
if ($env:UNIOVER_TEST_OPEN) {
    $acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_OPEN
    $everyone = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
    $acl.AddAccessRule((New-Object $Rule($everyone, 'Modify', 'Allow')))
    (Get-Item -LiteralPath $env:UNIOVER_TEST_OPEN -Force).SetAccessControl($acl)
}
if ($env:UNIOVER_TEST_CREATE) {
    $acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_CREATE
    $someone = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
    $acl.AddAccessRule((New-Object $Rule($someone, 'CreateFiles', 'Allow')))
    (Get-Item -LiteralPath $env:UNIOVER_TEST_CREATE -Force).SetAccessControl($acl)
}
if ($env:UNIOVER_TEST_READ) {
    $acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_READ
    $everyone = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
    $acl.AddAccessRule((New-Object $Rule($everyone, 'ReadData', 'Allow')))
    (Get-Item -LiteralPath $env:UNIOVER_TEST_READ -Force).SetAccessControl($acl)
}
# As pastas acima da do teste herdam da raiz do disco e nao sao do teste: a subida para nela.
function Get-InputAncestors([string]$Path) {
    $parent = Split-Path -Parent $Path
    while ($parent -and ($parent -eq $root -or $parent.StartsWith($root + '\'))) {
        $parent
        $parent = Split-Path -Parent $parent
    }
}
try {
    Assert-InstallArguments
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
Write-Output "RESULT $result"
"""

# O registro de verdade, com o Gerenciador de Serviços e o `sc.exe` trocados por falsos que anotam.
REGISTER_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$Calls = New-Object System.Collections.Generic.List[string]
function Get-CimInstance { return $null }
function Invoke-CimMethod { $Calls.Add('cim'); return [pscustomobject]@{ ReturnValue = 0 } }
function Invoke-Checked([string]$What, [string]$Exe, [string[]]$Arguments) {
    $Calls.Add('sc ' + ($Arguments -join ' '))
    return ''
}
Register-PresenceService 'C:\pf\python.exe'
foreach ($call in $Calls) { Write-Output "CALL $call" }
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


def test_the_removal_script_stays_in_a_folder_only_administrators_write(layout: Layout) -> None:
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    tools = layout.program / "app" / "tools"
    assert [path.name for path in tools.iterdir()] == [SCRIPT.name]
    assert (tools / SCRIPT.name).read_bytes() == SCRIPT.read_bytes()
    (acl,) = [call for call in run.calls if call.startswith(f"acl:{tools}|")]
    assert "S-1-5-32-545=ReadAndExecute" in acl


def test_a_leftover_from_an_interrupted_run_does_not_block_the_reinstall(layout: Layout) -> None:
    write(layout.program / "app.previous" / "marker.txt", "older")
    write(layout.data / "token.bin.previous", "older")
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not (layout.program / "app.previous").exists()
    assert not (layout.data / "token.bin.previous").exists()


def test_an_interrupted_reinstall_keeps_the_working_copy_for_the_next_attempt(
    layout: Layout,
) -> None:
    # Simulates a run killed after the working install was set aside and a partial one was staged.
    for folder in ("app", "python"):
        (layout.program / folder).rename(layout.program / f"{folder}.previous")
        write(layout.program / folder / "partial.txt", "partial")
    for name in ("presence.json", "token.bin"):
        (layout.data / name).rename(layout.data / f"{name}.previous")
    write(layout.program / "install.pending", "")
    run = run_harness(layout, HARNESS, fail_at="pip")
    assert run.result.startswith("failed: uv pip install falhou")
    assert_previous_is_back(layout)
    assert not (layout.program / "app" / "partial.txt").exists()
    assert not (layout.program / "install.pending").exists()


def test_a_restore_that_cannot_finish_keeps_the_marker_and_the_working_copy(
    layout: Layout,
) -> None:
    for folder in ("app", "python"):
        (layout.program / folder).rename(layout.program / f"{folder}.previous")
        write(layout.program / folder / "partial.txt", "partial")
    write(layout.program / "install.pending", "")
    # An open handle keeps the partial folder from being removed, so the restore of app fails.
    with (layout.program / "app" / "partial.txt").open("r"):
        run = run_harness(layout, HARNESS)
    assert run.result == "failed: nao consegui devolver a instalacao anterior interrompida"
    assert "start-previous" not in run.calls
    assert (layout.program / "install.pending").exists()
    assert read(layout.program / "app.previous" / "marker.txt") == "old"


def test_a_successful_reinstall_leaves_no_pending_marker(layout: Layout) -> None:
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not (layout.program / "install.pending").exists()


def test_a_first_install_that_fails_leaves_nothing_half_done(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# novo\n")
    write(tmp_path / "source" / "pyproject.toml", "")
    write(tmp_path / "source" / "uv.lock", "")
    run = run_harness(lay, HARNESS, fail_at="pip", binary="")
    assert run.result.startswith("failed: uv pip install falhou")
    assert not lay.program.exists()
    assert "set-binary" not in " ".join(run.calls)


CODE = "source/src/uniover_agent"


@pytest.mark.parametrize(
    "name",
    [
        f"{CODE}/main.py",
        f"{CODE}/extra.py",
        "source/uv.lock",
        "source/pyproject.toml",
    ],
)
def test_a_file_that_changed_during_the_request_is_never_used(layout: Layout, name: str) -> None:
    run = run_harness(layout, HARNESS, change=lambda: write(layout.root / name, "outro"))
    assert run.result == "failed: os arquivos do agente mudaram durante o pedido"
    assert run.code == EXIT_CHANGED
    assert not [call for call in run.calls if call.startswith("run:")]
    assert_previous_is_back(layout)
    assert run.calls[-2:] == [f"set-binary:{OLD_BINARY}", "start-previous"]


def test_a_change_that_cannot_be_undone_is_not_told_as_nothing_changed(layout: Layout) -> None:
    harness = HARNESS.replace("$Calls.Add('start-previous')", "throw 'nao subiu'")
    assert harness != HARNESS
    run = run_harness(
        layout, harness, change=lambda: write(layout.root / "source/uv.lock", "outro")
    )
    assert run.result.startswith("failed: ")
    assert run.code == 0  # o script termina com 1, a falha comum


def test_bytecode_of_the_source_is_not_installed(layout: Layout) -> None:
    write(layout.root / CODE / "core" / "a.py", "a")
    cache = layout.root / CODE / "core" / "__pycache__" / "a.cpython-314.pyc"
    run = run_harness(layout, HARNESS, change=lambda: write(cache, "bytecode"))
    assert run.result == "ok"
    code = layout.program / "app" / "uniover_agent"
    files = {path.relative_to(code).as_posix() for path in code.rglob("*") if path.is_file()}
    assert files == {"main.py", "core/a.py"}


@pytest.mark.parametrize("digest", ["", "abc", "A" * 64])
def test_an_install_without_a_well_formed_digest_changes_nothing(
    layout: Layout, digest: str
) -> None:
    run = run_harness(layout, HARNESS, extra={"UNIOVER_TEST_DIGEST": digest})
    assert run.result == "failed: InputsDigest ausente ou fora do formato"
    assert run.calls == []
    assert_previous_is_back(layout)


def test_the_elevated_step_runs_a_copy_of_uv_from_an_admin_only_folder(layout: Layout) -> None:
    # Windows procura DLLs primeiro na pasta do programa: o `uv` elevado nunca roda da pasta de
    # onde veio (outro usuário poderia pôr uma DLL ao lado), só de uma cópia sob o programa.
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    copy = layout.program / "uv" / "uv.exe"
    uv_runs = [call for call in run.calls if call.startswith("exe:uv ")]
    assert len(uv_runs) == 4
    assert all(call.endswith(f"={copy}|True") for call in uv_runs)
    acl = f"acl:{copy.parent}|S-1-5-32-544=FullControl;S-1-5-18=FullControl"
    assert run.calls.index(acl) < run.calls.index(uv_runs[0])
    assert not copy.parent.exists()


def publish(lay: Layout, content: str) -> None:
    with zipfile.ZipFile(lay.root / "published.zip", "w") as bundle:
        bundle.writestr("uv.exe", content)


def test_only_the_published_uv_runs_elevated(layout: Layout) -> None:
    # O resumo de quem pede foi feito com este mesmo arquivo: não é ele que diz se o `uv` serve.
    publish(layout, PUBLISHED_UV)
    run = run_harness(layout, HARNESS, uv="outro")
    assert run.result == "ok"
    ran = [call for call in run.calls if call.startswith("bytes:")]
    assert ran == [f"bytes:{PUBLISHED_UV}"] * 4
    (address,) = [call for call in run.calls if call.startswith("download:")]
    assert address.startswith("download:https://github.com/astral-sh/uv/releases/download/")


def test_a_download_that_is_not_the_published_uv_never_runs(layout: Layout) -> None:
    publish(layout, "terceiro")
    run = run_harness(layout, HARNESS, uv="outro")
    assert run.result.startswith("failed: o uv baixado nao e o publicado")
    assert not [call for call in run.calls if call.startswith("run:")]
    assert_previous_is_back(layout)


def test_the_published_uv_of_this_pc_is_not_downloaded_again(layout: Layout) -> None:
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not [call for call in run.calls if call.startswith("download:")]


# Anota o ambiente que cada chamada do `uv` e do Python recebe e o do processo antes e depois.
ENVIRONMENT_HARNESS = HARNESS.replace(
    '    $Calls.Add("run:$What")\n',
    """    $Calls.Add("run:$What")
    $Calls.Add("temp:$What=$env:TEMP|$env:TMP|" + (Test-Path -LiteralPath $env:TEMP))
    $Calls.Add("active:$What=$env:CONDA_PREFIX|$env:CONDA_DEFAULT_ENV|$env:VIRTUAL_ENV")
""",
).replace(
    'Write-Output "CALL code:$ExitCode"\n',
    """Write-Output "CALL code:$ExitCode"
Write-Output "CALL after:$env:TEMP|$env:TMP"
""",
)
INSTALL_RUNS = [
    "uv python install",
    "uv python find",
    "uv export",
    "uv pip install",
    "site-packages",
    "compileall",
    "importa o servico",
]


def requester_temp(lay: Layout) -> dict[str, str]:
    folders = {name: lay.root / "requester" / name.lower() for name in ("TEMP", "TMP")}
    for folder in folders.values():
        folder.mkdir(parents=True)
    return {name: str(folder) for name, folder in folders.items()}


def recorded(run: Run, kind: str) -> dict[str, str]:
    calls = [call[len(kind) + 1 :] for call in run.calls if call.startswith(f"{kind}:")]
    return dict(call.split("=", 1) for call in calls)


def test_every_program_of_the_install_uses_the_temp_folder_of_the_service(layout: Layout) -> None:
    folder = layout.program / "temp"
    write(folder / "old" / "leftover.txt", "old")
    harness = ENVIRONMENT_HARNESS.replace(
        "'uv python install' {\n",
        "'uv python install' {\n"
        "            $Calls.Add('entries:' + @(Get-ChildItem -LiteralPath $env:TEMP).Count)\n",
    )
    run = run_harness(layout, harness, extra=requester_temp(layout))
    assert run.result == "ok"
    assert recorded(run, "temp") == dict.fromkeys(INSTALL_RUNS, f"{folder}|{folder}|True")
    assert "entries:0" in run.calls
    acl = f"acl:{folder}|S-1-5-32-544=FullControl;S-1-5-18=FullControl;S-1-5-32-545="
    protected = [i for i, call in enumerate(run.calls) if call.startswith(acl)]
    assert protected
    assert protected[0] < run.calls.index("run:uv python install")


@pytest.mark.parametrize(
    ("fail_at", "result"), [("", "ok"), ("pip", "failed: uv pip install falhou (codigo 2)")]
)
def test_the_temp_folder_of_the_install_does_not_outlive_it(
    layout: Layout, fail_at: str, result: str
) -> None:
    before = requester_temp(layout)
    harness = ENVIRONMENT_HARNESS.replace(
        "'uv python install' {\n",
        "'uv python install' {\n"
        "            [IO.File]::WriteAllText((Join-Path $env:TEMP 'unpacked.txt'), 'x')\n",
    )
    run = run_harness(layout, harness, fail_at=fail_at, extra=before)
    assert run.result == result
    assert f"after:{before['TEMP']}|{before['TMP']}" in run.calls
    assert not (layout.program / "temp").exists()
    # O arquivo temporário não foi parar na pasta de quem pediu.
    assert not [path for path in (layout.root / "requester").rglob("*") if path.is_file()]


def test_an_active_environment_of_the_requester_does_not_reach_uv(layout: Layout) -> None:
    active = {
        name: str(layout.root / "requester" / "env")
        for name in ("CONDA_PREFIX", "CONDA_DEFAULT_ENV", "VIRTUAL_ENV")
    }
    run = run_harness(layout, ENVIRONMENT_HARNESS, extra=active)
    assert run.result == "ok"
    assert recorded(run, "active") == dict.fromkeys(INSTALL_RUNS, "||")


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


def test_the_elevated_log_never_goes_to_a_folder_the_user_controls(tmp_path: Path) -> None:
    # Conferir links e depois gravar deixa uma janela para trocar a pasta por uma junção: o passo
    # elevado não grava em pasta do usuário nenhuma.
    lay = Layout(tmp_path)
    assert run_harness(lay, LOG_HARNESS).result == "ok"
    assert not lay.log.parent.exists()


def test_the_elevated_log_lives_in_the_protected_data_parent(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    run = run_harness(lay, LOG_HARNESS)
    log = tmp_path / "pd" / "UniOver" / "presence-install.log"
    assert "linha de teste" in log.read_text(encoding="utf-8")
    [acl] = [call for call in run.calls if call.startswith("acl:")]
    folder, granted = acl[len("acl:") :].split("|")
    assert folder == str(log.parent)
    rules = dict(rule.split("=", 1) for rule in granted.split(";"))
    assert rules["S-1-5-32-544"] == "FullControl"  # administradores
    assert rules["S-1-5-18"] == "FullControl"  # SYSTEM
    assert rules["S-1-5-32-545"].startswith("ReadAndExecute")  # usuários só leem
    assert set(rules) == {"S-1-5-32-544", "S-1-5-18", "S-1-5-32-545"}
    # Em %ProgramData% qualquer usuário cria dentro: a pasta já nasce com a mesma ACL protegida.
    assert run.calls.index(f"new:{folder}|{granted}") < run.calls.index(acl)


PROTECTED_FOLDER_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$root = $env:UNIOVER_TEST_ROOT
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$folder = Join-Path $root 'nova'
New-ProtectedFolder $folder @((New-Rule $me 'FullControl'), (New-Rule $AdminsSid 'FullControl'))
$acl = Get-Acl -LiteralPath $folder
Write-Output ('CALL protected:' + $acl.AreAccessRulesProtected)
$Sid = [System.Security.Principal.SecurityIdentifier]
foreach ($rule in $acl.GetAccessRules($true, $true, $Sid)) {
    Write-Output ('CALL rule:' + $rule.IdentityReference.Value + '=' + $rule.IsInherited)
}
try {
    Set-ProtectedAcl (Join-Path $root 'link') @((New-Rule $AdminsSid 'FullControl'))
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
Write-Output "RESULT $result"
"""


def test_data_folders_are_born_protected_and_acls_never_go_through_a_link(tmp_path: Path) -> None:
    target = tmp_path / "alvo"
    target.mkdir()
    junction(tmp_path / "link", target)
    run = run_harness(Layout(tmp_path), PROTECTED_FOLDER_HARNESS)
    rules = sorted(call for call in run.calls if call.startswith("rule:"))
    assert run.calls[0] == "protected:True"
    assert len(rules) == 2
    assert "rule:S-1-5-32-544=False" in rules
    assert all(rule.endswith("=False") for rule in rules)
    assert run.result == f"failed: '{tmp_path / 'link'}' e um link"


def test_the_elevated_log_is_never_written_through_a_link(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    victim = tmp_path / "protegida"
    victim.mkdir()
    (tmp_path / "pd").mkdir()
    junction(tmp_path / "pd" / "UniOver", victim)
    run = run_harness(lay, LOG_HARNESS)
    assert run.result == "ok"
    assert list(victim.iterdir()) == []
    assert not [call for call in run.calls if call.startswith("acl:")]


def test_an_entry_planted_where_the_log_goes_is_replaced_not_followed(tmp_path: Path) -> None:
    victim = tmp_path / "alvo.txt"
    victim.write_text("original", encoding="ascii")
    folder = tmp_path / "pd" / "UniOver"
    folder.mkdir(parents=True)
    os.link(victim, folder / "presence-install.log")
    assert run_harness(Layout(tmp_path), LOG_HARNESS).result == "ok"
    assert victim.read_text(encoding="ascii") == "original"
    assert "linha de teste" in (folder / "presence-install.log").read_text(encoding="utf-8")


@pytest.fixture
def inputs(tmp_path: Path) -> Layout:
    """Fonte do agente e `uv`, como o processo do usuário os entrega ao passo elevado."""
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# agente\n")
    write(tmp_path / "source" / "pyproject.toml", "")
    write(tmp_path / "source" / "uv.lock", "")
    write(tmp_path / "uv" / "uv.exe", "")
    return Layout(tmp_path)


@contextmanager
def handed_over(blob: bytes) -> Iterator[Path]:
    store = PipeHandoffStore()
    path = store.write(blob)
    try:
        yield path
    finally:
        store.discard(path)


def check_arguments(lay: Layout, api: str = "https://api.exemplo.com", **extra: str) -> str:
    env = {"UNIOVER_TEST_API": api, "UNIOVER_TEST_PROTECT": str(lay.root), **extra}
    with handed_over(b"sealed") as pipe:
        return run_harness(
            lay, ARGS_HARNESS, extra={"UNIOVER_TEST_HANDOFF": str(pipe), **env}
        ).result


def test_inputs_only_the_user_and_administrators_can_change_are_accepted(inputs: Layout) -> None:
    assert check_arguments(inputs) == "ok"


@pytest.mark.parametrize(
    "api", ["http://localhost:5000", "http://127.0.0.2:5000", "http://[::1]:5000"]
)
def test_insecure_http_reaches_loopback_hosts(inputs: Layout, api: str) -> None:
    assert check_arguments(inputs, api) == "ok"


@pytest.mark.parametrize(
    "api", ["http://192.168.0.10:5000", "http://api.exemplo.com", "http://localhost.evil.test"]
)
def test_insecure_http_is_refused_for_a_host_outside_this_pc(inputs: Layout, api: str) -> None:
    assert check_arguments(inputs, api) == "failed: ApiUrl com http so vale para a API local"


@pytest.mark.parametrize(
    "opened",
    ["source/src/uniover_agent/main.py", "source/src/uniover_agent", "uv/uv.exe"],
)
def test_the_elevated_step_refuses_inputs_other_users_can_change(
    inputs: Layout, opened: str
) -> None:
    path = inputs.root / opened
    result = check_arguments(inputs, UNIOVER_TEST_OPEN=str(path))
    assert result == f"failed: '{path}' pode ser alterada por outros usuarios deste PC"


@pytest.mark.parametrize("opened", ["source", "source/src", "uv", "."])
def test_a_protected_input_inside_a_folder_others_can_swap_is_refused(
    inputs: Layout, opened: str
) -> None:
    path = inputs.root if opened == "." else inputs.root / opened
    result = check_arguments(inputs, UNIOVER_TEST_OPEN=str(path))
    assert result == f"failed: '{path}' pode ser trocada por outros usuarios deste PC"


def test_the_folder_holding_uv_refuses_others_creating_files_in_it(inputs: Layout) -> None:
    # Criar um arquivo ao lado do uv (uma DLL que ele carrega) basta para executar codigo elevado.
    path = inputs.root / "uv"
    result = check_arguments(inputs, UNIOVER_TEST_CREATE=str(path))
    assert result == f"failed: '{path}' pode ser alterada por outros usuarios deste PC"


def test_agent_code_other_users_can_read_is_still_accepted(inputs: Layout) -> None:
    path = inputs.root / "source" / "src" / "uniover_agent" / "main.py"
    assert check_arguments(inputs, UNIOVER_TEST_READ=str(path)) == "ok"


def test_a_link_inside_the_agent_code_is_refused(inputs: Layout) -> None:
    outside = inputs.root / "fora"
    outside.mkdir()
    link = inputs.root / "source" / "src" / "uniover_agent" / "extra"
    junction(link, outside)
    assert check_arguments(inputs) == f"failed: '{link}' e um link"


ANCESTORS_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
foreach ($folder in @(Get-InputAncestors 'C:\a\b\uv.exe')) { Write-Output "CALL $folder" }
Write-Output 'RESULT ok'
"""


def test_the_folders_above_an_input_go_up_to_the_drive_root(tmp_path: Path) -> None:
    calls = run_harness(Layout(tmp_path), ANCESTORS_HARNESS).calls
    assert calls == ["C:\\a\\b", "C:\\a", "C:\\"]


TRUST_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$path = $env:UNIOVER_TEST_ROOT
$acl = Get-Acl -LiteralPath $path
$acl.SetAccessRuleProtection($true, $false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$Rule = 'System.Security.AccessControl.FileSystemAccessRule'
foreach ($sid in @($me, $AdminsSid, $SystemSid)) {
    $acl.AddAccessRule((New-Rule $sid 'FullControl'))
}
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
$owners = @($TrustedOwners) + $me.Value
Write-Output ("CALL protected:" + (Test-BroadAccess $path $WriteRights $owners))
$users = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
$inherit = 'ContainerInherit, ObjectInherit'
$inheritOnly = New-Object $Rule($users, 'Modify', $inherit, 'InheritOnly', 'Allow')
$acl.AddAccessRule($inheritOnly)
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
Write-Output ("CALL inherit-only:" + (Test-BroadAccess $path $WriteRights $owners))
$create = New-Object $Rule($users, 'CreateDirectories', 'Allow')
$acl.AddAccessRule($create)
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
Write-Output ("CALL create-write:" + (Test-BroadAccess $path $WriteRights $owners))
Write-Output ("CALL create-swap:" + (Test-BroadAccess $path $SwapRights $owners))
$acl.AddAccessRule((New-Object $Rule($users, 'Modify', 'Allow')))
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
Write-Output ("CALL open:" + (Test-BroadAccess $path $SwapRights $owners))
Write-Output 'RESULT ok'
"""


def test_only_effective_rules_of_broad_groups_count_as_open(tmp_path: Path) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), TRUST_HARNESS)
    # Criar uma pasta nova (o que a raiz do disco dá a todos) muda o conteúdo, mas não troca o que
    # já existe: conta dentro do código copiado, não numa pasta acima.
    assert run.calls == [
        "protected:False",
        "inherit-only:False",
        "create-write:True",
        "create-swap:False",
        "open:True",
    ]


# Pasta só do usuário, administradores e SYSTEM, mais "modificar" para `UNIOVER_TEST_SID`.
ALLOWLIST_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$path = $env:UNIOVER_TEST_ROOT
$acl = Get-Acl -LiteralPath $path
$acl.SetAccessRuleProtection($true, $false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($sid in @($me, $AdminsSid, $SystemSid)) {
    $acl.AddAccessRule((New-Rule $sid 'FullControl'))
}
$other = New-Object System.Security.Principal.SecurityIdentifier($env:UNIOVER_TEST_SID)
$Rule = 'System.Security.AccessControl.FileSystemAccessRule'
$acl.AddAccessRule((New-Object $Rule($other, 'Modify', 'Allow')))
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
$owners = @($TrustedOwners) + $me.Value
Write-Output ("CALL open:" + (Test-BroadAccess $path $SwapRights $owners))
Write-Output ("CALL counted:" + (Test-BroadAccess $path $SwapRights $owners -Capabilities))
Write-Output 'RESULT ok'
"""


@pytest.mark.parametrize(
    "sid",
    [
        "S-1-5-32-547",  # Power Users
        "S-1-5-21-1000000001-1000000002-1000000003-1001",  # usuário local criado no PC
        "S-1-5-15-1-2-3",  # lembra S-1-15, mas é outra autoridade
    ],
)
def test_any_principal_outside_the_owners_counts_as_open(tmp_path: Path, sid: str) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), ALLOWLIST_HARNESS, extra={"UNIOVER_TEST_SID": sid})
    assert run.calls == ["open:True", "counted:True"]


@pytest.mark.parametrize("sid", ["S-1-15-3-1024-1-2-3", "S-1-15-2-1"])
def test_a_capability_sid_only_counts_as_open_when_asked(tmp_path: Path, sid: str) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), ALLOWLIST_HARNESS, extra={"UNIOVER_TEST_SID": sid})
    assert run.calls == ["open:False", "counted:True"]


# Um módulo de outro PowerShell que se diz dono do `Get-Acl` e quebra ao carregar, como os do
# PowerShell 7 no Windows PowerShell 5.1.
FOREIGN_MODULE = """@{
    ModuleVersion = '7.0.0.0'
    RootModule = 'Microsoft.PowerShell.Security.psm1'
    FunctionsToExport = @('Get-Acl', 'Set-Acl')
}
"""

MODULES_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
try {
    Get-Acl -LiteralPath $env:UNIOVER_TEST_ROOT | Out-Null
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
Write-Output ('CALL ' + $env:PSModulePath)
Write-Output "RESULT $result"
"""


def test_the_module_path_of_a_calling_powershell_7_is_ignored(tmp_path: Path) -> None:
    modules = tmp_path / "pwsh-modules"
    security = modules / "Microsoft.PowerShell.Security"
    security.mkdir(parents=True)
    (security / "Microsoft.PowerShell.Security.psd1").write_text(FOREIGN_MODULE, encoding="ascii")
    (security / "Microsoft.PowerShell.Security.psm1").write_text(
        "throw 'modulo de outro PowerShell'\n", encoding="ascii"
    )
    run = run_harness(Layout(tmp_path), MODULES_HARNESS, extra={"PSModulePath": str(modules)})
    assert run.result == "ok"
    assert str(modules) not in run.calls[0]


def test_a_service_that_stops_with_an_error_is_restarted(tmp_path: Path) -> None:
    # Um erro pego pelo serviço termina em SERVICE_STOPPED com código de saída: sem o
    # `failureflag`, o Windows só reinicia quando o processo cai.
    run = run_harness(Layout(tmp_path), REGISTER_HARNESS)
    assert run.result == "ok"
    assert "sc failureflag UniOverPresence 1" in run.calls
    actions = "restart/60000/restart/60000/restart/300000"
    failure = run.calls.index(f"sc failure UniOverPresence reset= 86400 actions= {actions}")
    assert run.calls.index("sc failureflag UniOverPresence 1") > failure


# Pasta com DACL nula (sem lista de acesso: todos podem tudo), gravada pela API do Windows.
NULL_DACL_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NullDacl {
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    public static extern uint SetNamedSecurityInfo(string name, int type, uint info,
        IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
}
'@
$path = $env:UNIOVER_TEST_ROOT
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$owners = @($TrustedOwners) + $me.Value
# 4 = DACL_SECURITY_INFORMATION; 1 = SE_FILE_OBJECT; ponteiro nulo = DACL nula.
$z = [IntPtr]::Zero
$code = [NullDacl]::SetNamedSecurityInfo($path, 1, 4, $z, $z, $z, $z)
if ($code -ne 0) { throw "SetNamedSecurityInfo: $code" }
$acl = Get-Acl -LiteralPath $path
$form = $acl.GetSecurityDescriptorBinaryForm()
$raw = New-Object System.Security.AccessControl.RawSecurityDescriptor($form, 0)
Write-Output ("CALL null-dacl:" + ($null -eq $raw.DiscretionaryAcl))
Write-Output ("CALL open:" + (Test-BroadAccess $path $SwapRights $owners))
Write-Output 'RESULT ok'
"""


def test_a_null_dacl_counts_as_open_to_everyone(tmp_path: Path) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), NULL_DACL_HARNESS)
    assert run.calls == ["null-dacl:True", "open:True"]


# A leitura da passagem e o `Install-Data` de verdade, com as ACLs só anotadas.
HANDOFF_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
. $env:UNIOVER_TEST_SCRIPT -Action install -Handoff $env:UNIOVER_TEST_HANDOFF -AgentId sala-pc `
    -ApiUrl https://api.exemplo.com
$DataParent = Join-Path $root 'pd\UniOver'
$DataRoot = Join-Path $DataParent 'presence'
$DataLogs = Join-Path $DataRoot 'logs'
foreach ($path in @($DataParent, $DataRoot, $DataLogs)) {
    if (-not $path.StartsWith($root + '\')) { throw "fora da pasta do teste: $path" }
}
$TrustedOwners += [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) { }
function New-ProtectedFolder([string]$Path, [object[]]$Rules) {
    New-Item -ItemType Directory -Path $Path | Out-Null
}
function Write-Log([string]$Message) { }
$HandoffWaitSeconds = 1
try {
    if (Get-Command Read-Handoff -ErrorAction SilentlyContinue) { Read-Handoff }
    Install-Data
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
$written = Join-Path $DataRoot 'token.bin'
if (Test-Path -LiteralPath $written) {
    Write-Output ('CALL token:' + [IO.File]::ReadAllText($written))
}
$seen = Get-Variable Requester -ValueOnly -ErrorAction SilentlyContinue
# Both ends run with this token: its default owner is the user, or Administrators when elevated.
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Owner.Value
Write-Output ('CALL requester:' + ($seen -eq $owner))
Write-Output "RESULT $result"
"""


def read_handoff(root: Path, handoff: str) -> Run:
    return run_harness(Layout(root), HANDOFF_HARNESS, extra={"UNIOVER_TEST_HANDOFF": handoff})


def test_the_elevated_step_reads_what_the_agent_hands_over(tmp_path: Path) -> None:
    with handed_over(b"sealed") as pipe:
        run = read_handoff(tmp_path, str(pipe))
    assert run.result == "ok"
    assert run.calls == ["token:sealed", "requester:True"]


# The side of the installer, in a process of its own: serves until the other one has read.
INSTALLER_SIDE = r"""
$ErrorActionPreference = 'Stop'
$parser = [Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
$names = 'Open-PresencePipe', 'Send-PresenceHandoff', 'Get-FolderAccounts'
foreach ($found in $ast.FindAll({ param($n) $n -is $kind -and $names -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($found.Extent.Text))
}
function Write-InstallLog([string]$Message) { [Console]::Error.WriteLine($Message) }
[Console]::Out.WriteLine((Open-PresencePipe ([Text.Encoding]::ASCII.GetBytes('sealed'))))
while (-not (Send-PresenceHandoff)) { Start-Sleep -Milliseconds 50 }
[void][Console]::In.ReadLine()
"""


@pytest.mark.parametrize("version", ["5.1", "7"])
def test_the_elevated_step_reads_what_the_installer_hands_over(
    tmp_path: Path, version: str
) -> None:
    shell = powershell() if version == "5.1" else shutil.which("pwsh")
    if shell is None:
        pytest.skip("PowerShell 7 is not installed")
    script = tmp_path / "installer-side.ps1"
    write(script, INSTALLER_SIDE)
    environment = {key: value for key, value in os.environ.items() if key != "PSMODULEPATH"}
    environment["UNIOVER_TEST_INSTALLER"] = str(SCRIPT.with_name("install-windows.ps1"))
    with subprocess.Popen(  # noqa: S603 - a PowerShell of this PC with the text of the test
        [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env=environment,
    ) as installer:
        assert installer.stdin is not None
        assert installer.stdout is not None
        try:
            run = read_handoff(tmp_path, installer.stdout.readline().strip())
            installer.stdin.write("\n")
            installer.stdin.close()
            assert installer.wait(20) == 0
        finally:
            installer.kill()
    assert run.result == "ok"
    assert run.calls == ["token:sealed", "requester:True"]


def test_the_installer_pipe_names_only_options_that_net_6_has() -> None:
    """PowerShell 7.2 runs on .NET 6, where naming `FirstPipeInstance` fails the conversion."""
    source = SCRIPT.with_name("install-windows.ps1").read_text(encoding="utf-8-sig")
    body = source.partition("function Open-PresencePipe(")[2].partition("\n}\n")[0]
    calls = [line for line in body.splitlines() if "'Out'" in line]
    assert len(calls) == 2
    for call in calls:
        # One instance at most: both runtimes then ask Windows for the first instance by themselves.
        assert "'Out', 1, 'Byte', 'Asynchronous', " in call


# The installer's pipe, on a name that another server already holds with room for more instances.
TAKEN_NAME = r"""
$ErrorActionPreference = 'Stop'
$parser = [Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
$names = 'Open-PresencePipe', 'Get-FolderAccounts'
$taken = 'uniover-presence-test-' + [Guid]::NewGuid().ToString('N')
foreach ($found in $ast.FindAll({ param($n) $n -is $kind -and $names -contains $n.Name }, $true)) {
    $guid = "'uniover-presence-' + [Guid]::NewGuid().ToString('N')"
    $text = $found.Extent.Text.Replace($guid, '$taken')
    . ([scriptblock]::Create($text))
}
$other = New-Object System.IO.Pipes.NamedPipeServerStream($taken, 'Out', -1, 'Byte', 'Asynchronous')
try { [void](Open-PresencePipe (New-Object byte[] 6)); 'created' }
catch { $_.Exception.GetBaseException().GetType().Name }
finally { $other.Dispose() }
"""


@pytest.mark.parametrize("version", ["5.1", "7"])
def test_the_installer_refuses_a_pipe_name_already_taken(tmp_path: Path, version: str) -> None:
    shell = powershell() if version == "5.1" else shutil.which("pwsh")
    if shell is None:
        pytest.skip("PowerShell 7 is not installed")
    script = tmp_path / "taken-name.ps1"
    write(script, TAKEN_NAME)
    environment = {key: value for key, value in os.environ.items() if key != "PSMODULEPATH"}
    environment["UNIOVER_TEST_INSTALLER"] = str(SCRIPT.with_name("install-windows.ps1"))
    result = subprocess.run(  # noqa: S603 - a PowerShell of this PC with the text of the test
        [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        capture_output=True,
        text=True,
        env=environment,
        timeout=60,
        check=True,
    )
    assert result.stdout.strip() == "UnauthorizedAccessException"


@pytest.mark.parametrize("prefix", ["", "\\\\?\\", "\\\\.\\"], ids=["plain", "long", "device"])
def test_a_file_named_as_the_handoff_survives_and_is_not_read(tmp_path: Path, prefix: str) -> None:
    """The elevated step reaches files that the caller does not: a path never says what to open."""
    protected = tmp_path / "protected.bin"
    write(protected, "of an administrator")
    run = read_handoff(tmp_path, prefix + str(protected))
    assert protected.read_text(encoding="ascii") == "of an administrator"
    assert run.result == "failed: passagem do token fora do formato"
    assert not [call for call in run.calls if call.startswith("token:")]


def test_a_handoff_larger_than_a_token_is_refused(tmp_path: Path) -> None:
    with handed_over(b"x" * 4097) as pipe:
        run = read_handoff(tmp_path, str(pipe))
    assert run.result == "failed: passagem do token fora do tamanho esperado"


def test_a_handoff_nobody_serves_fails_instead_of_waiting(tmp_path: Path) -> None:
    run = read_handoff(tmp_path, PIPE_PREFIX + "0" * 32)
    assert run.result.startswith("failed: ")


# Um `Get-Acl` que não inventa a regra "Todos" para a DACL nula (o .NET do Windows PowerShell
# 5.1 inventa): sem regras para iterar, só a leitura do descritor mostra a pasta aberta.
NULL_DACL_NO_RULES_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$sd = New-Object System.Security.AccessControl.RawSecurityDescriptor('O:BAG:BAD:NO_ACCESS_CONTROL')
$bytes = New-Object byte[] $sd.BinaryLength
$sd.GetBinaryForm($bytes, 0)
function Get-Acl {
    param([string]$LiteralPath)
    $fake = [pscustomobject]@{}
    $fake | Add-Member -MemberType ScriptMethod -Name GetAccessRules -Value { @() }
    $form = { , $bytes }.GetNewClosure()
    $fake | Add-Member -MemberType ScriptMethod -Name GetSecurityDescriptorBinaryForm -Value $form
    return $fake
}
Write-Output ("CALL open:" + (Test-BroadAccess 'C:\ignorado' $SwapRights @($TrustedOwners)))
Write-Output 'RESULT ok'
"""


def test_a_null_dacl_is_refused_even_without_rules_to_iterate(tmp_path: Path) -> None:
    run = run_harness(Layout(tmp_path), NULL_DACL_NO_RULES_HARNESS)
    assert run.calls == ["open:True"]
