"""A delivery ends with the connection it came by, in the agent as it runs (ADR 0062)."""

import asyncio
import json
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters import tv_samsung
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition import tv_access
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED
from uniover_agent.config import Settings

from .support import AGENT_ID, FakeApi, dump, envelope
from .support_handover_run import features_of, next_frame, pc_input_patch, store
from .support_pc_composition import FakeInput
from .support_tv_access import FIRST, FakeWindow

ADDRESS = "192.168.0.11"
TV_ID = opaque_id(DiscoveredTv(ADDRESS, "samsung", ("synthetic-device-0001",)))
BEGIN = {"transferId": FIRST, "tvId": TV_ID, "name": "Sala"}


@pytest.fixture
def window(monkeypatch: pytest.MonkeyPatch) -> FakeWindow:
    async def no_info(_host: str) -> None:
        return None

    found = FakeWindow()
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", no_info)
    monkeypatch.setattr(tv_access, "AccessCodeWindow", lambda: found)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pc_input_patch(monkeypatch, FakeInput())
    return found


def settings_for(api: FakeApi, lane: bool) -> Settings:
    return Settings(
        api_url=api.http_url,
        agent_id=AGENT_ID,
        allow_insecure=True,
        tv_kind="samsung",
        tv_host=ADDRESS,
        tv_id_hint="synthetic-device-0001",
        tv_lane_thread=lane,
    )


async def begin(connection: ServerConnection, number: int, seen: list[Any]) -> str:
    """Sends one `begin`; the code of its answer. The offer comes before it."""
    command = envelope(
        "tv.access.begin.v1", BEGIN, id=f"0192f1e4-0000-7000-8000-00000000000{number}"
    )
    await connection.send(dump(command))
    while True:
        result = await next_frame(connection, "command.result.v1", seen)
        if result["correlationId"] == command["id"]:
            return str(result["body"].get("error", {}).get("code", "ok"))


@pytest.mark.parametrize("lane", [False, True], ids=["main-loop", "tv-lane"])
@pytest.mark.parametrize("how", ["lost", "replaced"])
async def test_the_open_delivery_ends_with_its_connection(
    monkeypatch: pytest.MonkeyPatch, window: FakeWindow, lane: bool, how: str
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(frozenset()))
    codes: list[str] = []
    seen: list[Any] = []
    swapped = asyncio.Event()

    async def script(connection: ServerConnection) -> None:
        hello = json.loads(await connection.recv())
        seen.append(hello)
        if not codes:
            codes.append(await begin(connection, 1, seen))
            codes.append(await begin(connection, 2, seen))
            if how == "lost":
                await connection.close(4411, "server-restart")
                return
            notice = envelope("api.restart.v1", {"serverInstance": "srv-old"})
            await connection.send(dump(notice))
            await swapped.wait()
            await connection.close(4411, "server-restart")
            return
        if how == "replaced":
            body = {"instanceId": hello["body"]["instanceId"]}
            accepted = envelope("agent.handover.accepted.v1", body, correlation_id=hello["id"])
            await connection.send(dump(accepted))
        codes.append(await begin(connection, 3, seen))
        swapped.set()
        await connection.close(4403, "revoked")

    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(settings_for(api, lane), store), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    # The first is open when the second arrives, and gone when the next connection brings another.
    assert codes == ["ok", "busy", "ok"]
    assert len([frame for frame in seen if frame["type"] == "tv.access.offer.v1"]) == 2
    assert window.ended
    # The API lists nothing: the agent says nothing about the capability.
    hellos = [frame for frame in seen if frame["type"] == "agent.hello.v1"]
    assert len(hellos) >= 2
    said = {name for hello in hellos for name in hello["body"]["capabilities"]}
    assert not any(name.startswith("tv.access.") for name in said)


async def test_the_agent_declares_only_the_version_it_carries_out(
    monkeypatch: pytest.MonkeyPatch, window: FakeWindow
) -> None:
    listed = frozenset({"tv.access.v1", "tv.access.v2"})
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(listed))
    said: list[set[str]] = []

    async def script(connection: ServerConnection) -> None:
        # The first `hello` may leave before the API says what it accepts.
        while not said or not any(name.startswith("tv.access.") for name in said[-1]):
            hello = await next_frame(connection, "agent.hello.v1", [])
            said.append(set(hello["body"]["capabilities"]))
        await connection.close(4403, "revoked")

    async with FakeApi(script) as api:
        await asyncio.wait_for(run(settings_for(api, lane=False), store), 30)
    assert {name for name in said[-1] if name.startswith("tv.access.")} == {"tv.access.v2"}
    assert window.shown == []
