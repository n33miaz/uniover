"""Supervisor `run-agent.ps1`: a trava de atualização da instalação durante a passagem."""

import pytest

from uniover_agent.adapters.update_lock import update_lock

from .support_supervisor_handover import MARK_FILE, READY, HandoverPc, trigger_update
from .support_supervisor_handover import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import POWERSHELL, heartbeat, wait_for
from .test_update_lock import held_by_another_process

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


# ---- a trava de atualização da instalação ----


def test_the_handover_runs_under_the_update_lock_and_marks_the_version_it_is_passing(
    pc: HandoverPc,
) -> None:
    # Durante a passagem a trava (a mesma do `self-update`) está com o supervisor e a versão em
    # passagem está marcada, para a poda não a apagar; as duas somem quando a passagem acaba.
    seen = pc.base.parent / "durante.txt"
    pc.fake(
        [
            r"set MARK=%LOCALAPPDATA%\UniOver\runtime\handover-sha.txt",
            'if exist "%MARK%" echo x>"%UNIOVER_TEST_DURING%"',
            'echo x>"%UNIOVER_TEST_OLDSTOP%"',
            f"echo {READY} >{MARK_FILE}",
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
        ]
    )
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_DURING=str(seen), **pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "versao nova no ar sem queda" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert wait_for(seen.exists, 10), "a marca da versão em passagem existia durante a passagem"
        assert wait_for(lambda: not (pc.runtime / "handover-sha.txt").exists(), 10)
        # A trava foi solta: outro processo a toma agora. O supervisor apaga a marca antes de
        # soltar a trava (no mesmo `finally`), então espera um pouco em vez de tentar uma vez só.
        with update_lock(pc.base, wait_seconds=10) as taken:
            assert taken is True


def test_a_handover_waits_for_the_next_check_when_another_update_holds_the_lock(
    pc: HandoverPc,
) -> None:
    pc.fake(["exit /b 0"])
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        with held_by_another_process(pc.base):
            trigger_update(pc)
            assert wait_for(
                lambda: "outra atualizacao esta em andamento" in pc.supervisor_log(), 60
            ), pc.supervisor_log()
            # Nada foi iniciado, bloqueado, adiado nem trocado: o agente atual segue como estava.
            assert pc.handover_starts() == 0
            assert not (pc.runtime / "current.json").exists()
            assert not (pc.runtime / ".blocked-versions").exists()
            assert not (pc.runtime / ".deferred-versions").exists()
            assert pc.trial() is None
            assert (pc.runtime / "prepared.json").exists()
        assert pc.starts() == 1
