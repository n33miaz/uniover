# ruff: noqa: E501 - scripts de PowerShell em texto
"""Supervisor `run-agent.ps1`: troca de arquivos e leitura do ponteiro, no PowerShell de verdade."""

import json
import os
import subprocess
import threading
import time

import pytest

from uniover_agent.adapters.update_status import STATUS_FILE

from .support_run_agent import BAD, OLD, WINDOWS_ONLY, Pc
from .support_run_agent import pc as pc  # noqa: PLC0414 - fixture

pytestmark = WINDOWS_ONLY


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
