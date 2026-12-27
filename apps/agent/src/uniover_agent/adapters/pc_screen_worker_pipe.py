"""IPC between the screen worker and its parent process."""

import asyncio
import contextlib
import json
import os
import sys
from collections.abc import Callable
from typing import Any

from uniover_agent.core.pc.unlock_exchange import UNLOCK_CODES, UNLOCK_KINDS

MAX_OFFER_BYTES = 128 * 1024
MAX_COMMAND_BYTES = 4096


def answer_unlock(
    line: bytes,
    reply: Callable[[dict[str, Any]], None],
    client: Callable[[], Any] | None = None,
) -> None:
    """Um pedido do processo do agente sobre a liberação da tela de bloqueio: os códigos das
    conexões deste processo, ou as provas deles. Nada daqui vai para o registro."""
    from uniover_agent.adapters import secure_desktop_client  # noqa: PLC0415

    values: list[Any] = []
    try:
        data = json.loads(line)
        kind = data["k"]
        if kind not in UNLOCK_KINDS:
            return
        broker = (client or secure_desktop_client.shared_client)()
        if broker is not None and kind == UNLOCK_CODES:
            values = broker.unlock_codes(frames=True)
        elif broker is not None:
            values = broker.unlock_present(data["proofs"])
    except ValueError, TypeError, KeyError, RecursionError:
        return
    reply({"k": kind, "id": data.get("id"), "values": values})


def _read_pipe(
    loop: asyncio.AbstractEventLoop,
    offer: asyncio.Future[bytes],
    closed: asyncio.Event,
    command: Callable[[bytes], None] = lambda _line: None,
) -> None:
    # Leitura crua em thread daemon evita esperar pelo pai no encerramento do loop.
    buffer = bytearray()
    try:
        while len(buffer) <= MAX_OFFER_BYTES:
            chunk = os.read(sys.stdin.fileno(), 4096)
            if not chunk:
                break
            buffer.extend(chunk)
            newline = buffer.find(b"\n")
            if 0 <= newline <= MAX_OFFER_BYTES:
                loop.call_soon_threadsafe(offer.set_result, bytes(buffer[:newline]))
                # Depois da oferta vêm só os pedidos de liberação, um por linha; o EOF do pai
                # encerra a sessão.
                del buffer[: newline + 1]
                while chunk:
                    *lines, rest = buffer.split(b"\n")
                    buffer = rest if len(rest) <= MAX_COMMAND_BYTES else bytearray()
                    for line in lines:
                        command(bytes(line))
                    chunk = os.read(sys.stdin.fileno(), 4096)
                    buffer.extend(chunk)
                break
    except OSError:
        pass
    finally:
        if not loop.is_closed():
            loop.call_soon_threadsafe(closed.set)


def _post(
    loop: asyncio.AbstractEventLoop,
    reply: Callable[[dict[str, Any]], None],
    data: dict[str, Any],
) -> None:
    with contextlib.suppress(RuntimeError):  # o laço já fechou: ninguém espera a resposta
        loop.call_soon_threadsafe(reply, data)
