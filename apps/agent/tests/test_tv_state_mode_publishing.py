"""O campo `mode` no `tv.state.v1` e os recursos da API."""

import asyncio

import pytest

from tests.support_tv_state_mode import AGENT_ID, Rig, StandbyRemote, failed_open
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    EnvelopeFactory,
    EnvelopeGate,
    TvState,
    TvStatePublisher,
)
from uniover_agent.core.api_features import TV_STATE_MODE_FEATURE, WAKING_FEATURE, ApiFeatures
from uniover_agent.core.domain import TvMode
from uniover_agent.ports import TvUnreachable

# --- o campo no `tv.state.v1` --------------------------------------------------------------------


async def test_new_agent_with_old_api_omits_mode() -> None:
    async def fetch() -> frozenset[str]:
        return frozenset({WAKING_FEATURE})

    clock = FakeClock()
    features = ApiFeatures(fetch, clock)
    transport = FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    publisher = TvStatePublisher(
        transport, envelopes, reports_mode=lambda: features.supports(TV_STATE_MODE_FEATURE)
    )
    assert await features.refresh()
    await publisher.announce(TvState("off", None, None, "hot", mode="standby"))
    assert transport.sent[0]["body"] == {
        "power": "off",
        "volume": None,
        "app": None,
        "connection": "hot",
    }


@pytest.mark.parametrize(
    ("advertised", "expected"),
    [
        (frozenset(), {"connection": "disconnected"}),
        (frozenset({TV_STATE_MODE_FEATURE}), {"connection": "hibernating", "mode": "standby"}),
    ],
)
async def test_a_failed_open_is_only_shown_hibernating_together_with_the_mode(
    advertised: frozenset[str], expected: dict[str, str]
) -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvUnreachable("sem resposta") for _ in range(4)]
    await failed_open(rig)
    rig.manager.note_probe("standby")

    async def fetch() -> frozenset[str]:
        return advertised

    clock = FakeClock()
    features = ApiFeatures(fetch, clock)
    transport = FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    publisher = TvStatePublisher(
        transport, envelopes, reports_mode=lambda: features.supports(TV_STATE_MODE_FEATURE)
    )
    # Antes de a API responder os recursos, e na API anterior, a TV não pode parecer pronta.
    await publisher.announce(rig.manager.snapshot())
    assert await features.refresh()
    await publisher.announce(rig.manager.snapshot())
    bodies = [message["body"] for message in transport.sent]
    assert bodies[0]["connection"] == "disconnected"
    assert "mode" not in bodies[0]
    assert {key: bodies[1][key] for key in expected} == expected
    assert ("mode" in bodies[1]) == ("mode" in expected)


@pytest.mark.parametrize("mode", ["off", "standby", "sleep"])
async def test_mode_is_sent_when_accepted(mode: TvMode) -> None:
    advertised: frozenset[str] = frozenset({TV_STATE_MODE_FEATURE})

    async def fetch() -> frozenset[str]:
        return advertised

    clock = FakeClock()
    features = ApiFeatures(fetch, clock)
    transport = FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    publisher = TvStatePublisher(
        transport, envelopes, reports_mode=lambda: features.supports(TV_STATE_MODE_FEATURE)
    )
    state = TvState("unknown", None, None, "hot", mode=mode)
    await publisher.announce(state)
    assert "mode" not in transport.sent[0]["body"]
    assert await features.refresh()
    await publisher.announce(state)
    assert transport.sent[1]["body"] == {
        "power": "unknown",
        "volume": None,
        "app": None,
        "connection": "hot",
        "mode": mode,
    }
    await publisher.announce(TvState("unknown", None, None, "hot"))
    assert "mode" not in transport.sent[2]["body"]
    advertised = frozenset()
    assert await features.refresh()
    await publisher.announce(state)
    assert "mode" not in transport.sent[3]["body"]


