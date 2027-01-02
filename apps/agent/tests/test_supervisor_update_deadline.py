# ruff: noqa: E501 - scripts de PowerShell em texto
"""O prazo da atualização do supervisor, medido pelo relógio injetado e pelo pulso dele."""

import ctypes
import time
from ctypes import wintypes
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from . import support_supervisor_deadlines as deadlines
from . import test_supervisor_guardrails
from .support_supervisor_deadlines import pc_fixture  # noqa: F401 - fixture `pc`
from .test_launcher_recovery import POWERSHELL
from .test_supervisor_guardrails import Pc, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_the_status_survives_a_read_denied_while_the_supervisor_replaces_the_file(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    # O Windows nega a leitura que cai no instante da troca do arquivo.
    path = pc.runtime / "update-status.json"
    path.write_text('{"outcome": "failed", "reason": "x"}', encoding="utf-8")
    read_text = Path.read_text
    denials = [PermissionError(13, "acesso negado")]

    def denied_once(self: Path, *args: Any, **kwargs: Any) -> str:
        if self == path and denials:
            raise denials.pop()
        return read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", denied_once)
    assert deadlines.status(pc) == {"outcome": "failed", "reason": "x"}


def test_the_status_survives_a_missing_instant_while_the_temporary_file_is_in_place(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Sem `MoveFileEx`, o `Move-Item -Force` apaga o destino um instante antes de renomear o `.tmp`.
    path = pc.runtime / "update-status.json"
    tmp = pc.runtime / "update-status.json.tmp"
    path.write_text('{"outcome": "failed", "reason": "x"}', encoding="utf-8")
    tmp.write_text('{"outcome": "failed", "reason": "x"}', encoding="utf-8")
    read_text = Path.read_text
    gaps = [FileNotFoundError(2, "arquivo ausente durante a troca")]

    def missing_once(self: Path, *args: Any, **kwargs: Any) -> str:
        if self == path and gaps:
            raise gaps.pop()
        tmp.unlink(missing_ok=True)
        return read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", missing_once)
    assert deadlines.status(pc) == {"outcome": "failed", "reason": "x"}


def test_a_hung_update_child_is_killed_at_the_deadline_while_the_pulse_keeps_moving(
    pc: Pc,
) -> None:
    marker = deadlines.new_marker()
    skew_file = pc.bin.parent / "clock-skew.txt"
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=[f"ping -n {marker} 127.0.0.1 > nul", "exit /b 0"],
    )
    with pc.running(
        UNIOVER_SUPERVISOR_UPDATE_TIMEOUT_SECONDS="45",
        UNIOVER_SUPERVISOR_TEST_CLOCK_SKEW_FILE=str(skew_file),
    ) as supervisor:
        assert deadlines.wait_on_supervisor(
            pc, supervisor, lambda: deadlines.status(pc).get("outcome") == "updating"
        ), pc.supervisor_log()
        pulses: set[float] = set()
        finished: dict[str, object] = {}
        skew = 0
        skewed_at = 0.0

        def finished_after_a_pulse() -> bool:
            nonlocal finished, skew, skewed_at
            finished = deadlines.status(pc)
            if finished.get("outcome") not in (None, "updating"):
                return True
            seen = len(pulses)
            pulses.add(deadlines.pulse(pc))
            if len(pulses) >= 2 and len(pulses) > seen:
                # O relógio do prazo só avança depois de observar o pulso em movimento (uma máquina lenta
                # nunca esgota o prazo antes de o teste colher os batimentos) e em passos de 20 s, um por
                # volta do supervisor: o pulso novo prova que a volta anterior já leu o passo. Um salto de
                # uma vez só (45 s) somado a uma volta parada por carga passava de 60 s entre duas voltas, e o
                # supervisor tomava por suspensão do PC e alongava o prazo em vez de matar o filho.
                skew += 20
                deadlines.write_clock_skew(skew_file, skew)
                skewed_at = time.time()
            return False

        deadlines.wait_on_supervisor(pc, supervisor, finished_after_a_pulse)
        # O supervisor esperou o filho dando sinal de vida (o defeito era ficar mudo).
        assert len(pulses) >= 2, f"o sinal de vida parou durante a espera: {pulses}"
        assert finished.get("outcome") == "failed", (
            finished,
            pc.supervisor_log(),
            sorted(pulses),
            skewed_at,
        )
        assert "passou do prazo" in str(finished.get("reason")), finished
        assert wait_for(lambda: "passou de 45 s" in pc.supervisor_log(), 5)
        assert wait_for(
            lambda: any(i["kind"] == "update.timed_out" for i in pc.diagnostics()), 30
        ), pc.supervisor_log()
        # Seguiu a vida: o agente subiu depois do prazo, e o filho preso não ficou para trás.
        assert deadlines.wait_on_supervisor(pc, supervisor, lambda: pc.starts() >= 1), (
            pc.supervisor_log()
        )
        assert wait_for(lambda: deadlines.hung_children(marker) == 0, 30), (
            "o filho preso sobreviveu ao prazo"
        )


def test_a_hung_update_deadline_does_not_depend_on_the_clock_of_the_observer(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Máquina carregada, sem carga: o relógio de quem observa salta 61 s em cada etapa (a partida, o
    # primeiro batimento novo e a subida do agente), antes de o supervisor ter dado a volta esperada.
    ahead = 0.0
    jumped: set[str] = set()

    def jump(stage: str) -> None:
        nonlocal ahead
        if stage not in jumped:
            jumped.add(stage)
            ahead += 61

    real_monotonic = time.monotonic
    observer = SimpleNamespace(
        monotonic=lambda: real_monotonic() + ahead, sleep=time.sleep, time=time.time
    )
    real_status, real_pulse, real_starts = deadlines.status, deadlines.pulse, pc.starts
    first_pulse: list[float] = []

    def late_status(target: Pc) -> dict[str, object]:
        current = real_status(target)
        jump("partida")
        return current

    def late_pulse(target: Pc) -> float:
        value = real_pulse(target)
        first_pulse.append(value)
        if value != first_pulse[0]:
            jump("batimento")
        return value

    def late_starts() -> int:
        started = real_starts()
        jump("agente")
        return started

    monkeypatch.setattr(deadlines, "status", late_status)
    monkeypatch.setattr(deadlines, "pulse", late_pulse)
    monkeypatch.setattr(pc, "starts", late_starts)
    monkeypatch.setattr(deadlines, "time", observer)
    monkeypatch.setattr(test_supervisor_guardrails, "time", observer)
    test_a_hung_update_child_is_killed_at_the_deadline_while_the_pulse_keeps_moving(pc)
    assert jumped == {"partida", "batimento", "agente"}


def test_the_deadline_triggers_at_exact_equality_boundary(pc: Pc) -> None:
    # A comparação do prazo no supervisor é `$tick -ge $deadline` (maior ou igual).
    # O teste existente usa passos de 20 s com prazo de 45 s: cruza em 60 s, não na fronteira
    # exata de 45 s. Este teste avança o relógio injetado em passos de 10 s até atingir
    # exatamente o prazo de 50 s, verificando que o timeout dispara na fronteira de igualdade.
    marker = deadlines.new_marker()
    skew_file = pc.bin.parent / "clock-skew.txt"
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=[f"ping -n {marker} 127.0.0.1 > nul", "exit /b 0"],
    )
    with pc.running(
        UNIOVER_SUPERVISOR_UPDATE_TIMEOUT_SECONDS="50",
        UNIOVER_SUPERVISOR_TEST_CLOCK_SKEW_FILE=str(skew_file),
    ) as supervisor:
        assert deadlines.wait_on_supervisor(
            pc, supervisor, lambda: deadlines.status(pc).get("outcome") == "updating"
        ), pc.supervisor_log()
        pulses: set[float] = set()
        finished: dict[str, object] = {}
        skew = 0

        def finished_at_exact_boundary() -> bool:
            nonlocal finished, skew
            finished = deadlines.status(pc)
            if finished.get("outcome") not in (None, "updating"):
                return True
            seen = len(pulses)
            pulses.add(deadlines.pulse(pc))
            # Avança 10 s por pulso: 0, 10, 20, 30, 40, 50 (fronteira exata).
            if len(pulses) >= 2 and len(pulses) > seen and skew < 50:
                skew += 10
                deadlines.write_clock_skew(skew_file, skew)
            return False

        deadlines.wait_on_supervisor(pc, supervisor, finished_at_exact_boundary)
        # O timeout deve disparar exatamente em skew == 50 (a fronteira de igualdade).
        assert finished.get("outcome") == "failed", (finished, pc.supervisor_log())
        assert "passou do prazo" in str(finished.get("reason")), finished
        assert wait_for(lambda: "passou de 50 s" in pc.supervisor_log(), 5)
        assert wait_for(
            lambda: any(i["kind"] == "update.timed_out" for i in pc.diagnostics()), 30
        ), pc.supervisor_log()
        # O filho preso é morto no prazo exato.
        assert wait_for(lambda: deadlines.hung_children(marker) == 0, 30), (
            "o filho preso sobreviveu ao prazo"
        )


def test_the_clock_skew_waits_for_the_supervisor_to_finish_reading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "clock-skew.txt"
    path.write_text("20", encoding="ascii")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.restype = wintypes.HANDLE
    # GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING: como o `File.ReadAllText` do supervisor.
    reader = kernel.CreateFileW(str(path), 0x80000000, 1, None, 3, 0, None)
    assert reader != wintypes.HANDLE(-1).value
    held = [wintypes.HANDLE(reader)]

    def close_reader(_seconds: float = 0) -> None:
        while held:
            kernel.CloseHandle(held.pop())

    monkeypatch.setattr(
        deadlines, "time", SimpleNamespace(monotonic=time.monotonic, sleep=close_reader)
    )
    try:
        deadlines.write_clock_skew(path, 40)
        assert not held, "a escrita não encontrou o arquivo em leitura"
    finally:
        close_reader()
    assert path.read_text(encoding="ascii") == "40"


def test_a_hung_update_deadline_survives_a_transient_empty_read_and_a_stalled_observer(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Reprodução sem depender de carga real: o processo de teste atrasa 9 s após ver `updating` e
    # uma leitura intermediária volta vazia; o laço ainda colhe os pulsos e lê o desfecho certo.
    real_pulse = deadlines.pulse
    real_status = deadlines.status
    stalled = False
    emptied = False

    def slow_first_pulse(target: Pc) -> float:
        nonlocal stalled
        value = real_pulse(target)
        if not stalled:
            stalled = True
            time.sleep(9)
        return value

    def status_with_one_blip(target: Pc) -> dict[str, object]:
        nonlocal emptied
        current = real_status(target)
        if stalled and not emptied and current.get("outcome") == "updating":
            emptied = True
            return {}
        return current

    monkeypatch.setattr(deadlines, "pulse", slow_first_pulse)
    monkeypatch.setattr(deadlines, "status", status_with_one_blip)
    test_a_hung_update_child_is_killed_at_the_deadline_while_the_pulse_keeps_moving(pc)
