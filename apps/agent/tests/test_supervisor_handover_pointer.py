"""Supervisor `run-agent.ps1`: o ponteiro da versão em uso, volta atrás e identidade repetida."""

import json
from pathlib import Path

import pytest

from .support import SUPERVISOR_ROLLBACK_LOG, read_now
from .support_supervisor_handover import NEW, HandoverPc
from .support_supervisor_handover import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import CURRENT, POWERSHELL, heartbeat, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


# ---- o ponteiro manda na versão em uso ----


def test_the_agent_starts_from_the_folder_and_environment_the_pointer_names(
    pc: HandoverPc,
) -> None:
    pc.fake(["exit /b 0"])
    pc.stage(NEW)
    pc.write_pointer(NEW)
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        assert wait_for(pc.launched.exists, 10)
        text = pc.launched.read_text(encoding="ascii").strip()
        staged = pc.base / "app.staging" / NEW
        assert text == f"{staged}|{pc.runtime / f'venv-{NEW}'}|{staged}"


def test_an_incomplete_current_version_falls_back_to_the_previous_one_and_says_so(
    pc: HandoverPc,
) -> None:
    pc.fake(["exit /b 0"])
    pc.stage(NEW)
    (pc.base / "app.staging" / NEW / "tools" / "run-agent.ps1").unlink()  # incompleta
    pc.write_pointer(NEW, with_legacy_previous=True)
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        assert wait_for(pc.launched.exists, 10)
        assert pc.launched.read_text(encoding="ascii").startswith(str(pc.base / "app") + "|")
        assert any(i["kind"] == "update.pointer_unusable" for i in pc.diagnostics())


@pytest.mark.parametrize("text", ["", "isto nao e json", '{"v":1}'])
def test_an_unreadable_pointer_means_the_layout_from_before(pc: HandoverPc, text: str) -> None:
    pc.fake(["exit /b 0"])
    (pc.runtime / "current.json").write_text(text, encoding="ascii")
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        assert wait_for(pc.launched.exists, 10)
        assert pc.launched.read_text(encoding="ascii").startswith(
            f"{pc.base / 'app'}|{pc.runtime / 'venv'}|"
        )


def test_a_pointer_with_a_path_outside_the_installation_is_ignored(pc: HandoverPc) -> None:
    pc.fake(["exit /b 0"])
    outside = pc.base.parent / "fora"
    (outside / "tools").mkdir(parents=True)
    (outside / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    (outside / "tools" / "run-agent.ps1").write_text("# fora\n", encoding="ascii")
    body = {"v": 1, "current": {"sha": NEW, "app": "..\\fora", "venv": "runtime\\venv"}}
    (pc.runtime / "current.json").write_text(json.dumps(body), encoding="ascii")
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        assert wait_for(pc.launched.exists, 10)
        assert pc.launched.read_text(encoding="ascii").startswith(f"{pc.base / 'app'}|")


# ---- volta atrás com o ponteiro ----


def test_a_version_that_keeps_falling_in_proof_goes_back_by_rewriting_the_pointer(
    pc: HandoverPc,
) -> None:
    # Cai ao subir (sem passagem): três quedas em prova voltam para a anterior (o layout de sempre),
    # que fica intacta, e bloqueiam a que caiu. Nada é movido nem apagado.
    pc.fake(["exit /b 0"])
    pc.stage(NEW)
    pc.write_pointer(NEW, with_legacy_previous=True)
    (pc.runtime / "update-trial.txt").write_text(NEW + "|0", encoding="ascii")
    # O agente novo (que o supervisor sobe por `run` comum) cai logo; o da `app` de sempre fica.
    lines = (pc.bin / "uv.cmd").read_text(encoding="ascii")
    lines = lines.replace(
        'echo x>>"%UNIOVER_TEST_AGENTS%"',
        'echo x>>"%UNIOVER_TEST_AGENTS%"\r\n'
        'echo %UNIOVER_APP_DIR%|findstr /i /c:"app.staging" > nul && exit /b 3',
        1,
    )
    (pc.bin / "uv.cmd").write_text(lines, encoding="ascii")
    with pc.running(**pc.environment()) as supervisor:
        blocked = pc.runtime / ".blocked-versions"
        assert wait_for(lambda: NEW in read_now(blocked), 300), pc.supervisor_log()
        assert wait_for(lambda: pc.pointer_app() == "app", 20)
        assert wait_for(lambda: pc.trial() is None, 30), pc.supervisor_log()
        assert (pc.base / "app.staging" / NEW).is_dir()
        # O ponteiro é regravado antes do estado e do registro: espera os dois.
        assert wait_for(lambda: pc.state().get("outcome") == "rolled_back", 30), pc.supervisor_log()
        state = pc.state()
        assert state["blockedSha"] == NEW
        assert wait_for(lambda: SUPERVISOR_ROLLBACK_LOG in pc.supervisor_log(), 10)
        assert wait_for(
            lambda: any(i["kind"] == "update.rolled_back" for i in pc.diagnostics()), 10
        )
        # Este supervisor é o da versão recusada: sai com 42 e o lançador abre o da anterior, que
        # sobe o agente. Ficando, um defeito no script dele deixaria o PC sem agente.
        assert supervisor.wait(timeout=60) == 42
        assert pc.starts() == 3


def test_the_owner_asking_to_go_back_rewrites_the_pointer_and_restarts(pc: HandoverPc) -> None:
    pc.fake(["exit /b 0"])
    pc.stage(NEW)
    pc.write_pointer(NEW, with_legacy_previous=True)
    with heartbeat(pc.alive), pc.running(**pc.environment()):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        (pc.runtime / "rollback-now").write_text("", encoding="ascii")
        assert wait_for(lambda: pc.pointer_app() == "app", 60), pc.supervisor_log()
        blocked = pc.runtime / ".blocked-versions"
        assert wait_for(lambda: NEW in read_now(blocked), 10)
        assert wait_for(lambda: read_now(pc.runtime / "stop-reason.txt") == "rollback", 10)


# ---- agente que sai por disputa de identidade (codigo 7) ----


def test_an_agent_that_leaves_over_a_duplicate_identity_is_not_a_fall_of_the_version(
    tmp_path: Path,
) -> None:
    # O agente viu outro com a mesma identidade tomar a conexão duas vezes e saiu (código 7). Não
    # é queda da versão: não conta contra a prova (três quedas voltariam e BLOQUEARIAM uma versão
    # boa), não vira `process.exited` e a espera é a calma, sem laço de reinícios.
    pc = HandoverPc(tmp_path)
    pc.uv(["exit /b 7"])
    pc.write_trial_for_current()
    with pc.running(UNIOVER_SUPERVISOR_OWNED_WAIT_SECONDS="1", **pc.environment()):
        assert wait_for(lambda: pc.starts() >= 4, 120), pc.supervisor_log()
        assert wait_for(lambda: "mesma identidade" in pc.supervisor_log(), 10)
        assert pc.trial() == f"{CURRENT}|0"
        assert not (pc.runtime / ".blocked-versions").exists()
        assert not any(i["kind"] == "process.exited" for i in pc.diagnostics())
        assert (pc.base / "app" / ".version").read_text(encoding="ascii").strip() == CURRENT
