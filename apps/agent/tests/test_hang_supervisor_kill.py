"""The real kill of a wedged supervisor on Windows: who dies and who survives."""

import os
import time
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.self_care_checks import (
    kill_wedged_supervisor,
)

from .support import end_started, read_started, record_started


def spawn_fake_supervisor(runner: Path, marker: Path) -> Any:
    import subprocess  # noqa: PLC0415

    runner.parent.mkdir(parents=True, exist_ok=True)
    runner.write_text(
        "$child = Start-Process -PassThru -WindowStyle Hidden ping "
        "-ArgumentList '-n','120','127.0.0.1'\n"
        f"{record_started('child', marker)}"
        "Start-Sleep -Seconds 120\n",
        encoding="ascii",
    )
    powershell = os.path.join(
        os.environ.get("SystemRoot", r"C:\Windows"),
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
    )
    return subprocess.Popen(  # noqa: S603 - PowerShell do sistema; script do próprio teste
        [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(runner)],
        creationflags=0x08000000,
    )


@pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")
def test_the_real_kill_takes_the_supervisor_and_its_children_and_leaves_the_others(
    tmp_path: Path,
) -> None:
    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    marker = tmp_path / "child.pid"
    decoy_runner = tmp_path / "Outra" / "app" / "tools" / "run-agent.ps1"
    decoy_marker = tmp_path / "decoy-child.pid"
    target = spawn_fake_supervisor(runner, marker)
    decoy = spawn_fake_supervisor(decoy_runner, decoy_marker)
    try:
        # O filho grava o PID enquanto o teste espera: lê só quando o arquivo abre e está completo.
        child = read_started(marker)
        decoy_child = read_started(decoy_marker)
        assert child is not None and decoy_child is not None, "os falsos supervisores não subiram"
        assert kill_wedged_supervisor(runner) is True
        assert target.wait(timeout=20) is not None
        assert child.wait_end(20), "o filho do supervisor sobrou órfão"
        # Outro supervisor (de outra pasta) e o filho dele seguem vivos.
        assert decoy.poll() is None and decoy_child.alive()
    finally:
        for proc in (target, decoy):
            if proc.poll() is None:
                proc.kill()
        end_started(marker, decoy_marker)


@pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")
def test_a_killer_that_lives_inside_the_supervisor_tree_survives_and_the_supervisor_dies(
    tmp_path: Path,
) -> None:
    """Como no PC: supervisor -> uv -> agente -> este PowerShell. O agente que repara o supervisor
    é descendente dele; o reparo não pode levá-lo junto antes de acabar."""
    import subprocess  # noqa: PLC0415
    import sys  # noqa: PLC0415

    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    result = tmp_path / "result.txt"
    survived = tmp_path / "survived.txt"
    code = (
        "import time\n"
        "from pathlib import Path\n"
        "from uniover_agent.adapters.self_care_checks import kill_wedged_supervisor\n"
        f"done = kill_wedged_supervisor(Path(r'{runner}'))\n"
        f"Path(r'{result}').write_text(str(done))\n"
        "time.sleep(1.5)\n"
        f"Path(r'{survived}').write_text('vivo')\n"
    )
    script = tmp_path / "killer.py"
    script.write_text(code, encoding="utf-8")
    runner.parent.mkdir(parents=True)
    # O supervisor falso roda o "agente" como filho e espera por ele.
    runner.write_text(
        f"& '{sys.executable}' '{script}'\nStart-Sleep -Seconds 120\n", encoding="ascii"
    )
    powershell = os.path.join(
        os.environ.get("SystemRoot", r"C:\Windows"),
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
    )
    supervisor = subprocess.Popen(  # noqa: S603 - PowerShell do sistema; script do próprio teste
        [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(runner)],
        creationflags=0x08000000,
    )
    try:
        end = time.monotonic() + 90
        while not survived.exists() and time.monotonic() < end:
            time.sleep(0.3)
        assert result.exists() and result.read_text() == "True", "o reparo não terminou"
        assert survived.exists(), "o agente morreu junto com o supervisor que ele matou"
        assert supervisor.wait(timeout=30) is not None, "o supervisor travado seguiu vivo"
    finally:
        if supervisor.poll() is None:
            supervisor.kill()


@pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")
def test_only_the_supervisors_seen_silent_are_killed_not_a_newer_one(tmp_path: Path) -> None:
    from uniover_agent.adapters.self_care_checks import supervisor_pids  # noqa: PLC0415

    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    old_marker = tmp_path / "old.pid"
    new_marker = tmp_path / "new.pid"
    old = spawn_fake_supervisor(runner, old_marker)
    newer = None
    try:
        assert read_started(old_marker) is not None, "o falso supervisor não subiu"
        seen = supervisor_pids(runner)
        assert old.pid in seen
        # O lançador, pedido logo depois, sobe um supervisor novo antes de a morte chegar.
        newer = spawn_fake_supervisor(runner, new_marker)
        assert read_started(new_marker) is not None, "o supervisor novo não subiu"
        assert kill_wedged_supervisor(runner, only=seen) is True
        assert old.wait(timeout=20) is not None
        assert newer.poll() is None, "o supervisor novo morreu junto"
    finally:
        for proc in (old, newer):
            if proc is not None and proc.poll() is None:
                proc.kill()
        end_started(old_marker, new_marker)


@pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")
def test_an_ancestor_supervisor_takes_its_other_children_with_it(tmp_path: Path) -> None:
    """Quando o supervisor é ancestral de quem mata, os filhos dele que NÃO estão na cadeia (o
    ícone, o `uv` de um `self-update`) morrem com a árvore; quem mata sobrevive."""
    import subprocess  # noqa: PLC0415
    import sys  # noqa: PLC0415

    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    result = tmp_path / "result.txt"
    survived = tmp_path / "survived.txt"
    sibling = tmp_path / "sibling.pid"
    code = (
        "import time\n"
        "from pathlib import Path\n"
        "from uniover_agent.adapters.self_care_checks import kill_wedged_supervisor\n"
        f"done = kill_wedged_supervisor(Path(r'{runner}'))\n"
        f"Path(r'{result}').write_text(str(done))\n"
        "time.sleep(1.5)\n"
        f"Path(r'{survived}').write_text('vivo')\n"
    )
    script = tmp_path / "killer.py"
    script.write_text(code, encoding="utf-8")
    runner.parent.mkdir(parents=True)
    runner.write_text(
        "$other = Start-Process -PassThru -WindowStyle Hidden ping "
        "-ArgumentList '-n','120','127.0.0.1'\n"
        f"{record_started('other', sibling)}"
        f"& '{sys.executable}' '{script}'\n"
        "Start-Sleep -Seconds 120\n",
        encoding="ascii",
    )
    powershell = os.path.join(
        os.environ.get("SystemRoot", r"C:\Windows"),
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
    )
    supervisor = subprocess.Popen(  # noqa: S603 - PowerShell do sistema; script do próprio teste
        [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(runner)],
        creationflags=0x08000000,
    )
    try:
        end = time.monotonic() + 90
        while not survived.exists() and time.monotonic() < end:
            time.sleep(0.3)
        assert result.exists() and result.read_text() == "True", "o reparo não terminou"
        assert survived.exists(), "quem mata morreu junto"
        assert supervisor.wait(timeout=30) is not None
        other = read_started(sibling, 10)
        assert other is not None, "o supervisor não gravou o PID do outro filho"
        assert other.wait_end(20), "o filho do supervisor (fora da cadeia) ficou órfão"
    finally:
        if supervisor.poll() is None:
            supervisor.kill()
        end_started(sibling)


@pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")
def test_an_empty_only_list_is_refused_in_python_and_kills_nobody(tmp_path: Path) -> None:
    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    marker = tmp_path / "child.pid"
    supervisor = spawn_fake_supervisor(runner, marker)
    try:
        assert read_started(marker) is not None, "o falso supervisor não subiu"
        # Lista vazia é "ninguém", não "todos" (uma variável de ambiente vazia some no Windows).
        assert kill_wedged_supervisor(runner, only=[]) is False
        assert supervisor.poll() is None
    finally:
        if supervisor.poll() is None:
            supervisor.kill()
        end_started(marker)


