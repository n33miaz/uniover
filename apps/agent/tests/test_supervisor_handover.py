"""Supervisor `run-agent.ps1`: a passagem sem queda que termina com a versão nova no ar."""

import json
import time
from pathlib import Path

import pytest

from .support import read_now
from .support_supervisor_handover import MARK_FILE, NEW, READY, HandoverPc, trigger_update
from .support_supervisor_handover import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import POWERSHELL, heartbeat, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


# ---- a passagem sem queda ----


def test_the_new_version_takes_over_while_the_old_one_serves_and_nothing_restarts(
    pc: HandoverPc,
) -> None:
    pc.fake(
        [
            # A API a fez dona e fechou a antiga: a antiga sai com 0 e a nova segue de pé.
            'echo x>"%UNIOVER_TEST_OLDSTOP%"',
            f"echo {READY} >{MARK_FILE}",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%.alive"',
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
        ]
    )
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        asked_at = time.time()
        trigger_update(pc)
        assert wait_for(lambda: "versao nova no ar sem queda" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        # O prazo absoluto que o agente novo recebe: o do supervisor (60 s) menos a margem (10 s).
        deadline = float(Path(str(pc.launched) + ".deadline").read_text(encoding="ascii"))
        assert asked_at + 45 <= deadline <= asked_at + 90
        # O ponteiro: a nova em uso e a antiga (o layout de sempre) para voltar atrás.
        pointer = pc.pointer()
        assert pointer["current"] == {
            "sha": NEW,
            "app": f"app.staging\\{NEW}",
            "venv": f"runtime\\venv-{NEW}",
        }
        assert pointer["previous"] == {"sha": None, "app": "app", "venv": "runtime\\venv"}
        assert pc.trial() == f"{NEW}|0"
        assert not (pc.runtime / "prepared.json").exists()
        assert not (pc.runtime / "update-now").exists()
        # A nova subiu com a pasta e o ambiente dela, sem sync implícito e só do filho.
        assert pc.handover_starts() == 1
        launched = Path(str(pc.launched) + ".new").read_text(encoding="ascii").strip()
        assert launched.startswith(f"{pc.base / 'app.staging' / NEW}|{pc.runtime / f'venv-{NEW}'}|")
        assert launched.endswith(f"{NEW}")
        state = json.loads(pc.text("update-status.json"))
        assert state["outcome"] == "updated"
        log = pc.supervisor_log()
        assert "passagem sem queda" in log
        assert "versao nova no ar sem queda" in log
        # Sem reinício: o laço nunca subiu um segundo agente nem pediu o `exit 42`.
        time.sleep(4)
        assert pc.starts() == 1
        assert not (pc.runtime / "stop-reason.txt").exists()
        assert "versao nova instalada" not in log
        assert (pc.runtime / "supervisor-alive").exists()


def test_an_old_one_that_exits_normally_still_requires_the_new_ready_mark(
    pc: HandoverPc,
) -> None:
    # A antiga pode sair sozinha pelo 4410 antes de o supervisor observar a marca. Isto não basta:
    # sem `readyAt` a candidata não chegou a servir e não pode ganhar o ponteiro nem a prova.
    pc.fake(
        [
            'echo x>"%UNIOVER_TEST_OLDSTOP%"',
            ":alive",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%.alive"',
            "ping -n 2 127.0.0.1 > nul",
            "goto alive",
        ]
    )
    with (
        heartbeat(pc.alive),
        pc.running(
            UNIOVER_SUPERVISOR_HANDOVER_ASK_SECONDS="1",
            UNIOVER_SUPERVISOR_HANDOVER_EXIT_SECONDS="1",
            UNIOVER_SUPERVISOR_HANDOVER_MARGIN_SECONDS="1",
            **pc.environment(),
        ),
    ):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "nao assumiu" in pc.supervisor_log(), 60), pc.supervisor_log()
        assert not (pc.runtime / "current.json").exists()
        assert pc.trial() is None
        assert wait_for(lambda: NEW in read_now(pc.runtime / ".deferred-versions"), 10)
        assert wait_for(
            lambda: any(item["kind"] == "update.handover_failed" for item in pc.diagnostics()), 30
        ), pc.supervisor_log()
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()


def test_the_window_of_a_handover_is_measured_when_the_new_one_is_ready(pc: HandoverPc) -> None:
    # O ponteiro só muda com `readyAt` da própria passagem; a janela abre aí e fecha na volta
    # seguinte, medindo os três tempos (a marca de outra passagem não vale: outro código).
    pc.fake(
        [
            'echo x>"%UNIOVER_TEST_OLDSTOP%"',
            f"echo {READY} >{MARK_FILE}",
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
        ]
    )
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(
            lambda: any(item["kind"] == "update.window" for item in pc.diagnostics()), 90
        ), pc.supervisor_log()
        item = next(i for i in pc.diagnostics() if i["kind"] == "update.window")
        assert item["detail"].startswith("mode=handover sha=" + NEW[:12])
        for field in ("new_start_to_connected_s", "connected_to_ready_s"):
            assert field in item["detail"]
        assert item["detail"].isascii()
        # O supervisor grava o diagnóstico antes de apagar a janela (`Complete-UpdateWindow`): sob
        # carga o teste pode ver o diagnóstico entre as duas ações, então espera a remoção.
        window = pc.runtime / "update-window.json"
        assert wait_for(lambda: not window.exists(), 30), pc.supervisor_log()
        # Fechada uma vez só: a volta seguinte não mede de novo a mesma passagem.
        time.sleep(2)
        assert sum(i["kind"] == "update.window" for i in pc.diagnostics()) == 1
