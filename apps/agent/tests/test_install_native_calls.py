# ruff: noqa: E501 - scripts de PowerShell em texto
"""Instalador: os programas que ele chama (uv, winget) e o que acontece quando a internet falha.

As funções vêm do próprio `install-windows.ps1` (pela árvore sintática) e rodam no Windows PowerShell 5.1, com um `uv` e
um `winget` de mentira numa pasta temporária. O 5.1 transforma em falha a primeira linha que um programa escreve na saída
de erro, e o uv escreve ali o andamento normal: num PC sem o Python pronto a instalação parava no download dele.
"""

import os
import re
import subprocess
from pathlib import Path

import pytest

TOOLS = Path(__file__).parents[1] / "tools"
INSTALLER = TOOLS / "install-windows.ps1"
SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"
pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")

# Todas as funções do instalador entram: assim o teste vale para a versão de antes e a de depois de uma mudança.
PRELUDE = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$tokens, [ref]$errors)
foreach ($found in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
    Invoke-Expression $found.Extent.Text
}
$anchor = $env:UNIOVER_TEST_BASE
Set-Layout $anchor
$env:LOCALAPPDATA = Join-Path $anchor 'local'
$env:USERPROFILE = Join-Path $anchor 'perfil'
$env:UV_PROJECT_ENVIRONMENT = Join-Path $base 'runtime\venv'
$automatic = $true
$script:currentStep = 'prepare'
$NetworkAttempts = 4
$NetworkWaitSeconds = 0
$uv = $env:UNIOVER_TEST_UV
$script:waits = @()
$script:pages = @()
function Start-Sleep { param([int]$Seconds, [int]$Milliseconds) $script:waits += $Seconds }
function Write-Page([string]$Title, [string]$Message, [string]$Step = '') { $script:pages += $Message }
"""

PROGRESS = "Downloading cpython-3.14.10-windows-x86_64-none (download) (22.6MiB)"
OFFLINE = "error: Failed to fetch: dns error (os error 11001)"
DISK_FULL = "error: Failed to write to the cache: (os error 112)"
BLOCKED = "error: failed to open file (os error 225)"


def fake(folder: Path, name: str, *codes: int, error: str = PROGRESS) -> Path:
    """Programa de mentira: escreve `error` na saída de erro e termina com o próximo código da lista (o último se repete)."""
    script = folder / f"{name}.cmd"
    lines = ["@echo off", "setlocal enabledelayedexpansion", "set n=0"]
    lines += [f'if exist "%~dp0{name}.vezes" set /p n=<"%~dp0{name}.vezes"']
    lines += ["set /a n+=1", f'>"%~dp0{name}.vezes" echo !n!']
    lines += [f'>>"%~dp0{name}.txt" echo [%UV_PYTHON_PREFERENCE%] %*']
    lines += ["echo saida normal", f">&2 echo {error.replace('(', '^(').replace(')', '^)')}"]
    lines += [f'if "!n!"=="{turn}" exit /b {code}' for turn, code in enumerate(codes, 1)]
    lines += [f"exit /b {codes[-1]}"]
    script.write_text("\r\n".join(lines) + "\r\n", encoding="ascii")
    return script


def calls(folder: Path, name: str = "uv") -> list[str]:
    record = folder / f"{name}.txt"
    return record.read_text(encoding="utf-8").splitlines() if record.exists() else []


def log(folder: Path) -> str:
    path = folder / "base" / "logs" / "instalacao.log"
    return path.read_text(encoding="utf-8") if path.exists() else ""


def run(
    folder: Path, body: str, *, uv: Path | None = None, redirected: bool = False
) -> subprocess.CompletedProcess[str]:
    script = folder / "ensaio.ps1"
    script.write_text(PRELUDE + body, encoding="ascii")
    (folder / "base").mkdir(exist_ok=True)
    # Sem o `PSModulePath` de quem chamou: o de um PowerShell 7 confunde o Windows PowerShell.
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    for name in ("UV_PYTHON_PREFERENCE", "UV_PYTHON_DOWNLOADS"):
        inherited.pop(name, None)
    start = ["-File", str(script)]
    if redirected:
        start = ["-Command", f"& '{script}' 2>&1 | Out-String; exit $LASTEXITCODE"]
    return subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", *start],
        check=False,
        capture_output=True,
        text=True,
        env=inherited
        | {
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_BASE": str(folder / "base"),
            "UNIOVER_TEST_UV": str(uv or folder / "uv.cmd"),
        },
        timeout=120,
    )


def flat(text: str) -> str:
    """O 5.1 quebra as linhas da falha na largura do console."""
    return re.sub(r"\s+", " ", text)


# --- Uma linha na saída de erro não é falha ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        "Invoke-Prepare $uv",
        "Test-Candidate $uv (Join-Path $base 'app.new')",
        "Invoke-SelfCheck $uv",
    ],
)
def test_progress_on_the_error_output_does_not_stop_the_install(tmp_path: Path, body: str) -> None:
    fake(tmp_path, "uv", 0)
    done = run(tmp_path, body + "\nWrite-Output 'CHEGOU'")
    assert done.returncode == 0, done.stderr
    assert "CHEGOU" in done.stdout


def test_the_final_diagnosis_is_logged_whole(tmp_path: Path) -> None:
    fake(tmp_path, "uv", 0)
    done = run(tmp_path, "Write-InstallDiagnosis $uv")
    assert done.returncode == 0, done.stderr
    assert "saida normal" in log(tmp_path)
    assert PROGRESS in log(tmp_path)


def test_winget_progress_on_the_error_output_still_finds_the_new_program(tmp_path: Path) -> None:
    fake(tmp_path, "winget", 0)
    fake(tmp_path, "uv", 0)
    body = (
        "$script:looked = 0\n"
        "function Find-UvExecutable { $script:looked++; if ($script:looked -gt 1) { return $uv } }\n"
        f"function Update-ProcessPath {{ }}\n$env:Path = '{tmp_path}'\n"
        "Write-Output ('achou: ' + (Find-Uv))"
    )
    done = run(tmp_path, body)
    assert done.returncode == 0, done.stderr
    assert f"achou: {tmp_path / 'uv.cmd'}" in done.stdout
    assert len(calls(tmp_path, "winget")) == 1


def test_a_missing_tv_tool_never_stops_the_install(tmp_path: Path) -> None:
    fake(tmp_path, "winget", 0)
    body = (
        "$script:looked = 0\n"
        "function Find-AdbExecutable { $script:looked++; if ($script:looked -gt 1) { return 'adb.exe' } }\n"
        f"function Update-ProcessPath {{ }}\n$env:Path = '{tmp_path}'\n"
        "Write-Output ('achou: ' + (Install-Adb))"
    )
    done = run(tmp_path, body)
    assert done.returncode == 0, done.stderr
    assert "achou: adb.exe" in done.stdout
    assert PROGRESS in log(tmp_path)


def test_a_live_call_survives_a_redirected_script_and_keeps_its_exit_code(tmp_path: Path) -> None:
    fake(tmp_path, "uv", 8)
    body = (
        "Invoke-NativeLive { & $uv run tv-pair }\nWrite-Output ('codigo: ' + $LASTEXITCODE)\nexit 0"
    )
    for redirected in (False, True):
        done = run(tmp_path, body, redirected=redirected)
        assert "codigo: 8" in done.stdout, done.stdout + done.stderr


# --- Só o código de saída decide -----------------------------------------------------------------------------------


def test_a_failed_self_check_still_fails(tmp_path: Path) -> None:
    fake(tmp_path, "uv", 1)
    done = run(tmp_path, "Invoke-SelfCheck $uv")
    assert done.returncode != 0
    assert "nao funciona neste computador" in flat(done.stderr)
    assert len(calls(tmp_path)) == 1


def test_a_program_that_cannot_open_never_inherits_the_last_exit_code(tmp_path: Path) -> None:
    broken = tmp_path / "quebrado.exe"
    broken.write_bytes(b"isto nao e um programa")
    body = (
        "& (Join-Path $env:SystemRoot 'System32\\cmd.exe') /c 'exit 0'\n"
        "$result = Invoke-Native { & $uv sync }\nWrite-Output ('capturada: ' + $result.Code)\n"
        "& (Join-Path $env:SystemRoot 'System32\\cmd.exe') /c 'exit 0'\n"
        "Invoke-NativeLive { & $uv sync }\nWrite-Output ('ao vivo: ' + $LASTEXITCODE)\nexit 0"
    )
    done = run(tmp_path, body, uv=broken)
    assert "capturada: -1" in done.stdout, done.stdout + done.stderr
    assert "ao vivo: -1" in done.stdout


# --- Internet que falha --------------------------------------------------------------------------------------------


def test_a_step_that_fails_twice_and_then_works_succeeds(tmp_path: Path) -> None:
    fake(tmp_path, "uv", 2, 2, 0, error=OFFLINE)
    body = (
        "$NetworkWaitSeconds = 5\nInvoke-Prepare $uv\n"
        "Write-Output ('esperas: ' + ($script:waits -join ','))\n$script:pages | Write-Output"
    )
    done = run(tmp_path, body)
    assert done.returncode == 0, done.stderr
    assert len(calls(tmp_path)) == 3
    assert "esperas: 5,15" in done.stdout
    # Cada falha fica no registro com a saída do programa; a pessoa vê o que está acontecendo.
    assert log(tmp_path).count(OFFLINE) == 2
    assert "A internet falhou por um momento." in done.stdout
    assert "(tentativa 3 de 4)" in done.stdout


def test_the_last_attempt_uses_only_the_downloaded_python_and_a_clean_environment(
    tmp_path: Path,
) -> None:
    fake(tmp_path, "uv", 2, 2, 2, 0, error="error: Querying Python failed")
    started = tmp_path / "base" / "runtime" / "venv"
    started.mkdir(parents=True)
    (started / "pyvenv.cfg").write_text("home = quebrado", encoding="ascii")
    done = run(tmp_path, "Invoke-Prepare $uv")
    assert done.returncode == 0, done.stderr
    assert [line.split("]")[0] for line in calls(tmp_path)] == ["[", "[", "[", "[only-managed"]
    assert not started.exists()


@pytest.mark.parametrize(
    ("error", "sentence", "attempts"),
    [
        (OFFLINE, "Confira a conexao", 4),
        (BLOCKED, "antivirus", 4),
        ("error: something else", "Reinicie o computador", 4),
        (DISK_FULL, "Falta espaco livre", 1),
        ("error: not allowed (os error 1260)", "bloqueou", 1),
    ],
)
def test_a_step_that_never_works_says_what_the_person_can_do(
    tmp_path: Path, error: str, sentence: str, attempts: int
) -> None:
    fake(tmp_path, "uv", 2, error=error)
    done = run(tmp_path, "Invoke-Prepare $uv")
    assert done.returncode != 0
    assert "Nao consegui preparar o UniOver" in flat(done.stderr)
    assert sentence in flat(done.stderr)
    assert len(calls(tmp_path)) == attempts
    assert log(tmp_path).count("falhou (motivo: ") == attempts


def test_package_names_in_the_output_are_not_taken_for_an_internet_failure(tmp_path: Path) -> None:
    text = f"{PROGRESS} + dnspython==2.8.0 + pyopenssl==25.3.0 error: something else"
    done = run(tmp_path, f"Write-Output (Get-FailureKind '{text}')")
    assert done.stdout.strip() == "other", done.stderr


def test_a_full_disk_reported_by_windows_itself_is_recognized(tmp_path: Path) -> None:
    body = "Write-Output (Get-FailureKind 'x' ([System.IO.IOException]::new('x', -2147024784)))"
    done = run(tmp_path, body)
    assert done.stdout.strip() == "disk", done.stderr


def test_the_package_download_is_tried_again(tmp_path: Path) -> None:
    body = r"""
