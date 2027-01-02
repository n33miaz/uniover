# ruff: noqa: E501 - scripts de PowerShell em texto
"""Os passos da atualização (sync, self-update, disco cheio): nenhum filho preso nem estado parado."""

from pathlib import Path

import pytest

from .support import read_now
from .support_supervisor_deadlines import (
    LAUNCHER_TOOLS,
    hung_children,
    new_marker,
    pc_fixture,  # noqa: F401 - fixture `pc`
    status,
    wait_for_outcome,
)
from .test_launcher_recovery import POWERSHELL
from .test_supervisor_guardrails import RUNNER, Pc, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def unlinked_child(marker: int, ready: Path) -> list[str]:
    """Linhas de um filho preso cujo neto perdeu o pai: `taskkill /T` não o alcança pela árvore."""
    return [
        f'cmd /c start "" /b ping -n {marker} 127.0.0.1 ^> nul',
        f'echo x>"{ready}"',
        "ping -n 300 127.0.0.1 > nul",
    ]


def test_the_free_disk_of_the_machine_running_the_tests_does_not_stop_an_update(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Um disco quase cheio no CI ou na máquina do desenvolvedor (abaixo do mínimo do supervisor) fazia
    # o supervisor recusar a atualização ("pouco espaço em disco") e o teste do prazo nunca via `updating`.
    monkeypatch.setenv("UNIOVER_SUPERVISOR_MIN_FREE_MB", "1")
    marker = new_marker()
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=[f"ping -n {marker} 127.0.0.1 > nul"],
    )
    with pc.running():
        assert wait_for(lambda: status(pc).get("outcome") == "updating", 40), pc.supervisor_log()
        assert "pouco espaco" not in pc.supervisor_log()
    # `running` só volta com o job do supervisor vazio: não há o que esperar.
    assert hung_children(marker) == 0, "o filho preso sobreviveu ao teste"


def test_the_harness_ends_a_child_that_the_process_tree_no_longer_shows(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    # `taskkill /T` mata a árvore que fotografou: um filho nascido logo depois da foto, ou de um pai que
    # já saiu, ficava vivo pelos seus 618 s e nenhuma espera de 30 s bastava.
    monkeypatch.setenv("UNIOVER_SUPERVISOR_MIN_FREE_MB", "1")
    marker = new_marker()
    ready = pc.bin.parent / "unlinked"
    pc.uv(["ping -n 300 127.0.0.1 > nul"], update_lines=unlinked_child(marker, ready))
    with pc.running():
        assert wait_for(ready.exists, 40), pc.supervisor_log()
        assert hung_children(marker) == 1
    assert hung_children(marker) == 0


def test_the_deadline_also_ends_a_child_that_the_process_tree_no_longer_shows(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_SUPERVISOR_MIN_FREE_MB", "1")
    marker = new_marker()
    ready = pc.bin.parent / "unlinked"
    pc.uv(["ping -n 300 127.0.0.1 > nul"], update_lines=unlinked_child(marker, ready))
    with pc.running(UNIOVER_SUPERVISOR_UPDATE_TIMEOUT_SECONDS="6"):
        wait_for_outcome(pc, "failed", 60)
        assert ready.exists()
        assert hung_children(marker) == 0, "um processo da atualização sobreviveu ao prazo"


def test_an_update_does_not_outlive_a_supervisor_that_dies_alone(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_SUPERVISOR_MIN_FREE_MB", "1")
    marker = new_marker()
    ready = pc.bin.parent / "unlinked"
    pc.uv(["ping -n 300 127.0.0.1 > nul"], update_lines=unlinked_child(marker, ready))
    with pc.running() as supervisor:
        assert wait_for(ready.exists, 40), pc.supervisor_log()
        assert hung_children(marker) == 1
        supervisor.kill()
        supervisor.wait(timeout=10)
        assert wait_for(lambda: hung_children(marker) == 0, 20), (
            "a atualização ficou sem supervisor"
        )


def test_an_update_that_exits_without_recording_a_result_never_stays_updating(pc: Pc) -> None:
    # `uv` falso que termina com 0 e nada grava (o Python não conseguiu escrever, disco cheio).
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with pc.running():
        finished = wait_for_outcome(pc, "failed", 40)
        assert "sem registrar o resultado" in str(finished.get("reason")), finished


def test_a_nearly_full_disk_skips_the_update_and_says_why_without_running_the_child(
    pc: Pc,
) -> None:
    ran = pc.bin.parent / "update-ran"
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=[f'echo x>"{ran}"', "exit /b 0"],
    )
    with pc.running(UNIOVER_SUPERVISOR_MIN_FREE_MB="999999999"):
        finished = wait_for_outcome(pc, "failed", 40)
        assert "pouco espaco em disco" in str(finished.get("reason")), finished
        assert wait_for(lambda: pc.starts() >= 1, 40), pc.supervisor_log()
        assert any(i["kind"] == "update.low_disk" for i in pc.diagnostics())
    assert not ran.exists(), "o filho de atualização rodou com o disco cheio"


def test_a_failed_sync_with_a_nearly_full_disk_keeps_the_environment_and_starts_the_agent(
    pc: Pc,
) -> None:
    venv = pc.runtime / "venv"
    (venv / "Scripts").mkdir(parents=True)
    (venv / "Scripts" / "python.exe").write_bytes(b"")
    (venv / "keep-me").write_text("x", encoding="ascii")
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        sync_lines=["echo sem espaco 1>&2", "exit /b 1"],
    )
    with pc.running(UNIOVER_SUPERVISOR_MIN_FREE_MB="999999999"):
        assert wait_for(lambda: pc.starts() >= 1, 40), pc.supervisor_log()
        assert "mantenho o ambiente Python" in pc.supervisor_log()
    assert (venv / "keep-me").exists(), "o ambiente foi apagado com o disco cheio"


def test_a_hung_sync_is_killed_at_its_deadline_and_the_supervisor_goes_on(pc: Pc) -> None:
    marker = new_marker()
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        sync_lines=[f"ping -n {marker} 127.0.0.1 > nul", "exit /b 0"],
    )
    with pc.running(UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="4"):
        assert wait_for(lambda: "uv sync falhou (passou de 4 s" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert wait_for(lambda: hung_children(marker) == 0, 20)
        assert (pc.runtime / "supervisor-alive").exists()


def test_an_update_killed_mid_swap_without_app_asks_the_launcher_to_restore_it(pc: Pc) -> None:
    marker = new_marker()
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=[f'rmdir /s /q "{pc.base / "app"}"', f"ping -n {marker} 127.0.0.1 > nul"],
    )
    with pc.running(UNIOVER_SUPERVISOR_UPDATE_TIMEOUT_SECONDS="6"):
        assert wait_for(lambda: "sumiu no meio da troca" in pc.supervisor_log(), 60), (
            pc.supervisor_log()
        )
        assert wait_for(lambda: read_now(pc.runtime / "stop-reason.txt") == "update", 10)
        assert wait_for(lambda: hung_children(marker) == 0, 20)


