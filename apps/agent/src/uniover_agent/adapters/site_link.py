"""O encontro deste PC com a página de conectar do app, já com a conta aberta no navegador.

O programa escuta só em `127.0.0.1` e abre a página com a porta e uma senha de uso único no
fragmento do endereço (que não vai ao servidor). A página devolve, por navegação, um bilhete curto
da conta. Sem a senha nada é aceito: outro site não consegue ligar este PC à conta de ninguém. E,
como a página só entrega o bilhete ao próprio computador, um endereço enviado por outra pessoa não
liga o computador dela à conta de quem o abre.
"""

import asyncio
import contextlib
import logging
import re
import secrets
from collections.abc import Awaitable, Callable
from http import HTTPStatus
from typing import Final
from urllib.parse import parse_qs, urlsplit

_log = logging.getLogger(__name__)

# Faixa fixa: a página recusa qualquer outra porta (`local-link.ts`, no site).
PORTS: Final = range(47831, 47839)
_HOST: Final = "127.0.0.1"
_LIMIT: Final = 8 * 1024
_READ_SECONDS: Final = 5.0
_CLOSE_SECONDS: Final = 2.0
_TICKET: Final = re.compile(r"[A-Za-z0-9._-]{16,200}")

Redeem = Callable[[str], Awaitable[bool]]


class SiteLink:
    def __init__(self, site_url: str, redeem: Redeem) -> None:
        self._site = site_url.rstrip("/")
        self._redeem = redeem
        self._state = secrets.token_urlsafe(24)
        self._server: asyncio.Server | None = None
        self._port = 0
        self._linked = False
        self._busy = asyncio.Lock()

    async def open(self, ports: range = PORTS) -> str | None:
        """Começa a escutar; devolve o endereço da página ou `None` sem porta livre na faixa."""
        for port in ports:
            try:
                # Default reuse_address=True on Unix reuses the port after close; on Windows it
                # stays False so another process cannot take the same port.
                self._server = await asyncio.start_server(self._serve, _HOST, port, limit=_LIMIT)
            except OSError:
                continue
            self._port = port
            return f"{self._site}/conectar#pc={port}.{self._state}"
        return None

    async def close(self) -> None:
        server, self._server = self._server, None
        if server is None:
            return
        server.close()
        # A resposta que leva o navegador de volta à página sai antes de o programa seguir.
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(_CLOSE_SECONDS):
                await server.wait_closed()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            async with asyncio.timeout(_READ_SECONDS):
                head = await reader.readuntil(b"\r\n\r\n")
            ticket = self._ticket(head.decode("latin-1"))
            if ticket is None:
                writer.write(_response(HTTPStatus.NOT_FOUND))
            else:
                async with self._busy:
                    self._linked = self._linked or await self._redeem(ticket)
                writer.write(_response(HTTPStatus.SEE_OTHER, f"{self._site}/conectar"))
            await writer.drain()
        except (
            TimeoutError,
            OSError,
            asyncio.IncompleteReadError,
            asyncio.LimitOverrunError,
        ) as exc:
            _log.debug("pedido local descartado (%s)", type(exc).__name__)
        finally:
            writer.close()

    def _ticket(self, head: str) -> str | None:
        """O bilhete, só de uma navegação ao endereço exato e com a senha deste programa."""
        request, *lines = head.split("\r\n")
        headers = {
            name.strip().lower(): value.strip()
            for name, _, value in (line.partition(":") for line in lines)
        }
        method, _, rest = request.partition(" ")
        target = urlsplit(rest.partition(" ")[0])
        query = parse_qs(target.query)
        state, ticket = query.get("state", [""])[0], query.get("ticket", [""])[0]
        # `Host` diferente é um nome de fora apontado para cá; `Sec-Fetch-Dest` é posto pelo
        # navegador, e só a navegação da própria aba é esperada (nunca imagem, quadro ou script).
        accepted = (
            method == "GET"
            and target.path == "/link"
            and headers.get("host") == f"{_HOST}:{self._port}"
            and headers.get("sec-fetch-dest", "document") == "document"
            and secrets.compare_digest(state.encode(), self._state.encode())
            and _TICKET.fullmatch(ticket) is not None
        )
        return ticket if accepted else None


def _response(status: HTTPStatus, location: str | None = None) -> bytes:
    lines = [
        f"HTTP/1.1 {status.value} {status.phrase}",
        "Content-Length: 0",
        "Cache-Control: no-store",
        "Referrer-Policy: no-referrer",
        "Connection: close",
    ]
    if location is not None:
        lines.append(f"Location: {location}")
    return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")
