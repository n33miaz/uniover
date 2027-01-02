"""Shared fakes and setup of the PC composition tests."""

import asyncio
import json
from collections.abc import Callable, Sequence
from functools import partial
from typing import Any

import pytest
from websockets.asyncio.client import ClientConnection
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import (
    EXIT_CREDENTIAL_REJECTED,
    silence_noisy_loggers,
)
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.ports.pc_media import NowPlaying

from .support import AGENT_ID, TOKEN, FakeApi, FakeAudio

# Maior que os prazos de 10 s dos roteiros, para a falha deles aparecer primeiro no registro.
RUN_LIMIT_SECONDS = 30.0


class FakeInput:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []

    def move(self, dx: int, dy: int) -> None:
        self.calls.append(("move", dx, dy))

    def scroll(self, horizontal: int, vertical: int) -> None:
        self.calls.append(("scroll", horizontal, vertical))

    def zoom(self, steps: int) -> None:
        self.calls.append(("zoom", steps))

    def click(self, button: str, action: str, modifiers: Sequence[str] = ()) -> None:
        if modifiers:
            self.calls.append(("click", button, action, tuple(modifiers)))
        else:
            self.calls.append(("click", button, action))

    def key(
        self, key: str, modifiers: Sequence[str], *, repeat: int = 1, action: str = "PRESS"
    ) -> None:
        if repeat == 1 and action == "PRESS":
            self.calls.append(("key", key, tuple(modifiers)))
        else:
            self.calls.append(("key", key, tuple(modifiers), repeat, action))

    def type_text(self, text: str) -> None:
        self.calls.append(("text", text))

    def edit_text(self, erase: int, text: str, key: str | None = None) -> None:
        self.calls.append(("edit", erase, text, key))

    def media(self, action: str, steps: int) -> None:
        self.calls.append(("media", action, steps))

    def release_all(self) -> None:
        self.calls.append(("release_all",))

    def release_orphans(self) -> None:
        self.calls.append(("release_orphans",))


class FakePower:
    def __init__(self, hibernation: bool | Exception = True) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.hibernation = hibernation

    def lock(self) -> None:
        self.calls.append(("lock",))

    def sleep(self) -> None:
        self.calls.append(("sleep",))

    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None: ...

    def shutdown(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append(("shutdown", delay_seconds))

    def cancel_shutdown(self, countdown_id: str | None = None) -> bool:
        self.calls.append(("cancel",))
        return True

    def restart(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append(("restart", delay_seconds))

    def hibernation_available(self) -> bool:
        if isinstance(self.hibernation, Exception):
            raise self.hibernation
        return self.hibernation

    def hibernate(self) -> None:
        self.calls.append(("hibernate",))

    def log_off(self) -> None:
        self.calls.append(("log_off",))

    def monitor_off(self) -> None:
        self.calls.append(("monitor_off",))


class FakeLauncher:
    def __init__(self) -> None:
        self.opened: list[str] = []

    def launch(self, target: str) -> None:
        self.opened.append(target)


def parts(settings: Settings) -> tuple[Settings, FakeTransport, EnvelopeFactory]:
    clock = FakeClock()
    return settings, FakeTransport(), EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)


async def run_until_rejected(settings: Settings, store: FakeSecretStore) -> None:
    """Roda o agente até o roteiro recusar a credencial, com prazo para a execução inteira: um
    roteiro que falha derruba só a conexão dele, e o agente reconecta para sempre."""
    async with asyncio.timeout(RUN_LIMIT_SECONDS):
        assert await run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED


class FakeMediaSession:
    def read(self) -> NowPlaying:
        return NowPlaying("playing", "Faixa", "Artista", "Spotify.exe")


class FakeClipboard:
    def __init__(self) -> None:
        self.text = "copiado no PC"

    def read(self) -> str:
        return self.text

    def write(self, text: str) -> None:
        self.text = text


async def hello_capabilities(
    monkeypatch: pytest.MonkeyPatch,
    features: frozenset[str],
    *,
    handover: bool = False,
    hibernation: bool = True,
) -> list[str]:
    """As capacidades do `hello` de um agente com o controle do PC, em API que lista `features`."""
    body = await hello_body(monkeypatch, features, handover=handover, hibernation=hibernation)
    return list(body["capabilities"])


async def hello_body(
    monkeypatch: pytest.MonkeyPatch,
    features: frozenset[str],
    *,
    handover: bool = False,
    hibernation: bool = True,
) -> dict[str, Any]:
    """O corpo do `hello` de um agente com o controle do PC, em API que lista `features`."""

    async def listed(base_url: str, wait_seconds: float = 10.0) -> frozenset[str]:
        return features

    monkeypatch.setattr(connection_module, "fetch_api_features", listed)
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(hibernation),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
        ),
    )

    async def script(connection: ServerConnection) -> None:
        api.received.append(json.loads(await connection.recv()))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            pc_control=True,
            update_handover=handover,
        )
        # Só evita travar a suíte: um erro no roteiro deixaria o agente reconectando sem fim.
        async with asyncio.timeout(60):
            await run_until_rejected(settings, store)
    return dict(api.received[0]["body"])


def hold_agent_message(
    monkeypatch: pytest.MonkeyPatch,
    held: Callable[[dict[str, Any]], bool],
    limit: float = 10.0,
) -> asyncio.Event:
    """Segura no agente o envio das mensagens `held` até o evento devolvido abrir.

    Imita a máquina carregada sem relógio de parede: a mensagem só sai quando o teste deixa, depois
    de qualquer prazo fixo que o servidor falso desse a ela.
    Se o evento não abre em `limit` segundos,
    o envio falha com uma mensagem clara em vez de travar a execução."""
    gate = asyncio.Event()
    original = ClientConnection.send

    async def send(self: ClientConnection, message: Any, *args: Any, **kwargs: Any) -> None:
        if isinstance(message, str) and held(json.loads(message)):
            try:
                async with asyncio.timeout(limit):
                    await gate.wait()
            except TimeoutError:
                raise AssertionError(f"held message never released: {message[:80]}") from None
        await original(self, message, *args, **kwargs)

    monkeypatch.setattr(ClientConnection, "send", send)
    return gate


def open_when_the_server_reads(
    monkeypatch: pytest.MonkeyPatch,
    gate: asyncio.Event,
    after: Callable[[dict[str, Any]], bool] | None = None,
) -> None:
    """Abre `gate` quando o servidor falso lê a mensagem `after` (sem ela: assim que ele pede para
    ler). Um roteiro que só lê depois de fechar a conexão nunca recebe o que ficou segurado."""
    original = ServerConnection.recv

    async def recv(self: ServerConnection, *args: Any, **kwargs: Any) -> Any:
        if after is None:
            gate.set()
        raw = await original(self, *args, **kwargs)
        if after is not None and isinstance(raw, str) and after(json.loads(raw)):
            gate.set()
        return raw

    monkeypatch.setattr(ServerConnection, "recv", recv)
