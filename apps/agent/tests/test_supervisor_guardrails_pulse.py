"""Supervisor `run-agent.ps1`: pulso do agente e confirmação da versão em prova."""

import time

import pytest

from .support import read_now
from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    CURRENT,
    POWERSHELL,
    Pc,
    heartbeat,
    pc_fixture,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_a_live_but_mute_agent_is_killed_and_restarted_and_the_reason_is_left_behind(
    pc: Pc,
) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    pc.alive.write_text("0", encoding="ascii")  # o agente escreveu uma vez ao subir e travou
    with pc.running():
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()
        kinds = {item["kind"] for item in pc.diagnostics()}
        assert "process.unresponsive" in kinds
        item = next(i for i in pc.diagnostics() if i["kind"] == "process.unresponsive")
        assert (item["severity"], item["component"]) == ("error", "supervisor")
        assert item["detail"].isascii()
        # O motivo fica para o agente novo ler ao subir: uma parada de propósito não é "queda".
        assert wait_for(lambda: read_now(pc.runtime / "stop-reason.txt") == "unresponsive", 10)
        assert "mudo" in pc.supervisor_log()


def test_an_agent_that_keeps_its_pulse_fresh_is_never_killed(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() >= 1, 30)
        time.sleep(8)
        assert pc.starts() == 1
        assert not any(i["kind"] == "process.unresponsive" for i in pc.diagnostics())
        assert not (pc.runtime / "stop-reason.txt").exists()


def test_the_supervisor_creates_the_pulse_file_before_the_agent_and_judges_a_silent_agent(
    pc: Pc,
) -> None:
    # O arquivo nasce no supervisor (com o disco cheio o agente só muda a data de um que já existe)
    # e um agente que nunca o toca é dado por mudo depois da carência.
    assert not pc.alive.exists()
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with pc.running():
        assert wait_for(pc.alive.exists, 30)
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()
        assert any(i["kind"] == "process.unresponsive" for i in pc.diagnostics())


def test_a_missing_pulse_file_for_longer_than_the_limit_is_silence_not_health(pc: Pc) -> None:
    # Disco cheio ou sem permissão antes de o arquivo existir: o supervisor não consegue criá-lo e o
    # agente também não. Antes, o contador zerava a cada volta e o travado nunca era reiniciado.
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with pc.running(UNIOVER_SUPERVISOR_TEST_NO_PULSE_FILE="1"):
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()
        assert not pc.alive.exists()
        assert any(i["kind"] == "process.unresponsive" for i in pc.diagnostics())


def test_an_agent_that_has_only_just_started_is_not_judged_before_the_grace_ends(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with pc.running(
        UNIOVER_SUPERVISOR_TEST_NO_PULSE_FILE="1", UNIOVER_SUPERVISOR_HANG_GRACE_SECONDS="30"
    ):
        assert wait_for(lambda: pc.starts() >= 1, 30)
        time.sleep(6)
        assert pc.starts() == 1


def test_a_version_in_proof_that_runs_long_enough_is_confirmed(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    trial = pc.runtime / "update-trial.txt"
    trial.write_text(CURRENT + "|0", encoding="ascii")
    with heartbeat(pc.alive), pc.running():
        # O diagnóstico é o último passo da confirmação. O prazo cobre uma partida lenta do
        # PowerShell (máquina carregada), que não é o que se prova aqui.
        diagnostics = pc.runtime / "diagnostics.jsonl"
        assert wait_for(
            lambda: "update.confirmed" in read_now(diagnostics, encoding="utf-8"), 100
        ), pc.supervisor_log()
        assert not trial.exists()
        assert "se confirmou" in pc.supervisor_log()


def test_a_version_in_proof_with_a_mute_pulse_is_not_confirmed(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    trial = pc.runtime / "update-trial.txt"
    trial.write_text(CURRENT + "|0", encoding="ascii")
    with pc.running():  # sem `last-alive`: nada prova que está bem
        # A segunda partida só vem depois de o supervisor dar o agente por mudo, ou seja, depois de
        # voltas em que o prazo da confirmação já tinha passado e ele podia ter confirmado.
        assert wait_for(lambda: pc.starts() >= 2, 100), pc.supervisor_log()
        assert trial.exists()
        assert not any(i["kind"] == "update.confirmed" for i in pc.diagnostics())
