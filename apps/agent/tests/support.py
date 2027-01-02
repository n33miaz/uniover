"""Apoio dos testes: envelopes válidos e um servidor WebSocket falso local (sem rede externa)."""

import asyncio
import ctypes
import json
import os
import signal
import subprocess
import sys
import time
import uuid
from collections.abc import Awaitable, Callable
from ctypes import wintypes
from dataclasses import dataclass
from http import HTTPStatus
from pathlib import Path
from types import TracebackType
from typing import Any

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.datastructures import Headers
from websockets.http11 import Request, Response

from uniover_agent.core import ProcessMessage
from uniover_agent.ports.pc import VolumeState

AGENT_ID = "pc-casa"
# O que uma TV Android declara no `hello` além do tipo e do `tv.remote`: desligar com leitura e as
# teclas opcionais, o pareamento pelo app e a procura de TVs na rede.
ANDROID_KEYS = [
    "tv.power.off.v1",
    "tv.power.on.v1",
    "tv.key.v3",
    "tv.key.INPUT",
    "tv.pair.v1",
    "tv.discovery.v1",
    "tv.select.v1",
    "tv.power.on.target.v1",
    "tv.power.off.target.v1",
    "tv.target.v1",
]
# These wait for an API that lists them in `features`; the one of the tests does not by default.
UNLISTED_KEYS = frozenset(
    {"tv.select.v1", "tv.power.on.target.v1", "tv.power.off.target.v1", "tv.target.v1"}
)
TOKEN = "uo_dev_TOKEN-SECRETO-DE-TESTE"
# `Invoke-Rollback` e `Invoke-PointerRollback` (tools/run-agent.ps1) registram isto após a gravação.
SUPERVISOR_ROLLBACK_LOG = "voltei para a versao anterior"
# Só para um teste travado: a espera acaba junto com o trabalho, nunca por este prazo.
DRAIN_LIMIT_SECONDS = 60.0


def envelope(
    message_type: str,
    body: dict[str, Any],
    *,
    correlation_id: str | None = None,
    source: str = "api",
    target: str = f"agent:{AGENT_ID}",
    **overrides: Any,
) -> dict[str, Any]:
    data: dict[str, Any] = {
        "v": 1,
        "id": str(uuid.uuid4()),
        "type": message_type,
        "source": source,
        "target": target,
        "ts": "2026-10-19T12:00:00.000Z",
        "correlationId": correlation_id,
        "body": body,
    }
    data.update(overrides)
    return data


def tv_key(key: str = "VOLUME_UP", correlation_id: str | None = None, **kw: Any) -> dict[str, Any]:
    return envelope("tv.key.v1", {"key": key}, correlation_id=correlation_id, **kw)


def dump(data: dict[str, Any]) -> str:
    return json.dumps(data)


async def drain_all(process: ProcessMessage) -> None:
    """Espera terminar tudo o que o processo aceitou, por mais lenta que a máquina esteja."""
    await process.drain(DRAIN_LIMIT_SECONDS)


Script = Callable[[ServerConnection], Awaitable[None]]


async def beat_now(seconds: float) -> None:
    """Espera do batimento que só cede a vez ao laço: o batimento sai sem esperar o relógio."""
    await asyncio.sleep(0)


class BeatTicker:
    """Espera do batimento controlada pelo teste: cada `tick()` libera uma volta do laço.

    Nada aqui olha o relógio de verdade: a quantidade de batimentos depende só de quantos `tick()`
    o teste deu, nunca da carga da máquina. `requested` guarda cada intervalo pedido pelo laço.
    """

    def __init__(self) -> None:
        self.requested: list[float] = []
        self._ticks = asyncio.Semaphore(0)

    async def sleep(self, seconds: float) -> None:
        self.requested.append(seconds)
        await self._ticks.acquire()

    def tick(self, times: int = 1) -> None:
        for _ in range(times):
            self._ticks.release()


