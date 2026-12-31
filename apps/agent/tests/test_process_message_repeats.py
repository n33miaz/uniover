"""O mesmo id não executa duas vezes: os ids recentes ficam em memória (2 min ou 512 ids)."""

import asyncio
from collections.abc import Callable
from typing import Any

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    ProcessMessage,
    ResultStatus,
)
from uniover_agent.core.process_message import (
    RECENT_COMMAND_CAPACITY,
    RECENT_COMMAND_SECONDS,
)

from .support import AGENT_ID, drain_all, dump, envelope, tv_key


class Counting:
    """Conta as execuções; cada uma devolve um resultado diferente (para ver qual foi repetido)."""

    def __init__(self) -> None:
        self.calls: list[str] = []

    async def __call__(self, command: Command) -> CommandResult:
        self.calls.append(command.id)
        failed = len(self.calls) > 1
        return CommandResult(
            command.id,
            ResultStatus.FAILED if failed else ResultStatus.OK,
            "segunda" if failed else "",
            "second_run" if failed else "",
        )


class Gated:
    """Um comando que só termina quando o teste deixa."""

    def __init__(self) -> None:
        self.calls = 0
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def __call__(self, command: Command) -> CommandResult:
        self.calls += 1
        self.started.set()
        await self.release.wait()
        return CommandResult(command.id, ResultStatus.OK)


def build(
    handlers: dict[str, Any],
    *,
    silent: tuple[str, ...] = (),
    on_command: Callable[[Command], None] | None = None,
) -> tuple[ProcessMessage, FakeTransport, FakeClock]:
    clock = FakeClock()
    gate = EnvelopeGate(AGENT_ID)
    transport = FakeTransport()
    process = ProcessMessage(
        AGENT_ID,
        gate,
        HandleCommand(handlers, clock),
        EnvelopeFactory(AGENT_ID, gate, clock),
        transport,
        silent_types=silent,
        monotonic=clock.monotonic,
        on_command=on_command,
    )
    return process, transport, clock


async def feed(process: ProcessMessage, raw: str) -> None:
    await process(raw)
    await drain_all(process)


def bodies(transport: FakeTransport) -> list[dict[str, Any]]:
    return [message["body"] for message in transport.sent]


async def test_a_repeated_id_runs_once_and_gets_the_first_answer_again() -> None:
    handler = Counting()
    process, transport, _ = build({"tv.key.v1": handler})
    command = tv_key("HOME")

    await feed(process, dump(command))
    await feed(process, dump(command))

    assert handler.calls == [command["id"]]
    assert [m["correlationId"] for m in transport.sent] == [command["id"], command["id"]]
    assert bodies(transport) == [{"ok": True}, {"ok": True}]


async def test_a_repeat_is_not_counted_as_use_again() -> None:
    # O agendador da limpeza ouve `on_command`: o repetido não é um uso novo da TV.
    seen: list[str] = []
    process, _, _ = build({"tv.key.v1": Counting()}, on_command=lambda c: seen.append(c.id))
    command = tv_key("HOME")

    await feed(process, dump(command))
    await feed(process, dump(command))

    assert seen == [command["id"]]


async def test_a_failed_first_answer_is_repeated_as_it_was() -> None:
    async def fails(command: Command) -> CommandResult:
        return CommandResult(
            command.id, ResultStatus.FAILED, "a TV não respondeu", "TV_UNREACHABLE"
        )

    process, transport, _ = build({"tv.wake.v1": fails})
    command = envelope("tv.wake.v1", {})

    await feed(process, dump(command))
    await feed(process, dump(command))

    assert len(transport.sent) == 2
    assert transport.sent[0]["body"] == transport.sent[1]["body"]
    assert transport.sent[1]["body"]["error"]["code"] == "TV_UNREACHABLE"


async def test_a_repeat_while_the_first_still_runs_neither_runs_nor_answers() -> None:
    handler = Gated()
    process, transport, _ = build({"tv.wake.v1": handler})
    command = envelope("tv.wake.v1", {})

    await process(dump(command))
    await asyncio.wait_for(handler.started.wait(), timeout=1)
    await process(dump(command))
    assert transport.sent == []

    handler.release.set()
    await drain_all(process)
    # A resposta do primeiro leva o mesmo id: serve aos dois pedidos.
    assert handler.calls == 1
    assert [m["correlationId"] for m in transport.sent] == [command["id"]]


async def test_after_two_minutes_the_same_id_runs_again() -> None:
    handler = Counting()
    process, transport, clock = build({"tv.key.v1": handler})
    command = tv_key("HOME")

    await feed(process, dump(command))
    clock.advance(RECENT_COMMAND_SECONDS - 1)
    await feed(process, dump(command))
    assert len(handler.calls) == 1
    clock.advance(2)
    await feed(process, dump(command))

    assert len(handler.calls) == 2
    assert bodies(transport)[-1]["error"]["code"] == "second_run"


async def test_only_the_last_512_ids_are_kept() -> None:
    handler = Counting()
    process, _, _ = build({"tv.key.v1": handler})
    first = tv_key("HOME")
    await feed(process, dump(first))
    for _ in range(RECENT_COMMAND_CAPACITY - 1):
        await process(dump(tv_key("HOME")))
    await drain_all(process)

    await feed(process, dump(first))  # ainda entre os 512
    assert handler.calls.count(first["id"]) == 1
    await feed(process, dump(tv_key("HOME")))  # o 513º empurra o mais antigo para fora
    await feed(process, dump(first))

    assert handler.calls.count(first["id"]) == 2


