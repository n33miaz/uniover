import asyncio
import json
from typing import (
    Any,
)

import pytest

from uniover_agent.adapters.fakes import (
    FakeSecretStore,
)
from uniover_agent.composition import (
    connection as connection_module,
)
from uniover_agent.composition.connection import (
    run,
)
from uniover_agent.config import (
    Settings,
)

from .support import (
    AGENT_ID,
    TOKEN,
    FakeApi,
)


async def test_a_reconnect_to_an_older_api_drops_the_uptime_the_last_one_listed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A API que atendeu a primeira conexão lista `agent.hello.uptime`; depois da queda a nova
    # conexão cai numa anterior (volta de versão), que recusaria o hello inteiro com o campo.
    monkeypatch.setattr(connection_module, "windows_uptime_seconds", lambda: 5400.0)
    older_after_drop = asyncio.Event()

    async def api_features(base_url: str, wait_seconds: float = 10.0) -> frozenset[str] | None:
        if older_after_drop.is_set():
            # A resposta da conexão nova demora: o hello sai antes dela.
            await asyncio.sleep(0.5)
            return frozenset()
        return frozenset({"agent.hello.uptime"})

    monkeypatch.setattr(connection_module, "fetch_api_features", api_features)
    seen: list[dict[str, Any]] = []

    async def script(connection: Any) -> None:
        async with asyncio.timeout(0.25):
            try:
                async for raw in connection:
                    message = json.loads(raw)
                    if message["type"] == "agent.hello.v1":
                        seen.append(message["body"])
                        break
            except TimeoutError:
                pass
        if len(seen) == 1:
            older_after_drop.set()
            await connection.close(1011, "restart")
        else:
            await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True)
        await asyncio.wait_for(run(settings, lambda: store), timeout=30)

    assert len(seen) == 2
    assert seen[0]["uptimeSeconds"] == 5400
    assert "uptimeSeconds" not in seen[1]


@pytest.mark.parametrize(
    "after_drop",
    [
        pytest.param(frozenset({"agent.hello.uptime"}), id="only-removes"),
        pytest.param(frozenset({"agent.hello.uptime", "agent.restart.v1"}), id="also-adds"),
    ],
)
async def test_a_changed_list_after_a_reconnect_resends_the_uptime_once(
    monkeypatch: pytest.MonkeyPatch, after_drop: frozenset[str]
) -> None:
    monkeypatch.setattr(connection_module, "windows_uptime_seconds", lambda: 5400.0)
    dropped = asyncio.Event()

    async def api_features(base_url: str, wait_seconds: float = 10.0) -> frozenset[str] | None:
        if dropped.is_set():
            return after_drop
        return frozenset({"agent.hello.uptime", "agent.handover.v1"})

    monkeypatch.setattr(connection_module, "fetch_api_features", api_features)
    connections: list[list[int | None]] = []

    async def script(connection: Any) -> None:
        uptimes: list[int | None] = []
        connections.append(uptimes)
        # O prazo fica por fora do `try`: estourar dentro dele derrubaria esta conexão, e a
        # seguinte corrigiria o hello por outro caminho. Depois do primeiro hello, a segunda
        # conexão continua lendo para pegar também um reenvio repetido.
        try:
            async with asyncio.timeout(1.0):
                async for raw in connection:
                    message = json.loads(raw)
                    if message["type"] == "agent.hello.v1":
                        uptimes.append(message["body"].get("uptimeSeconds"))
                        if not dropped.is_set():
                            break
        except TimeoutError:
            pass
        if not dropped.is_set():
            dropped.set()
            await connection.close(1011, "restart")
        else:
            await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True)
        await asyncio.wait_for(run(settings, lambda: store), timeout=30)

    # Na segunda conexão: o hello sem o tempo (a lista ainda não confirmada) e um só reenvio.
    assert connections == [[5400], [None, 5400]]
