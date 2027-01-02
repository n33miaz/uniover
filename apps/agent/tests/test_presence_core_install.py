"""Serviço de presença: a instalação e a remoção com elevação."""

import asyncio
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from uniover_agent.core.presence_service import (
    ElevatedStep,
    install_presence,
    uninstall_presence,
)
from uniover_agent.ports.presence import ElevationResult, PresenceApiError

from .support_presence_core import until

TOKEN = "uo_prs_" + "A" * 43
DEVICE = "device-token-de-teste"
STEP = ElevatedStep(Path("C:/app/tools/install-presence.ps1"), ("-Action", "install"))
UNINSTALL_STEP = ElevatedStep(STEP.script, ("-Action", "uninstall"))


class FakeApi:
    def __init__(self, *, fail_issue: bool = False, fail_revoke: bool = False) -> None:
        self.calls: list[str] = []
        self.fail_issue = fail_issue
        self.fail_revoke = fail_revoke

    async def issue(self, device_token: str) -> str:
        self.calls.append(f"issue:{device_token}")
        if self.fail_issue:
            raise PresenceApiError("fora do ar")
        return TOKEN

    async def revoke(self, device_token: str) -> None:
        self.calls.append(f"revoke:{device_token}")
        if self.fail_revoke:
            raise PresenceApiError("fora do ar")


class FakeSealer:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail

    def seal(self, token: str) -> bytes:
        if self.fail:
            raise OSError("dpapi")
        return b"sealed:" + token[::-1].encode()


class FakeHandoff:
    def __init__(self) -> None:
        self.written: list[bytes] = []
        self.discarded: list[Path] = []

    def write(self, blob: bytes) -> Path:
        self.written.append(blob)
        return Path("C:/tmp/uniover-presence-x/handoff.bin")

    def discard(self, path: Path) -> None:
        self.discarded.append(path)


class FakeElevator:
    def __init__(self, result: ElevationResult) -> None:
        self.result = result
        self.runs: list[tuple[Path, list[str]]] = []

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.runs.append((script, arguments))
        return self.result


async def install(
    api: FakeApi, elevator: FakeElevator, sealer: FakeSealer | None = None
) -> tuple[str, FakeHandoff]:
    handoff = FakeHandoff()
    outcome = await install_presence(
        device_token=DEVICE,
        step=STEP,
        api=api,
        sealer=sealer or FakeSealer(),
        handoff=handoff,
        elevator=elevator,
    )
    return outcome, handoff


async def test_install_hands_only_the_sealed_token_path_to_the_elevated_step() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("ok", 0))
    outcome, handoff = await install(api, elevator)
    assert outcome == "installed"
    assert api.calls == [f"issue:{DEVICE}"]
    [(script, arguments)] = elevator.runs
    assert script == STEP.script
    assert arguments == ["-Action", "install", "-Handoff", str(handoff.discarded[0])]
    assert handoff.written == [b"sealed:" + TOKEN[::-1].encode()]
    assert all(TOKEN not in argument and DEVICE not in argument for argument in arguments)


async def test_refused_uac_changes_nothing_and_discards_the_handoff() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("cancelled"))
    outcome, handoff = await install(api, elevator)
    assert outcome == "cancelled"
    assert len(handoff.discarded) == 1
    assert api.calls == [f"issue:{DEVICE}"]  # o token novo fica pendente; o atual segue valendo


async def test_a_failed_elevated_step_still_discards_the_handoff() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("failed", 1))
    outcome, handoff = await install(api, elevator)
    assert outcome == "failed"
    assert len(handoff.discarded) == 1


async def test_an_exception_in_the_elevated_step_still_discards_the_handoff() -> None:
    class Broken(FakeElevator):
        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            raise OSError("shell")

    handoff = FakeHandoff()
    with pytest.raises(OSError, match="shell"):
        await install_presence(
            device_token=DEVICE,
            step=STEP,
            api=FakeApi(),
            sealer=FakeSealer(),
            handoff=handoff,
            elevator=Broken(ElevationResult("ok")),
        )
    assert len(handoff.discarded) == 1


