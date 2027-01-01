"""Supervisor `run-agent.ps1`: sync que falha, disco cheio e volta de versão."""

from pathlib import Path

import pytest

from .support import SUPERVISOR_ROLLBACK_LOG
from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    CURRENT,
    POWERSHELL,
    Pc,
    pc_fixture,
    trial_with_previous,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_a_sync_that_only_timed_out_keeps_the_environment(pc: Pc) -> None:
    # Um sync que passou do prazo (rede lenta, antivírus) não é um ambiente estragado: apagar o
    # venv jogaria fora o que o cache do uv já andou.
    venv = pc.runtime / "venv"
    venv.mkdir()
    sentinel = venv / "sentinela.txt"
    sentinel.write_text("vivo", encoding="ascii")
    pc.uv(["exit /b 0"], sync_lines=["ping -n 60 127.0.0.1 > nul", "exit /b 0"])
    with pc.running(UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="3"):
        assert wait_for(lambda: "o ambiente foi mantido" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert sentinel.exists(), "o venv foi apagado por um sync que só estourou o prazo"


def test_three_sync_timeouts_roll_back_without_blocking_the_version(pc: Pc) -> None:
    # A falha foi do PC (lento, disco), não da versão: voltar para a anterior sim, bloquear não.
    previous = pc.base / "app.previous"
    (previous / "tools").mkdir(parents=True)
    (previous / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    (previous / "tools" / "run-agent.ps1").write_text("exit 0\n", encoding="ascii")
    (previous / ".version").write_text("c" * 40 + "\n", encoding="ascii")
    (pc.runtime / "update-trial.txt").write_text(CURRENT + "|0", encoding="ascii")
    pc.uv(["exit /b 0"], sync_lines=["ping -n 60 127.0.0.1 > nul", "exit /b 0"])
    with pc.running(
        UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="2", UNIOVER_SUPERVISOR_LAP_SECONDS="0.3"
    ):
        assert wait_for(lambda: SUPERVISOR_ROLLBACK_LOG in pc.supervisor_log(), 120), (
            pc.supervisor_log()
        )
    blocked = pc.runtime / ".blocked-versions"
    assert not blocked.exists() or CURRENT not in blocked.read_text(encoding="ascii")
    assert (pc.base / "app" / ".version").read_text(encoding="ascii").strip() == "c" * 40
    # Não bloqueada, mas adiada por 24 h (o self-update não a reinstala a cada checagem).
    assert CURRENT in (pc.runtime / ".deferred-versions").read_text(encoding="ascii")


def test_a_version_that_keeps_crashing_in_trial_hands_over_to_the_previous_supervisor(
    pc: Pc,
) -> None:
    trial_with_previous(pc)
    pc.uv(["exit /b 3"])
    with pc.running() as supervisor:
        assert supervisor.wait(timeout=240) == 42, pc.supervisor_log()
    assert (pc.base / "app" / ".version").read_text(encoding="ascii").strip() == "c" * 40
    assert CURRENT in (pc.runtime / ".blocked-versions").read_text(encoding="ascii")


def test_a_sync_that_times_out_on_a_full_disk_still_starts_the_agent_without_a_new_sync(
    pc: Pc, tmp_path: Path
) -> None:
    # O incidente: disco cheio e `uv sync` preso. Havendo um ambiente que já rodou (versão estável),
    # o agente sobe com ele, e sem UV_NO_SYNC o `uv run` dele refaria o mesmo sync, sem prazo: o
    # `uv` falso simula esse sync implícito e o teste confere o que o `run` recebe.
    agent_env = tmp_path / "agent-env.txt"
    python = pc.runtime / "venv" / "Scripts" / "python.exe"
    python.parent.mkdir(parents=True)
    python.write_text("", encoding="ascii")
    target = '"%UNIOVER_TEST_AGENT_ENV%"'
    note = f'if "%UV_NO_SYNC%"=="1" (echo nosync>>{target}) else (echo implicit-sync>>{target})'
    pc.uv(
        [note, "ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        sync_lines=["ping -n 60 127.0.0.1 > nul", "exit /b 0"],
    )
    with pc.running(
        UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="2",
        UNIOVER_SUPERVISOR_MIN_FREE_MB="999999999",
        UNIOVER_TEST_AGENT_ENV=str(agent_env),
    ):
        assert wait_for(agent_env.exists, 60), pc.supervisor_log()
        assert wait_for(lambda: any(i["kind"] == "update.low_disk" for i in pc.diagnostics()), 10)
    assert agent_env.read_text("ascii").split() == ["nosync"]


def test_the_low_disk_diagnostic_is_not_repeated_on_every_lap(pc: Pc) -> None:
    python = pc.runtime / "venv" / "Scripts" / "python.exe"
    python.parent.mkdir(parents=True)
    python.write_text("", encoding="ascii")
    pc.uv(["exit /b 0"], sync_lines=["ping -n 60 127.0.0.1 > nul", "exit /b 0"])
    with pc.running(
        UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="2", UNIOVER_SUPERVISOR_MIN_FREE_MB="999999999"
    ):
        # O agente sai logo e o laço volta várias vezes no intervalo.
        assert wait_for(lambda: pc.starts() >= 3, 90), pc.supervisor_log()
    low = [i for i in pc.diagnostics() if i["kind"] == "update.low_disk"]
    assert len(low) == 1, "o diagnóstico de pouco espaço foi repetido a cada volta"


def test_three_sync_failures_from_a_full_disk_roll_back_without_blocking(pc: Pc) -> None:
    trial_with_previous(pc)
    pc.uv(["exit /b 0"], sync_lines=["echo sem espaco 1>&2", "exit /b 1"])
    with pc.running(UNIOVER_SUPERVISOR_MIN_FREE_MB="999999999"):
        assert wait_for(lambda: SUPERVISOR_ROLLBACK_LOG in pc.supervisor_log(), 120), (
            pc.supervisor_log()
        )
    blocked = pc.runtime / ".blocked-versions"
    assert not blocked.exists() or CURRENT not in blocked.read_text(encoding="ascii")
    assert CURRENT in (pc.runtime / ".deferred-versions").read_text(encoding="ascii")


def test_three_real_sync_errors_roll_back_and_block_the_version(pc: Pc) -> None:
    trial_with_previous(pc)
    pc.uv(["exit /b 0"], sync_lines=["echo erro de dependencia 1>&2", "exit /b 1"])
    with pc.running(UNIOVER_SUPERVISOR_MIN_FREE_MB="1"):
        assert wait_for(lambda: SUPERVISOR_ROLLBACK_LOG in pc.supervisor_log(), 120), (
            pc.supervisor_log()
        )
    assert CURRENT in (pc.runtime / ".blocked-versions").read_text(encoding="ascii")
    assert not (pc.runtime / ".deferred-versions").exists()
