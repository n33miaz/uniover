"""The latency report reads only the agent log and counts the right lines."""

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest

TOOL = Path(__file__).resolve().parents[1] / "tools" / "measure_control_latency.py"
DIRECT = "INFO uniover_agent.core.pc.direct: canal direto"


def load_tool() -> ModuleType:
    spec = importlib.util.spec_from_file_location("measure_control_latency", TOOL)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["measure_control_latency"] = module
    spec.loader.exec_module(module)
    return module


tool = load_tool()


def opened(at: str, seconds: str = "0.4", scopes: str = "tv") -> str:
    return f"2026-01-02 {at} {DIRECT} aberto (sessão s, escopos {scopes}, negociação {seconds} s)"


def closed(at: str, reason: str = "peer_hidden", scopes: str = "tv") -> str:
    return (
        f"2026-01-02 {at} {DIRECT} fechado (sessão s): motivo {reason}; escopos {scopes}; "
        "aberto por 3 s"
    )


def test_a_return_is_the_gap_without_the_negotiation() -> None:
    measured = tool.read_log(
        [
            opened("10:00:00,000"),
            closed("10:00:03,000"),
            opened("10:00:05,400"),
            closed("10:00:08,000"),
            opened("10:00:48,400"),
        ]
    )
    assert measured.reopened == pytest.approx([2.4, 40.4])
    assert measured.away == pytest.approx([2.0, 40.0])
    assert measured.covered(15) == 1
    assert measured.covered(60) == 2
    report = tool.report(measured, 15)
    assert "close to ready again, when hidden: n 2, p50 2400 ms, p95 40400 ms" in report
    assert "returns: 2, covered by 15 s: 1" in report


def test_other_closes_and_long_absences_are_not_returns() -> None:
    measured = tool.read_log(
        [
            closed("10:00:00,000", reason="peer_stopped"),
            opened("10:00:01,000"),
            closed("10:00:02,000", scopes="pc"),
            opened("10:00:03,000"),
            closed("10:00:04,000"),
            opened("10:30:00,000"),
        ]
    )
    assert measured.away == []
    assert measured.negotiation == pytest.approx([400, 400, 400])


def test_the_report_has_the_session_and_the_keys_and_no_private_data(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    log = tmp_path / "agent.log"
    log.write_text(
        "2026-01-02 10:00:00,000 INFO x: sessão da TV aberta em 1.60 s\n"
        "2026-01-02 10:00:01,000 INFO x: teclas da TV no último minuto: 4 (canal direto 4; ok 4) "
        "| ms ponta a ponta p50 2/p95 31/máx 31 | idade n/d\n"
        "a line without a date\n",
        encoding="utf-8",
    )
    assert tool.main([str(log)]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert "tv session: n 1, p50 1600 ms, p95 1600 ms" in lines
    assert "tv keys, p50 of each minute: n 1, p50 2 ms, p95 2 ms" in lines
    assert "tv keys, p95 of each minute: n 1, p50 31 ms, p95 31 ms" in lines
    assert "negotiation: no sample" in lines