async def test_silent_commands_are_not_kept_so_they_never_push_ids_out() -> None:
    runs: list[str] = []

    async def presence(command: Command) -> CommandResult:
        runs.append(command.id)
        return CommandResult(command.id, ResultStatus.OK)

    process, transport, _ = build({"tv.presence.v1": presence}, silent=("tv.presence.v1",))
    command = envelope("tv.presence.v1", {})

    await feed(process, dump(command))
    await feed(process, dump(command))

    assert runs == [command["id"], command["id"]]
    assert transport.sent == []


# --- POWER: interruptor, a lembrança dele não é expulsa por outros comandos ---------------------


async def test_a_power_id_survives_more_than_512_other_commands() -> None:
    handler = Counting()
    process, _, _ = build({"tv.key.v1": handler})
    power = tv_key("POWER")
    await feed(process, dump(power))
    for _ in range(RECENT_COMMAND_CAPACITY + 10):
        await process(dump(tv_key("HOME")))
    await drain_all(process)

    await feed(process, dump(power))  # a API reenviou o mesmo id (reconexão, fila de saída)

    assert handler.calls.count(power["id"]) == 1


async def test_a_power_id_survives_past_the_two_minute_window() -> None:
    handler = Counting()
    process, transport, clock = build({"tv.key.v1": handler})
    power = tv_key("POWER")
    await feed(process, dump(power))

    clock.advance(RECENT_COMMAND_SECONDS * 10)
    await feed(process, dump(power))

    assert handler.calls.count(power["id"]) == 1
    # O repetido recebe a resposta do primeiro (o app não fica esperando).
    assert bodies(transport) == [{"ok": True}, {"ok": True}]


async def test_other_keys_keep_the_two_minute_rule() -> None:
    handler = Counting()
    process, _, clock = build({"tv.key.v1": handler})
    home = tv_key("HOME")
    await feed(process, dump(home))

    clock.advance(RECENT_COMMAND_SECONDS + 1)
    await feed(process, dump(home))

    assert handler.calls.count(home["id"]) == 2


async def test_power_ids_do_not_push_the_other_ids_out() -> None:
    handler = Counting()
    process, _, _ = build({"tv.key.v1": handler})
    home = tv_key("HOME")
    await feed(process, dump(home))
    for _ in range(RECENT_COMMAND_CAPACITY + 10):
        await process(dump(tv_key("POWER")))
    await drain_all(process)

    await feed(process, dump(home))

    assert handler.calls.count(home["id"]) == 1


# --- ids distintos intercalados -----------------------------------------------------------------


async def test_interleaved_ids_run_once_each_and_keep_their_own_answer() -> None:
    handler = Counting()
    process, transport, _ = build({"tv.key.v1": handler})
    first, second = tv_key("HOME"), tv_key("BACK")

    for command in (first, second, first, second):
        await feed(process, dump(command))

    assert handler.calls == [first["id"], second["id"]]
    assert [m["correlationId"] for m in transport.sent] == [first["id"], second["id"]] * 2
    answers = bodies(transport)
    assert answers[0] == {"ok": True}
    assert answers[1]["error"]["code"] == "second_run"
    assert answers[2:] == answers[:2]


async def test_repeats_are_answered_in_the_order_they_are_delivered_again() -> None:
    handler = Counting()
    process, transport, _ = build({"tv.key.v1": handler})
    first, second, third = tv_key("HOME"), tv_key("BACK"), tv_key("VOLUME_UP")
    for command in (first, second, third):
        await feed(process, dump(command))
    transport.sent.clear()

    # Sem esperar entre uma entrega e outra: a ordem das respostas é a das reentregas.
    redelivered = (third, first, second, first)
    for command in redelivered:
        await process(dump(command))
    await drain_all(process)

    assert [m["correlationId"] for m in transport.sent] == [c["id"] for c in redelivered]
    assert handler.calls == [first["id"], second["id"], third["id"]]


async def test_a_finished_id_is_answered_again_while_another_id_still_runs() -> None:
    keys = Counting()
    wake = Gated()
    process, transport, _ = build({"tv.key.v1": keys, "tv.wake.v1": wake})
    done = tv_key("HOME")
    running = envelope("tv.wake.v1", {})
    await feed(process, dump(done))

    await process(dump(running))
    await asyncio.wait_for(wake.started.wait(), timeout=1)
    await process(dump(running))
    await process(dump(done))
    for _ in range(10):
        await asyncio.sleep(0)
    assert [m["correlationId"] for m in transport.sent] == [done["id"], done["id"]]

    wake.release.set()
    await drain_all(process)

    assert [m["correlationId"] for m in transport.sent] == [done["id"], done["id"], running["id"]]
    assert keys.calls == [done["id"]]
    assert wake.calls == 1


async def test_interleaved_ids_expire_each_from_its_own_first_delivery() -> None:
    handler = Counting()
    process, _, clock = build({"tv.key.v1": handler})
    older, newer = tv_key("HOME"), tv_key("BACK")
    await feed(process, dump(older))
    clock.advance(RECENT_COMMAND_SECONDS / 2)
    await feed(process, dump(newer))
    await feed(process, dump(older))  # a reentrega não renova o prazo

    clock.advance(RECENT_COMMAND_SECONDS / 2 + 1)
    await feed(process, dump(newer))
    await feed(process, dump(older))

    assert handler.calls == [older["id"], newer["id"], older["id"]]
