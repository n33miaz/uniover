"""The TV address watcher built by the composition, and the small decisions around handover."""

import asyncio
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from uniover_agent.composition import connection
from uniover_agent.config import Settings
from uniover_agent.core import TvKnown
from uniover_agent.core.connection import STOP_DUPLICATE, STOP_HANDOVER

HOST = "192.168.1.20"


class Clock:
    def __init__(self) -> None:
        self.seconds = 0.0

    def monotonic(self) -> float:
        return self.seconds

    def now(self) -> datetime:
        return datetime.now(UTC)

    async def sleep(self, seconds: float) -> None:
        self.seconds += seconds


class Locator:
    def __init__(self) -> None:
        self.learn_mac = AsyncMock(return_value=None)
        self.find = AsyncMock(return_value=None)


class Recorder:
    def __init__(self) -> None:
        self.events: list[tuple[str, str, str, Any]] = []

    def record(self, code: str, level: str, text: str, **extra: Any) -> None:
        self.events.append((code, level, text, extra.get("component")))


def build(
    monkeypatch: pytest.MonkeyPatch, kind: str = "android", **kwargs: Any
) -> tuple[dict[str, Any], Locator, Clock]:
    locator, clock, parts = Locator(), Clock(), {}
    monkeypatch.setattr(connection, "build_locator", lambda *a, **k: locator)
    monkeypatch.setattr(connection, "TvRelocator", lambda *a, **k: parts.update(k))
    monkeypatch.setattr(connection, "update_config", lambda *a: None)
    monkeypatch.setattr(connection, "remember_same_tv", lambda *a: None)
    settings = Settings(tv_host=HOST, tv_kind=kind)
    connection.build_relocator(
        settings, clock, kwargs.pop("is_hot", lambda: True), TvKnown(None, None), **kwargs
    )
    return parts, locator, clock


async def test_arp_is_read_again_only_after_the_whole_interval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    parts, locator, clock = build(monkeypatch)

    await parts["on_alive"]()
    clock.seconds = connection.ARP_LEARN_SECONDS - 1
    await parts["on_alive"]()
    assert locator.learn_mac.await_count == 1

    clock.seconds = connection.ARP_LEARN_SECONDS
    await parts["on_alive"]()
    assert locator.learn_mac.await_count == 2


async def test_arp_is_not_read_again_after_the_mac_was_learned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    parts, locator, clock = build(monkeypatch)
    saved: list[dict[str, Any]] = []
    monkeypatch.setattr(connection, "update_config", lambda _, values: saved.append(values))
    locator.learn_mac.return_value = "aa:bb:cc:dd:ee:ff"

    await parts["on_alive"]()
    clock.seconds = connection.ARP_LEARN_SECONDS * 3
    await parts["on_alive"]()

    assert locator.learn_mac.await_count == 1
    assert saved == [{"tv_mac": "aa:bb:cc:dd:ee:ff"}]


@pytest.mark.parametrize(
    ("changed", "level", "ending"),
    [
        (True, "warn", "ela pode estar em uma rede que o PC não alcança, ou desligada)"),
        (False, "info", " (desligada, ou em uma rede que o PC não alcança)"),
    ],
)
def test_a_tv_not_found_is_recorded_by_whether_the_network_changed(
    monkeypatch: pytest.MonkeyPatch, changed: bool, level: str, ending: str
) -> None:
    recorder = Recorder()
    parts, _, _ = build(monkeypatch, recorder=recorder)

    parts["on_not_found"](3, changed)

    [(code, got_level, text, component)] = recorder.events
    assert (code, got_level, component) == ("tv.not_found", level, "tv")
    assert text.startswith("TV não encontrada depois de várias procuras (")
    assert text.endswith(ending)


@pytest.mark.parametrize("kind", ["roku", "samsung"])
async def test_each_tv_brand_is_checked_with_its_own_probe(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    roku = AsyncMock(return_value="reachable")
    samsung = AsyncMock(return_value="unreachable")
    monkeypatch.setattr(connection, "probe_roku", roku)
    monkeypatch.setattr(connection, "probe_samsung", samsung)
    parts, _, _ = build(monkeypatch, kind)

    await parts["reachable"]()

    assert (roku.await_count, samsung.await_count) == ((1, 0) if kind == "roku" else (0, 1))


@pytest.mark.parametrize(("reason", "drains"), [(STOP_HANDOVER, 1), (STOP_DUPLICATE, 0)])
async def test_shutdown_drains_only_on_handover_and_closes_the_pc_volume(
    reason: str, drains: int
) -> None:
    pc = MagicMock(close_direct=AsyncMock(), stop_input=AsyncMock())
    pc.volume.aclose = AsyncMock()
    process = MagicMock(drain=AsyncMock(), aclose=AsyncMock())
    kit = MagicMock()
    kit.store.flush_appends = AsyncMock()

    await connection._shutdown(
        asyncio.create_task(asyncio.sleep(60)),
        None,
        [],
        [],
        set(),
        supervisor=MagicMock(stop_reason=reason),
        process=process,
        pc=pc,
        tv=None,
        tv_hop=MagicMock(stop=AsyncMock()),
        publisher=None,
        kit=kit,
        owner=asyncio.Event(),
        run_state=MagicMock(),
        stopped_because="end",
    )

    assert process.drain.await_count == drains
    pc.volume.aclose.assert_awaited_once()
