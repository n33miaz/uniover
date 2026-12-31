# ruff: noqa: E501 - scripts de PowerShell em texto
"""Supervisor `run-agent.ps1`: estado da atualização e volta atrás, no PowerShell de verdade.

As funções são tiradas do próprio script (pela árvore sintática) e rodam no Windows PowerShell 5.1,
o mesmo que o lançador usa, numa instalação falsa em pasta temporária. Nada toca a instalação real.
"""

import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path

import pytest

from uniover_agent.adapters.update_status import STATUS_FILE, FileUpdateStatus

from .test_current_pointer import link_folder
from .test_supervisor_guardrails import wait_for

RUNNER = Path(__file__).parents[1] / "tools" / "run-agent.ps1"
POWERSHELL = os.path.join(
    os.environ.get("SystemRoot", "C:\\Windows"),
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
)
TASKKILL = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
pytestmark = pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")

OLD = "a" * 40
BAD = "b" * 40
FUNCTIONS = (
    "Get-Version",
    "Get-UtcStamp",
    "Initialize-AtomicMove",
    "Move-FileOver",
    "Set-UpdateState",
    "Read-JsonFile",
    "Resolve-InBase",
    "Get-RelativeToBase",
    "ConvertTo-Slot",
    "Test-SlotReady",
    "Update-Layout",
    "Write-Pointer",
    "Set-UpdateWindow",
    "Test-FreshFlag",
    "Move-Folder",
    "Get-FullPath",
    "Test-InsideRoot",
    "Resolve-InsideRoot",
    "Assert-InsideRoot",
    "Initialize-FolderGuard",
    "Get-HeldFolderId",
    "Open-OwnedFolder",
    "Remove-OwnedTree",
    "Remove-InstallFolder",
    "Stop-Tree",
    "Invoke-Rollback",
    "Invoke-Update",
    "Schedule-NextUpdate",
    "Write-SupLog",
    "Add-Diagnostic",
    "Get-Tail",
    "Get-UpdateOutcome",
    "Confirm-Trial",
    "Touch-Alive",
    "Get-FreeMegabytes",
    "Read-Shared",
    "Set-ChildJobLimit",
    "New-ChildJob",
    "Invoke-Bounded",
    "Start-Hidden",
    "Set-StopReason",
)

PRELUDE = r"""
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$base = $env:UNIOVER_TEST_BASE
$source = Join-Path $base 'app'
$previous = Join-Path $base 'app.previous'
$runtime = Join-Path $base 'runtime'
$blocked = Join-Path $runtime '.blocked-versions'
$trial = Join-Path $runtime 'update-trial.txt'
$updateTimeoutSeconds = 60
$minFreeMb = 0
$script:lastDiagnostic = @{}
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_RUNNER, [ref]$tokens, [ref]$errors)
foreach ($name in $env:UNIOVER_TEST_FUNCTIONS.Split(',')) {
    $found = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($node.Name -eq $name) }, $true)
    Invoke-Expression $found.Extent.Text
}
"""


class Pc:
    """Uma instalação falsa: `app` na versão atual, `runtime` vazio."""

    def __init__(self, base: Path) -> None:
        self.base = base
        self.source = base / "app"
        self.previous = base / "app.previous"
        self.runtime = base / "runtime"
        self.source.mkdir(parents=True)
        self.runtime.mkdir()

    def version(self, folder: Path, sha: str) -> None:
        folder.mkdir(exist_ok=True)
        (folder / ".version").write_text(sha + "\n", encoding="ascii")

    def state(self) -> dict[str, object]:
        loaded: dict[str, object] = json.loads(
            (self.runtime / STATUS_FILE).read_text(encoding="utf-8")
        )
        return loaded

    def run(self, body: str) -> subprocess.CompletedProcess[str]:
        script = self.base.parent / f"{self.base.name}-run.ps1"
        script.write_text(PRELUDE + body, encoding="ascii")
        environment = os.environ | {
            "UNIOVER_TEST_BASE": str(self.base),
            "UNIOVER_TEST_RUNNER": str(RUNNER),
            "UNIOVER_TEST_FUNCTIONS": ",".join(FUNCTIONS),
        }
        return subprocess.run(  # noqa: S603 - PowerShell do Windows e script do próprio teste
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
            check=False,
            capture_output=True,
            text=True,
            env=environment,
            timeout=120,
        )


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    return Pc(tmp_path / "UniOver")


