"""Partida da passagem: os prazos, consulta à API e desistência antes de abrir qualquer coisa."""

import asyncio
import time

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import EXIT_HANDOVER_UNSUPPORTED
from uniover_agent.config import Settings

from .support import AGENT_ID, FakeApi
from .support_handover_run import CANDIDATE_PATH, LISTED, features_of, runtime, settings_for, store


async def test_a_handover_start_falls_back_when_the_handover_is_off_in_the_config() -> None:
    # `update_handover` desligada (o padrão): nada é aberto, nem a API é consultada.
    async with FakeApi() as api:
        settings = Settings(
            api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=True
        )
        assert settings.update_handover is False
        code = await run(settings, store, handover=True)
    assert code == EXIT_HANDOVER_UNSUPPORTED
    assert api.connections == 0
    assert not (runtime() / "run-state.json").exists()


async def test_the_confirmation_deadline_counts_from_the_start_and_never_passes_the_supervisors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 1_000.0
    monkeypatch.setattr(time, "time", lambda: now)
    monkeypatch.setattr(connection_module, "HANDOVER_CONFIRM_SECONDS", 40.0)
    monkeypatch.delenv(connection_module.HANDOVER_DEADLINE_ENV, raising=False)
    assert connection_module._handover_budget() == 40.0
    monkeypatch.setenv(connection_module.HANDOVER_DEADLINE_ENV, str(now + 12))
    assert connection_module._handover_budget() == 12.0
    # Um prazo absoluto que já passou deixa só o mínimo (a execução desiste logo, sem bloquear).
    monkeypatch.setenv(connection_module.HANDOVER_DEADLINE_ENV, str(now - 30))
    assert connection_module._handover_budget() == 1.0
    monkeypatch.setenv(connection_module.HANDOVER_DEADLINE_ENV, "lixo")
    assert connection_module._handover_budget() == 40.0
    monkeypatch.delenv(connection_module.HANDOVER_TAKEOVER_SECONDS_ENV, raising=False)
    assert connection_module._handover_takeover_budget() == 30.0
    monkeypatch.setenv(connection_module.HANDOVER_TAKEOVER_SECONDS_ENV, "12")
    assert connection_module._handover_takeover_budget() == 12.0
    monkeypatch.setenv(connection_module.HANDOVER_TAKEOVER_SECONDS_ENV, "0")
    assert connection_module._handover_takeover_budget() == 30.0


async def test_a_handover_start_falls_back_when_the_api_does_not_list_the_feature(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(frozenset({"x"})))
    async with FakeApi() as api:
        code = await run(settings_for(api), store, handover=True)
    assert code == EXIT_HANDOVER_UNSUPPORTED
    # Nada foi aberto nem gravado: o supervisor só troca de caminho.
    assert api.connections == 0
    assert not (runtime() / "run-state.json").exists()
    assert not (runtime() / "connected.json").exists()


async def test_a_handover_start_falls_back_when_the_api_cannot_be_asked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(None))
    monkeypatch.setattr(connection_module, "HANDOVER_PROBE_SECONDS", 0.0)
    async with FakeApi() as api:
        code = await run(settings_for(api), store, handover=True)
    assert code == EXIT_HANDOVER_UNSUPPORTED
    assert api.connections == 0


async def test_a_handover_start_falls_back_when_the_api_instance_has_no_candidate_route(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A consulta de partida disse que a API sabia, mas a instância que atende a conexão é uma
    # anterior (troca em andamento): a rota da candidata responde 404, ninguém é substituído e a
    # execução desiste sem abrir nada.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: False)  # a antiga serve
    async with FakeApi(reject_status=404) as api:
        code = await asyncio.wait_for(run(settings_for(api), store, handover=True), 15)
    assert code == EXIT_HANDOVER_UNSUPPORTED
    assert api.paths == [CANDIDATE_PATH]
    assert not (runtime() / "run-state.json").exists()
    assert not (runtime() / "connected.json").exists()


async def test_the_feature_probe_is_bounded_by_the_clock_not_by_the_sleeps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Cada consulta gasta 3 s (o prazo dela): contar só as esperas deixaria passar do prazo.
    clock = FakeClock()
    calls: list[float] = []

    async def fetch(base_url: str, wait_seconds: float = 10.0) -> frozenset[str] | None:
        calls.append(clock.monotonic())
        clock.advance(3.0)
        return None

    monkeypatch.setattr(connection_module, "fetch_api_features", fetch)
    found = await connection_module._handover_features("http://x", clock)
    assert found is None
    assert clock.monotonic() <= connection_module.HANDOVER_PROBE_SECONDS + 3.0 + 2.0
    # Com 15 s de prazo, 3 s por consulta e 2 s de espera: no máximo 4 consultas (e não 8).
    assert len(calls) <= 4
