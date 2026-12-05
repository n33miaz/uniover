"""Valores exatos dos auxiliares da conexão que os outros testes não fixam."""

import asyncio
import logging
import time

import pytest

from uniover_agent.composition import connection
from uniover_agent.core.connection import (
    STOP_CREDENTIAL_REJECTED,
    STOP_DUPLICATE,
    STOP_HANDOVER,
    STOP_HANDOVER_UNSUPPORTED,
)


@pytest.mark.parametrize(
    ("moved", "reason", "text"),
    [
        (True, STOP_HANDOVER, "tv_mudou_de_endereco"),
        (False, STOP_HANDOVER, "handover"),
        (False, STOP_DUPLICATE, "agente_duplicado"),
        (False, STOP_HANDOVER_UNSUPPORTED, "passagem_sem_rota"),
        (False, STOP_CREDENTIAL_REJECTED, "credencial_recusada"),
    ],
)
def test_stop_reason_text(moved: bool, reason: str | None, text: str) -> None:
    assert connection._stop_reason_text(moved, reason) == text


def test_handover_budget_is_capped_by_the_supervisor_deadline_but_never_below_one_second(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 1_000_000.0
    monkeypatch.setattr(time, "time", lambda: now)
    own = connection.HANDOVER_CONFIRM_SECONDS
    env = connection.HANDOVER_DEADLINE_ENV
    monkeypatch.delenv(env, raising=False)
    assert connection._handover_budget() == own
    monkeypatch.setenv(env, str(now + own + 1000))
    assert connection._handover_budget() == own
    monkeypatch.setenv(env, str(now + 1.5))
    assert connection._handover_budget() == 1.5 < own
    monkeypatch.setenv(env, str(now - 100))
    assert connection._handover_budget() == 1.0


async def test_close_within_gives_each_step_the_shutdown_deadline_and_names_it_in_the_log(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(connection, "SHUTDOWN_STEP_SECONDS", 0.05)
    with caplog.at_level(logging.WARNING):
        await connection._close_within("a fila", asyncio.sleep(5))
    assert "a fila passou de 0 s ao encerrar; sigo sem esperar" in caplog.messages