def test_the_supervisor_merges_into_what_the_agent_wrote_and_keeps_accents_intact(pc: Pc) -> None:
    path = pc.runtime / STATUS_FILE
    path.write_text(
        json.dumps(
            {
                "outcome": "failed",
                "reason": "não consegui baixar",
                "latestSha": BAD,
                "checkedAt": "2026-10-24T13:00:00.000Z",
            }
        ),
        encoding="utf-8",
    )
    done = pc.run(
        "Set-UpdateState @{ nextCheckAt = '2026-10-24T19:00:00.000Z'; latestSha = $null; rolledBack = $true } | Out-Null"
    )
    assert done.returncode == 0, done.stderr
    state = pc.state()
    assert state == {
        "outcome": "failed",
        "reason": "não consegui baixar",
        "checkedAt": "2026-10-24T13:00:00.000Z",
        "nextCheckAt": "2026-10-24T19:00:00.000Z",
        "rolledBack": True,
    }
    assert [p.name for p in pc.runtime.iterdir()] == [STATUS_FILE]
    # O agente lê o resultado do supervisor sem estranhar nada.
    read = FileUpdateStatus(path, pc.source).read()
    assert (read.outcome, read.rolled_back, read.reason) == (
        "failed",
        True,
        "não consegui baixar",
    )


def test_the_supervisor_starts_a_state_file_when_there_is_none_and_survives_a_corrupt_one(
    pc: Pc,
) -> None:
    assert pc.run("Set-UpdateState @{ outcome = 'updating' } | Out-Null").returncode == 0
    assert pc.state() == {"outcome": "updating"}
    (pc.runtime / STATUS_FILE).write_text("{lixo", encoding="utf-8")
    assert pc.run("Set-UpdateState @{ outcome = 'failed' } | Out-Null").returncode == 0
    assert pc.state() == {"outcome": "failed"}


def test_a_state_that_cannot_be_written_never_stops_the_supervisor(pc: Pc) -> None:
    (pc.runtime / STATUS_FILE).mkdir()  # um diretório no lugar do arquivo
    done = pc.run("Set-UpdateState @{ outcome = 'failed' } | Out-Null; 'seguiu'")
    assert done.returncode == 0 and "seguiu" in done.stdout


def test_a_file_the_supervisor_rewrites_never_goes_missing_for_a_reader(pc: Pc) -> None:
    # O ponteiro, o estado e a janela da troca são regravados por temporário e troca. O `Move-Item
    # -Force` apagava o destino antes de renomear: quem lia no meio (o agente, o lançador) não
    # achava o arquivo e caía no layout de sempre. Agora o nome existe o tempo todo, sempre inteiro.
    path = pc.runtime / "current.json"
    path.write_text('{"v":1,"n":0}', encoding="ascii")
    body = r"""
for ($n = 1; $n -le 300; $n++) {
    $p = Join-Path $runtime 'current.json'
    [System.IO.File]::WriteAllText($p + '.tmp', ('{"v":1,"n":' + $n + '}'))
    Move-FileOver ($p + '.tmp') $p
}
'pronto'
"""
    result: list[subprocess.CompletedProcess[str]] = []
    writer = threading.Thread(target=lambda: result.append(pc.run(body)))
    writer.start()
    missing = reads = 0
    while writer.is_alive():
        # Uma folga entre leituras: um leitor que segura o arquivo sem parar esgotaria as novas
        # tentativas da troca, coisa que nenhum leitor de verdade faz.
        time.sleep(0.002)
        try:
            text = path.read_text(encoding="ascii")
        except FileNotFoundError:
            missing += 1
            continue
        except PermissionError:  # o instante da troca: o arquivo existe, só não abre agora
            continue
        assert json.loads(text)["v"] == 1  # nunca meio arquivo
        reads += 1
    writer.join()
    assert result[0].returncode == 0 and "pronto" in result[0].stdout, result[0].stderr
    assert missing == 0
    assert reads > 0
    assert json.loads(path.read_text(encoding="ascii")) == {"v": 1, "n": 300}
    assert [p.name for p in pc.runtime.iterdir()] == ["current.json"]


def test_replacing_a_file_also_creates_it_when_it_is_not_there_yet(pc: Pc) -> None:
    done = pc.run(
        r"""
$p = Join-Path $runtime 'novo.json'
[System.IO.File]::WriteAllText($p + '.tmp', 'x')
Move-FileOver ($p + '.tmp') $p
"""
    )
    assert done.returncode == 0, done.stderr
    assert (pc.runtime / "novo.json").read_text(encoding="ascii") == "x"
    assert [p.name for p in pc.runtime.iterdir()] == ["novo.json"]


