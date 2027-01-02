"""O modo e a presença que vêm da sondagem, inclusive a antiga e a da Samsung."""

import asyncio
from functools import partial
from typing import Any

import pytest

from tests.support_tv_state_mode import Rig
from tests.test_tv_relocator import OLD_HOST, TV_INFO, Lan, settings_for_old_host
from tests.test_tv_watchdog_composition import probe_answers
from uniover_agent.adapters import tv_samsung
from uniover_agent.adapters.tv_discovery import PortState
from uniover_agent.adapters.tv_samsung import SamsungTvDriver, power_mode_from_info
from uniover_agent.composition.connection import build_relocator
from uniover_agent.config import Settings
from uniover_agent.core.tv.presence import TvProbeResult
from uniover_agent.core.tv.relocator import TvRelocator

# --- Samsung -------------------------------------------------------------------------------------


async def test_periodic_probe_reports_each_cycle_without_opening_the_remote(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rig = Rig()
    asked = probe_answers(monkeypatch, PortState.SILENT, PortState.REFUSED, PortState.OPEN)
    locator = build_relocator(
        Settings(tv_host=OLD_HOST, tv_kind="android"),
        rig.clock,
        lambda: rig.manager.state == "hot",
        on_probe=rig.manager.note_probe,
    )
    assert locator is not None
    for status in ("unreachable", "unresponsive", "ready"):
        await locator.step()
        assert rig.status() == status
    # A segunda conferência não mudou o estado publicado (continua `disconnected`).
    assert [state.connection for state in rig.states] == ["disconnected", "hibernating"]
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.states.clear()
    await locator.step()
    await locator.step()
    # A sessão está aberta: a conferência não abre nada e não há estado novo para publicar.
    assert rig.states == []
    assert len(asked) == 3


async def test_periodic_probe_reads_samsung_mode_and_identity_from_the_same_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rig = Rig()
    lan = Lan()
    lan.install(monkeypatch)
    locator = build_relocator(
        settings_for_old_host(tv_mac=TV_INFO["device"]["wifiMac"]),
        rig.clock,
        lambda: False,
        on_probe=rig.manager.note_probe,
    )
    assert locator is not None
    for power in ("standby", "off", "on"):
        lan.rest[OLD_HOST] = {"device": {**TV_INFO["device"], "PowerState": power}}
        await locator.step()
        assert rig.mode() == (None if power == "on" else power)
    lan.rest[OLD_HOST] = {
        "device": {"type": "Samsung SmartTV", "duid": "other", "PowerState": "off"}
    }
    await locator.step()
    assert rig.states[-1].connection == "disconnected"
    assert rig.mode() is None
    assert lan.contacted == [OLD_HOST] * 4


@pytest.mark.parametrize(
    ("value", "expected"),
    [("on", None), ("standby", "standby"), ("Standby", "standby"), ("off", "off"), ("?", None)],
)
def test_samsung_power_state_keeps_standby_apart_from_off(value: str, expected: str | None) -> None:
    assert power_mode_from_info({"device": {"PowerState": value}}) == expected


async def test_the_samsung_driver_remembers_the_last_power_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers: list[dict[str, Any] | None] = [{"device": {"PowerState": "standby"}}, None]

    async def info(_host: str) -> dict[str, Any] | None:
        return answers.pop(0)

    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", info)
    driver = SamsungTvDriver("192.168.0.11", "token", "UniOver")
    assert await driver.read_power() is False
    assert driver.power_mode == "standby"
    assert await driver.read_power() is None
    assert driver.power_mode is None


# --- sondagem antiga ------------------------------------------------------------------------------


class SlowProbe:
    """Uma sondagem que só responde quando o teste manda, com o resultado que ele escolheu."""

    def __init__(self, rig: Rig, answer: TvProbeResult) -> None:
        self.release = asyncio.Event()
        self.answer = answer
        self.paused = False
        self.applied: list[TvProbeResult | None] = []

        async def reachable() -> TvProbeResult:
            await self.release.wait()
            return self.answer

        async def rescan() -> str | None:
            return None

        def on_probe(result: TvProbeResult | None, epoch: int) -> None:
            self.applied.append(result)
            rig.manager.note_probe(result, epoch)

        self.relocator = TvRelocator(
            rig.clock,
            is_hot=lambda: rig.manager.state == "hot",
            reachable=reachable,
            rescan=rescan,
            on_probe=on_probe,
            is_paused=lambda: self.paused,
            session_epoch=lambda: rig.manager.epoch,
        )

    async def step_while(self, during: Any) -> None:
        step = asyncio.create_task(self.relocator.step())
        await asyncio.sleep(0)
        await during()
        self.release.set()
        await step


async def test_a_probe_that_started_before_a_newer_session_is_not_applied() -> None:
    rig = Rig(hibernate_seconds=100)
    probe = SlowProbe(rig, "unreachable")

    async def open_and_hibernate() -> None:
        await rig.manager.wake()
        rig.clock.advance(100)
        assert await rig.manager.hibernate_if_idle()

    await probe.step_while(open_and_hibernate)
    assert probe.applied == []
    assert rig.status() == "ready"
    assert rig.manager.snapshot().connection == "hibernating"


async def test_a_probe_queued_before_a_newer_session_is_dropped_on_the_tv_thread() -> None:
    rig = Rig(hibernate_seconds=100)
    queued: list[Any] = []

    async def reachable() -> TvProbeResult:
        return "unreachable"

    async def rescan() -> str | None:
        return None

    # Como `tv_hop.to_tv`: a aplicação fica na fila e roda depois, na thread da TV.
    relocator = TvRelocator(
        rig.clock,
        is_hot=lambda: rig.manager.state == "hot",
        reachable=reachable,
        rescan=rescan,
        on_probe=lambda *args: queued.append(partial(rig.manager.note_probe, *args)),
        session_epoch=lambda: rig.manager.epoch,
    )
    await relocator.step()
    assert len(queued) == 1
    # Entre a fila e a aplicação o Modo Dormir abriu: a observação nova não pode ser apagada.
    rig.manager.sleep_screen_opened("com.example.sleep", 10)
    before = rig.manager.snapshot()
    queued[0]()
    assert rig.manager.snapshot() == before


async def test_a_probe_that_finishes_while_the_relocator_is_paused_is_not_applied() -> None:
    rig = Rig(hibernate_seconds=100)
    probe = SlowProbe(rig, "unreachable")

    async def pause() -> None:
        probe.paused = True

    await probe.step_while(pause)
    assert probe.applied == []
    assert rig.manager.presence is None


async def test_a_probe_with_nothing_newer_is_still_applied() -> None:
    rig = Rig(hibernate_seconds=100)
    probe = SlowProbe(rig, "unreachable")

    async def nothing() -> None:
        return None

    await probe.step_while(nothing)
    assert probe.applied == ["unreachable"]
    assert rig.status() == "unreachable"


class BrokenProbe(SlowProbe):
    def __init__(self, rig: Rig, outcome: Exception | str) -> None:
        super().__init__(rig, "unreachable")

        async def reachable() -> TvProbeResult:
            if isinstance(outcome, Exception):
                raise outcome
            return outcome  # type: ignore[return-value]

        self.relocator = TvRelocator(
            rig.clock,
            is_hot=lambda: rig.manager.state == "hot",
            reachable=reachable,
            rescan=self._rescan,
            on_probe=self._on_probe,
            on_alive=self._alive,
        )
        self.alive = 0
        self._rig = rig

    def _on_probe(self, result: TvProbeResult | None, epoch: int) -> None:
        self.applied.append(result)
        self._rig.manager.note_probe(result, epoch)

    async def _rescan(self) -> str | None:
        return None

    async def _alive(self) -> None:
        self.alive += 1


@pytest.mark.parametrize("outcome", [RuntimeError("falha interna"), "maybe"])
async def test_a_broken_or_unknown_probe_is_neither_absence_nor_presence(
    outcome: Exception | str,
) -> None:
    rig = Rig()
    probe = BrokenProbe(rig, outcome)
    for _ in range(5):
        assert await probe.relocator.step() is None
    assert probe.applied == []
    assert probe.alive == 0
    assert rig.manager.presence is None
    assert rig.states == []