@pytest.mark.parametrize(
    ("advertised", "expected"),
    [
        (frozenset(), {"connection": "disconnected"}),
        (frozenset({TV_STATE_MODE_FEATURE}), {"connection": "hibernating", "mode": "standby"}),
    ],
)
async def test_a_hibernated_standby_tv_is_never_published_as_ready(
    advertised: frozenset[str], expected: dict[str, str]
) -> None:
    rig = Rig(StandbyRemote(), hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.clock.advance(100)
    await rig.manager.hibernate_if_idle()

    async def fetch() -> frozenset[str]:
        return advertised

    clock = FakeClock()
    features = ApiFeatures(fetch, clock)
    transport = FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    publisher = TvStatePublisher(
        transport, envelopes, reports_mode=lambda: features.supports(TV_STATE_MODE_FEATURE)
    )
    assert await features.refresh()
    await publisher.announce(rig.manager.snapshot())
    body = transport.sent[0]["body"]
    assert {key: body[key] for key in expected} == expected
    assert ("mode" in body) == ("mode" in expected)


# --- reconexão: os recursos da conexão anterior não valem até a nova responder --------------------


class Reconnecting:
    """A ligação do agente com a API como em `connection.py`: o estado é anunciado logo depois do
    `hello` e a consulta dos recursos responde depois, para a mesma API ou outra."""

    def __init__(self, rig: Rig) -> None:
        self.api: frozenset[str] = frozenset({TV_STATE_MODE_FEATURE})
        self.clock = FakeClock()
        self.features = ApiFeatures(self._fetch, self.clock)
        self.transport = FakeTransport()
        self.publisher = TvStatePublisher(
            self.transport,
            EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock),
            reports_mode=lambda: self.features.supports_confirmed(TV_STATE_MODE_FEATURE),
        )
        self.rig = rig
        self.features.on_change(lambda: self.publisher.publish(rig.manager.snapshot()))
        self.features.on_confirmed(lambda: self.publisher.publish(rig.manager.snapshot()))

    async def _fetch(self) -> frozenset[str]:
        return self.api

    async def reconnect_to(self, api: frozenset[str]) -> None:
        self.features.connection_lost()
        self.api = api
        # A ordem real: o `hello` sai, o estado é anunciado e só depois a consulta responde.
        await self.publisher.announce(self.rig.manager.snapshot())

    async def drain(self) -> None:
        for _ in range(5):
            await asyncio.sleep(0)


async def hibernated_standby_rig() -> Rig:
    rig = Rig(StandbyRemote(), hibernate_seconds=100)
    await rig.manager.wake()
    rig.remote.push_power(False)
    rig.clock.advance(100)
    await rig.manager.hibernate_if_idle()
    return rig


async def test_reconnecting_to_an_older_api_does_not_announce_the_mode_of_the_old_one() -> None:
    link = Reconnecting(await hibernated_standby_rig())
    assert await link.features.refresh()
    await link.publisher.announce(link.rig.manager.snapshot())
    assert link.transport.sent[-1]["body"]["mode"] == "standby"

    await link.reconnect_to(frozenset())
    body = link.transport.sent[-1]["body"]
    assert "mode" not in body
    assert body["connection"] == "disconnected"

    assert await link.features.refresh()
    await link.drain()
    await link.publisher.announce(link.rig.manager.snapshot())
    body = link.transport.sent[-1]["body"]
    assert "mode" not in body
    assert body["connection"] == "disconnected"
    await link.publisher.aclose()


async def test_reconnecting_to_the_same_api_brings_the_mode_back_once_it_is_confirmed() -> None:
    link = Reconnecting(await hibernated_standby_rig())
    assert await link.features.refresh()

    await link.reconnect_to(frozenset({TV_STATE_MODE_FEATURE}))
    assert "mode" not in link.transport.sent[-1]["body"]
    assert link.transport.sent[-1]["body"]["connection"] == "disconnected"

    assert await link.features.refresh()
    await link.drain()
    assert link.transport.sent[-1]["body"]["mode"] == "standby"
    assert link.transport.sent[-1]["body"]["connection"] == "hibernating"
    await link.publisher.aclose()