def test_without_the_atomic_swap_the_supervisor_still_writes_the_old_way_and_says_so_once(
    pc: Pc,
) -> None:
    # A compilação do `MoveFileEx` pode falhar (compilador bloqueado na máquina). O ponteiro e o
    # estado têm de ser gravados mesmo assim, pelo `Move-Item` de antes, e o aviso sai uma vez só.
    (pc.runtime / "current.json").write_text('{"v":1,"n":0}', encoding="ascii")
    done = pc.run(
        r"""
$env:UNIOVER_SUPERVISOR_TEST_NO_ATOMIC_MOVE = '1'
foreach ($name in @('current.json', 'novo.json', 'current.json')) {
    $p = Join-Path $runtime $name
    [System.IO.File]::WriteAllText($p + '.tmp', ('{"v":1,"de":"' + $name + '"}'))
    Move-FileOver ($p + '.tmp') $p
}
"modo=$script:atomicMove"
"""
    )
    assert done.returncode == 0, done.stderr
    assert "modo=False" in done.stdout
    assert json.loads((pc.runtime / "current.json").read_text(encoding="ascii")) == {
        "v": 1,
        "de": "current.json",
    }
    assert (pc.runtime / "novo.json").is_file()
    assert sorted(p.name for p in pc.runtime.iterdir()) == ["current.json", "novo.json"]
    log = (pc.base / "logs" / "supervisor.log").read_text(encoding="utf-8")
    assert log.count("modo antigo (Move-Item)") == 1


def test_with_the_atomic_swap_nothing_is_said_about_the_old_way(pc: Pc) -> None:
    done = pc.run(
        r"""
$p = Join-Path $runtime 'current.json'
[System.IO.File]::WriteAllText($p + '.tmp', 'x')
Move-FileOver ($p + '.tmp') $p
"modo=$script:atomicMove"
"""
    )
    assert done.returncode == 0, done.stderr
    assert "modo=True" in done.stdout
    log = pc.base / "logs" / "supervisor.log"
    assert not log.exists() or "modo antigo" not in log.read_text(encoding="utf-8")


def test_a_destination_held_open_gives_up_keeps_the_old_file_and_cleans_the_temporary(
    pc: Pc,
) -> None:
    # Um leitor que nunca solta o arquivo: a troca desiste depois das novas tentativas, levanta o
    # erro para quem chamou (que decide o que fazer), o arquivo antigo fica inteiro e o
    # temporário não sobra.
    path = pc.runtime / "current.json"
    path.write_text('{"v":1,"n":0}', encoding="ascii")
    with path.open("rb"):  # o Python abre sem permitir apagar nem renomear o arquivo
        done = pc.run(
            r"""
$p = Join-Path $runtime 'current.json'
[System.IO.File]::WriteAllText($p + '.tmp', '{"v":1,"n":1}')
try { Move-FileOver ($p + '.tmp') $p; 'trocou' } catch { 'desistiu' }
"""
        )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["desistiu"]
    assert path.read_text(encoding="ascii") == '{"v":1,"n":0}'
    assert [p.name for p in pc.runtime.iterdir()] == ["current.json"]


READ_AS_LAUNCHER = r"""
$runtimeDir = $runtime
$launcher = Join-Path (Split-Path $env:UNIOVER_TEST_RUNNER -Parent) 'launcher.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$tokens, [ref]$errors)
foreach ($name in @('Get-CurrentRunner', 'Test-AppFolder')) {
    $found = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($node.Name -eq $name) }, $true)
    Invoke-Expression $found.Extent.Text
}
Get-CurrentRunner
"""


@pytest.mark.parametrize("reader", ["launcher", "supervisor"])
@pytest.mark.parametrize("prepared", [False, True])
def test_a_missing_pointer_is_waited_for_only_when_a_version_was_ever_prepared(
    pc: Pc, reader: str, prepared: bool
) -> None:
    if prepared:
        (pc.base / "app.staging").mkdir()
    body = "$script:waits = 0; function Start-Sleep([int]$Milliseconds) { $script:waits++ }\n"
    body += READ_AS_LAUNCHER if reader == "launcher" else "\nUpdate-Layout\n$source\n"
    done = pc.run(body + "$script:waits\n")
    assert done.returncode == 0, done.stderr
    app = pc.base / "app"
    expected = app / "tools" / "run-agent.ps1" if reader == "launcher" else app
    assert done.stdout.split("\n")[:2] == [str(expected), "4" if prepared else "0"]


