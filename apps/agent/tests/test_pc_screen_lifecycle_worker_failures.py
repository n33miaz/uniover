"""PC screen worker lifecycle failure tests."""

import asyncio
from dataclasses import replace
from typing import Any

import pytest

from uniover_agent.adapters.pc_screen_process import (
    ScreenProcess,
    ScreenWorkerError,
    ScreenWorkerInitError,
    ScreenWorkerSyntaxError,
)
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct_types import DirectRefused, DirectSettings

from .support_pc_direct import SESSION, Lab, _Approvals, settle
from .support_pc_screen_lifecycle import (
    _DEVICE,
    _SCREEN,
    FakeScreen,
    FakeSubprocess,
    offer,
    patch_worker_process,
)
from .support_pc_screen_lifecycle import measurement as measurement  # noqa: PLC0414 - fixture


async def test_lifecycle_handles_screen_worker_typed_error_and_preserves_parent(
    measurement: tuple[Lab, FakeScreen], monkeypatch: pytest.MonkeyPatch
) -> None:
    lab, screen = measurement
    parent = await lab.open_authenticated(device_id=_DEVICE, clock=False)

    async def failing_accept(
        _sdp: str, _token: str, _ttl: int, _lifetime: int, *, viewing: object = None
    ) -> str:
        raise ScreenWorkerSyntaxError("Falha de sintaxe na oferta.", code="sdp_syntax")

    monkeypatch.setattr(screen, "accept_offer", failing_accept)

    with pytest.raises(DirectRefused):
        await offer(lab)

    assert lab.peer is parent and lab.service.authenticated


@pytest.mark.parametrize("failure", ["write", "drain", "stopped"])
async def test_screen_process_reports_pipe_failure_during_offer(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, failure: str
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(
        stdout_lines=[b'{"error":"texto reservado","code":"dpi_failed"}\n']
        if failure == "write"
        else None,
        stderr_lines=[b"DPI: texto reservado\n"],
        returncode=1,
    )
    patch_worker_process(monkeypatch, fake_proc)
    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))

    def fail_write(_data: bytes) -> None:
        raise BrokenPipeError

    async def fail_drain() -> None:
        if failure == "stopped":
            process.stop()
            raise ConnectionResetError
        raise OSError

    if failure == "write":
        monkeypatch.setattr(fake_proc.stdin, "write", fail_write)
    else:
        monkeypatch.setattr(fake_proc.stdin, "drain", fail_drain)

    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)
    await process.wait()

    assert fake_proc.terminated and fake_proc.stdin.closed
    assert "texto reservado" not in caplog.text
    if failure == "stopped":
        assert exc_info.value.code == "closed"
        assert records == []
        assert caplog.records == []
    else:
        code = "dpi_failed" if failure == "write" else "unknown"
        assert exc_info.value.code == code
        assert records == [("pc.screen_error", "warn", f"ScreenWorkerError: {code}")]


@pytest.mark.parametrize(
    ("returncode", "stopped", "code"),
    [(None, False, "init_failed"), (1, False, "unknown"), (1, True, "closed")],
)
async def test_screen_process_reports_job_attachment_failure(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    returncode: int | None,
    stopped: bool,
    code: str,
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(stderr_lines=[b"DPI: texto reservado\n"], returncode=returncode)
    patch_worker_process(monkeypatch, fake_proc)
    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))

    def fail_job(_pid: int) -> None:
        if stopped:
            process.stop()
        raise OSError

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.ScreenJob", fail_job)

    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)
    await process.wait()

    assert exc_info.value.code == code
    assert fake_proc.terminated and fake_proc.stdin.closed
    assert fake_proc.stdin.written == []
    assert "texto reservado" not in caplog.text
    assert records == (
        [] if stopped else [("pc.screen_error", "warn", f"ScreenWorkerError: {code}")]
    )
    if stopped:
        assert caplog.records == []


async def test_screen_process_stop_right_after_answer_does_not_leak_cancellation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    patch_worker_process(monkeypatch, FakeSubprocess(stdout_lines=[b'{"sdp": "resposta-sdp"}\n']))
    process = ScreenProcess()
    await process.accept_offer("sdp", "token", 10, 60)

    # Sem ceder o laço: a leitura do stdout ainda não começou quando é cancelada.
    process.stop()
    await process.wait()


async def test_screen_process_stop_during_startup_is_not_recorded_as_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    records: list[tuple[str, str, str]] = []
    fake_proc = FakeSubprocess(returncode=1)
    patch_worker_process(monkeypatch, fake_proc)
    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))

    async def stopped_while_reading() -> bytes:
        process.stop()
        return b""

    monkeypatch.setattr(fake_proc.stdout, "readline", stopped_while_reading)

    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "closed"
    assert records == []


