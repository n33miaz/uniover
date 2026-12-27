"""Mensagens, presença e limites de espera da sessão da TV que os outros testes não fixam."""

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import (
    TV_NOT_PAIRED,
    TV_PERMISSION_NEEDED,
    TV_UNREACHABLE,
    TvSessionError,
    TvSessionManager,
)
from uniover_agent.ports import TvNotPaired, TvPermissionNeeded


def build() -> tuple[TvSessionManager, FakeClock, FakeTvRemote]:
    clock, remote = FakeClock(), FakeTvRemote()
    return TvSessionManager(clock, remote), clock, remote


def seen(manager: TvSessionManager) -> tuple[str, str]:
    presence = manager.presence
    assert presence is not None
    return presence.status, presence.reason


def test_mark_repairing_records_an_unresponsive_presence() -> None:
    manager, _, _ = build()
    manager.mark_repairing()
    assert seen(manager) == ("unresponsive", "religando o controle da TV")


@pytest.mark.parametrize(
    ("error", "code", "reason", "hint"),
    [
        (
            TvNotPaired("x"),
            TV_NOT_PAIRED,
            "a TV pede pareamento",
            "a TV ainda não foi pareada; rode `uniover-agent tv-pair`",
        ),
        (
            TvPermissionNeeded("x"),
            TV_PERMISSION_NEEDED,
            "a TV pede permissão",
            "a TV pediu a permissão do UniOver de novo; peça-a pelo app",
        ),
    ],
)
async def test_a_refused_pairing_or_permission_is_reported_with_its_own_hint(
    error: Exception, code: str, reason: str, hint: str
) -> None:
    manager, _, remote = build()
    remote.connect_errors = [error]
    with pytest.raises(TvSessionError) as caught:
        await manager.wake()
    assert (caught.value.code, caught.value.message) == (code, hint)
    assert seen(manager) == ("unresponsive", reason)
    expected = "not_paired" if code == TV_NOT_PAIRED else "disconnected"
    assert manager.snapshot().connection == expected


def cooling(manager: TvSessionManager, clock: FakeClock, **offsets: float) -> None:
    now = clock.monotonic()
    manager._opening.offline_since = now - 100
    manager._opening.next_attempt_at = now + offsets["until"]
    manager._opening.last_attempt_at = now - offsets["since"]


def test_the_cooldown_ends_exactly_at_the_next_attempt_time() -> None:
    manager, clock, _ = build()
    cooling(manager, clock, until=10, since=1)
    with pytest.raises(TvSessionError, match=r"^a TV está offline; tento de novo em instantes$"):
        manager._offline_backoff.raise_if_cooling_down(interactive=False)
    clock.advance(10)
    manager._offline_backoff.raise_if_cooling_down(interactive=False)


def test_an_interactive_command_may_retry_exactly_at_the_retry_floor() -> None:
    manager, clock, _ = build()
    cooling(manager, clock, until=60, since=4.9)
    with pytest.raises(TvSessionError) as caught:
        manager._offline_backoff.raise_if_cooling_down(interactive=True)
    assert caught.value.code == TV_UNREACHABLE
    cooling(manager, clock, until=60, since=5.0)
    manager._offline_backoff.raise_if_cooling_down(interactive=True)
