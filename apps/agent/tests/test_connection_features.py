"""O que segue a lista da API: o que cada mudança avisa, em que ordem, e só o que está ligado."""

import asyncio
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvAdb
from uniover_agent.composition.connection_features import bind_api_features
from uniover_agent.composition.pc import PcSetup, build_pc
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.composition.tv_lane import build_tv_lane
from uniover_agent.config import Settings
from uniover_agent.core import (
    PC_VOLUME_CAPABILITY,
    EnvelopeFactory,
    EnvelopeGate,
    TvStatePublisher,
)
from uniover_agent.core.api_features import ApiFeatures
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.handlers import PC_DEVICE_CAPABILITY
from uniover_agent.core.pc.power_outcomes import PC_POWER_OUTCOME_FEATURE
from uniover_agent.core.tv.adb_permission import AdbPermissionTracker
from uniover_agent.core.tv.wake_settings import WakeSettingsCheck
from uniover_agent.ports import WakeSettings

from .support import AGENT_ID, FakeAudio
from .support_pc_composition import FakeInput, FakeLauncher, FakePower
from .test_pc_devices import Memory, Prompt, settle

LISTED = frozenset({PC_DEVICE_CAPABILITY, PC_POWER_OUTCOME_FEATURE, PC_VOLUME_CAPABILITY})
CHANGE = ["tv", "outcomes", "volume"]


class Wiring:
    """Uma TV e um PC ligados a uma API de mentira; `calls` guarda quem foi avisado, em ordem."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *, devices: bool) -> None:
        self.calls: list[str] = []
        self.published: list[Any] = []
        self.listed = LISTED
        self.owner = asyncio.Event()
        self.memory = Memory()
        self.transport = FakeTransport()
        clock = FakeClock()
        self.features = ApiFeatures(self._fetch, clock)
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
        self.tv: TvSetup | None = None
        self.pc: PcSetup | None = None
        publisher: TvStatePublisher | None = None
        if devices:
            settings = Settings(tv_kind="roku", tv_host="192.168.0.4", pc_direct=False)
            self.tv = build_tv(settings, clock, self.transport, envelopes)
            self.pc = build_pc(
                settings,
                self.transport,
                envelopes,
                platform="win32",
                pc_input=FakeInput(),
                power=FakePower(),
                launcher=FakeLauncher(),
                audio=FakeAudio(),
                agent_id=AGENT_ID,
                clock_source=clock,
                devices=DeviceApprovals(self.memory, Prompt(), ask_on_pc=True),
            )
            assert self.tv is not None and self.pc is not None
            self.tv.adb_permission = AdbPermissionTracker()
            adb = FakeTvAdb()
            adb.wake = WakeSettings(tcl=True, screenless=False, power_restore=True)
            self.tv.wake_check = WakeSettingsCheck(adb)
            publisher = TvStatePublisher(self.transport, envelopes)
            self._watch(monkeypatch, publisher, "publish", "tv")
            self._watch(monkeypatch, self.pc.power_outcomes, "soon", "outcomes")
            self._watch(monkeypatch, self.pc.volume, "soon", "volume")
        bind_api_features(
            self.features,
            pc=self.pc,
            tv=self.tv,
            tv_hop=build_tv_lane(asyncio.get_running_loop(), enabled=False),
            publisher=publisher,
            owner=self.owner,
            refresh=lambda: None,
        )

    async def _fetch(self) -> frozenset[str]:
        return self.listed

    def _watch(self, monkeypatch: pytest.MonkeyPatch, target: Any, method: str, name: str) -> None:
        """Anota a chamada e segue para o método de verdade."""
        real = getattr(target, method)

        def noted(*args: Any) -> None:
            self.calls.append(name)
            self.published.extend(args)
            real(*args)

        monkeypatch.setattr(target, method, noted)


async def test_without_a_pc_and_a_tv_nothing_is_registered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    features = Wiring(monkeypatch, devices=False).features

    assert (features._listeners, features._confirmed_listeners) == ([], [])


async def test_each_change_reaches_the_tv_state_the_outcomes_and_the_volume_in_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wiring = Wiring(monkeypatch, devices=True)
    tv, pc = wiring.tv, wiring.pc
    assert tv is not None and tv.adb_permission is not None and tv.wake_check is not None
    assert pc is not None and pc.power_outcomes is not None
    pc.power_outcomes.report("0192f1e4-0000-7000-8000-0000000000e1", "SHUTDOWN", "refused")
    await settle()
    assert wiring.transport.sent == []  # a API ainda não listou o desfecho
    wiring.calls.clear()

    await wiring.features.refresh()
    await settle()
    assert wiring.calls == CHANGE
    assert sorted(message["type"] for message in wiring.transport.sent) == [
        "pc.power.outcome.v1",
        "pc.volume.state.v1",
        "tv.state.v1",
    ]

    # A mesma lista numa conexão nova só devolve à TV os campos que esperavam a confirmação.
    wiring.features.connection_lost()
    await wiring.features.refresh()
    assert wiring.calls == [*CHANGE, "tv"]

    # O estado é lido a cada aviso, e não guardado de quando a ligação foi feita.
    latest = object()
    monkeypatch.setattr(tv.manager, "snapshot", lambda: latest)
    monkeypatch.setattr(TvStatePublisher, "_message", lambda _self, _state: {"type": "tv"})
    tv.adb_permission.report("pending", "asked")
    await tv.wake_check.check()
    assert wiring.calls == [*CHANGE, "tv", "tv", "tv"]
    assert wiring.published[-2:] == [latest, latest]
    await settle()


async def test_only_the_owner_notes_that_the_api_lists_the_approval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wiring = Wiring(monkeypatch, devices=True)

    await wiring.features.refresh()
    assert not wiring.memory.seen

    wiring.owner.set()
    wiring.listed = LISTED | {"agent.restart.v1"}
    await wiring.features.refresh()
    assert wiring.memory.seen
    await settle()