class FakeAudio:
    """O áudio do PC de mentira: nenhum teste mexe no volume de verdade."""

    def __init__(self, level: int = 40, muted: bool = False) -> None:
        self.level = level
        self.muted = muted
        self.calls: list[tuple[str, int | bool]] = []
        self.failure: Exception | None = None

    def read(self) -> VolumeState:
        if self.failure is not None:
            raise self.failure
        return VolumeState(self.level, self.muted)

    def set_level(self, level: int) -> None:
        if self.failure is not None:
            raise self.failure
        self.calls.append(("level", level))
        self.level = level

    def set_muted(self, muted: bool) -> None:
        if self.failure is not None:
            raise self.failure
        self.calls.append(("muted", muted))
        self.muted = muted


class FakeApi:
    """Servidor WebSocket falso: guarda cabeçalhos e mensagens e roda o roteiro de cada conexão."""

    def __init__(self, script: Script | None = None, *, reject_status: int | None = None) -> None:
        self.script = script
        self.reject_status = reject_status
        self.authorizations: list[str | None] = []
        self.paths: list[str] = []
        self.received: list[dict[str, Any]] = []
        self.connections = 0
        self._server: Server | None = None
        self.port = 0

    async def _process(self, connection: ServerConnection, request: Request) -> Response | None:
        self.authorizations.append(request.headers.get("Authorization"))
        self.paths.append(request.path)
        if self.reject_status is not None:
            status = HTTPStatus(self.reject_status)
            return Response(status.value, status.phrase, Headers(), b"")
        return None

    async def _handle(self, connection: ServerConnection) -> None:
        self.connections += 1
        if self.script is not None:
            await self.script(connection)
        try:
            async for raw in connection:
                self.received.append(json.loads(raw))
        except Exception:  # noqa: S110 - o cliente fechou; o teste só observa
            pass

    async def __aenter__(self) -> FakeApi:
        self._server = await serve(
            self._handle, "127.0.0.1", 0, process_request=self._process, max_size=2**20
        )
        self.port = next(iter(self._server.sockets)).getsockname()[1]
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        assert self._server is not None
        self._server.close()
        await self._server.wait_closed()

    @property
    def url(self) -> str:
        return f"ws://127.0.0.1:{self.port}/api/v1/devices/agents/{AGENT_ID}/ws"

    @property
    def http_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"


async def read_until(
    connection: ServerConnection,
    api: FakeApi,
    arrived: Callable[[list[dict[str, Any]]], bool],
) -> None:
    """Read into `api.received` until `arrived` holds; the deadline only stops a hang."""
    async with asyncio.timeout(20):
        while not arrived(api.received):
            api.received.append(json.loads(await connection.recv()))


def powershell_write_atomic(path_expr: str, value_expr: str) -> str:
    """Trecho de PowerShell que grava `value_expr` em `path_expr` de uma vez só.

    Grava num temporário e renomeia: quem espera o arquivo aparecer nunca o encontra aberto para
    escrita (no Windows, a leitura concorrente é negada) nem pela metade.
    """
    return (
        f"$__marker = {path_expr}\n"
        f"Set-Content -LiteralPath ($__marker + '.tmp') -Value {value_expr} -Encoding UTF8\n"
        "Move-Item -LiteralPath ($__marker + '.tmp') -Destination $__marker -Force\n"
    )


def read_text_retrying(path: Path, *, encoding: str = "utf-8", seconds: float = 10.0) -> str:
    """Lê o arquivo; se o Windows negar por ele estar aberto por quem escreve, tenta de novo."""
    end = time.monotonic() + seconds
    while True:
        try:
            return path.read_text(encoding=encoding)
        except PermissionError:
            if time.monotonic() >= end:
                raise
            time.sleep(0.05)


def read_now(path: Path, *, encoding: str = "ascii") -> str:
    """O arquivo como está agora, ou vazio se ainda não existe ou está aberto por quem escreve.

    O supervisor cria `.blocked-versions`, `.deferred-versions` e `stop-reason.txt` vazios e só
    depois escreve: quem confere a existência e lê na hora pode pegar o arquivo vazio. Espere o
    conteúdo com `wait_for(lambda: ... in read_now(...))` em vez de esperar o arquivo existir."""
    try:
        return path.read_text(encoding=encoding)
    except OSError:
        return ""