def test_the_supervisor_brings_the_launcher_in_the_fixed_folder_up_to_date(pc: Pc) -> None:
    old = (LAUNCHER_TOOLS / "launcher.ps1").read_text(encoding="ascii") + "\r\n# versao antiga\r\n"
    (pc.base / "launcher.ps1").write_bytes(old.encode("ascii"))
    (pc.base / "app" / "tools").mkdir()
    fresh = (LAUNCHER_TOOLS / "launcher.ps1").read_bytes()
    (pc.base / "app" / "tools" / "launcher.ps1").write_bytes(fresh)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    installed = pc.base / "launcher.ps1"

    def swapped() -> bool:
        # No instante da troca o Windows recusa a leitura por um momento.
        try:
            return installed.read_bytes() == fresh
        except OSError:
            return False

    with pc.running():
        assert wait_for(swapped, 30), pc.supervisor_log()


def test_the_outer_update_ceiling_is_above_every_inner_limit_and_below_the_stale_mark() -> None:
    # O teto externo (supervisor) nunca pode ser menor que a soma dos limites internos do
    # `self-update`, senão uma atualização lenta mas legítima é morta e recomeça do zero.
    import re  # noqa: PLC0415

    from uniover_agent.adapters import self_update as update  # noqa: PLC0415
    from uniover_agent.core.update_report import UPDATING_STALE_AFTER  # noqa: PLC0415

    script = RUNNER.read_text(encoding="utf-8")
    found = re.search(r"UNIOVER_SUPERVISOR_UPDATE_TIMEOUT_SECONDS'\s+(\d+)", script)
    assert found is not None
    ceiling = float(found.group(1))
    margin = 300.0
    assert ceiling >= update.WORST_CASE_SECONDS + margin
    assert ceiling < UPDATING_STALE_AFTER.total_seconds()
    # Os limites internos são os que quem executa de fato usa.
    assert update.run_uv_sync.__kwdefaults__ is not None
    assert update.run_uv_sync.__kwdefaults__["pause"] == update.SYNC_PAUSE_SECONDS
