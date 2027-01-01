"""Supervisor `run-agent.ps1`: a versão nova que cai, não conecta ou não pega a trava."""

import time
from pathlib import Path

import pytest

from .support import read_now
from .support_supervisor_handover import NEW, HandoverPc, trigger_update
from .support_supervisor_handover import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import POWERSHELL, heartbeat, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def outcome(pc: HandoverPc) -> object:
    """O desfecho em `update-status.json`; nulo enquanto o supervisor ainda grava o arquivo."""
    try:
        return pc.state().get("outcome")
    except OSError:
        return None


def test_a_new_version_that_crashes_after_the_old_one_left_is_blocked(
    pc: HandoverPc,
) -> None:
    # A saída espontânea da antiga não transforma uma queda da candidata em mero adiamento.
    pc.fake(['echo x>"%UNIOVER_TEST_OLDSTOP%"', "ping -n 2 127.0.0.1 > nul", "exit /b 9"])
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        blocked = pc.runtime / ".blocked-versions"
        # O supervisor bloqueia, registra o diagnóstico e só então grava o estado: com o arquivo do
        # bloqueio recém-criado, os outros dois ainda não estão lá (ou estão sendo gravados).
        assert wait_for(lambda: outcome(pc) == "blocked", 60), pc.supervisor_log()
        assert NEW in blocked.read_text(encoding="ascii")
        assert not (pc.runtime / "current.json").exists()
        assert any(item["kind"] == "update.rolled_back" for item in pc.diagnostics())


def test_a_new_version_that_crashes_on_start_is_blocked_and_the_old_one_never_stops(
    pc: HandoverPc,
) -> None:
    pc.fake(["exit /b 9"])
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        blocked = pc.runtime / ".blocked-versions"
        assert wait_for(lambda: NEW in read_now(blocked), 60), pc.supervisor_log()
        assert not pc.old_stop.exists()
        assert not (pc.runtime / "current.json").exists()
        assert pc.trial() is None
        assert wait_for(
            lambda: any(i["kind"] == "update.rolled_back" for i in pc.diagnostics()), 10
        )
        assert wait_for(lambda: pc.state().get("outcome") == "blocked", 30), pc.supervisor_log()
        state = pc.state()
        assert state["blockedSha"] == NEW
        time.sleep(3)
        assert pc.starts() == 1


def test_a_new_version_that_never_connects_is_stopped_and_deferred_not_blocked(
    pc: HandoverPc,
) -> None:
    pc.fake(
        [
            ":alive",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%.alive"',
            "ping -n 2 127.0.0.1 > nul",
            "goto alive",
        ]
    )
    alive = Path(str(pc.handovers) + ".alive")
    with (
        heartbeat(pc.alive),
        pc.running(UNIOVER_SUPERVISOR_HANDOVER_SECONDS="4", **pc.environment()),
    ):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "nao conectou" in pc.supervisor_log(), 60), pc.supervisor_log()
        # Sem queda: a antiga segue e o ponteiro não mudou. Não conectar no prazo é rede ou API
        # lentas (do PC, não da versão): adiada, nunca bloqueada.
        deferred = pc.runtime / ".deferred-versions"
        assert wait_for(lambda: NEW in read_now(deferred), 10)
        assert not pc.old_stop.exists()
        assert not (pc.runtime / "current.json").exists()
        assert not (pc.runtime / ".blocked-versions").exists()
        assert pc.trial() is None
        assert wait_for(lambda: pc.state().get("outcome") == "failed", 30), pc.supervisor_log()
        assert wait_for(
            lambda: any(i["kind"] == "update.handover_failed" for i in pc.diagnostics()), 10
        )
        # O processo novo foi encerrado de verdade: o sinal de vida dele parou.
        time.sleep(2)
        size = alive.stat().st_size
        time.sleep(3)
        assert alive.stat().st_size == size
        assert pc.starts() == 1


def test_a_new_version_that_found_the_old_one_still_holding_the_lock_is_deferred(
    pc: HandoverPc,
) -> None:
    # Código 5: a anterior não largou a trava a tempo. Não é defeito da versão nova e também não
    # pode repetir a passagem a cada checagem: adiada.
    pc.fake(["exit /b 5"])
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        deferred = pc.runtime / ".deferred-versions"
        assert wait_for(lambda: NEW in read_now(deferred), 60), pc.supervisor_log()
        assert not (pc.runtime / ".blocked-versions").exists()
        assert pc.trial() is None
        assert pc.starts() == 1