def read_pid(path: Path, seconds: float = 60.0) -> int | None:
    """O PID que um processo filho grava com `Set-Content` (número e quebra de linha), ou `None`.

    Espera o arquivo existir, abrir (o Windows recusa a leitura enquanto quem escreve o segura) e
    estar completo: sem a quebra de linha final, a gravação ainda não terminou."""
    end = time.monotonic() + seconds
    while True:
        try:
            text = path.read_text(encoding="ascii")
        except OSError:
            text = ""
        if text.endswith("\n") and text.strip().isdigit():
            return int(text.strip())
        if time.monotonic() >= end:
            return None
        time.sleep(0.1)


def created_at(pid: int) -> int | None:
    """Quando o processo VIVO que tem este número nasceu (FILETIME em UTC), ou `None` se não há."""
    if sys.platform != "win32":
        return None
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.GetProcessTimes.argtypes = (wintypes.HANDLE, *[ctypes.POINTER(wintypes.FILETIME)] * 4)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    handle = kernel.OpenProcess(0x00101000, False, pid)
    if not handle:
        # 87: ninguém tem o número. 5: é de outro usuário, logo não é um processo do teste.
        error = ctypes.get_last_error()
        if error in (5, 87):
            return None
        raise ctypes.WinError(error)
    try:
        # Um processo encerrado ainda abre enquanto alguém o segura: 0 é "já terminou".
        if kernel.WaitForSingleObject(handle, 0) == 0:
            return None
        times = [wintypes.FILETIME() for _ in range(4)]
        if not kernel.GetProcessTimes(handle, *[ctypes.byref(item) for item in times]):
            raise ctypes.WinError(ctypes.get_last_error())
        return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
    finally:
        kernel.CloseHandle(handle)


@dataclass(frozen=True)
class StartedProcess:
    """Um processo que o teste abriu: o número sozinho não o identifica, o Windows o reaproveita."""

    pid: int
    created: int

    def alive(self) -> bool:
        return created_at(self.pid) == self.created

    def wait_end(self, seconds: float) -> bool:
        end = time.monotonic() + seconds
        while self.alive():
            if time.monotonic() >= end:
                return False
            time.sleep(0.1)
        return True

    def end(self) -> None:
        if self.alive():
            os.kill(self.pid, signal.SIGTERM)


def record_started(variable: str, path: Path) -> str:
    """Linha de PowerShell que grava o número e o nascimento do processo de `$variable`."""
    return (
        f"Set-Content -LiteralPath '{path}' "
        f"-Value ([string]${variable}.Id+' '+${variable}.StartTime.ToFileTimeUtc())\n"
    )


def read_started(path: Path, seconds: float = 60.0) -> StartedProcess | None:
    """O processo gravado por `record_started`, ou `None`; espera a gravação como `read_pid`."""
    end = time.monotonic() + seconds
    while True:
        try:
            text = path.read_text(encoding="ascii")
        except OSError:
            text = ""
        fields = text.split()
        if text.endswith("\n") and len(fields) == 2:
            return StartedProcess(int(fields[0]), int(fields[1]))
        if time.monotonic() >= end:
            return None
        time.sleep(0.1)


def end_started(*paths: Path) -> None:
    """Encerra só o que o teste abriu e ainda vive, conferindo o nascimento."""
    for path in paths:
        leftover = read_started(path, 5) if path.exists() else None
        if leftover is not None:
            leftover.end()


def kill_tree(process: subprocess.Popen[Any]) -> None:
    """Encerra o processo e os filhos: o `python.exe` do venv no Windows é um lançador que cria o
    interpretador de verdade como filho, e matar só o lançador deixaria o filho vivo."""
    if sys.platform == "win32":
        subprocess.run(  # noqa: S603 - ferramenta do sistema, argumentos fixos
            ["taskkill", "/F", "/T", "/PID", str(process.pid)],  # noqa: S607
            capture_output=True,
            check=False,
        )
    else:
        process.kill()
    process.wait(timeout=30)
