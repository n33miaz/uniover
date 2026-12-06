"""Fechar o `OffloadHandler` mais de uma vez não enfileira outro marcador de encerramento."""

import io
import logging

from uniover_agent.adapters.log_offload import OffloadHandler


class CountingTarget(logging.StreamHandler[io.StringIO]):
    def __init__(self) -> None:
        super().__init__(io.StringIO())
        self.closed = 0

    def close(self) -> None:
        self.closed += 1
        super().close()


def test_closing_twice_leaves_the_queue_drained() -> None:
    target = CountingTarget()
    handler = OffloadHandler(target)
    handler.close()
    handler.close()
    assert handler.drain(0), "o segundo close() enfileirou um marcador que ninguém consome"
    assert target.closed == 1