async def test_screen_process_stop_during_spawn_is_not_recorded_as_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    records: list[tuple[str, str, str]] = []
    process = ScreenProcess(record=lambda cat, lvl, msg: records.append((cat, lvl, msg)))
    fake_proc = FakeSubprocess()

    async def exec_stopped_worker(*_args: Any, **_kwargs: Any) -> FakeSubprocess:
        process.stop()
        return fake_proc

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_process.exec_hidden", exec_stopped_worker)
    with pytest.raises(ScreenWorkerInitError) as exc_info:
        await process.accept_offer("sdp", "token", 10, 60)

    assert exc_info.value.code == "closed"
    assert fake_proc.terminated
    assert records == []


@pytest.mark.parametrize("trigger", ["deadline", "cancel", "disconnect", "inner_timeout"])
async def test_measurement_only_records_timeout_when_the_open_deadline_expires(
    monkeypatch: pytest.MonkeyPatch, trigger: str
) -> None:
    screen = FakeScreen()
    lab = Lab(
        settings=DirectSettings(accept_timeout_seconds=5, tick_seconds=0.005),
        screen_factory=lambda: screen,
    )
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    started = asyncio.Event()

    async def pending_accept(
        _sdp: str, _token: str, _ttl: int, _lifetime: int, *, viewing: object = None
    ) -> str:
        started.set()
        if trigger == "inner_timeout":
            raise TimeoutError
        await screen.stopped.wait()
        return "ANSWER-SCREEN"

    monkeypatch.setattr(screen, "accept_offer", pending_accept)
    try:
        await lab.open_authenticated(device_id=_DEVICE, clock=False)
        if trigger == "deadline":
            lab.service._settings = replace(lab.service._settings, accept_timeout_seconds=0)
        task = asyncio.create_task(offer(lab))
        async with asyncio.timeout(1):
            await started.wait()
            if trigger == "cancel":
                task.cancel()
            elif trigger == "disconnect":
                lab.service.api_disconnected()
            with pytest.raises(asyncio.CancelledError if trigger == "cancel" else DirectRefused):
                await task
        assert screen.stopped.is_set()
        assert lab.records == (
            [("pc.screen_error", "warn", "ScreenWorkerError: init_timeout")]
            if trigger == "deadline"
            else []
        )
    finally:
        await lab.aclose()


async def test_measurement_tray_refusal_after_answer_reports_diagnostic_and_failed_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(
        stdout_lines=[
            b'{"sdp": "resposta-sdp"}\n',
            b'{"k": "error", "code": "tray_unavailable", "error": "Falha no worker de tela.",'
            b'"exception_type": "ScreenIndicatorError", "file": "pc_screen_worker.py",'
            b'"line": "353"}\n',
        ]
    )
    patch_worker_process(monkeypatch, fake_proc)
    records: list[tuple[str, str, str]] = []
    lab = Lab(
        screen_factory=lambda: ScreenProcess(
            record=lambda cat, lvl, msg: records.append((cat, lvl, msg))
        )
    )
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    try:
        await lab.open_authenticated(device_id=_DEVICE, clock=False)
        assert await offer(lab) == "resposta-sdp"
        await settle()

        assert lab.closed == [(_SCREEN, "failed")]
        assert records == [
            (
                "pc.screen_error",
                "warn",
                "ScreenWorkerError: tray_unavailable exception_type=ScreenIndicatorError"
                " file=pc_screen_worker.py line=353",
            )
        ]
        assert lab.service.authenticated
    finally:
        await lab.aclose()


async def test_measurement_failure_notifies_signaling_and_allows_a_new_offer(
    measurement: tuple[Lab, FakeScreen],
) -> None:
    lab, screen = measurement
    parent = await lab.open_authenticated(device_id=_DEVICE, clock=False)
    failed = asyncio.Event()

    async def failing_wait() -> None:
        await failed.wait()
        # Como o processo real: depois de parado, a espera não levanta mais.
        if not screen.stopped.is_set():
            raise ScreenWorkerError("Erro no fluxo de tela.", code="capture_error")

    screen.wait = failing_wait  # type: ignore[method-assign]
    await offer(lab)
    failed.set()
    await settle()

    assert screen.stopped.is_set()
    assert lab.closed == [(_SCREEN, "failed")]
    assert lab.peer is parent and lab.service.authenticated
    answer = await lab.service.open(
        "outra-sessao-tela",
        "OFFER-SCREEN",
        "TOKEN-SCREEN",
        15,
        900,
        scopes=["screen"],
        parent_session_id=SESSION,
        device_id=_DEVICE,
    )
    assert answer == "ANSWER-SCREEN"