@pytest.mark.parametrize("reader", ["launcher", "supervisor"])
def test_the_active_version_is_read_after_the_pointer_is_replaced_during_contention(
    pc: Pc, reader: str
) -> None:
    slot = pc.base / "app.staging" / BAD
    (slot / "tools").mkdir(parents=True)
    (slot / "pyproject.toml").touch()
    (slot / "tools" / "run-agent.ps1").touch()
    venv = pc.runtime / f"venv-{BAD}"
    (venv / "Scripts").mkdir(parents=True)
    (venv / "Scripts" / "python.exe").touch()
    pointer = pc.runtime / "current.json"
    pointer.write_text('{"v":1,"current":null}', encoding="ascii")
    pointer.with_suffix(".json.tmp").write_text(
        json.dumps(
            {
                "v": 1,
                "current": {
                    "app": str(slot.relative_to(pc.base)),
                    "venv": str(venv.relative_to(pc.base)),
                    "sha": BAD,
                },
            }
        ),
        encoding="ascii",
    )
    body = r"""
$path = Join-Path $runtime 'current.json'
$script:heldPointer = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
function Start-Sleep([int]$Milliseconds) {
    # O destino so abre depois que o leitor de verdade tenta de novo. Troca o ponteiro no intervalo.
    $script:heldPointer.Dispose()
    Move-FileOver ($path + '.tmp') $path
}
"""
    if reader == "launcher":
        body += READ_AS_LAUNCHER
        expected = slot / "tools" / "run-agent.ps1"
    else:
        body += "\nUpdate-Layout\n$source\n"
        expected = slot

    done = pc.run(body)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == str(expected), done.stderr
    assert not pointer.with_suffix(".json.tmp").exists()


@pytest.mark.parametrize(
    ("file", "write", "expected"),
    [
        (STATUS_FILE, "Set-UpdateState @{ outcome = 'updated' }", ""),
        (
            "current.json",
            "Write-Pointer @{ sha = $null; app = $source; venv = (Join-Path $runtime 'venv') } $null",
            "False",
        ),
        ("update-window.json", "Set-UpdateWindow 'handover' 'nova'", ""),
    ],
)
def test_a_failed_supervisor_write_logs_the_file_and_error(
    pc: Pc, file: str, write: str, expected: str
) -> None:
    path = pc.runtime / file
    path.write_text('{"old":true}', encoding="ascii")
    with path.open("rb"):
        done = pc.run(write)

    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == expected
    assert path.read_text(encoding="ascii") == '{"old":true}'
    assert list(pc.runtime.glob("*.tmp")) == []
    lines = (pc.base / "logs" / "supervisor.log").read_text(encoding="utf-8").splitlines()
    prefix = f"WARNING supervisor: nao consegui gravar {file}: "
    assert any(prefix in line and line.split(prefix, 1)[1].strip() for line in lines)


@pytest.mark.parametrize("linked", [False, True], ids=["file", "link"])
def test_the_pointer_leaves_an_existing_temporary_name_alone(pc: Pc, linked: bool) -> None:
    outside = pc.base.parent / "outside.txt"
    outside.write_text("keep", encoding="ascii")
    existing = pc.runtime / "current.json.tmp"
    if linked:
        os.link(outside, existing)
    else:
        existing.write_text("keep", encoding="ascii")

    done = pc.run(
        f"Write-Pointer @{{ sha = '{OLD}'; app = $source; venv = (Join-Path $runtime 'venv') }} $null"
    )

    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "True"
    assert outside.read_text(encoding="ascii") == "keep"
    assert existing.read_text(encoding="ascii") == "keep"
    assert {item.name for item in pc.runtime.iterdir()} == {"current.json", existing.name}
    raw = (pc.runtime / "current.json").read_bytes()
    assert json.loads(raw) == {
        "v": 1,
        "current": {"sha": OLD, "app": "app", "venv": "runtime\\venv"},
    }


