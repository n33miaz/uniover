"""Supervisor `run-agent.ps1`: no reinício pedido, o agente antigo sai antes de o novo subir.

Dois agentes com a mesma identidade se derrubam no servidor. O reinício rápido (ambiente pronto,
sem sync) não passa pelo `Stop-VenvUsers`, então quem garante a saída do antigo é o próprio
reinício: espera o processo acompanhado sair e encerra qualquer `run` desta instalação que tenha
escapado da árvore dele (um neto cujo pai já morreu). O ícone da bandeja fica.

O laço de verdade, com o `uv` falso de `test_supervisor_guardrails`; e o executável do agente de
verdade, num segundo processo, saindo limpo com o código de "já roda".
"""

import re
import subprocess
import sys
import uuid
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path

import pytest

from . import test_supervisor_guardrails as guardrails
from .support import kill_tree
from .support_single_agent import (
    agent_entry,
    escaping_agent,
    held_process,
    pids_with,
    start_lookalike,
    windows_only,
)
from .test_supervisor_guardrails import RUNNER, Pc, heartbeat, wait_for


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    return Pc(tmp_path)


@windows_only
def test_a_restart_stops_the_old_agent_before_the_new_one_starts(pc: Pc) -> None:
    token = f"escapou-{uuid.uuid4().hex}"
    pc.uv(escaping_agent(token))
    agent_entry(pc.base / "app")
    others: list[subprocess.Popen[bytes]] = []
    try:
        with heartbeat(pc.alive), pc.running(UNIOVER_SUPERVISOR_STOP_WAIT_SECONDS="5"):
            assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
            assert wait_for(lambda: len(pids_with(token)) == 1, 60), pc.supervisor_log()
            assert wait_for(lambda: pc.tray_starts() >= 1, 30), pc.supervisor_log()
            # Depois da primeira subida (o sync dela encerra quem usa o ambiente): o que não é o
            # `run` desta versão fica vivo, mesmo com o nome parecido.
            app = pc.base / "app"
            others.append(start_lookalike(f"uniover-agent tray {app}"))
            others.append(start_lookalike(f"uniover-agent run {pc.base / 'app.previous'}"))
            # Só cita o comando e a pasta desta versão: não é o agente.
            others.append(start_lookalike(f"uniover-agent run {app}"))

            (pc.runtime / "restart-now").write_text("", encoding="ascii")
            assert wait_for(lambda: pc.starts() >= 2, 90), pc.supervisor_log()
            # O antigo saiu ANTES de o novo subir: nunca há dois ao mesmo tempo.
            assert pids_with(token) == [], pc.supervisor_log()
            log = pc.supervisor_log()
            assert "reinicio pedido com o ambiente pronto" in log
            assert "agente antigo desta instalacao ainda estava vivo" in log
            assert (pc.runtime / "stop-reason.txt").read_text(encoding="ascii") == "restart"
            # O ícone e os parecidos ficaram; o reinício não conta como queda.
            assert all(other.poll() is None for other in others)
            assert pc.tray_starts() == 1
            assert "terminou (codigo" not in log
            assert not any(i["kind"] == "process.exited" for i in pc.diagnostics())
    finally:
        for other in others:
            kill_tree(other)
        for pid in pids_with(token):
            subprocess.run(  # noqa: S603 - taskkill do sistema, só o que o teste abriu
                ["taskkill", "/PID", str(pid), "/T", "/F"],  # noqa: S607
                capture_output=True,
                check=False,
            )


