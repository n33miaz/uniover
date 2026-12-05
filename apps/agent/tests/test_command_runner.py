"""Comportamento do executor de comandos: executa, lembra, responde e respeita tempo máximo."""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    ResultStatus,
)
from uniover_agent.core.command_runner import CommandRunner
from uniover_agent.core.power_ids import PowerIds
from uniover_agent.ports import Clock, Sender, TransportError


class FakePowerIds(PowerIds):
    def __init__(self) -> None:
        self._seen: set[str] = set()
        self.persisted = 0

    def add(self, command_id: str) -> None:
        self._seen.add(command_id)

    def has(self, command_id: str) -> bool:
        return command_id in self._seen

    def clear(self) -> None:
        self._seen.clear()

    async def persist(self) -> None:
        self.persisted += 1
        # No código real, o admit() é chamado pelo leitor antes de chegar aqui.
        # Para o teste, simulamos que o id já foi admitido.
        pass


class FakeSender(Sender):
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.error: Exception | None = None

    async def send(self, message: dict[str, Any]) -> None:
        if self.error is not None:
            raise self.error
        self.sent.append(message)


class FakeHandleCommand(HandleCommand):
    def __init__(
        self,
        handlers: dict[str, Callable[[Command], Awaitable[CommandResult]]],
        clock: Clock,
    ) -> None:
        super().__init__(handlers, clock)


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock(fixed=datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC))


@pytest.fixture
def sender() -> FakeSender:
    return FakeSender()


@pytest.fixture
def power() -> FakePowerIds:
    return FakePowerIds()


@pytest.fixture
def envelopes(clock: FakeClock) -> EnvelopeFactory:
    gate = EnvelopeGate("test-agent")
    return EnvelopeFactory("test-agent", gate, clock)


@pytest.fixture
def remembered() -> dict[str, CommandResult]:
    return {}


@pytest.fixture
def handle_command(clock: FakeClock) -> HandleCommand:
    async def handler(cmd: Command) -> CommandResult:
        return CommandResult(cmd.id, ResultStatus.OK, detail="feito")

    return HandleCommand({"tv.key.v1": handler, "pc.key.v1": handler}, clock)


@pytest.fixture
def runner(
    handle_command: HandleCommand,
    envelopes: EnvelopeFactory,
    sender: FakeSender,
    power: FakePowerIds,
    remembered: dict[str, CommandResult],
) -> CommandRunner:
    def remember(cmd: Command, result: CommandResult) -> None:
        remembered[cmd.id] = result

    return CommandRunner(
        handle_command=handle_command,
        envelopes=envelopes,
        sender=sender,
        power=power,
        remember=remember,
        silent_types=(),
        command_timeout_seconds=None,
        uncapped_types=(),
    )


