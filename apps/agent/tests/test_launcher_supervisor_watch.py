"""O lançador vigia o supervisor: reinicia o mudo e poupa o que dá sinal ou dormiu com o PC."""

import time
from pathlib import Path

import pytest

from .support_supervisor_deadlines import counting_supervisor, run_launcher, starts, stop
from .test_launcher_recovery import POWERSHELL, folder
from .test_supervisor_guardrails import CURRENT, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_a_live_supervisor_that_gave_no_sign_for_too_long_is_restarted_by_the_launcher(
    tmp_path: Path,
) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        counting_supervisor(touches=False), encoding="ascii"
    )
    launcher = run_launcher(tmp_path, stale="4")
    try:
        assert wait_for(lambda: starts(tmp_path) >= 2, 90), (tmp_path / "UniOver" / "logs").exists()
        log = (base / "logs" / "supervisor.log").read_text(encoding="utf-8")
        assert "sem sinal" in log and "vou reinicia-lo" in log
        kinds = (base / "runtime" / "diagnostics.jsonl").read_text(encoding="utf-8")
        assert "supervisor.unresponsive" in kinds
    finally:
        stop(launcher)


def test_a_supervisor_that_keeps_its_pulse_is_never_restarted_by_the_launcher(
    tmp_path: Path,
) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (base / "runtime").mkdir()
    (app / "tools" / "run-agent.ps1").write_text(
        counting_supervisor(touches=True), encoding="ascii"
    )
    launcher = run_launcher(tmp_path, stale="10")
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        time.sleep(24)
        assert starts(tmp_path) == 1
    finally:
        stop(launcher)


def test_a_pc_that_slept_does_not_get_its_healthy_supervisor_killed(tmp_path: Path) -> None:
    # O relógio salta 100 s de uma vez (suspensão); o sinal do supervisor, que dormiu junto, parece
    # velho de 100 s contra um prazo de 4. Depois do salto o prazo recomeça: ninguém é reiniciado.
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (base / "runtime").mkdir()
    (app / "tools" / "run-agent.ps1").write_text(
        counting_supervisor(touches=True), encoding="ascii"
    )
    launcher = run_launcher(
        tmp_path, stale="4", extra={"UNIOVER_LAUNCHER_TEST_CLOCK_JUMP": "6:100"}
    )
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        log = base / "logs" / "supervisor.log"
        assert wait_for(lambda: log.exists() and "o relogio saltou" in log.read_text("utf-8"), 40)
        assert "o PC ficou suspenso 100 s" in log.read_text("utf-8")
        assert "sem rodar" not in log.read_text("utf-8")
        time.sleep(12)
        assert starts(tmp_path) == 1, "a suspensão do PC não é um supervisor travado"
    finally:
        stop(launcher)


def test_a_launcher_that_stood_still_says_so_instead_of_blaming_a_suspension(
    tmp_path: Path,
) -> None:
    # 12/11: sob pouca memória o lançador ficou até 290 s sem rodar e registrava "suspensão do PC",
    # que não houve. O relógio e o tempo acordado andam juntos: é parada do processo, não suspensão.
    # O prazo do supervisor (que esteve na mesma situação) recomeça igual.
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (base / "runtime").mkdir()
    (app / "tools" / "run-agent.ps1").write_text(
        counting_supervisor(touches=True), encoding="ascii"
    )
    launcher = run_launcher(tmp_path, stale="4", extra={"UNIOVER_LAUNCHER_TEST_STALL": "6:100"})
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        log = base / "logs" / "supervisor.log"
        assert wait_for(lambda: log.exists() and "sem rodar" in log.read_text("utf-8"), 40)
        text = log.read_text("utf-8")
        assert "sem suspensao do PC" in text
        assert "ficou suspenso" not in text
        assert "WARNING launcher: o relogio saltou" in text
        time.sleep(12)
        assert starts(tmp_path) == 1, "uma parada por memória não é um supervisor travado"
    finally:
        stop(launcher)


def test_after_a_suspension_a_supervisor_that_stays_silent_is_still_restarted(
    tmp_path: Path,
) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        counting_supervisor(touches=False), encoding="ascii"
    )
    launcher = run_launcher(
        tmp_path, stale="4", extra={"UNIOVER_LAUNCHER_TEST_CLOCK_JUMP": "1:100"}
    )
    try:
        assert wait_for(lambda: starts(tmp_path) >= 2, 90)
        assert "o relogio saltou" in (base / "logs" / "supervisor.log").read_text("utf-8")
    finally:
        stop(launcher)


def test_the_launcher_does_not_start_another_supervisor_while_the_old_one_will_not_die(
    tmp_path: Path,
) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        counting_supervisor(touches=False), encoding="ascii"
    )
    launcher = run_launcher(
        tmp_path,
        stale="3",
        extra={"UNIOVER_LAUNCHER_TEST_KILL_FAILS": "1", "UNIOVER_LAUNCHER_KILL_WAIT_MS": "500"},
    )
    try:
        log = base / "logs" / "supervisor.log"
        assert wait_for(
            lambda: log.exists() and "nao consegui encerrar o supervisor" in log.read_text("utf-8"),
            90,
        )
        time.sleep(8)
        assert starts(tmp_path) == 1, "outro supervisor subiu com o antigo ainda vivo"
    finally:
        stop(launcher)


def legacy_supervisor(*, with_pulse_code: bool) -> str:
    """Supervisor de mentira, mudo; o novo se reconhece por `Invoke-Bounded` no texto."""
    body = counting_supervisor(touches=False)
    return ("# Invoke-Bounded\n" if with_pulse_code else "# versao antiga\n") + body


def test_an_old_style_supervisor_gets_the_longer_limit_and_a_new_one_does_not(
    tmp_path: Path,
) -> None:
    # O supervisor anterior bloqueia em `uv sync`/`self-update` sem dar sinal por muitos minutos:
    # o prazo de 15 min do novo mataria uma atualização lenta e legítima, em ciclo.
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        legacy_supervisor(with_pulse_code=False), encoding="ascii"
    )
    launcher = run_launcher(
        tmp_path, stale="3", extra={"UNIOVER_LAUNCHER_LEGACY_STALE_SECONDS": "60"}
    )
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        time.sleep(14)
        assert starts(tmp_path) == 1, "o supervisor antigo foi morto cedo demais"
    finally:
        stop(launcher)


def test_a_new_style_supervisor_keeps_the_short_limit(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        legacy_supervisor(with_pulse_code=True), encoding="ascii"
    )
    launcher = run_launcher(
        tmp_path, stale="3", extra={"UNIOVER_LAUNCHER_LEGACY_STALE_SECONDS": "600"}
    )
    try:
        assert wait_for(lambda: starts(tmp_path) >= 2, 90)
    finally:
        stop(launcher)


def test_repeated_restarts_back_off_instead_of_looping_at_once(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        legacy_supervisor(with_pulse_code=True), encoding="ascii"
    )
    launcher = run_launcher(
        tmp_path, stale="2", extra={"UNIOVER_LAUNCHER_RESTART_BASE_SECONDS": "2"}
    )
    try:
        log = base / "logs" / "supervisor.log"

        def waits() -> list[str]:
            if not log.exists():
                return []
            return [
                line.split("novo supervisor em ")[1].split(" s")[0]
                for line in log.read_text("utf-8").splitlines()
                if "novo supervisor em" in line
            ]

        assert wait_for(lambda: len(waits()) >= 3, 120), waits()
        assert waits()[:3] == ["2", "4", "8"], "a espera tem de dobrar a cada reinício seguido"
    finally:
        stop(launcher)