@windows_only
def test_restart_waits_and_retries_while_an_old_agent_resists(
    pc: Pc, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # O encerramento falha só para o PID do dublê. Ele aceita "exit" pela entrada padrão,
    # então o teste decide em qual tentativa ele sai, sem depender da velocidade do PC.
    pid_file = tmp_path / "resistente.pid"
    wrapper = tmp_path / "supervisor.ps1"
    wrapper.write_text(
        "function taskkill.exe {\n"
        "  if ((Test-Path $env:RESISTANT_PID) -and "
        "([int]$args[1] -eq [int](Get-Content $env:RESISTANT_PID))) { return }\n"
        "  & (Join-Path $env:SystemRoot 'System32/taskkill.exe') @args\n"
        "}\n& $env:TEST_RUNNER\n",
        encoding="ascii",
    )
    monkeypatch.setattr(guardrails, "RUNNER", wrapper)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with (
        heartbeat(pc.alive),
        pc.running(
            TEST_RUNNER=str(RUNNER),
            RESISTANT_PID=str(pid_file),
            UNIOVER_SUPERVISOR_STOP_WAIT_SECONDS="1",
        ),
    ):
        assert wait_for(lambda: pc.starts() == 1, 60), pc.supervisor_log()
        with subprocess.Popen(  # noqa: S603 - processo do teste, sai pelo stdin
            [str(agent_entry(pc.base / "app")), "/d", "/q", "/k", "rem uniover-agent run"],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=0x08000000,
        ) as old:
            try:
                pid_file.write_text(str(old.pid), encoding="ascii")
                (pc.runtime / "restart-now").touch()
                assert wait_for(lambda: pc.supervisor_log().count("reinicio adiado") >= 2, 60), (
                    pc.supervisor_log()
                )
                assert old.poll() is None
                assert pc.starts() == 1
            finally:
                old.communicate(b"exit\r\n", timeout=10)
        assert wait_for(lambda: pc.starts() == 2, 60), pc.supervisor_log()
        assert pc.tray_starts() == 1
        assert not any(i["kind"] == "process.exited" for i in pc.diagnostics())


@dataclass(frozen=True)
class CimSignals:
    unavailable: Path
    restored: Path
    attempted_kill: Path
    release: Path
    child_pid: Path


@pytest.fixture
def cim_signals(pc: Pc, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> CimSignals:
    signals = CimSignals(
        unavailable=tmp_path / "sem-cim",
        restored=tmp_path / "cim-restaurado",
        attempted_kill=tmp_path / "parada-por-pid",
        release=tmp_path / "sair",
        child_pid=tmp_path / "filho.pid",
    )
    child = tmp_path / "filho.py"
    child.write_text(
        "import os, sys, time\nfrom pathlib import Path\n"
        "Path(sys.argv[1]).write_text(str(os.getpid()))\n"
        "while not Path(sys.argv[2]).exists(): time.sleep(0.05)\n",
        encoding="ascii",
    )
    pc.uv(
        [
            f'if exist "{signals.child_pid}" goto stay',
            f'"{sys.executable}" "{child}" "{signals.child_pid}" "{signals.release}"',
            "exit /b 0",
            ":stay",
            "ping -n 300 127.0.0.1 > nul",
        ]
    )
    wrapper = tmp_path / "supervisor.ps1"
    wrapper.write_text(
        r"""
function Get-CimInstance {
    [CmdletBinding()] param([string]$ClassName, [uint32]$OperationTimeoutSec)
    if ((Test-Path $env:CIM_DOWN) -and -not (Test-Path $env:CIM_BACK)) {
        if ($env:EXIT_DURING_QUERY -and -not (Test-Path $env:EXIT_DURING_QUERY)) {
            [IO.File]::WriteAllText($env:EXIT_DURING_QUERY, '')
            if (-not $process.WaitForExit(10000)) { throw 'o agente nao saiu' }
            [IO.File]::WriteAllText($env:EXIT_DURING_QUERY, 'saiu')
        }
        throw 'CIM indisponivel'
    }
    CimCmdlets\Get-CimInstance @PSBoundParameters
}
function taskkill.exe {
    if ((Test-Path $env:CIM_DOWN) -and -not (Test-Path $env:CIM_BACK)) {
        [IO.File]::WriteAllText($env:KILL_ATTEMPT, "$args")
        return
    }
    & (Join-Path $env:SystemRoot 'System32/taskkill.exe') @args
}
& $env:TEST_RUNNER
""",
        encoding="ascii",
    )
    monkeypatch.setattr(guardrails, "RUNNER", wrapper)
    return signals


@windows_only
@pytest.mark.parametrize("reason", ["restart", "unresponsive"])
def test_a_cim_outage_stops_only_the_tracked_process_and_delays_relaunch(
    pc: Pc, cim_signals: CimSignals, reason: str
) -> None:
    # No reinício pedido, o agente sai por conta própria durante a primeira consulta falha.
    # No travamento, só o handle do supervisor pode pará-lo. O filho fica até o CIM voltar.
    # Os dois são conferidos pelo handle aberto enquanto vivem: o PID de quem saiu pode ser de
    # outro processo na hora da conferência.
    child_pid = cim_signals.child_pid
    try:
        with (
            pc.running(
                TEST_RUNNER=str(RUNNER),
                CIM_DOWN=str(cim_signals.unavailable),
                CIM_BACK=str(cim_signals.restored),
                KILL_ATTEMPT=str(cim_signals.attempted_kill),
                EXIT_DURING_QUERY=str(cim_signals.release) if reason == "restart" else "",
                UNIOVER_SUPERVISOR_HANG_GRACE_SECONDS="600" if reason == "restart" else "1",
                UNIOVER_SUPERVISOR_STOP_WAIT_SECONDS="1",
            ),
            ExitStack() as held,
        ):
            with heartbeat(pc.alive):
                assert wait_for(lambda: child_pid.exists() and child_pid.stat().st_size > 0, 60)
                match = re.search(r"agente iniciado \(pid (\d+)\)", pc.supervisor_log())
                assert match, pc.supervisor_log()
                tracked_alive = held.enter_context(held_process(int(match[1])))
                child_alive = held.enter_context(held_process(int(child_pid.read_text("ascii"))))
                cim_signals.unavailable.touch()
                if reason == "restart":
                    (pc.runtime / "restart-now").touch()
            assert wait_for(lambda: pc.supervisor_log().count("reinicio adiado") >= 2, 60), (
                pc.supervisor_log()
            )
            assert (pc.runtime / "stop-reason.txt").read_text("ascii") == reason
            assert not tracked_alive()
            assert child_alive() == (reason == "unresponsive")
            assert not cim_signals.attempted_kill.exists()
            if reason == "restart":
                assert cim_signals.release.read_text("ascii") == "saiu"
            assert pc.starts() == 1
            cim_signals.restored.touch()
            assert wait_for(lambda: pc.starts() == 2, 60), pc.supervisor_log()
            assert not child_alive()
    finally:
        cim_signals.release.touch()


@windows_only
def test_a_plain_restart_leaves_a_single_agent(pc: Pc) -> None:
    """Sem sobra fora da árvore: o reinício troca um agente por outro, sem esperar à toa."""
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running(UNIOVER_SUPERVISOR_STOP_WAIT_SECONDS="5"):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        (pc.runtime / "restart-now").write_text("", encoding="ascii")
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()
        log = pc.supervisor_log()
        assert "reinicio pedido; reinicio o agente" in log
        assert "agente antigo" not in log
        assert "continua vivo" not in log
