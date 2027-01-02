"""A PC with no TV set still searches for TVs and takes the one chosen in the app.

It declares only the search and the choice: every other `tv.*` capability says "this PC drives a
TV" to the API.
"""

import json
import tomllib
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters import local_networks
from uniover_agent.adapters.fakes import FakeSecretStore, FakeTvRemote
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.local_networks import LocalInterface
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.system import silence_noisy_loggers
from uniover_agent.config import Settings, config_path

from .support import (
    AGENT_ID,
    ANDROID_KEYS,
    TOKEN,
    UNLISTED_KEYS,
    FakeApi,
    dump,
    envelope,
)
from .support_handover_run import features_of
from .support_pc_composition import run_until_rejected
from .test_tv_composition import TV_HOST, pair_fake_tv

SAMSUNG = DiscoveredTv("192.168.0.50", "samsung", ("duid-1",), "Sala")
ANDROID = DiscoveredTv("192.168.0.77", "android", ("serial-2", "AA:BB:CC:00:00:77"), "Quarto")
REQUEST_ID = "0192f1e4-0000-7000-8000-0000000000d0"
SEARCH_ID = "0192f1e4-0000-7000-8000-0000000000d1"
SELECT_ID = "0192f1e4-0000-7000-8000-0000000000d2"
WAKE_ID = "0192f1e4-0000-7000-8000-0000000000d3"
SEARCH = envelope("tv.discover.v1", {"requestId": REQUEST_ID}, id=SEARCH_ID)
SELECT = envelope("tv.select.v1", {"tvId": opaque_id(ANDROID)}, id=SELECT_ID)
WAKE = envelope("tv.wake.v1", {}, id=WAKE_ID)


@pytest.fixture
def scans(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Two TVs on the network of this PC; each search of it adds one item to the list."""
    done: list[str] = []

    async def scan() -> list[DiscoveredTv]:
        done.append("scan")
        return [SAMSUNG, ANDROID]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    monkeypatch.setattr(
        local_networks, "local_interfaces", lambda: [LocalInterface("192.168.0.5", 24)]
    )
    monkeypatch.setattr(
        connection_module,
        "fetch_api_features",
        features_of(frozenset({"agent.diagnostics.v1", "tv.pair.v1", "tv.select.v1"})),
    )
    return done


async def serve(*commands: dict[str, Any], **tv: Any) -> list[dict[str, Any]]:
    """Runs the agent, sends each command after the answer to the one before; what it sent."""
    received: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        received.append(json.loads(await connection.recv()))
        for command in commands:
            await connection.send(dump(command))
            while received[-1].get("correlationId") != command["id"] or (
                received[-1]["type"] != "command.result.v1"
            ):
                received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=False, **tv
        )
        await run_until_rejected(settings, store)
    return received


def result_of(received: list[dict[str, Any]], command_id: str) -> dict[str, Any]:
    [body] = [
        message["body"]
        for message in received
        if message["type"] == "command.result.v1" and message["correlationId"] == command_id
    ]
    assert isinstance(body, dict)
    return body


async def test_the_hello_declares_only_the_search_and_the_choice(scans: list[str]) -> None:
    received = await serve(WAKE)

    assert received[0]["type"] == "agent.hello.v1"
    assert received[0]["body"]["capabilities"] == [
        "transport.keepalive.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "agent.diagnostics.v1",
        "tv.discovery.v1",
        "tv.select.v1",
    ]
    assert "tv" not in received[0]["body"]
    assert not [message for message in received if message["type"] == "tv.state.v1"]
    assert result_of(received, WAKE_ID)["error"]["code"] == "rejected"
    # Nobody asked for a search, so nothing went to the network.
    assert scans == []


@pytest.mark.parametrize("left_over", [{}, {"tv_id_hint": "duid-1", "tv_mac": "AA:BB:CC:00:00:77"}])
async def test_a_search_lists_the_tvs_and_none_is_controlled(
    scans: list[str], left_over: dict[str, str]
) -> None:
    received = await serve(SEARCH, **left_over)

    [found] = [message for message in received if message["type"] == "tv.discovery.v1"]
    assert found["body"]["requestId"] == REQUEST_ID
    assert found["body"]["tvs"] == [
        {"id": opaque_id(tv), "kind": tv.kind, "name": tv.name, "controlled": False}
        for tv in (SAMSUNG, ANDROID)
    ]
    assert result_of(received, SEARCH_ID) == {"ok": True}
    assert scans == ["scan"]
    sent = json.dumps(received)
    assert not [tv.host for tv in (SAMSUNG, ANDROID) if tv.host in sent]


@pytest.mark.usefixtures("scans")
async def test_a_choice_saves_the_tv_and_asks_for_the_restart() -> None:
    received = await serve(SEARCH, SELECT)

    assert result_of(received, SELECT_ID) == {"ok": True}
    assert tomllib.loads(config_path().read_text(encoding="utf-8")) == {
        "tv_kind": "android",
        "tv_host": ANDROID.host,
        "tv_id_hint": "serial-2",
        "tv_mac": "AA:BB:CC:00:00:77",
        "tv_name": f"tv-{opaque_id(ANDROID)}",
    }
    assert (installation_base() / "runtime" / "restart-now").exists()


@pytest.mark.usefixtures("scans")
async def test_a_choice_before_any_search_is_refused() -> None:
    received = await serve(SELECT)

    assert result_of(received, SELECT_ID)["error"]["code"] == "tv_not_found"
    assert not config_path().exists()
    assert not (installation_base() / "runtime" / "restart-now").exists()


async def test_with_a_tv_the_hello_is_the_same_as_before(
    monkeypatch: pytest.MonkeyPatch, scans: list[str]
) -> None:
    pair_fake_tv(monkeypatch, FakeTvRemote())

    received = await serve(tv_host=TV_HOST)

    assert received[0]["body"]["capabilities"] == [
        "transport.keepalive.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "agent.diagnostics.v1",
        "tv.remote",
        "tv.kind.android",
        # This API does not list the targets in `features`.
        *[key for key in ANDROID_KEYS if key == "tv.select.v1" or key not in UNLISTED_KEYS],
    ]
    assert received[0]["body"]["tv"] == {"kind": "android", "host": TV_HOST}
    assert scans == []