class HeldElevator(FakeElevator):
    """O passo elevado que só termina quando o teste solta (o UAC ainda na tela)."""

    def __init__(self) -> None:
        super().__init__(ElevationResult("ok", 0))
        self.started = threading.Event()
        self.release = threading.Event()

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.started.set()
        self.release.wait(timeout=5)
        return super().run(script, arguments)


async def test_cancelling_keeps_the_handoff_until_the_elevated_step_returns() -> None:
    elevator, handoff = HeldElevator(), FakeHandoff()
    task = asyncio.create_task(
        install_presence(
            device_token=DEVICE,
            step=STEP,
            api=FakeApi(),
            sealer=FakeSealer(),
            handoff=handoff,
            elevator=elevator,
        )
    )
    assert await asyncio.to_thread(elevator.started.wait, 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert handoff.discarded == []  # o script elevado ainda pode ler a passagem
    elevator.release.set()
    await until(lambda: handoff.discarded)
    assert len(elevator.runs) == 1
    assert len(handoff.discarded) == 1


async def test_cancelling_before_the_worker_starts_discards_and_never_elevates() -> None:
    loop = asyncio.get_running_loop()
    executor = ThreadPoolExecutor(max_workers=1)
    loop.set_default_executor(executor)
    busy = threading.Event()
    blocker = loop.run_in_executor(None, busy.wait, 5)
    elevator, handoff = FakeElevator(ElevationResult("ok", 0)), FakeHandoff()
    try:
        task = asyncio.create_task(
            install_presence(
                device_token=DEVICE,
                step=STEP,
                api=FakeApi(),
                sealer=FakeSealer(),
                handoff=handoff,
                elevator=elevator,
            )
        )
        await until(lambda: handoff.written)
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert len(handoff.discarded) == 1
    finally:
        busy.set()
        await blocker
    await asyncio.to_thread(lambda: None)  # a fila do executor andou
    assert elevator.runs == []
    assert len(handoff.discarded) == 1


async def test_no_elevation_when_the_api_does_not_issue_the_token() -> None:
    elevator = FakeElevator(ElevationResult("ok", 0))
    outcome, handoff = await install(FakeApi(fail_issue=True), elevator)
    assert outcome == "api_failed"
    assert elevator.runs == []
    assert handoff.written == []


async def test_no_elevation_when_the_token_cannot_be_sealed() -> None:
    elevator = FakeElevator(ElevationResult("ok", 0))
    outcome, handoff = await install(FakeApi(), elevator, FakeSealer(fail=True))
    assert outcome == "failed"
    assert elevator.runs == []
    assert handoff.written == []


async def uninstall(api: FakeApi, elevator: FakeElevator, device_token: str | None = DEVICE) -> str:
    return await uninstall_presence(
        device_token=device_token, step=UNINSTALL_STEP, api=api, elevator=elevator
    )


async def test_uninstall_removes_the_service_before_revoking_the_token() -> None:
    trace: list[str] = []

    class Tracing(FakeElevator):
        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            trace.append(f"elevated:{' '.join(arguments)}")
            return super().run(script, arguments)

    class TracingApi(FakeApi):
        async def revoke(self, device_token: str) -> None:
            trace.append(f"revoke:{device_token}")
            await super().revoke(device_token)

    assert await uninstall(TracingApi(), Tracing(ElevationResult("ok", 0))) == "removed"
    assert trace == ["elevated:-Action uninstall", f"revoke:{DEVICE}"]


async def test_refused_uac_on_uninstall_keeps_service_and_token() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("cancelled"))
    assert await uninstall(api, elevator) == "cancelled"
    assert api.calls == []


async def test_failed_uninstall_keeps_the_token() -> None:
    api, elevator = FakeApi(), FakeElevator(ElevationResult("failed", 1))
    assert await uninstall(api, elevator) == "failed"
    assert api.calls == []


async def test_uninstall_without_api_leaves_the_token_for_later() -> None:
    elevator = FakeElevator(ElevationResult("ok", 0))
    assert await uninstall(FakeApi(fail_revoke=True), elevator) == "removed_api_pending"
    api = FakeApi()
    assert await uninstall(api, elevator, device_token=None) == "removed_api_pending"
    assert api.calls == []
