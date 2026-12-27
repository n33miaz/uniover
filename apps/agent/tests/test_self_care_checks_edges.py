"""Boundary and probe-failure coverage for the self-care adapters."""

import os
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from uniover_agent.adapters import process, supervisor_processes
from uniover_agent.adapters import self_care_checks as checks
from uniover_agent.adapters.installation import anchor_dir
from uniover_agent.core.self_care import CheckResult

from .scheduler_tasks import POWERSHELL, SchedulerTasks, powershell


@pytest.fixture
def installation_root(tmp_path: Path) -> Path:
    for name in ("runtime", "config", "logs", "web", "icons", "app/tools"):
        (tmp_path / name).mkdir(parents=True, exist_ok=True)
    (tmp_path / "app" / "pyproject.toml").touch()
    (tmp_path / "app" / "tools" / "run-agent.ps1").touch()
    (tmp_path / "app" / ".version").write_text("a" * 40, encoding="ascii")
    return tmp_path


@pytest.mark.parametrize(
    ("free_bytes", "expected"),
    [
        pytest.param(checks.LOW_DISK_BYTES - 1, (False, "error", True), id="below-error"),
        pytest.param(checks.LOW_DISK_BYTES, (False, "warn", False), id="at-error"),
        pytest.param(checks.TIGHT_DISK_BYTES - 1, (False, "warn", False), id="below-warning"),
        pytest.param(checks.TIGHT_DISK_BYTES, (True, "error", False), id="at-warning"),
    ],
)
async def test_installation_disk_thresholds(
    installation_root: Path,
    monkeypatch: pytest.MonkeyPatch,
    free_bytes: int,
    expected: tuple[bool, str, bool],
) -> None:
    disk_usage = Mock(return_value=SimpleNamespace(free=free_bytes))
    monkeypatch.setattr(shutil, "disk_usage", disk_usage)

    result = await checks.installation_check(installation_root).run()

    assert (result.ok, result.severity, result.fixable) == expected
    disk_usage.assert_called_once_with(installation_root)


