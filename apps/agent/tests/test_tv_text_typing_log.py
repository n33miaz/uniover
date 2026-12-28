"""O resumo de cada comando de texto no log, e o texto digitado que nunca aparece nele.

As durações são provadas fazendo o dublê "gastar" tempo no relógio falso (`FakeClock`).
"""

import asyncio
import logging
from collections.abc import Callable

import pytest

from tests.test_tv_text_typing import Rig
from uniover_agent.core import Command, ResultStatus, TvSessionError, tv_text_handler
from uniover_agent.ports import AdbTimeout, AdbUnauthorized, TvUnreachable

# --- o resumo no log ----------------------------------------------------------------------------


class Timed:
    """Faz os dublês "gastarem" tempo no relógio falso, para provar as durações do resumo."""

    def __init__(self, rig: Rig) -> None:
        clock = rig.clock

        async def connect() -> None:
            clock.advance(0.3)
            rig.remote.connects += 1
            rig.remote._connected = True

        async def input_text(text: str, *, before_send: Callable[[], None] | None = None) -> None:
            if before_send is not None:
                before_send()
            clock.advance(0.4)
            rig.adb.typed.append(text)
            rig.adb.events.append(("adb", text))

        async def send_key(
            key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
        ) -> None:
            if before_send is not None:
                before_send()
            clock.advance(0.002)
            rig.remote.keys.append(key)
            rig.remote.events.append(("tecla", key))

        rig.remote.connect = connect  # type: ignore[method-assign]
        rig.adb.input_text = input_text  # type: ignore[method-assign]
        rig.remote.send_key = send_key  # type: ignore[method-assign]
        rig.adb.last_input_wait_seconds = 0.25  # type: ignore[attr-defined]


def summary_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        record.getMessage()
        for record in caplog.records
        if record.name.endswith("text_edit") and record.levelno == logging.INFO
    ]


async def test_one_summary_line_with_sizes_channel_and_the_time_of_each_phase(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=False, adb=True)
    Timed(rig)
    caplog.set_level(logging.DEBUG)
    await rig.editor.set_text("abc", queued=0.1)
    # Sessão fria: o `wake` levou 0,3 s; o ADB esperou a trava 0,25 s e digitou em 0,4 s.
    assert summary_lines(caplog) == [
        "texto anterior=0 apagar=0 inserir=3 canal=adb resultado=ok | ms "
        "vez=100 adb=250 wake=300 apagar=0 digitar=400 total=800"
    ]


async def test_the_summary_times_the_erasing_and_the_keys_separately(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=True)
    Timed(rig)
    caplog.set_level(logging.DEBUG)
    await rig.editor.set_text("matrix")
    caplog.clear()
    await rig.editor.set_text("mate")
    # 3 `DEL` e 1 tecla a 2 ms, mais nada: a sessão já estava quente.
    assert summary_lines(caplog) == [
        "texto anterior=6 apagar=3 inserir=1 canal=teclas resultado=ok | ms "
        "vez=0 adb=- wake=0 apagar=6 digitar=2 total=8"
    ]


async def test_a_text_that_changes_nothing_still_leaves_its_line(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=True)
    caplog.set_level(logging.DEBUG)
    await rig.editor.set_text("abc")
    caplog.clear()
    await rig.editor.set_text("abc")
    assert summary_lines(caplog) == [
        "texto anterior=3 apagar=0 inserir=0 canal=nenhum resultado=ok | ms "
        "vez=0 adb=- wake=0 apagar=0 digitar=0 total=0"
    ]


async def test_a_failure_leaves_the_line_too_with_its_code(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=False, adb=True)
    rig.adb.errors = [AdbTimeout("a TV demorou demais para responder ao ADB")]
    caplog.set_level(logging.DEBUG)
    with pytest.raises(TvSessionError):
        await rig.editor.set_text("abc")
    (line,) = summary_lines(caplog)
    assert "canal=adb resultado=falha:adb_timeout" in line


async def test_a_cancelled_command_leaves_its_line_as_interrupted(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=True)
    never = asyncio.Event()

    async def connect_forever() -> None:
        await never.wait()

    rig.remote.connect = connect_forever  # type: ignore[method-assign]
    caplog.set_level(logging.DEBUG)
    task = asyncio.create_task(rig.editor.set_text("abc"))
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    (line,) = summary_lines(caplog)
    assert "resultado=interrompido" in line
    assert rig.editor.last_text == ""


async def test_when_the_adb_is_not_ready_the_line_says_so_and_names_the_remote(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=False, adb=True)
    rig.adb.errors = [AdbUnauthorized("x")]
    caplog.set_level(logging.DEBUG)
    await rig.editor.set_text("abc")
    (line,) = summary_lines(caplog)
    assert "canal=remote adb_indisponivel=adb_unauthorized resultado=ok" in line


async def test_the_handler_reports_how_long_a_message_waited_and_logs_the_discarded_one(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(keys=True)
    handler = tv_text_handler(rig.session, reconciler=rig.editor, monotonic=rig.clock.monotonic)
    caplog.set_level(logging.DEBUG)
    commands = [
        Command(str(index), "tv.text.v1", {"text": text})
        for index, text in enumerate(["a", "ab", "abc"])
    ]
    await asyncio.gather(*(handler(command) for command in commands))
    handler_lines = [
        record.getMessage()
        for record in caplog.records
        if record.name.endswith("handlers") and record.levelno == logging.INFO
    ]
    assert handler_lines == ["texto descartado: chegou um mais novo | ms vez=0"]
    # Uma linha de resumo por comando que de fato foi à TV (o do meio foi descartado).
    assert len(summary_lines(caplog)) == 2


# --- o texto digitado nunca aparece no log ------------------------------------------------------

SECRETS = ["segredo-9x", "Segredo_9X", "sênha-ção-😀", "tv 4.5/b"]


@pytest.mark.parametrize("secret", SECRETS)
@pytest.mark.parametrize("keys", [True, False])
@pytest.mark.parametrize("adb", [True, False])
async def test_what_is_typed_never_reaches_any_log_record(
    secret: str, keys: bool, adb: bool, caplog: pytest.LogCaptureFixture
) -> None:
    rig = Rig(keys=keys, adb=adb)
    handler = tv_text_handler(rig.session, reconciler=rig.editor, monotonic=rig.clock.monotonic)
    caplog.set_level(logging.DEBUG)
    for end in range(1, len(secret) + 1):
        await handler(Command(str(end), "tv.text.v1", {"text": secret[:end]}))
    await handler(Command("apagar", "tv.text.v1", {"text": secret[:3]}))
    await handler(Command("limpar", "tv.text.v1", {"text": ""}))
    assert caplog.records
    rendered = "\n".join(
        f"{record.getMessage()}\n{record.exc_text or ''}\n{record.args}"
        for record in caplog.records
    )
    for size in (3, 4):
        for start in range(len(secret) - size + 1):
            piece = secret[start : start + size]
            assert piece not in rendered, piece


async def test_what_is_typed_never_reaches_the_log_when_the_typing_fails_either() -> None:
    rig = Rig(keys=True)
    rig.remote.connect_errors = [TvUnreachable("x") for _ in range(4)]
    handler = tv_text_handler(rig.session, reconciler=rig.editor, monotonic=rig.clock.monotonic)
    result = await handler(Command("1", "tv.text.v1", {"text": "segredo-9x"}))
    assert result.status is ResultStatus.FAILED
    assert "segredo" not in (result.detail or "")
