"""Supervisor `run-agent.ps1`: a saída ou a derrubada do agente antigo depois de a nova conectar."""

import re
import time
from pathlib import Path

import pytest

from .support import read_now
from .support_supervisor_handover import (
    CONNECTED,
    MARK_FILE,
    NEW,
    READY,
    HandoverPc,
    trigger_update,
)
from .support_supervisor_handover import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import POWERSHELL, heartbeat, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_the_old_one_is_stopped_when_the_new_one_connected_and_then_takes_over(
    pc: HandoverPc,
) -> None:
    # A nova conectou (a API confirmou: ela já a promoveu e mandou a antiga sair, que não reconecta)
    # mas a antiga não saiu no prazo: quem tem de servir é a nova, então a ANTIGA é derrubada. A
    # nova pega a trava, vira a dona e o ponteiro muda; matar a nova deixaria o PC sem agente.
    pc.fake(
        [
            f"echo {CONNECTED} >{MARK_FILE}",
            "ping -n 7 127.0.0.1 > nul",
            f"echo {READY} >{MARK_FILE}",
            ":alive",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%.alive"',
            "ping -n 2 127.0.0.1 > nul",
            "goto alive",
        ]
    )
    alive = Path(str(pc.handovers) + ".alive")
    with (
        heartbeat(pc.alive),
        pc.running(
            UNIOVER_SUPERVISOR_HANDOVER_SECONDS="20",
            UNIOVER_SUPERVISOR_HANDOVER_ASK_SECONDS="1",
            UNIOVER_SUPERVISOR_HANDOVER_EXIT_SECONDS="2",
            **pc.environment(),
        ),
    ):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "antiga foi derrubada" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        # Antes de derrubar, o supervisor pediu a saída ordenada (esta antiga não a conhece).
        assert "pedi a saida ordenada" in pc.supervisor_log()
        assert "nao saiu 1 s depois" in pc.supervisor_log()
        assert wait_for(lambda: "versao nova no ar sem queda" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert pc.pointer()["current"]["sha"] == NEW
        assert not (pc.runtime / ".blocked-versions").exists()
        assert not (pc.runtime / ".deferred-versions").exists()
        assert wait_for(
            lambda: any(i["kind"] == "update.handover_forced" for i in pc.diagnostics()), 10
        )
        # A nova segue de pé (é o agente agora) e a antiga não voltou: um só agente antigo lançado.
        size = alive.stat().st_size
        time.sleep(3)
        assert alive.stat().st_size > size
        assert pc.starts() == 1


def test_the_old_one_is_asked_to_leave_in_an_orderly_way_before_anything_is_stopped(
    pc: HandoverPc,
) -> None:
    # A nova conectou (a API a promoveu) e a antiga segue de pé: passado o tempo de a API a
    # mandar sair, o supervisor pede a saída ordenada, a antiga a atende e a passagem termina sem
    # derrubar ninguém. O pedido leva o código da passagem e some no fim.
    pc.fake(
        [
            f"echo {CONNECTED} >{MARK_FILE}",
            "ping -n 6 127.0.0.1 > nul",
            f"echo {READY} >{MARK_FILE}",
            ":alive",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%.alive"',
            "ping -n 2 127.0.0.1 > nul",
            "goto alive",
        ],
        old_obeys_exit_request=True,
    )
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "versao nova no ar sem queda" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        log = pc.supervisor_log()
        assert "pedi a saida ordenada" in log
        assert "nao saiu 4 s" in log
        assert "antiga foi derrubada" not in log
        assert pc.pointer()["current"]["sha"] == NEW
        # O finally remove os pedidos depois do log de sucesso da passagem.
        assert wait_for(lambda: not (pc.runtime / "handover-exit").exists(), 30), (
            pc.supervisor_log()
        )
        assert not (pc.runtime / "handover-exit.tmp").exists()
        # O que a antiga leu: prefixo e código de 32 hexadecimais, sem quebra de linha.
        request = Path(str(pc.launched) + ".exitreq").read_text(encoding="ascii")
        assert re.fullmatch(r"handover-exit:[0-9a-f]{32}", request)
        assert not any(i["kind"] == "update.handover_forced" for i in pc.diagnostics())
        assert not (pc.runtime / ".blocked-versions").exists()
        assert not (pc.runtime / ".deferred-versions").exists()
        # Um só agente antigo foi lançado e ninguém o reiniciou.
        time.sleep(3)
        assert pc.starts() == 1


def test_the_request_to_leave_also_comes_before_the_stop_when_the_deadline_passes(
    pc: HandoverPc,
) -> None:
    # O prazo da passagem acaba antes do tempo de espera comum: o pedido sai nessa hora e a antiga
    # tem `HANDOVER_EXIT_SECONDS` para atendê-lo.
    pc.fake(
        [
            f"echo {CONNECTED} >{MARK_FILE}",
            "ping -n 6 127.0.0.1 > nul",
            f"echo {READY} >{MARK_FILE}",
            ":alive",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%.alive"',
            "ping -n 2 127.0.0.1 > nul",
            "goto alive",
        ],
        old_obeys_exit_request=True,
    )
    with (
        heartbeat(pc.alive),
        pc.running(
            UNIOVER_SUPERVISOR_HANDOVER_SECONDS="3",
            UNIOVER_SUPERVISOR_HANDOVER_EXIT_SECONDS="20",
            **pc.environment(),
        ),
    ):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "versao nova no ar sem queda" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        log = pc.supervisor_log()
        assert "a antiga saiu de forma ordenada" in log
        assert "antiga foi derrubada" not in log
        assert not any(i["kind"] == "update.handover_forced" for i in pc.diagnostics())
        assert pc.pointer()["current"]["sha"] == NEW
        assert wait_for(lambda: not (pc.runtime / "handover-exit").exists(), 30), (
            pc.supervisor_log()
        )


def test_an_exit_request_left_by_a_dead_supervisor_is_dropped_on_start(pc: HandoverPc) -> None:
    pc.fake(["exit /b 0"])
    (pc.runtime / "handover-exit").write_text("a" * 32, encoding="ascii")
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        assert not (pc.runtime / "handover-exit").exists()


def test_a_new_one_that_connected_but_never_takes_over_is_stopped_and_deferred(
    pc: HandoverPc,
) -> None:
    # Derrubada a antiga, a nova não vira a dona a tempo: nada mais a segura. O agente reinicia pela
    # versão em uso e a versão fica adiada (não é bloqueada: o defeito pode ser do PC).
    pc.fake(
        [
            f"echo {CONNECTED} >{MARK_FILE}",
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
        ]
    )
    with (
        heartbeat(pc.alive),
        pc.running(
            UNIOVER_SUPERVISOR_HANDOVER_SECONDS="3",
            UNIOVER_SUPERVISOR_HANDOVER_EXIT_SECONDS="2",
            UNIOVER_SUPERVISOR_HANDOVER_MARGIN_SECONDS="1",
            **pc.environment(),
        ),
    ):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "nao assumiu" in pc.supervisor_log(), 60), pc.supervisor_log()
        deferred = pc.runtime / ".deferred-versions"
        assert wait_for(lambda: NEW in read_now(deferred), 10)
        assert not (pc.runtime / ".blocked-versions").exists()
        assert not (pc.runtime / "current.json").exists()
        assert pc.trial() is None
        # A antiga foi derrubada e o laço sobe o agente de novo pela versão em uso.
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()


def test_a_new_one_that_exits_after_connecting_gets_the_old_one_stopped_and_the_agent_restarted(
    pc: HandoverPc,
) -> None:
    # A nova conectou (a antiga já foi mandada sair e não reconecta) e cai com 5: só o reinício pela
    # versão em uso recoloca um agente no ar, e isso acontece na hora (não em minutos).
    pc.fake([f"echo {CONNECTED} >{MARK_FILE}", "ping -n 2 127.0.0.1 > nul", "exit /b 5"])
    with (
        heartbeat(pc.alive),
        pc.running(UNIOVER_SUPERVISOR_HANDOVER_OLD_GRACE_SECONDS="2", **pc.environment()),
    ):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(
            lambda: "o agente reinicia pela versao em uso" in pc.supervisor_log(), 60
        ), pc.supervisor_log()
        deferred = pc.runtime / ".deferred-versions"
        assert wait_for(lambda: NEW in read_now(deferred), 10)
        assert not (pc.runtime / ".blocked-versions").exists()
        assert wait_for(lambda: pc.starts() >= 2, 30), pc.supervisor_log()
        assert not (pc.runtime / "current.json").exists()
