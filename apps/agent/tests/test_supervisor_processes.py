"""Encerrar o supervisor travado sem deixar filho vivo nem tocar em processo alheio.

Os processos são de verdade (um PowerShell e `ping`, abertos pelo teste). O que se falsifica é só o
que o script enxerga: funções de mesmo nome passam na frente de `Get-CimInstance` e `taskkill.exe`.
"""

import logging
import os
import subprocess
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest

from uniover_agent.adapters import process, supervisor_processes
from uniover_agent.adapters.supervisor_processes import kill_wedged_supervisor

from .support import StartedProcess, created_at, end_started, read_started, record_started

pytestmark = pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")

NO_WINDOW = 0x08000000
SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
PING = [str(SYSTEM32 / "PING.EXE"), "-n", "120", "127.0.0.1"]

# `$rows` são os processos reais, em objetos que o cenário pode alterar; `$call` é a ordem da
# leitura (1 = a lista que o script usa para escolher quem morre).
LISTING = (
    "$global:call=0;function Get-CimInstance{{$global:call++;$call=$global:call;"
    "$rows=@(CimCmdlets\\Get-CimInstance Win32_Process|"
    "Select-Object ProcessId,ParentProcessId,CreationDate,Name,CommandLine);{change};$rows}};"
)
TASKKILL = (
    "$global:tries=0;function taskkill.exe{{if([int]$args[1] -eq {pid}){{$global:tries++;"
    "if($global:tries -le {failures}){{$global:LASTEXITCODE=1;return}}}};"
    "& (Join-Path $env:SystemRoot 'System32\\taskkill.exe') @args}};"
)


@dataclass
class Tree:
    """Um supervisor falso com dois filhos `ping`."""

    runner: Path
    supervisor: subprocess.Popen[bytes]
    first: StartedProcess
    second: StartedProcess


