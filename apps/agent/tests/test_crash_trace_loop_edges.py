"""Bordas do laço de eventos: aviso conhecido do asyncio no Windows e descrição do contexto."""

import asyncio
import errno
import logging
import types
from typing import Any

import pytest

from tests.support_crash_startup import make_recorder
from uniover_agent.adapters import crash_trace

# --- crash_trace: aviso conhecido do asyncio no Windows ------------------------------------------


def proactor_context(error: object, *, genuine: bool = True) -> dict[str, Any]:
    function = crash_trace._PROACTOR_CONNECTION_LOST
    assert function is not None, "o asyncio mudou: o nome privado deixou de existir"
    callback = types.MethodType(function, object()) if genuine else (lambda: None)
    return {"exception": error, "handle": types.SimpleNamespace(_callback=callback)}


@pytest.mark.parametrize("code", [errno.ECONNRESET, 10054])
def test_a_reset_from_the_proactor_callback_is_benign(code: int) -> None:
    assert crash_trace.is_benign_proactor_reset(proactor_context(ConnectionResetError(code, "x")))


@pytest.mark.parametrize(
    "error",
    [
        ConnectionResetError(errno.EPIPE, "outro erro"),
        ConnectionResetError(),
        ConnectionAbortedError(10053, "abortada"),
        OSError(errno.EIO, "outro tipo de erro"),
        "ConnectionResetError",
        None,
    ],
)
def test_only_the_exact_reset_error_is_benign(error: object) -> None:
    assert not crash_trace.is_benign_proactor_reset(proactor_context(error))


def test_a_reset_from_any_other_callback_is_still_an_error() -> None:
    context = proactor_context(ConnectionResetError(10054, "x"), genuine=False)
    assert not crash_trace.is_benign_proactor_reset(context)


@pytest.mark.parametrize(
    "extra",
    [{}, {"handle": None}, {"handle": object()}, {"handle": types.SimpleNamespace(_callback=None)}],
)
def test_a_reset_with_no_usable_handle_is_still_an_error(extra: dict[str, Any]) -> None:
    assert not crash_trace.is_benign_proactor_reset(
        {"exception": ConnectionResetError(10054, "x"), **extra}
    )


def test_an_empty_context_is_not_benign() -> None:
    assert not crash_trace.is_benign_proactor_reset({})


# --- crash_trace: descrição do contexto do laço --------------------------------------------------


class _Described:
    def __init__(self, size: int) -> None:
        self._size = size

    def __repr__(self) -> str:
        return "t" * self._size


def test_the_task_description_is_cut_only_past_the_limit() -> None:
    limit = crash_trace._TASK_REPR_LIMIT
    at_limit = crash_trace.describe_loop_context({"message": "m", "task": _Described(limit)})
    past_limit = crash_trace.describe_loop_context({"message": "m", "task": _Described(limit + 1)})

    assert at_limit == f"m ({'t' * limit})"
    assert past_limit == f"m ({'t' * limit}...)"


def test_an_empty_context_gets_the_default_message() -> None:
    assert crash_trace.describe_loop_context({}) == "erro no laço de eventos"


def test_a_message_that_is_not_text_is_stringified() -> None:
    assert crash_trace.describe_loop_context({"message": 42}) == "42"


def test_the_future_is_described_when_there_is_no_task() -> None:
    context = {"message": "m", "future": _Described(3)}
    assert crash_trace.describe_loop_context(context) == "m (ttt)"
    assert crash_trace.describe_loop_context({**context, "task": None}) == "m (ttt)"
    assert crash_trace.describe_loop_context({**context, "task": _Described(1)}) == "m (t)"


async def test_the_loop_handler_ignores_a_benign_reset_and_records_the_rest(
    caplog: pytest.LogCaptureFixture,
) -> None:
    recorder, store = make_recorder()
    handler = crash_trace.loop_exception_handler(recorder)
    loop = asyncio.get_running_loop()

    with caplog.at_level(logging.INFO, logger="uniover_agent.crash"):
        handler(loop, proactor_context(ConnectionResetError(10054, "x")))
    assert store.events == []
    assert all(record.levelno < logging.ERROR for record in caplog.records)

    handler(loop, {"message": "texto", "exception": "não é exceção"})
    handler(loop, {"exception": KeyError("x")})
    assert [e.kind for e in store.events] == ["loop.error", "loop.error"]
    assert all("não é exceção" not in e.detail for e in store.events)
    assert "KeyError" in store.events[1].detail