$script:asked = 0; $script:fetched = 0
$sha = 'c' * 40
function Invoke-RestMethod { param([switch]$UseBasicParsing, [string]$Uri, $Headers) $script:asked++; if ($script:asked -lt 3) { throw [System.Net.WebException]::new('sem rede') }; [pscustomobject]@{ sha = 'c' * 40 } }
function Invoke-WebRequest { param([switch]$UseBasicParsing, [string]$Uri) $script:fetched++; [pscustomobject]@{ RawContentStream = [System.IO.MemoryStream]::new([byte[]]@(120)) } }
function Get-ZipComment([byte[]]$Bytes) { if ($script:fetched -ge 2) { return 'c' * 40 }; return $null }
try { Get-AgentSource (Join-Path $base 'app') } catch { }
Write-Output "perguntas: $script:asked downloads: $script:fetched"
"""
    done = run(tmp_path, body)
    assert "perguntas: 3 downloads: 2" in done.stdout, done.stdout + done.stderr
    assert "A internet falhou por um momento." not in done.stderr


def test_the_texts_about_failures_have_no_jargon(tmp_path: Path) -> None:
    body = (
        "foreach ($kind in @('disk','blocked','internet','other')) {\n"
        "  Write-Output (Get-FailureSentence $kind); Show-Retry $kind 2 4 5 }\n"
        "$script:pages | Write-Output"
    )
    done = run(tmp_path, body)
    assert done.returncode == 0, done.stderr
    assert len(done.stdout.splitlines()) == 12
    jargon = r"\b(uv|winget|python|venv|agente|qr|sha|commit)\b|tarefa agendada"
    assert re.findall(jargon, done.stdout, re.IGNORECASE) == []


# --- Nada captura um programa fora das funções próprias ------------------------------------------------------------

CAPTURES = r"""
$allowed = @('Invoke-Native', 'Invoke-Checked')
foreach ($file in Get-ChildItem -LiteralPath $env:UNIOVER_TEST_TOOLS -Filter 'install-*.ps1') {
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
    $redirections = $ast.FindAll({ param($node)
        ($node -is [System.Management.Automation.Language.MergingRedirectionAst]) -or
        ($node -is [System.Management.Automation.Language.FileRedirectionAst] -and @('Error', 'All') -contains [string]$node.FromStream) }, $true)
    foreach ($redirection in $redirections) {
        $parent = $redirection.Parent
        while ($parent -and $parent -isnot [System.Management.Automation.Language.FunctionDefinitionAst]) { $parent = $parent.Parent }
        if ($parent -and $allowed -contains $parent.Name) { Write-Output ('protegida ' + $parent.Name) }
        else { Write-Output ('SOLTA ' + $file.Name + ':' + $redirection.Extent.StartLineNumber) }
    }
}
"""


def test_no_program_is_captured_outside_the_protected_functions(tmp_path: Path) -> None:
    script = tmp_path / "capturas.ps1"
    script.write_text(CAPTURES, encoding="ascii")
    done = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        check=False,
        capture_output=True,
        text=True,
        env=os.environ | {"UNIOVER_TEST_TOOLS": str(TOOLS)},
        timeout=120,
    )
    assert sorted(done.stdout.splitlines()) == [
        "protegida Invoke-Checked",
        "protegida Invoke-Native",
    ], done.stdout + done.stderr


# --- O que a página final diz da TV --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("outcome", "title", "action"),
    [
        ("$true 1 'samsung'", "Falta a permiss&atilde;o na TV", "Pedir Agora"),
        ("$true 1 'roku'", "A TV ainda n&atilde;o respondeu", "abra o conector de novo"),
        ("$true 0 'samsung'", "Tudo pronto", "Use o controle pelo celular"),
        ("$true 8 'android'", "Falta s&oacute; a TV", "digit&aacute;-lo"),
        ("$false 0 ''", "PC pronto, TV n&atilde;o encontrada", "Ligue a TV na mesma rede"),
    ],
)
def test_the_last_page_says_which_part_of_the_tv_is_missing(
    tmp_path: Path, outcome: str, title: str, action: str
) -> None:
    body = (
        "function Write-Page([string]$Title, [string]$Message) { "
        "[Console]::WriteLine($Title + '|' + $Message) }\n"
        f"Show-TvOutcome (Get-TvState {outcome})\n"
    )
    done = run(tmp_path, body)
    assert done.returncode == 0, done.stderr
    shown_title, _, message = done.stdout.strip().partition("|")
    assert shown_title == title
    assert action in message


def test_the_install_takes_the_tv_outcome_from_the_pairing_result() -> None:
    text = INSTALLER.read_text(encoding="utf-8")
    automatic = text[text.index("function Invoke-AutomaticInstall") :]
    pairing = automatic.index("uniover-agent tv-pair --if-needed")
    assert pairing < automatic.index("Get-TvState $true $LASTEXITCODE $kind")
    assert "Show-TvOutcome $tvState" in automatic