class TestCommandRunner:
    """Execução normal de comandos."""

    async def test_execute_and_remember(
        self, runner: CommandRunner, remembered: dict[str, CommandResult]
    ) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.execute(cmd)
        assert cmd_id in remembered
        assert remembered[cmd_id].status == ResultStatus.OK

    async def test_reply_via_transport(self, runner: CommandRunner, sender: FakeSender) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.execute(cmd)
        assert len(sender.sent) == 1
        assert sender.sent[0]["type"] == "command.result.v1"
        assert sender.sent[0]["body"]["ok"] is True
        assert sender.sent[0]["correlationId"] == cmd_id

    async def test_silent_type_no_reply(
        self,
        envelopes: EnvelopeFactory,
        sender: FakeSender,
        clock: FakeClock,
        power: FakePowerIds,
        remembered: dict[str, CommandResult],
    ) -> None:
        async def handler(cmd: Command) -> CommandResult:
            return CommandResult(cmd.id, ResultStatus.OK)

        hc = HandleCommand({"pc.pointer.v1": handler}, clock)
        runner = CommandRunner(
            hc,
            envelopes,
            sender,
            power,
            lambda c, r: remembered.__setitem__(c.id, r),
            silent_types={"pc.pointer.v1"},
        )
        cmd = Command(id=str(uuid.uuid4()), type="pc.pointer.v1", body={"x": 1, "y": 2})
        await runner.execute(cmd)
        assert len(sender.sent) == 0

    async def test_power_command_persists_id(
        self, runner: CommandRunner, power: FakePowerIds
    ) -> None:
        cmd_id = str(uuid.uuid4())
        # No fluxo real, o leitor chama admit() antes; aqui simulamos isso
        power.add(cmd_id)
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "POWER"})
        await runner.execute(cmd)
        assert power.persisted == 1

    async def test_non_power_command_does_not_persist(
        self, runner: CommandRunner, power: FakePowerIds
    ) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.execute(cmd)
        assert power.persisted == 0

    async def test_reply_direct_channel(self, runner: CommandRunner) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        reply_called = False

        async def reply(command: Command, result: CommandResult) -> None:
            nonlocal reply_called
            reply_called = True
            assert command.id == cmd_id
            assert result.status == ResultStatus.OK

        await runner.execute(cmd, reply=reply)
        assert reply_called

    async def test_respond_callback_used(self, runner: CommandRunner) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        responded: list[tuple[Command, CommandResult, Callable[..., Any] | None]] = []

        def respond(
            command: Command, result: CommandResult, reply: Callable[..., Any] | None
        ) -> None:
            responded.append((command, result, reply))

        await runner.execute(cmd, respond=respond)
        assert len(responded) == 1
        assert responded[0][0].id == cmd_id
        assert responded[0][1].status == ResultStatus.OK

    async def test_handler_exception_becomes_failed_result(
        self,
        envelopes: EnvelopeFactory,
        sender: FakeSender,
        clock: FakeClock,
        power: FakePowerIds,
        remembered: dict[str, CommandResult],
    ) -> None:
        async def failing_handler(cmd: Command) -> CommandResult:
            raise RuntimeError("tv indisponível")

        hc = HandleCommand({"tv.key.v1": failing_handler}, clock)
        runner = CommandRunner(
            hc, envelopes, sender, power, lambda c, r: remembered.__setitem__(c.id, r)
        )
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.execute(cmd)
        assert remembered[cmd_id].status == ResultStatus.FAILED
        assert "tv indisponível" in remembered[cmd_id].detail

    async def test_unknown_type_rejected(
        self, runner: CommandRunner, remembered: dict[str, CommandResult]
    ) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tipo.inexistente.v1", body={})
        await runner.execute(cmd)
        assert remembered[cmd_id].status == ResultStatus.REJECTED
        assert "desconhecido" in remembered[cmd_id].detail