@pytest.fixture
def tree(tmp_path: Path) -> Iterator[Tree]:
    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    markers = (tmp_path / "first.txt", tmp_path / "second.txt")
    runner.parent.mkdir(parents=True)
    runner.write_text(
        "".join(
            "$child = Start-Process -PassThru -WindowStyle Hidden ping "
            "-ArgumentList '-n','120','127.0.0.1'\n" + record_started("child", marker)
            for marker in markers
        )
        + "Start-Sleep -Seconds 120\n",
        encoding="ascii",
    )
    powershell = str(SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe")
    supervisor = subprocess.Popen(  # noqa: S603 - PowerShell do sistema; script do próprio teste
        [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(runner)],
        creationflags=NO_WINDOW,
    )
    try:
        first, second = (read_started(marker) for marker in markers)
        assert first is not None and second is not None, "o falso supervisor não subiu"
        yield Tree(runner, supervisor, first, second)
    finally:
        if supervisor.poll() is None:
            supervisor.kill()
        supervisor.wait(timeout=20)
        end_started(*markers)


@pytest.fixture
def stranger() -> Iterator[StartedProcess]:
    """Um processo que não é filho do supervisor."""
    opened = subprocess.Popen(  # noqa: S603 - ping do sistema
        PING, creationflags=NO_WINDOW, stdout=subprocess.DEVNULL
    )
    try:
        created = created_at(opened.pid)
        assert created is not None
        yield StartedProcess(opened.pid, created)
    finally:
        if opened.poll() is None:
            opened.kill()
        opened.wait(timeout=20)


@pytest.fixture
def scenario(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Põe funções falsas na frente do script real e, se pedido, troca quem diz que chama."""

    def use(prefix: str, caller: int | None = None) -> None:
        real_run = process.run_hidden

        def run(args: list[str], **kwargs: object) -> object:
            env = kwargs["env"]
            assert isinstance(env, dict)
            if caller is not None:
                env = {**env, "UNIOVER_SELF_PID": str(caller)}
            return real_run([*args[:-1], prefix + args[-1]], **{**kwargs, "env": env})

        monkeypatch.setattr(supervisor_processes, "run_hidden", run)

    return use


def test_a_child_whose_first_kill_fails_is_killed_again(
    tree: Tree, scenario: Callable[..., None]
) -> None:
    scenario(TASKKILL.format(pid=tree.first.pid, failures=1))

    assert kill_wedged_supervisor(tree.runner) is True

    assert tree.supervisor.wait(timeout=20) is not None
    assert tree.first.wait_end(5), "a primeira falha deixou o filho órfão"
    assert tree.second.wait_end(5)


def test_a_child_born_after_the_listing_does_not_stay(
    tree: Tree, scenario: Callable[..., None]
) -> None:
    late = f"if($call -eq 1){{$rows=@($rows|Where-Object{{$_.ProcessId -ne {tree.first.pid}}})}}"
    scenario(LISTING.format(change=late))

    assert kill_wedged_supervisor(tree.runner) is True

    assert tree.first.wait_end(5), "o filho nascido depois da lista ficou órfão"
    assert tree.second.wait_end(5)


def test_a_number_that_now_belongs_to_another_process_is_not_killed(
    tree: Tree, stranger: StartedProcess, scenario: Callable[..., None]
) -> None:
    # Na lista o número ainda é de um filho do supervisor; quando chega a hora de matar o filho já
    # acabou e o Windows deu o número a outro processo.
    stale = (
        f"if($call -eq 1){{foreach($r in $rows){{if($r.ProcessId -eq {stranger.pid})"
        f"{{$r.ParentProcessId={tree.supervisor.pid};$r.CreationDate=$r.CreationDate.AddSeconds(1)"
        "}}}"
    )
    scenario(LISTING.format(change=stale))

    assert kill_wedged_supervisor(tree.runner) is True

    assert tree.first.wait_end(5) and tree.second.wait_end(5)
    assert stranger.alive(), "morreu um processo que só herdou o número"


def test_a_child_with_the_number_of_a_dead_ancestor_is_not_taken_for_the_ancestor(
    tree: Tree, scenario: Callable[..., None]
) -> None:
    # O pai do supervisor morreu há muito e o Windows deu o número dele ao primeiro filho. Quem
    # chama é o segundo filho, que tem de sobreviver.
    reused = (
        f"foreach($r in $rows){{if($r.ProcessId -eq {tree.supervisor.pid})"
        f"{{$r.ParentProcessId={tree.first.pid}}}}}"
    )
    scenario(LISTING.format(change=reused), caller=tree.second.pid)

    assert kill_wedged_supervisor(tree.runner) is True

    assert tree.supervisor.wait(timeout=20) is not None
    assert tree.first.wait_end(5), "o filho passou por ancestral de quem chama e ficou órfão"
    assert tree.second.alive(), "quem chama morreu junto"


def test_a_child_that_cannot_be_killed_is_logged_without_its_path(
    tree: Tree,
    scenario: Callable[..., None],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(supervisor_processes, "KILL_LIMIT_SECONDS", 2, raising=False)
    scenario(TASKKILL.format(pid=tree.first.pid, failures=999))

    with caplog.at_level(logging.WARNING):
        assert kill_wedged_supervisor(tree.runner) is True

    assert tree.first.alive() and tree.second.wait_end(5)
    messages = [r.getMessage() for r in caplog.records if r.name == supervisor_processes.__name__]
    assert len(messages) == 1 and str(tree.first.pid) in messages[0]
    assert "ping" not in messages[0].lower() and str(tree.runner.parent) not in messages[0]


def test_a_number_reused_by_another_process_is_not_the_process_that_ended(
    stranger: StartedProcess,
) -> None:
    ended = StartedProcess(stranger.pid, stranger.created - 1)

    assert stranger.alive()
    assert not ended.alive()
    ended.end()
    assert stranger.alive(), "a limpeza do teste matou o processo que herdou o número"