def test_rolling_back_swaps_the_folders_blocks_the_bad_version_and_says_so(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    pc.version(pc.previous, OLD)
    (pc.runtime / "update-trial.txt").write_text(BAD + "|1", encoding="ascii")
    done = pc.run("Invoke-Rollback")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["True"]  # um único valor: o `if` do laço principal depende disso
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == OLD
    assert not pc.previous.exists()
    assert (pc.runtime / f"app.rejected-{BAD[:12]}" / ".version").is_file()
    assert (pc.runtime / ".blocked-versions").read_text(encoding="ascii").split() == [BAD]
    assert not (pc.runtime / "update-trial.txt").exists()
    state = pc.state()
    assert (state["outcome"], state["rolledBack"], state["blockedSha"]) == (
        "rolled_back",
        True,
        BAD,
    )
    read = FileUpdateStatus(pc.runtime / STATUS_FILE, pc.source).read()
    assert (read.installed_sha, read.blocked_sha, read.rolled_back) == (OLD, BAD, True)


def test_rolling_back_never_removes_anything_behind_a_linked_folder(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    pc.version(pc.previous, OLD)
    outside = pc.base.parent / "outside"
    pc.runtime.rename(outside)
    kept = outside / f"app.rejected-{BAD[:12]}" / "keep.txt"
    kept.parent.mkdir()
    kept.write_text("keep", encoding="ascii")
    link_folder(pc.runtime, outside)

    done = pc.run("Invoke-Rollback")

    assert kept.is_file()
    assert done.stdout.split() == ["False"], done.stderr
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == BAD


@pytest.mark.parametrize("linked", ["runtime", "base", None])
def test_only_a_folder_of_the_installation_is_removed(pc: Pc, linked: str | None) -> None:
    outside = pc.base.parent / "outside"
    if linked is not None:
        folder = pc.runtime if linked == "runtime" else pc.base
        folder.rename(outside)
        link_folder(folder, outside)
    environment = pc.runtime / "venv"
    (environment / "Scripts").mkdir(parents=True)

    done = pc.run("Remove-InstallFolder (Join-Path $runtime 'venv')")

    assert done.stderr == ""
    # The installation folder may be a link, as when it was moved to another disk.
    assert environment.exists() is (linked == "runtime")


def test_the_supervisor_never_removes_a_folder_by_recursion() -> None:
    lines = RUNNER.read_text(encoding="ascii").splitlines()
    assert [line for line in lines if re.search(r"Remove-Item\b.*-Recurse", line)] == []


def test_there_is_no_rolling_back_without_a_previous_version(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    done = pc.run("Invoke-Rollback")
    assert done.stdout.split() == ["False"]
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == BAD
    assert not (pc.runtime / ".blocked-versions").exists()


def test_a_flag_left_behind_is_only_good_for_ten_minutes(pc: Pc) -> None:
    fresh = pc.runtime / "rollback-now"
    fresh.touch()
    stale = pc.runtime / "old-rollback"
    stale.touch()
    old = time.time() - 11 * 60
    os.utime(stale, (old, old))
    done = pc.run(
        "Test-FreshFlag (Join-Path $runtime 'rollback-now'); Test-FreshFlag (Join-Path $runtime 'old-rollback');"
        "Test-FreshFlag (Join-Path $runtime 'nao-existe')"
    )
    assert done.stdout.split() == ["True", "False", "False"]


def fake_uv(pc: Pc, *commands: str) -> str:
    """Um `uv.cmd` falso que roda os comandos (o `write_text` do Windows já põe CRLF)."""
    uv = pc.base / "uv.cmd"
    uv.write_text("\n".join(["@echo off", *commands, ""]), encoding="ascii")
    return str(uv)


def test_an_update_process_that_crashes_is_reported_as_a_failure_with_its_code(pc: Pc) -> None:
    pc.version(pc.source, OLD)
    uv = fake_uv(pc, "exit /b 3")
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["False"]
    state = pc.state()
    assert state["outcome"] == "failed" and "codigo 3" in str(state["reason"])
    assert FileUpdateStatus(pc.runtime / STATUS_FILE, pc.source).read().outcome == "failed"


def test_an_update_that_installs_a_new_version_returns_true_and_keeps_the_agents_result(
    pc: Pc,
) -> None:
    pc.version(pc.source, OLD)
    # Faz o que o `self-update` faz no fim: troca o `.version` e deixa o resultado.
    prepared = pc.base / "resultado.json"
    prepared.write_text(json.dumps({"outcome": "updated", "latestSha": BAD}), encoding="ascii")
    uv = fake_uv(
        pc,
        f'echo {BAD}> "{pc.source / ".version"}"',
        f'copy /y "{prepared}" "{pc.runtime / STATUS_FILE}" > nul',
        "exit /b 0",
    )
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["True"]
    assert (pc.runtime / "update-trial.txt").read_text(encoding="ascii") == f"{BAD}|0"
    assert pc.state()["outcome"] == "updated"


def test_an_update_does_not_replace_the_result_while_the_new_version_is_in_trial(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    (pc.runtime / "update-trial.txt").write_text(BAD + "|0", encoding="ascii")
    pc.run("Set-UpdateState @{ outcome = 'updated'; latestSha = '" + BAD + "' } | Out-Null")
    uv = fake_uv(pc, "exit /b 3")
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["False"]
    assert pc.state()["outcome"] == "updated"


def test_scheduling_the_next_check_writes_it_down_and_still_returns_one_date(pc: Pc) -> None:
    done = pc.run("$when = Schedule-NextUpdate; $when.GetType().Name")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["DateTime"]
    next_check = str(pc.state()["nextCheckAt"])
    assert next_check.endswith("Z") and len(next_check) == len("2026-10-24T19:00:00.000Z")


def test_scheduling_the_next_check_during_read_contention_keeps_the_update_outcome(
    pc: Pc,
) -> None:
    # Logo após o prazo da atualização, o supervisor lê o desfecho e grava `nextCheckAt`. Se outro
    # processo (antivírus, leitor) segurar `update-status.json` por um instante sem compartilhar a
    # leitura, o supervisor não pode zerar o estado anterior e apagar `outcome` e `reason`.
    done = pc.run(
        r"""
Set-UpdateState @{ outcome = 'failed'; checkedAt = '2026-12-05T12:00:00.000Z'; reason = 'a atualizacao passou do prazo e foi interrompida' } | Out-Null
$path = Join-Path $runtime 'update-status.json'
$script:heldStatus = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
function Start-Sleep([int]$Milliseconds) {
    if ($null -ne $script:heldStatus) {
        $script:heldStatus.Dispose()
        $script:heldStatus = $null
    }
}
$outcome = Get-UpdateOutcome
$script:heldStatus = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
$when = Schedule-NextUpdate ($(if ($outcome -eq 'failed') { 1 } else { 0 }))
[int](($when - (Get-Date)).TotalMinutes)
"""
    )
    assert done.returncode == 0, done.stderr
    state = pc.state()
    assert state["outcome"] == "failed"
    assert "passou do prazo" in str(state["reason"])
    assert "nextCheckAt" in state
    assert 2 <= int(done.stdout.split()[-1]) <= 5


def test_a_status_file_held_without_read_sharing_is_kept_intact_instead_of_reset(pc: Pc) -> None:
    # Se a leitura continuar negada após todas as tentativas, `Set-UpdateState` desiste e mantém o
    # arquivo anterior inteiro, em vez de recomeçar de `{}` e sobrescrever quando o arquivo soltar.
    done = pc.run(
        r"""
Set-UpdateState @{ outcome = 'failed'; reason = 'a atualizacao passou do prazo e foi interrompida' } | Out-Null
$path = Join-Path $runtime 'update-status.json'
$held = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
try { Set-UpdateState @{ nextCheckAt = '2026-12-05T12:10:00.000Z' } | Out-Null }
finally { $held.Dispose() }
"""
    )
    assert done.returncode == 0, done.stderr
    state = pc.state()
    assert state["outcome"] == "failed"
    assert "passou do prazo" in str(state["reason"])
    assert "nextCheckAt" not in state
    log = (pc.base / "logs" / "supervisor.log").read_text(encoding="utf-8")
    assert "WARNING supervisor: nao consegui gravar update-status.json:" in log


def test_the_real_supervisor_loop_goes_back_when_the_owner_asks_and_restarts_itself(
    tmp_path: Path,
) -> None:
    """O laço de verdade, com um `uv` falso: o pedido de volta atrás vira troca de pastas e saída 42."""
    base = tmp_path / "local" / "UniOver"
    pc = Pc(base)
    pc.version(pc.source, BAD)
    pc.version(pc.previous, OLD)
    fakes = tmp_path / "bin"
    fakes.mkdir()
    # `self-update` e `sync` terminam logo; `run` e `tray` ficam vivos até o supervisor matá-los.
    (fakes / "uv.cmd").write_text(
        "\n".join(
            [
                "@echo off",
                "echo %* | findstr /c:self-update > nul && exit /b 0",
                "echo %* | findstr /c:sync > nul && exit /b 0",
                "ping -n 300 127.0.0.1 > nul",
                "",
            ]
        ),
        encoding="ascii",
    )
    (pc.runtime / "rollback-now").touch()
    environment = os.environ | {
        "LOCALAPPDATA": str(tmp_path / "local"),
        "PATH": str(fakes) + os.pathsep + os.environ["PATH"],
    }
    process = subprocess.Popen(  # noqa: S603 - PowerShell do Windows e o script do repositório
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(RUNNER)],
        env=environment,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        code = process.wait(timeout=90)
    finally:
        if process.poll() is None:
            subprocess.run(  # noqa: S603 - taskkill do Windows
                [TASKKILL, "/PID", str(process.pid), "/T", "/F"],
                check=False,
                capture_output=True,
            )
    assert code == 42
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == OLD
    assert not pc.previous.exists()
    assert (pc.runtime / ".blocked-versions").read_text(encoding="ascii").split() == [BAD]
    assert not (pc.runtime / "rollback-now").exists()
    assert pc.state()["outcome"] == "rolled_back"


@pytest.mark.parametrize(
    ("failures", "minutes"), [(1, 3), (2, 6), (3, 12), (4, 24), (5, 30), (9, 30)]
)
def test_a_failed_update_is_tried_again_with_a_bounded_growing_wait(
    pc: Pc, failures: int, minutes: int
) -> None:
    done = pc.run(
        f"$when = Schedule-NextUpdate {failures}; [int](($when - (Get-Date)).TotalMinutes)"
    )
    assert done.returncode == 0, done.stderr
    # Até 2 minutos de jitter para uma frota de PCs não bater junta na porta do GitHub.
    assert minutes - 1 <= int(done.stdout.split()[0]) <= minutes + 2


def test_without_failures_the_next_check_happens_within_twelve_minutes(pc: Pc) -> None:
    done = pc.run("$when = Schedule-NextUpdate 0; [int](($when - (Get-Date)).TotalMinutes)")
    assert done.returncode == 0, done.stderr
    assert 9 <= int(done.stdout.split()[0]) <= 12


def test_the_same_warning_is_not_written_twice_within_ten_minutes(pc: Pc) -> None:
    body = """
Add-Diagnostic 'process.exited' 'warn' 'o agente terminou sozinho (codigo 7)'
Add-Diagnostic 'process.exited' 'warn' 'o agente terminou sozinho (codigo 7)'
Add-Diagnostic 'process.exited' 'warn' 'o agente terminou sozinho (codigo 8)'
Add-Diagnostic 'update.confirmed' 'info' 'o agente terminou sozinho (codigo 7)'
"""
    done = pc.run(body)
    assert done.returncode == 0, done.stderr
    lines = (pc.runtime / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    entries = [json.loads(line) for line in lines]
    assert [(e["kind"], e["detail"][-9:]) for e in entries] == [
        ("process.exited", "codigo 7)"),
        ("process.exited", "codigo 8)"),
        ("update.confirmed", "codigo 7)"),
    ]
    first = entries[0]
    assert set(first) == {"id", "at", "kind", "severity", "component", "detail"}
    assert first["component"] == "supervisor"
    assert str(first["at"]).endswith("Z") and len(str(first["at"])) == len(
        "2026-10-24T19:00:00.000Z"
    )
    assert len({e["id"] for e in entries}) == 3


def test_a_long_diagnostic_detail_is_cut_to_fit_the_contract(pc: Pc) -> None:
    done = pc.run("Add-Diagnostic 'process.exited' 'warn' ('x' * 900)")
    assert done.returncode == 0, done.stderr
    (line,) = (pc.runtime / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(json.loads(line)["detail"]) <= 300


def test_the_supervisor_log_lines_have_the_agent_log_format_and_rotate_when_big(pc: Pc) -> None:
    done = pc.run("Write-SupLog 'WARNING' 'primeira'")
    assert done.returncode == 0, done.stderr
    log = pc.base / "logs" / "supervisor.log"
    assert re.fullmatch(
        r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d WARNING supervisor: primeira\r?\n", log.read_text("utf-8")
    )
    log.write_bytes(b"x" * 600_000)
    done = pc.run("Write-SupLog 'INFO' 'depois do rodizio'")
    assert done.returncode == 0, done.stderr
    assert "depois do rodizio" in log.read_text("utf-8")
    assert (pc.base / "logs" / "supervisor.log.1").stat().st_size == 600_000


def test_confirming_the_trial_removes_it_and_reports_it_only_for_the_running_version(
    pc: Pc,
) -> None:
    pc.version(pc.source, BAD)
    trial = pc.runtime / "update-trial.txt"
    trial.write_text(OLD + "|1", encoding="ascii")  # prova de OUTRA versão: não vale
    assert pc.run("Confirm-Trial").returncode == 0
    assert trial.exists()
    trial.write_text(BAD + "|1", encoding="ascii")
    pc.run("Set-UpdateState @{ outcome = 'updating'; latestSha = '" + BAD + "' } | Out-Null")
    done = pc.run("Confirm-Trial")
    assert done.returncode == 0, done.stderr
    assert not trial.exists()
    assert pc.state()["outcome"] == "updated"
    kinds = [
        json.loads(line)["kind"]
        for line in (pc.runtime / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert kinds == ["update.confirmed"]


def test_the_last_update_outcome_is_read_back_from_the_state_file(pc: Pc) -> None:
    assert pc.run("Get-UpdateOutcome").stdout.strip() == ""
    pc.run("Set-UpdateState @{ outcome = 'failed' } | Out-Null")
    assert pc.run("Get-UpdateOutcome").stdout.strip() == "failed"


def test_the_tail_of_a_failure_output_is_short_and_on_one_line(pc: Pc) -> None:
    done = pc.run('Get-Tail ((1..10 | ForEach-Object { "linha $_" }) -join "`r`n")')
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "linha 8 | linha 9 | linha 10"


def test_a_new_version_whose_trial_cannot_be_written_is_rolled_back_at_once(pc: Pc) -> None:
    pc.version(pc.source, OLD)
    pc.version(pc.previous, OLD)
    # O destino da prova é uma pasta: gravar o arquivo falha, como num disco cheio.
    (pc.runtime / "update-trial.txt").mkdir()
    uv = fake_uv(pc, f'echo {BAD}> "{pc.source / ".version"}"', "exit /b 0")
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-1] == "True"
    # A versão nova nunca fica no ar sem prova: voltou para a anterior. Sem bloqueio: a falha foi
    # do PC (disco, antivírus), não da versão, que volta a ser tentada na próxima checagem.
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == OLD
    blocked = pc.runtime / ".blocked-versions"
    assert not blocked.exists() or BAD not in blocked.read_text(encoding="ascii")
    assert pc.state()["outcome"] == "rolled_back"
    assert not pc.state().get("blockedSha")


def test_a_trial_the_python_side_already_wrote_is_not_overwritten(pc: Pc) -> None:
    pc.version(pc.source, OLD)
    marker = pc.runtime / "update-trial.txt"
    uv = fake_uv(
        pc,
        f'echo {BAD}> "{pc.source / ".version"}"',
        f'echo {BAD}^|0> "{marker}"',
        "exit /b 0",
    )
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-1] == "True"
    assert marker.read_text(encoding="ascii").strip() == f"{BAD}|0"


def test_an_update_that_times_out_and_loses_the_app_folder_takes_the_agent_down_with_it(
    pc: Pc,
) -> None:
    pc.version(pc.source, OLD)
    uv = fake_uv(
        pc,
        f'ren "{pc.source}" app-gone',
        "ping -n 60 127.0.0.1 > nul",
        "exit /b 0",
    )
    marker = pc.base / "agent.pid"
    done = pc.run(
        "$updateTimeoutSeconds = 3\n"
        "$process = Start-Process -PassThru -WindowStyle Hidden ping -ArgumentList '-n','120','127.0.0.1'\n"
        f"Set-Content -LiteralPath '{marker}' -Value $process.Id\n"
        f"Invoke-Update '{uv}'\n"
    )
    # `exit 42`: o lançador restaura a pasta; o agente que estava rodando não fica órfão.
    assert done.returncode == 42, done.stderr
    pid = int(marker.read_text(encoding="ascii").strip())

    def agent_has_exited() -> bool:
        listing = subprocess.run(  # noqa: S603 - tasklist do sistema
            [
                str(
                    Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "tasklist.exe"
                ),
                "/FI",
                f"PID eq {pid}",
                "/NH",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        return str(pid) not in listing.stdout

    assert wait_for(agent_has_exited, 30), "o agente ficou órfão depois do exit 42"
    assert (pc.runtime / "stop-reason.txt").read_text(encoding="ascii").strip() == "update"


def test_a_clock_jump_during_a_child_does_not_make_the_deadline_expire(pc: Pc) -> None:
    # O PC dormiu (o relógio saltou 100 s) no meio do filho: ao acordar o prazo já pareceria vencido
    # e o filho (um `uv sync`, por exemplo) seria morto. O salto é descontado do prazo.
    uv = fake_uv(pc, "ping -n 4 127.0.0.1 > nul", "exit /b 0")
    done = pc.run(
        "$env:UNIOVER_SUPERVISOR_TEST_CLOCK_JUMP = '1:100'\n"
        f"$r = Invoke-Bounded '{uv}' '' 15\n"
        "'timedout=' + $r.TimedOut + ' code=' + $r.ExitCode\n"
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-2:] == ["timedout=False", "code=0"]


def test_a_child_that_really_runs_past_the_deadline_is_still_killed_after_a_jump(pc: Pc) -> None:
    uv = fake_uv(pc, "ping -n 60 127.0.0.1 > nul", "exit /b 0")
    done = pc.run(
        "$env:UNIOVER_SUPERVISOR_TEST_CLOCK_JUMP = '1:100'\n"
        f"$r = Invoke-Bounded '{uv}' '' 6\n"
        "'timedout=' + $r.TimedOut\n"
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-1] == "timedout=True"


@pytest.mark.parametrize("no_job", ["0", "1"])
def test_a_child_that_ends_in_time_leaves_what_it_started_running(pc: Pc, no_job: str) -> None:
    # Só o prazo vencido (ou a morte do supervisor) encerra o que o filho abriu; o fim normal não. O
    # mesmo vale quando a compilação das funções do Windows falha e não há job.
    flag = pc.base / "lasting"
    uv = fake_uv(pc, f'start "" /b cmd /c "ping -n 4 127.0.0.1 > nul & echo x>{flag}"', "exit /b 7")
    done = pc.run(
        f"$env:UNIOVER_SUPERVISOR_TEST_NO_ATOMIC_MOVE = '{no_job}'\n"
        f"$r = Invoke-Bounded '{uv}' '' 30\n"
        f"'early=' + (Test-Path -LiteralPath '{flag}') + ' code=' + $r.ExitCode\n"
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-2:] == ["early=False", "code=7"]
    assert wait_for(flag.exists, 30), "o fim normal do filho encerrou o que ele deixou rodando"
