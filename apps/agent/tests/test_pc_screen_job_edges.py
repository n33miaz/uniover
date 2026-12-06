"""Bordas do escopo de vida do processo de medição, com kernel32 falso."""

import ctypes
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_job
from uniover_agent.adapters.pc_screen_job import ScreenJob

JOB_HANDLE = 101
PROCESS_HANDLE = 202


class FakeFunction:
    def __init__(self, impl: Callable[..., Any]) -> None:
        self.impl = impl
        self.argtypes: tuple[Any, ...] = ()
        self.restype: Any = None

    def __call__(self, *args: Any) -> Any:
        return self.impl(*args)


class FakeKernel:
    def __init__(
        self,
        *,
        job: int = JOB_HANDLE,
        set_info: int = 1,
        process: int = PROCESS_HANDLE,
        assign: int = 1,
    ) -> None:
        self.closed: list[int] = []
        self.opened: list[int] = []
        self.assigned: list[tuple[int, int]] = []
        self.set_info_calls = 0
        self.CreateJobObjectW = FakeFunction(lambda *_args: job)
        self.SetInformationJobObject = FakeFunction(self._set_info(set_info))
        self.OpenProcess = FakeFunction(self._open(process))
        self.AssignProcessToJobObject = FakeFunction(self._assign(assign))
        self.CloseHandle = FakeFunction(self._close)

    def _set_info(self, result: int) -> Callable[..., int]:
        def impl(*_args: Any) -> int:
            self.set_info_calls += 1
            return result

        return impl

    def _open(self, result: int) -> Callable[..., int]:
        def impl(_rights: int, _inherit: bool, pid: int) -> int:
            self.opened.append(pid)
            return result

        return impl

    def _assign(self, result: int) -> Callable[..., int]:
        def impl(job: int, process: int) -> int:
            self.assigned.append((job, process))
            return result

        return impl

    def _close(self, handle: int) -> int:
        self.closed.append(handle)
        return 1


def install(monkeypatch: pytest.MonkeyPatch, kernel: FakeKernel) -> None:
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=kernel), raising=False)


def test_job_creation_failure_raises_without_closing_anything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel = FakeKernel(job=0)
    install(monkeypatch, kernel)

    with pytest.raises(OSError, match="isolar"):
        ScreenJob(10)

    assert kernel.set_info_calls == 0
    assert kernel.opened == []
    assert kernel.closed == []


def test_limit_configuration_failure_closes_job(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = FakeKernel(set_info=0)
    install(monkeypatch, kernel)

    with pytest.raises(OSError, match="configurar"):
        ScreenJob(10)

    assert kernel.opened == []
    assert kernel.closed == [JOB_HANDLE]


def test_missing_process_closes_job(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = FakeKernel(process=0)
    install(monkeypatch, kernel)

    with pytest.raises(OSError, match="já encerrou"):
        ScreenJob(10)

    assert kernel.opened == [10]
    assert kernel.assigned == []
    assert kernel.closed == [JOB_HANDLE]


def test_assign_failure_closes_process_then_job(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = FakeKernel(assign=0)
    install(monkeypatch, kernel)

    with pytest.raises(OSError, match="vincular"):
        ScreenJob(10)

    assert kernel.assigned == [(JOB_HANDLE, PROCESS_HANDLE)]
    assert kernel.closed == [PROCESS_HANDLE, JOB_HANDLE]


def test_success_keeps_job_open_and_closes_process_handle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel = FakeKernel()
    install(monkeypatch, kernel)

    job = ScreenJob(10)

    assert kernel.opened == [10]
    assert kernel.assigned == [(JOB_HANDLE, PROCESS_HANDLE)]
    assert kernel.closed == [PROCESS_HANDLE]
    job.close()
    assert kernel.closed == [PROCESS_HANDLE, JOB_HANDLE]


def test_close_is_idempotent(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = FakeKernel()
    install(monkeypatch, kernel)
    job = ScreenJob(10)

    job.close()
    job.close()

    assert kernel.closed.count(JOB_HANDLE) == 1


def test_limits_request_kill_on_close(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = FakeKernel()
    seen: list[int] = []

    def capture(_handle: int, info_class: int, ref: Any, _size: int) -> int:
        seen.append(info_class)
        limits = ref._obj
        assert isinstance(limits, pc_screen_job._ExtendedLimits)
        seen.append(limits.basic.flags)
        return 1

    kernel.SetInformationJobObject = FakeFunction(capture)
    install(monkeypatch, kernel)

    ScreenJob(10)

    assert seen == [pc_screen_job._EXTENDED_LIMIT_INFORMATION, pc_screen_job._KILL_ON_JOB_CLOSE]
