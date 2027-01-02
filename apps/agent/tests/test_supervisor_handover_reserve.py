"""Supervisor `run-agent.ps1`: o caminho de reserva e a passagem ligada ou desligada."""

import json

import pytest

from .support import read_now
from .support_supervisor_handover import MARK_FILE, NEW, READY, HandoverPc, trigger_update
from .support_supervisor_handover import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import POWERSHELL, heartbeat, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_an_api_that_cannot_hand_over_sends_the_update_down_the_reserve_path(
    pc: HandoverPc,
) -> None:
    # Código 6: a API não sabe passar a conexão. A troca vira a de sempre: o ponteiro é gravado
    # (o `--apply` do `self-update`, que espera a TV parar), o agente é encerrado e o supervisor
    # reinicia com a versão nova.
    pointer_body = (
        '{"v":1,"current":{"sha":"' + NEW + '","app":"app.staging\\\\' + NEW + '",'
        '"venv":"runtime\\\\venv-' + NEW + '"},"previous":{"sha":null,"app":"app",'
        '"venv":"runtime\\\\venv"}}'
    )
    pc.fake(
        ["exit /b 6"],
        apply_lines=[
            f'echo {pointer_body} >"%LOCALAPPDATA%\\UniOver\\runtime\\current.json"',
            "exit /b 0",
        ],
    )
    # A detecção de agente mudo fica fora do caminho: se ela reinicia o agente antigo, a troca é
    # feita sem ele de pé e a passagem nem é tentada.
    with pc.running(**pc.environment(), UNIOVER_SUPERVISOR_HANG_LAPS="1000000") as supervisor:
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        # A saída do supervisor (42, para o lançador o reiniciar) é o fim da troca.
        assert wait_for(lambda: supervisor.poll() is not None, 50), pc.supervisor_log()
        assert supervisor.returncode == 42, pc.supervisor_log()
    log = pc.supervisor_log()
    assert "caminho de reserva" in log
    assert "versao nova instalada" in log
    assert pc.text("stop-reason.txt") == "update"
    assert pc.handover_starts() == 1
    assert json.loads(pc.text("update-window.json"))["mode"] == "restart"


@pytest.mark.parametrize("how", ["default", "env-off", "file-off"])
def test_with_the_handover_off_the_supervisor_never_starts_a_handover_process(
    pc: HandoverPc, how: str
) -> None:
    # `update_handover` desligada (o padrão): nem sobe `run --handover`. A troca é a de reserva:
    # ponteiro gravado por `self-update --apply` e reinício do agente.
    pointer_body = (
        '{"v":1,"current":{"sha":"' + NEW + '","app":"app.staging\\\\' + NEW + '",'
        '"venv":"runtime\\\\venv-' + NEW + '"},"previous":{"sha":null,"app":"app",'
        '"venv":"runtime\\\\venv"}}'
    )
    pc.fake(
        ["exit /b 0"],
        apply_lines=[
            f'echo {pointer_body} >"%LOCALAPPDATA%\\UniOver\\runtime\\current.json"',
            "exit /b 0",
        ],
    )
    environment = pc.environment()
    del environment["UNIOVER_UPDATE_HANDOVER"]
    if how == "env-off":
        environment["UNIOVER_UPDATE_HANDOVER"] = "0"
    if how == "file-off":
        (pc.base / "config").mkdir(exist_ok=True)
        (pc.base / "config" / "agent.toml").write_text(
            "update_handover = false\n", encoding="ascii"
        )
    with heartbeat(pc.alive), pc.running(**environment):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "versao nova instalada" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert pc.handover_starts() == 0
        assert "passagem sem queda" not in pc.supervisor_log()
        assert wait_for(lambda: read_now(pc.runtime / "stop-reason.txt") == "update", 10)


def test_the_handover_can_be_turned_on_in_the_config_file(pc: HandoverPc) -> None:
    pc.fake(
        [
            'echo x>"%UNIOVER_TEST_OLDSTOP%"',
            f"echo {READY} >{MARK_FILE}",
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
        ]
    )
    environment = pc.environment()
    del environment["UNIOVER_UPDATE_HANDOVER"]
    (pc.base / "config").mkdir(exist_ok=True)
    (pc.base / "config" / "agent.toml").write_text("update_handover = true\n", encoding="ascii")
    with heartbeat(pc.alive), pc.running(**environment):
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        trigger_update(pc)
        assert wait_for(lambda: "versao nova no ar sem queda" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert pc.handover_starts() == 1
