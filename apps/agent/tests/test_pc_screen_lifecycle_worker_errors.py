"""PC screen worker error tests."""

import asyncio
import logging
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters.pc_screen_process import (
    ScreenProcess,
    ScreenWorkerError,
    ScreenWorkerInitError,
    ScreenWorkerRefusedError,
    ScreenWorkerSyntaxError,
)

from .support_pc_screen_lifecycle import FakeSubprocess, patch_worker_process


async def test_screen_process_raises_syntax_error_and_records_diagnostic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(
        stdout_lines=[b'{"error": "SDP com formato invalido", "code": "sdp_syntax"}\n']
    )

    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))
    with pytest.raises(ScreenWorkerSyntaxError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "sdp_syntax"
    assert records == [("pc.screen_error", "warn", "ScreenWorkerError: sdp_syntax")]


async def test_screen_process_raises_refused_error_on_invalid_offer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(
        stdout_lines=[b'{"error": "Oferta recusada pelo worker", "code": "invalid_offer"}\n']
    )

    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))
    with pytest.raises(ScreenWorkerRefusedError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "invalid_offer"
    assert records == [("pc.screen_error", "warn", "ScreenWorkerError: invalid_offer")]


async def test_screen_process_reports_unknown_on_premature_exit_with_stderr(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(
        stdout_lines=[],
        stderr_lines=[b"ImportError: texto reservado\n"],
        returncode=1,
    )

    async def fake_exec(*_args: Any, **kwargs: Any) -> FakeSubprocess:
        assert kwargs["stderr"] == asyncio.subprocess.DEVNULL
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))
    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "unknown"
    assert records == [("pc.screen_error", "warn", "ScreenWorkerError: unknown")]
    assert caplog.records[-1].__dict__["worker_diagnostic"] == {"code": "unknown"}
    assert "texto reservado" not in caplog.text


async def test_screen_process_raises_init_error_on_structured_dpi_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(
        stdout_lines=[b'{"error": "Falha de DPI", "code": "dpi_failed"}\n'],
        returncode=1,
    )

    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess()
    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "dpi_failed"


async def test_screen_process_filters_unknown_code_and_invalid_metadata(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(
        stdout_lines=[
            b'{"error":"mensagem reservada","code":"bilhete reservado",'
            b'"exception_type":"mensagem reservada","file":"C:/privado/captura.py",'
            b'"line":"trecho reservado"}\n',
        ],
        returncode=1,
    )
    patch_worker_process(monkeypatch, fake_proc)
    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))

    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "unknown"
    assert records == [("pc.screen_error", "warn", "ScreenWorkerError: unknown")]
    assert caplog.records[-1].__dict__["worker_diagnostic"] == {"code": "unknown"}
    for text in ("reservad", "C:/privado/captura.py"):
        assert text not in str(exc_info.value)
        assert text not in caplog.text


async def test_screen_process_raises_syntax_error_on_malformed_stdout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(stdout_lines=[b"resposta-invalida-sem-json\n"])

    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess()
    with pytest.raises(ScreenWorkerSyntaxError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "syntax_error"


async def test_screen_process_captures_error_event_during_stream_and_raises_on_wait(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(
        stdout_lines=[
            b'{"sdp": "resposta-sdp"}\n',
            b'{"k":"error","code":"capture_error","error":"mensagem reservada",'
            b'"exception_type":"RuntimeError","file":"capture.py","line":"42"}\n',
        ]
    )

    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))
    sdp = await process.accept_offer("sdp", "token", 10, 60)
    assert sdp == "resposta-sdp"

    await asyncio.sleep(0.02)

    with pytest.raises(ScreenWorkerError) as exc_info:
        await process.wait()

    assert exc_info.value.code == "capture_error"
    assert records == [
        (
            "pc.screen_error",
            "warn",
            "ScreenWorkerError: capture_error exception_type=RuntimeError file=capture.py line=42",
        ),
    ]
    (warning,) = caplog.records
    assert warning.levelno == logging.WARNING
    assert warning.__dict__["worker_diagnostic"] == {
        "code": "capture_error",
        "exception_type": "RuntimeError",
        "file": "capture.py",
        "line": 42,
    }
    assert warning.exc_info is None
    assert "mensagem reservada" not in caplog.text
    assert "mensagem reservada" not in str(exc_info.value)


async def test_screen_process_wait_raises_error_on_nonzero_exit_code(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(
        stdout_lines=[b'{"sdp": "resposta-sdp"}\n'],
        stderr_lines=[b"Falha de sintaxe no modulo: SyntaxError\n"],
        returncode=2,
    )

    async def fake_exec(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", fake_exec)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_screen_process.ScreenJob",
        lambda _pid: SimpleNamespace(close=lambda: None),
    )

    process = ScreenProcess()
    await process.accept_offer("sdp", "token", 10, 60)
    await asyncio.sleep(0.02)

    with pytest.raises(ScreenWorkerError) as exc_info:
        await process.wait()

    assert exc_info.value.code == "unknown"
