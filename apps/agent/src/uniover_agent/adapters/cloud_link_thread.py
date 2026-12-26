"""A conexão com a API lida num laço próprio (uma thread), para a chegada não esperar o principal.

Com o laço principal parado, os bytes da nuvem ficavam no socket sem ninguém saber que chegaram, e
uma tecla do canal direto (que tem thread própria) passava à frente. Aqui o WebSocket inteiro vive
na thread: cada quadro da TV ganha a marca de chegada (`ArrivalOrder`) assim que é lido e vai ao
laço principal, que continua sendo quem o trata. Envio, ping e fechamento fazem o caminho inverso.
"""

import asyncio
from collections import deque
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any, Final

from websockets.asyncio.client import ClientConnection
from websockets.exceptions import ConnectionClosed

from uniover_agent.adapters.pc_input_thread import MainLoopCaller, PcInputThread
from uniover_agent.core.tv.arrival import ArrivalOrder

CLOUD_LINK_THREAD_NAME: Final = "uniover-cloud-link"
# Quadros lidos que o laço principal ainda não pegou; no teto a leitura para, e o resto fica no
# socket (a mesma contenção que o `websockets` faz com a fila dele).
MAX_UNREAD_FRAMES: Final = 64


class ThreadedConnection:
    """Uma `ClientConnection` que vive no laço da thread, usada a partir do laço principal."""

    def __init__(self, ws: ClientConnection, host: PcInputThread, order: ArrivalOrder) -> None:
        self._ws = ws
        self._host = host
        self._order = order
        self._frames: deque[tuple[int | None, str | bytes]] = deque()
        self._changed = asyncio.Event()
        self._current: int | None = None
        self._ended = False
        self._closed = False
        self._error: ConnectionClosed | None = None
        self._room = asyncio.Semaphore(MAX_UNREAD_FRAMES)  # só tocado no laço da thread
        self._pump: asyncio.Task[None] | None = None

    @property
    def protocol(self) -> Any:
        return self._ws.protocol

    # ---- no laço da thread ----

    def start(self, to_main: MainLoopCaller) -> None:
        self._pump = asyncio.get_running_loop().create_task(self._read(to_main))

    async def _read(self, to_main: MainLoopCaller) -> None:
        error: ConnectionClosed | None = None
        try:
            async for message in self._ws:
                tv = isinstance(message, str) and '"tv.' in message
                to_main(self._take, self._order.arrived() if tv else None, message)
                await self._room.acquire()
        except ConnectionClosed as exc:
            error = exc
        finally:
            to_main(self._end, error)

    async def _shut(self) -> None:
        try:
            await self._ws.close()
        finally:
            if self._pump is not None:
                self._pump.cancel()

    # ---- no laço principal ----

    def _take(self, mark: int | None, message: str | bytes) -> None:
        if self._closed:
            self._order.settled(mark)
            return
        self._frames.append((mark, message))
        self._changed.set()

    def _end(self, error: ConnectionClosed | None) -> None:
        self._ended, self._error = True, error
        self._changed.set()

    def __aiter__(self) -> ThreadedConnection:
        return self

    async def __anext__(self) -> str | bytes:
        # Pedir o próximo quadro é ter terminado de tratar o anterior.
        if self._settle_current():
            # Uma volta do laço: a tecla direta que esperava por ele entra antes do próximo quadro.
            await asyncio.sleep(0)
        while not self._frames:
            if self._ended:
                if self._error is not None:
                    raise self._error
                raise StopAsyncIteration
            self._changed.clear()
            await self._changed.wait()
        self._current, message = self._frames.popleft()
        self._host.post(self._room.release)
        return message

    def _settle_current(self) -> bool:
        mark, self._current = self._current, None
        self._order.settled(mark)
        return mark is not None

    async def send(self, text: str) -> None:
        await self._host.call(partial(self._ws.send, text))

    async def ping(self) -> Awaitable[float]:
        pong = await self._host.call(self._ws.ping)

        async def answered() -> float:
            return await pong

        return self._host.call(answered)

    async def close(self) -> None:
        # Antes da rede: o que não foi tratado não será mais, e não pode segurar o canal direto.
        self._closed = True
        self._settle_current()
        while self._frames:
            self._order.settled(self._frames.popleft()[0])
        await self._host.call(self._shut)


class CloudLinkThread:
    """A thread das conexões com a API (a atual e, na troca de instância, a candidata)."""

    def __init__(self, order: ArrivalOrder, *, exception_handler: Any = None) -> None:
        self._order = order
        self._host = PcInputThread(name=CLOUD_LINK_THREAD_NAME, exception_handler=exception_handler)
        self._leftovers: set[asyncio.Task[None]] = set()

    def start(self) -> None:
        self._host.start()

    async def open(self, connect: Callable[[], Awaitable[ClientConnection]]) -> ThreadedConnection:
        """Abre a conexão na thread. Cancelada, não deixa nada aberto."""
        to_main = MainLoopCaller(asyncio.get_running_loop())
        opened: list[ThreadedConnection] = []

        async def opening() -> None:
            link = ThreadedConnection(await connect(), self._host, self._order)
            link.start(to_main)
            opened.append(link)

        async def discard() -> None:
            # Uma volta na thread: o cancelamento já chegou lá, e `opened` não muda mais.
            await self._host.call(partial(asyncio.sleep, 0))
            for link in opened:
                await link.close()

        try:
            await self._host.call(opening)
        except asyncio.CancelledError:
            # A abertura pode ter terminado na thread no instante do cancelamento.
            leftover = asyncio.create_task(discard())
            self._leftovers.add(leftover)
            leftover.add_done_callback(self._leftovers.discard)
            raise
        return opened[0]

    async def stop(self) -> None:
        """Para a thread (depois de fechar a conexão)."""
        await asyncio.to_thread(self._host.stop)
