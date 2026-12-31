"""A espera do aceite sozinha, sobre um dono falso (sem `AdbTv`, sem `adb`)."""

import asyncio
from typing import cast

from uniover_agent.adapters.adb_authorization import AdbAuthorization
from uniover_agent.adapters.tv_adb_acceptance import AdbAcceptanceWatch
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.core.tv.prompt_lease import PromptLeases
from uniover_agent.ports import AdbPermissionState


class Authorization:
    def __init__(self) -> None:
        self.granted: list[tuple[str | None, str | None]] = []

    def mark_granted(self, snapshot: str | None, mac: str | None) -> bool:
        self.granted.append((snapshot, mac))
        return True


class Leases:
    active = True


class Host:
    def __init__(self, state: str, *, may_prompt: bool = True) -> None:
        self._lock = PriorityLock()
        self._serial = "tv:5555"
        self.authorization = Authorization()
        self._authorization = cast(AdbAuthorization, self.authorization)
        self._leases = cast(PromptLeases, Leases())
        self._permission_state: str | None = "pending:prompt_on_tv"
        self.state = state
        self.allowed = may_prompt
        self.calls: list[str] = []
        self.reports: list[tuple[str, str]] = []

    def _may_prompt(self) -> bool:
        return self.allowed

    async def _exec(self, *args: str) -> AdbOutput:
        assert self._lock.locked()
        self.calls.append(args[-1])
        return AdbOutput(0, self.state)

    async def _identity_mac(self) -> str | None:
        return "aa:bb"

    async def _adopt_accepted_locked(self) -> None:
        assert self._lock.locked()
        self.calls.append("adopt")
        self._permission_state = "granted:accepted"

    async def _disconnect_unless_verified_locked(self) -> None:
        assert self._lock.locked()
        self.calls.append("end")

    def _report_permission(
        self, state: AdbPermissionState, reason: str, detail: str = "", *, final: bool = False
    ) -> None:
        del detail, final
        self.reports.append((state, reason))


async def run(host: Host) -> AdbAcceptanceWatch:
    async def no_wait(seconds: float) -> None:
        del seconds

    watch = AdbAcceptanceWatch(
        host, watch_seconds=2, poll_seconds=1, monotonic=lambda: 0.0, sleep=no_wait
    )
    watch.start("snapshot")
    if watch.task is not None:
        await asyncio.wait_for(watch.task, 5)
    return watch


async def test_an_accepted_prompt_is_recorded_and_handed_to_the_host() -> None:
    host = Host("device")

    watch = await run(host)

    assert host.authorization.granted == [("snapshot", "aa:bb")]
    assert host.calls == ["get-state", "adopt", "end"]
    assert host.reports == []
    assert not watch.watching()


async def test_an_ignored_prompt_expires_after_the_window() -> None:
    host = Host("unauthorized")

    await run(host)

    assert host.calls == ["get-state", "get-state", "end"]
    assert host.authorization.granted == []
    assert host.reports == [("missing", "prompt_expired")]


async def test_nothing_is_watched_without_the_right_to_prompt() -> None:
    host = Host("device", may_prompt=False)

    watch = await run(host)

    assert watch.task is None
    assert host.calls == []