async def test_installation_reports_denied_log_probe_before_checking_disk_space(
    installation_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write_probe = Mock(side_effect=PermissionError("log directory is read-only"))
    disk_usage = Mock()
    monkeypatch.setattr(Path, "write_text", write_probe)
    monkeypatch.setattr(shutil, "disk_usage", disk_usage)

    result = await checks.installation_check(installation_root).run()

    assert result == CheckResult(False, "não consigo gravar na pasta de registros")
    write_probe.assert_called_once()
    disk_usage.assert_not_called()


async def test_installation_stays_healthy_when_disk_usage_is_unavailable(
    installation_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    disk_usage = Mock(side_effect=OSError("disk usage unavailable"))
    monkeypatch.setattr(shutil, "disk_usage", disk_usage)

    result = await checks.installation_check(installation_root).run()

    assert result == CheckResult(True, "pasta em ordem (espaço em disco desconhecido)")
    assert list((installation_root / "logs").iterdir()) == []


@pytest.mark.parametrize(
    ("returncode", "stdout"),
    [
        pytest.param(1, '{"present": false}', id="nonzero-exit"),
        pytest.param(0, " \r\n", id="empty-output"),
        pytest.param(0, "not JSON", id="malformed-json"),
        pytest.param(0, "[]", id="non-object-json"),
    ],
)
def test_query_task_treats_unusable_command_results_as_unknown(
    monkeypatch: pytest.MonkeyPatch, returncode: int, stdout: str
) -> None:
    run = Mock(return_value=subprocess.CompletedProcess([], returncode, stdout))
    monkeypatch.setattr(checks, "_powershell_run", run)

    assert checks.query_task("fixture-task") is None
    assert "$name='fixture-task'" in run.call_args.args[0]


@pytest.mark.parametrize(
    "failure",
    [
        pytest.param(OSError("PowerShell unavailable"), id="os-error"),
        pytest.param(subprocess.TimeoutExpired("powershell", 60), id="timeout"),
    ],
)
def test_query_task_treats_command_failures_as_unknown(
    monkeypatch: pytest.MonkeyPatch, failure: OSError | subprocess.TimeoutExpired
) -> None:
    monkeypatch.setattr(checks, "_powershell_run", Mock(side_effect=failure))

    assert checks.query_task("fixture-task") is None


async def test_every_call_takes_only_our_task_in_the_root_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = Mock(return_value=subprocess.CompletedProcess([], 0, '{"present": false}'))
    monkeypatch.setattr(checks, "_powershell_run", run)
    startup = checks.startup_task_check(
        tmp_path, tmp_path, name="fixture-task", register=lambda *_: True
    )
    supervisor = checks.supervisor_check(tmp_path / "runtime", name="fixture-task")
    checks.query_task("fixture-task", tmp_path)
    assert startup.repair is not None and supervisor.repair is not None
    assert await startup.repair() is None
    assert await supervisor.repair() is None

    texts = [call.args[0] for call in run.call_args_list]
    assert len(texts) == 3
    for text, verb in zip(texts, ("Get", "Enable", "Start"), strict=True):
        assert "\n$t=& $own $name\n" in text
        calls = [line for line in text.splitlines() if "-ScheduledTask" in line]
        assert any(f"{verb}-ScheduledTask" in line for line in calls)
        assert all("-TaskPath '\\'" in line for line in calls), calls


OURS, OTHER = "uniover", "Backup"


@pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")
@pytest.mark.parametrize(
    ("folder", "label", "opens", "ours"),
    [
        ("\\", OURS, "other.vbs", True),
        ("\\", OTHER, "launcher.vbs", True),  # versions before the description
        ("\\", OTHER, "other.vbs", False),
        ("\\Mine\\", OURS, "launcher.vbs", False),
    ],
    ids=["described", "opens-launcher", "other-program", "other-folder"],
)
async def test_only_our_task_is_read_enabled_and_started(  # noqa: PLR0913, PLR0917 - one column each
    scheduler_tasks: SchedulerTasks,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    folder: str,
    label: str,
    opens: str,
    ours: bool,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    anchor, name = anchor_dir(), scheduler_tasks.name()

    def state() -> str:
        found = "(Get-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK).State"
        return powershell(found, task=name).stdout.strip()

    made = powershell(
        "$a=New-ScheduledTaskAction -Execute 'wscript.exe' "
        f"-Argument '//B //Nologo \"{anchor / opens}\"';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Action $a -Trigger $t "
        f"-TaskPath '{folder}' -Description '{label}' | Out-Null;"
        "Disable-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK | Out-Null",
        task=name,
    )
    assert made.returncode == 0, made.stderr
    assert state() == "Disabled"

    seen = checks.query_task(name)
    assert seen is not None and seen.present is ours

    startup = checks.startup_task_check(tmp_path, anchor, name=name, register=lambda *_: True)
    assert startup.repair is not None
    assert await startup.repair() is None
    assert state() == ("Ready" if ours else "Disabled")

    supervisor = checks.supervisor_check(tmp_path / "runtime", name=name)
    assert supervisor.repair is not None
    assert (await supervisor.repair() is None) is ours
    assert state() == ("Running" if ours else "Disabled")


async def test_supervisor_signal_at_silence_threshold_does_not_trigger_recheck_or_repair(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alive = tmp_path / "supervisor-alive"
    alive.touch()
    now = alive.stat().st_mtime + checks.SUPERVISOR_SILENCE_SECONDS
    recheck = AsyncMock(side_effect=AssertionError("unexpected recheck"))
    start = Mock()
    kill = Mock()
    monkeypatch.setattr(checks, "asyncio", SimpleNamespace(sleep=recheck))
    check = checks.supervisor_check(
        tmp_path, now=lambda: now, start_task=start, kill_supervisor=kill
    )

    assert (await check.run()).ok
    assert check.repair is not None
    assert await check.repair() is None
    recheck.assert_not_awaited()
    start.assert_not_called()
    kill.assert_not_called()


@pytest.mark.parametrize("offset", [-1, 0], ids=["before-grace", "at-grace"])
async def test_connection_probe_starts_at_grace_boundary(tmp_path: Path, offset: int) -> None:
    clock = Mock(side_effect=[0.0, checks.CONNECTION_GRACE_SECONDS + offset])
    watch = checks.ConnectionWatch(clock)
    watch.disconnected_now()
    reachable = AsyncMock(return_value=False)
    check = checks.connection_check(
        watch, reachable, request_restart=Mock(), restarts_marker=tmp_path / "restart"
    )

    result = await check.run()

    if offset < 0:
        assert result.ok
        reachable.assert_not_awaited()
    else:
        assert (result.ok, result.severity, result.fixable) == (False, "warn", False)
        reachable.assert_awaited_once_with()


@pytest.mark.parametrize(
    ("offset", "fixable"), [pytest.param(-1, False, id="before"), pytest.param(0, True, id="at")]
)
async def test_connection_restart_becomes_available_at_spacing_boundary(
    tmp_path: Path, offset: int, fixable: bool
) -> None:
    clock = Mock(side_effect=[0.0, checks.CONNECTION_GRACE_SECONDS + 1])
    watch = checks.ConnectionWatch(clock)
    watch.disconnected_now()
    marker = tmp_path / "restart"
    marker.touch()
    now = marker.stat().st_mtime + checks.RESTART_SPACING_SECONDS + offset
    check = checks.connection_check(
        watch,
        AsyncMock(return_value=True),
        request_restart=Mock(),
        restarts_marker=marker,
        now=lambda: now,
    )

    result = await check.run()

    assert not result.ok
    assert result.fixable is fixable


@pytest.mark.skipif(os.name != "nt", reason="runs Windows PowerShell")
def test_a_powershell_that_only_mentions_the_runner_is_not_a_supervisor(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = tmp_path / "Synthetic Home" / "Uni Over" / "app" / "tools" / "run-agent.ps1"
    runner.parent.mkdir(parents=True)
    runner.touch()
    exe = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
    switches = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden"
    installed = {
        101: f'powershell.exe {switches} -File "{runner}"',
        102: f'"{exe}" -NoProfile -ExecutionPolicy Bypass -File "{runner}"',
        103: f'powershell.exe  {switches.upper()} -file "{str(runner).upper()}" ',
    }
    mentions = {
        201: f"powershell.exe -NoProfile -Command \"Get-Content -LiteralPath '{runner}'\"",
        202: f'powershell.exe -NoProfile -Command Select-String x -Path "{runner}"',
        203: f'powershell.exe -NoProfile -Command notepad -File "{runner}"',
        204: f'powershell.exe {switches} -File "C:/Synthetic/watch.ps1" -Target "{runner}"',
        205: f'powershell.exe {switches} -File "{runner}.bak"',
        206: f"powershell.exe -NoProfile -Command \"& helper -File '{runner}'\"",
    }
    records = ",".join(
        "[pscustomobject]@{{ProcessId={};Name='powershell.exe';CommandLine='{}'}}".format(
            pid, line.replace("'", "''")
        )
        for pid, line in (installed | mentions).items()
    )
    real_run = process.run_hidden

    def with_synthetic_processes(args: list[str], **kwargs: object) -> object:
        # A function shadows the cmdlet, so the real selection script only sees these records.
        fake = f"function Get-CimInstance {{ @({records}) }};"
        return real_run([*args[:-1], fake + args[-1]], **kwargs)

    monkeypatch.setattr(supervisor_processes, "run_hidden", with_synthetic_processes)

    assert supervisor_processes.supervisor_pids(runner) == list(installed)


async def test_the_write_probe_leaves_an_existing_file_alone(installation_root: Path) -> None:
    existing = installation_root / "logs" / ".escrita"
    existing.write_text("keep", encoding="ascii")

    await checks.installation_check(installation_root).run()

    assert existing.read_text(encoding="ascii") == "keep"
    assert list(existing.parent.iterdir()) == [existing]


def test_marking_a_restart_replaces_an_existing_link(tmp_path: Path) -> None:
    outside, marker = tmp_path / "outside.txt", tmp_path / "runtime" / "restart.txt"
    outside.write_text("keep", encoding="ascii")
    marker.parent.mkdir()
    os.link(outside, marker)

    checks._mark_restart(marker)

    assert outside.read_text(encoding="ascii") == "keep"
    assert marker.read_text(encoding="ascii").isdigit()
    assert list(marker.parent.iterdir()) == [marker]