@pytest.mark.skipif(os.name != "nt", reason="mata processos do Windows")
def test_an_ancestor_supervisor_named_in_only_dies_with_its_other_children_and_the_killer_lives(
    tmp_path: Path,
) -> None:
    """O ramo do ancestral com `only=`: o supervisor listado (ancestral de quem mata) morre sem
    levar o agente, e os filhos dele fora da cadeia morrem com a árvore."""
    import subprocess  # noqa: PLC0415
    import sys  # noqa: PLC0415

    runner = tmp_path / "UniOver" / "app" / "tools" / "run-agent.ps1"
    pid_file = tmp_path / "supervisor.pid"
    result = tmp_path / "result.txt"
    survived = tmp_path / "survived.txt"
    sibling = tmp_path / "sibling.pid"
    code = (
        "import time\n"
        "from pathlib import Path\n"
        "from uniover_agent.adapters.self_care_checks import kill_wedged_supervisor\n"
        f"pid = int(Path(r'{pid_file}').read_text())\n"
        f"done = kill_wedged_supervisor(Path(r'{runner}'), only=[pid])\n"
        f"Path(r'{result}').write_text(str(done))\n"
        "time.sleep(1.5)\n"
        f"Path(r'{survived}').write_text('vivo')\n"
    )
    script = tmp_path / "killer.py"
    script.write_text(code, encoding="utf-8")
    runner.parent.mkdir(parents=True)
    runner.write_text(
        f"Set-Content -LiteralPath '{pid_file}' -Value $PID\n"
        "$other = Start-Process -PassThru -WindowStyle Hidden ping "
        "-ArgumentList '-n','120','127.0.0.1'\n"
        f"{record_started('other', sibling)}"
        f"& '{sys.executable}' '{script}'\n"
        "Start-Sleep -Seconds 120\n",
        encoding="ascii",
    )
    powershell = os.path.join(
        os.environ.get("SystemRoot", r"C:\Windows"),
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
    )
    supervisor = subprocess.Popen(  # noqa: S603 - PowerShell do sistema; script do próprio teste
        [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(runner)],
        creationflags=0x08000000,
    )
    try:
        end = time.monotonic() + 90
        while not survived.exists() and time.monotonic() < end:
            time.sleep(0.3)
        assert result.exists() and result.read_text() == "True", "o reparo não terminou"
        assert survived.exists(), "quem mata morreu junto"
        assert supervisor.wait(timeout=30) is not None
        other = read_started(sibling, 10)
        assert other is not None, "o supervisor não gravou o PID do outro filho"
        assert other.wait_end(20), "o filho do supervisor (fora da cadeia) ficou órfão"
    finally:
        if supervisor.poll() is None:
            supervisor.kill()
        end_started(sibling)


@pytest.mark.skipif(os.name != "nt", reason="roda o PowerShell do Windows")
def test_the_descendants_script_follows_parent_and_date_and_skips_a_reused_pid_orphan() -> None:
    """O script que o reparo usa, com uma lista de processos FALSA: o filho com o pai certo e a
    data posterior entra; o órfão cujo pai morto tinha o mesmo PID (data anterior) fica de fora."""
    import subprocess  # noqa: PLC0415

    from uniover_agent.adapters.self_care_checks import DESCENDANTS_SCRIPT  # noqa: PLC0415

    fake = (
        "function P($id,$parent,$day){[pscustomobject]@{ProcessId=$id;ParentProcessId=$parent;"
        "CreationDate=([datetime]'2026-01-01').AddDays($day)}};"
        "$all=@((P 100 1 10),(P 101 100 11),(P 102 100 5),(P 103 101 12),(P 104 999 13));"
        "$root=$all[0];"
        "((Get-Descendants $all $root)|ForEach-Object{$_.ProcessId}) -join ','"
    )
    done = subprocess.run(  # noqa: S603 - PowerShell do sistema, script do próprio teste
        [
            os.path.join(
                os.environ.get("SystemRoot", r"C:\Windows"),
                "System32",
                "WindowsPowerShell",
                "v1.0",
                "powershell.exe",
            ),
            "-NoProfile",
            "-Command",
            DESCENDANTS_SCRIPT + fake,
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
        creationflags=0x08000000,
    )
    assert done.stdout.strip() == "101,103"