class TestCommandRunnerDetached:
    """Execução destacada: ninguém espera, erro de envio só registra."""

    async def test_detached_executes_and_responds(
        self, runner: CommandRunner, remembered: dict[str, CommandResult]
    ) -> None:
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.execute_detached(cmd)
        await asyncio.sleep(0)  # deixa a tarefa rodar
        assert remembered[cmd_id].status == ResultStatus.OK

    async def test_detached_transport_error_logged_not_raised(
        self,
        runner: CommandRunner,
        sender: FakeSender,
        remembered: dict[str, CommandResult],
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        caplog.set_level(logging.DEBUG, logger="uniover_agent.core.command_runner")
        sender.error = TransportError("conexão fechada")
        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.execute_detached(cmd)
        await asyncio.sleep(0)
        assert remembered[cmd_id].status == ResultStatus.OK
        assert "não enviado" in caplog.text


class TestCommandRunnerTimeout:
    """Teto de tempo para comandos longos (teclas da TV) - só na execução destacada."""

    @pytest.fixture
    def runner_with_timeout(
        self,
        handle_command: HandleCommand,
        envelopes: EnvelopeFactory,
        sender: FakeSender,
        power: FakePowerIds,
        remembered: dict[str, CommandResult],
    ) -> CommandRunner:
        def remember(cmd: Command, result: CommandResult) -> None:
            remembered[cmd.id] = result

        return CommandRunner(
            handle_command=handle_command,
            envelopes=envelopes,
            sender=sender,
            power=power,
            remember=remember,
            silent_types=(),
            command_timeout_seconds=0.05,
            uncapped_types=(),
        )

    async def test_tv_key_respects_timeout_in_detached(
        self, runner_with_timeout: CommandRunner, remembered: dict[str, CommandResult]
    ) -> None:
        async def slow_handler(cmd: Command) -> CommandResult:
            await asyncio.sleep(0.1)
            return CommandResult(cmd.id, ResultStatus.OK)

        hc = HandleCommand({"tv.key.v1": slow_handler}, FakeClock())
        runner_with_timeout._handle_command = hc

        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner_with_timeout.execute_detached(cmd)
        await asyncio.sleep(0.2)  # espera o timeout
        assert remembered[cmd_id].status == ResultStatus.FAILED
        assert "demorou demais" in remembered[cmd_id].detail
        assert remembered[cmd_id].code == "tv_unreachable"

    async def test_pc_types_uncapped_in_detached(
        self, runner_with_timeout: CommandRunner, remembered: dict[str, CommandResult]
    ) -> None:
        async def slow_handler(cmd: Command) -> CommandResult:
            await asyncio.sleep(0.1)
            return CommandResult(cmd.id, ResultStatus.OK)

        hc = HandleCommand({"pc.key.v1": slow_handler}, FakeClock())
        runner_with_timeout._handle_command = hc
        # O fixture não liberou tipo nenhum: só o prefixo pc. isenta o comando do limite.
        assert runner_with_timeout._uncapped_types == frozenset()

        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="pc.key.v1", body={"key": "A"})
        await runner_with_timeout.execute_detached(cmd)
        await asyncio.sleep(0.2)
        assert remembered[cmd_id].status == ResultStatus.OK

    async def test_uncapped_types_configured_in_detached(
        self, runner_with_timeout: CommandRunner, remembered: dict[str, CommandResult]
    ) -> None:
        async def slow_handler(cmd: Command) -> CommandResult:
            await asyncio.sleep(0.1)
            return CommandResult(cmd.id, ResultStatus.OK)

        hc = HandleCommand({"custom.long.v1": slow_handler}, FakeClock())
        runner_with_timeout._handle_command = hc
        runner_with_timeout._uncapped_types = frozenset({"custom.long.v1"})

        cmd_id = str(uuid.uuid4())
        cmd = Command(id=cmd_id, type="custom.long.v1", body={})
        await runner_with_timeout.execute_detached(cmd)
        await asyncio.sleep(0.2)
        assert remembered[cmd_id].status == ResultStatus.OK


class TestCommandRunnerStopping:
    """Resposta de encerramento a comandos sem resposta."""

    async def test_answer_stopping_sends_failed_results(
        self, runner: CommandRunner, sender: FakeSender
    ) -> None:
        cmd1 = Command(id=str(uuid.uuid4()), type="tv.key.v1", body={"key": "VOLUME_UP"})
        cmd2 = Command(id=str(uuid.uuid4()), type="tv.key.v1", body={"key": "VOLUME_DOWN"})

        await runner.answer_stopping([(cmd1, None), (cmd2, None)])

        assert len(sender.sent) == 2
        for msg in sender.sent:
            assert msg["body"]["ok"] is False
            assert msg["body"]["error"]["code"] == "agent_stopping"
            assert "encerrando" in msg["body"]["error"]["message"]

    async def test_answer_stopping_with_reply_callback(self, runner: CommandRunner) -> None:
        results: list[CommandResult] = []

        async def reply(command: Command, result: CommandResult) -> None:
            results.append(result)

        cmd = Command(id=str(uuid.uuid4()), type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.answer_stopping([(cmd, reply)])
        assert len(results) == 1
        assert results[0].status == ResultStatus.FAILED
        assert results[0].code == "agent_stopping"

    async def test_answer_stopping_transport_error_logged(
        self, runner: CommandRunner, sender: FakeSender, caplog: pytest.LogCaptureFixture
    ) -> None:
        caplog.set_level(logging.DEBUG, logger="uniover_agent.core.command_runner")
        sender.error = TransportError("falha")
        cmd = Command(id=str(uuid.uuid4()), type="tv.key.v1", body={"key": "VOLUME_UP"})
        await runner.answer_stopping([(cmd, None)])
        assert "não enviada" in caplog.text
