"""Fakes e helpers dos testes da passagem sem queda (`run --handover`).

O servidor falso faz o papel da API. Nada aqui toca na instalação real (a pasta é a do teste).
"""

import asyncio
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.pc_windows import WindowsPcInput
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.tv import build_tv
from uniover_agent.config import Settings
from uniover_agent.core.api_features import HANDOVER_FEATURE

from .support import AGENT_ID, TOKEN, FakeApi, dump, envelope
from .support_pc_composition import FakeInput, FakeLauncher, FakePower
from .test_tv_composition import TV_HOST

CANDIDATE_PATH = f"/api/v1/devices/agents/{AGENT_ID}/ws/handover"


# Resposta da rota pública `devices/info` de uma API que sabe passar a conexão.
LISTED = frozenset({"agent.diagnostics.v1", "pc.key.v2", "pc.text.v2", HANDOVER_FEATURE})


def features_of(found: frozenset[str] | None) -> Callable[..., Awaitable[frozenset[str] | None]]:
    async def fetch(base_url: str, wait_seconds: float = 10.0) -> frozenset[str] | None:
        return found

    return fetch


def settings_for(api: FakeApi) -> Settings:
    return Settings(
        api_url=api.http_url,
        agent_id=AGENT_ID,
        allow_insecure=True,
        pc_control=True,
        update_handover=True,
    )


def tv_settings(api: FakeApi) -> Settings:
    return Settings(
        api_url=api.http_url,
        agent_id=AGENT_ID,
        allow_insecure=True,
        tv_host=TV_HOST,
        pc_control=True,
        update_handover=True,
    )


def store() -> FakeSecretStore:
    secrets = FakeSecretStore()
    secrets.set(AGENT_ID, TOKEN)
    return secrets


def runtime() -> Path:
    return installation_base() / "runtime"


async def accept(connection: ServerConnection, hello: dict[str, Any]) -> None:
    """O que a API faz com a candidata promovida: confirma, citando o id do hello e o instanceId."""
    ack = envelope(
        "agent.handover.accepted.v1",
        {"instanceId": hello["body"]["instanceId"]},
        correlation_id=hello["id"],
    )
    await connection.send(dump(ack))


def now_stamp() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def ready_mark_written() -> bool:
    path = runtime() / "connected.json"
    try:
        return "readyAt" in json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return False


# Folga sobre um prazo configurado: cobre a carga da máquina (laço e threads atrasados) sem deixar
# passar uma espera que ignorasse o prazo (o padrão de produção é de dezenas de segundos).
DEADLINE_MARGIN_SECONDS = 1.5


def assert_within_deadline(elapsed: float, deadline: float) -> None:
    """A espera acabou por causa do prazo: não antes dele, e não muito depois."""
    # O relógio monotônico do Windows anda em passos de ~16 ms.
    assert elapsed >= deadline - 0.05, f"saiu em {elapsed:.2f} s, antes do prazo de {deadline} s"
    assert elapsed <= deadline + DEADLINE_MARGIN_SECONDS, (
        f"saiu em {elapsed:.2f} s, prazo de {deadline} s + {DEADLINE_MARGIN_SECONDS} s de folga"
    )


async def wait_until(condition: Callable[[], bool], seconds: float = 10.0) -> None:
    # Condições de fora do laço (arquivo, outra thread) não têm evento: consulta-as com prazo.
    async with asyncio.timeout(seconds):
        while not condition():  # noqa: ASYNC110
            await asyncio.sleep(0.05)


async def next_frame(connection: ServerConnection, frame_type: str, seen: list[Any]) -> Any:
    """Lê os quadros do agente até o do tipo pedido (guarda todos em `seen`)."""
    async with asyncio.timeout(10):
        while True:
            frame = json.loads(await connection.recv())
            seen.append(frame)
            if frame["type"] == frame_type:
                return frame


def pc_input_patch(
    monkeypatch: pytest.MonkeyPatch, pc_input: FakeInput | WindowsPcInput, **options: Any
) -> None:
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=pc_input,
            power=FakePower(),
            launcher=FakeLauncher(),
            **options,
        ),
    )


def slow_tv_prepare(
    monkeypatch: pytest.MonkeyPatch,
    gate: asyncio.Event,
    *,
    fail: bool = False,
    finished: asyncio.Event | None = None,
) -> None:
    """Acrescenta ao preparo da TV um passo que espera `gate` e então declara uma capacidade (ou
    falha)."""
    real_build_tv = build_tv

    def build_tv_with_slow_prepare(*args: Any, **kwargs: Any) -> Any:
        setup = real_build_tv(*args, **kwargs)
        assert setup is not None

        async def prepare() -> None:
            try:
                await gate.wait()
                if fail:
                    raise RuntimeError("o ADB falhou")
                setup.capabilities.append("tv.focus-catalog.v1")
            finally:
                if finished is not None:
                    finished.set()

        setup.prepare.append(prepare)
        return setup

    monkeypatch.setattr(connection_module, "build_tv", build_tv_with_slow_prepare)
