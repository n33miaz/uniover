"""Health check of the startup task that opens the installed program."""

import os
from pathlib import Path

import pytest

from uniover_agent.adapters import self_care_checks
from uniover_agent.adapters.self_care_checks import TaskState, startup_task_check

from .support_program_install import anchor as anchor  # noqa: PLC0414 - fixture
from .test_installer_swap import POWERSHELL

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


async def test_the_task_of_a_program_that_is_gone_or_elsewhere_is_repaired(
    tmp_path: Path, anchor: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        self_care_checks,
        "_program_works",
        lambda folder, _root: (folder / "uniover.exe").is_file(),
        raising=False,
    )

    async def detail(execute: str, arguments: str = "--run") -> tuple[bool, str]:
        state = TaskState(True, True, execute, arguments, 2)
        check = startup_task_check(tmp_path, anchor, name="teste", query=lambda _name: state)
        result = await check.run()
        return result.ok, result.detail

    program = anchor / "uniover.exe"
    ok, text = await detail(str(program))
    assert not ok and "não aponta" in text
    program.write_bytes(b"MZ")
    assert (await detail(str(program).upper()))[0]
    assert not (await detail(str(program), ""))[0]
    assert not (await detail(str(tmp_path / "uniover.exe")))[0]


async def test_the_task_of_a_program_that_does_not_run_is_not_healthy(
    tmp_path: Path, anchor: Path
) -> None:
    program = anchor / "uniover.exe"
    program.write_bytes(b"not a program")
    state = TaskState(True, True, str(program), "--run", 2)
    check = startup_task_check(tmp_path, anchor, name="teste", query=lambda _name: state)
    result = await check.run()
    assert not result.ok and result.fixable


async def test_the_program_is_probed_again_only_after_a_change_a_repair_or_a_while(
    tmp_path: Path, anchor: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    probes: list[Path] = []
    now = [1000.0]

    def probe(folder: Path, _root: Path) -> bool:
        probes.append(folder)
        return True

    monkeypatch.setattr(self_care_checks, "_program_works", probe, raising=False)
    monkeypatch.setattr(self_care_checks, "_powershell_run", lambda *_args: None)
    program = anchor / "uniover.exe"
    program.write_bytes(b"MZ")
    os.utime(program, ns=(10**18, 10**18))
    state = TaskState(True, True, str(program), "--run", 2)
    check = startup_task_check(
        tmp_path,
        anchor,
        name="teste",
        query=lambda _name: state,
        register=lambda *_args: True,
        clock=lambda: now[0],
    )

    async def probed() -> int:
        assert (await check.run()).ok
        return len(probes)

    assert await probed() == 1
    assert await probed() == 1
    os.utime(program, ns=(2 * 10**18, 2 * 10**18))
    assert await probed() == 2
    program.write_bytes(b"MZ, longer")
    os.utime(program, ns=(2 * 10**18, 2 * 10**18))
    assert await probed() == 3
    assert check.repair is not None
    await check.repair()
    assert await probed() == 4
    now[0] += self_care_checks.PROGRAM_PROBE_SECONDS
    assert await probed() == 5
