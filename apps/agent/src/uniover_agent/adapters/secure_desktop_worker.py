"""As threads do desktop de entrada no ajudante (ADR 0036): a entrada e a captura."""

import threading
from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import Future
from contextlib import contextmanager, nullcontext
from functools import partial
from queue import Queue
from typing import Any

from uniover_agent.core.pc.secure_desktop import (
    SECURE_DESKTOPS,
    CaptureRequest,
    DesktopTracker,
    Hold,
    InputEvent,
    Ready,
    UnlockRequiredError,
    require_secure,
)


class _Lane:
    """Uma thread sem janelas, presa ao desktop de entrada, que roda um trabalho de cada vez."""

    def __init__(self, tracker: DesktopTracker, name: str, allowed: frozenset[str]) -> None:
        self.tracker = tracker
        self.allowed = allowed
        self._jobs: Queue[tuple[Callable[[], Any], Future[Any]] | None] = Queue()
        threading.Thread(target=self._run, name=name, daemon=True).start()

    def _run(self) -> None:
        while self._work():
            pass
        self.tracker.release()

    def _work(self) -> bool:
        """Um trabalho por chamada: à espera do próximo, nada do anterior (o que foi digitado, a
        imagem) continua na memória."""
        job = self._jobs.get()
        if job is None:
            return False
        work, future = job
        try:
            future.set_result(work())
        except BaseException as exc:
            future.set_exception(exc)
        return True

    def call(self, work: Callable[[], Any]) -> Any:
        future: Future[Any] = Future()
        self._jobs.put((work, future))
        return future.result(timeout=10)

    def follow_secure(self, ready: Ready = None) -> None:
        # Conferido de novo na própria thread: o desktop, e a trava, podem ter mudado com o pedido
        # na fila.
        name = self.tracker.follow()
        if name is None:
            raise OSError("desktop de entrada inacessível")
        require_secure(name, self.allowed)
        if ready is not None and not ready():
            raise UnlockRequiredError

    def close(self) -> None:
        self._jobs.put(None)


class DesktopWorker:
    """O que toca o desktop roda em threads sem janelas, presas ao desktop de entrada. Com
    `capture_tracker`, a captura tem a thread dela: a entrada (e o `state`) não espera a cópia da
    tela (dezenas de ms numa tela cheia), que roda sem o GIL. A conversão para RGB ainda o segura
    por alguns ms. `secure_desktops` é a mesma lista que o `BrokerSession` confere.
    `recheck` (tela de entrada): tudo é conferido de novo com o lote pronto, e o envio corre dentro
    de `hold`."""

    def __init__(  # noqa: PLR0913 - as threads, o que cada uma faz e onde
        self,
        tracker: DesktopTracker,
        send: Callable[..., int],  # os eventos e, com `recheck`, o que vai em volta do envio
        grab: Callable[[CaptureRequest], tuple[int, int, bytes]],
        capture_tracker: DesktopTracker | None = None,
        secure_desktops: frozenset[str] = SECURE_DESKTOPS,
        *,
        recheck: bool = False,
    ) -> None:
        self._send = send
        self._recheck = recheck
        self._grab = grab
        self.secure_desktops = secure_desktops
        self._input = _Lane(tracker, "desktop-input", secure_desktops)
        self._capture = (
            self._input
            if capture_tracker is None
            else _Lane(capture_tracker, "desktop-capture", secure_desktops)
        )

    def current(self) -> str | None:
        return self._input.call(self._input.tracker.follow)  # type: ignore[no-any-return]

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None, hold: Hold = None) -> int:
        def work() -> int:
            self._input.follow_secure(ready)
            if self._recheck:
                return self._send(events, partial(self._last_look, ready, hold))
            return self._send(events)

        return self._input.call(work)  # type: ignore[no-any-return]

    @contextmanager
    def _last_look(self, ready: Ready, hold: Hold) -> Iterator[None]:
        self._input.follow_secure(ready)
        with hold() if hold is not None else nullcontext():
            yield

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        def work() -> tuple[int, int, bytes]:
            self._capture.follow_secure(ready)
            return self._grab(request)

        return self._capture.call(work)  # type: ignore[no-any-return]

    def close(self) -> None:
        self._input.close()
        if self._capture is not self._input:
            self._capture.close()
