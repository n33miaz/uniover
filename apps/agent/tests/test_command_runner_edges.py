"""Casos de borda do executor de comandos: tipo desconhecido, corpo inválido, falha do handler,
prazo esgotado (sem espera real) e o mesmo comando executado duas vezes."""

import asyncio
import logging
import uuid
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
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.power_ids import PowerIds
from uniover_agent.ports import Sender


class _Power(PowerIds):
    def __init__(self) -> None:
        self.persisted = 0

    def add(self, command_id: str) -> None:
        pass

    def has(self, command_id: str) -> bool:
        return False

    def clear(self) -> None:
        pass

    async def persist(self) -> None:
        self.persisted += 1


class _Sender(Sender):
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.error: BaseException | None = None
        self.hang = False

    async def send(self, message: dict[str, Any]) -> None:
        if self.hang:
            self.hang = False  # só o primeiro envio trava; a resposta do prazo precisa passar
            await asyncio.Event().wait()
        if self.error is not None:
            raise self.error
        self.sent.append(message)


class _Rig:
    def __init__(self, handlers: dict[str, Handler], timeout: float | None = None) -> None:
        clock = FakeClock(fixed=datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC))
        self.sender = _Sender()
        self.power = _Power()
        self.remembered: list[tuple[str, CommandResult]] = []
        self.runner = CommandRunner(
            HandleCommand(handlers, clock),
            EnvelopeFactory("test-agent", EnvelopeGate("test-agent"), clock),
            self.sender,
            self.power,
            lambda c, r: self.remembered.append((c.id, r)),
            command_timeout_seconds=timeout,
        )

    @property
    def last(self) -> CommandResult:
        return self.remembered[-1][1]


def _id(label: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_DNS, label))


def _cmd(label: str = "c1", type_: str = "tv.key.v1", **body: Any) -> Command:
    return Command(id=_id(label), type=type_, body=body)


async def _ok(command: Command) -> CommandResult:
    return CommandResult(command.id, ResultStatus.OK)


async def _never(command: Command) -> CommandResult:
    await asyncio.Event().wait()
    raise AssertionError("inalcançável")


class TestUnknownCommand:
    async def test_unknown_type_is_rejected_and_answered_not_ok(self) -> None:
        rig = _Rig({"tv.key.v1": _ok})
        await rig.runner.execute(_cmd("u1", "nao.existe.v1"))
        assert rig.last.status is ResultStatus.REJECTED
        assert len(rig.sender.sent) == 1
        body = rig.sender.sent[0]["body"]
        assert body["ok"] is False
        assert body["error"]["code"] == "rejected"
        assert "nao.existe.v1" in body["error"]["message"]

    async def test_unknown_type_never_persists_power_id(self) -> None:
        rig = _Rig({})
        await rig.runner.execute(_cmd("u2", "pc.desconhecido.v1", key="POWER"))
        assert rig.power.persisted == 0
        assert rig.last.status is ResultStatus.REJECTED

    async def test_unknown_tv_key_type_with_power_body_still_persists_before_rejecting(
        self,
    ) -> None:
        # O prefixo e a tecla bastam para `is_power`: o id vai a disco mesmo sem handler.
        rig = _Rig({})
        await rig.runner.execute(_cmd("u3", "tv.key.v9", key="POWER"))
        assert rig.power.persisted == 1
        assert rig.last.status is ResultStatus.REJECTED


class TestInvalidParameters:
    async def test_handler_rejection_keeps_code_and_detail_on_the_wire(self) -> None:
        async def reject(command: Command) -> CommandResult:
            return CommandResult(command.id, ResultStatus.REJECTED, "tecla inválida", "bad_key")

        rig = _Rig({"tv.key.v1": reject})
        await rig.runner.execute(_cmd("p1", key="???"))
        error = rig.sender.sent[0]["body"]["error"]
        assert error["code"] == "bad_key"
        assert error["message"] == "tecla inválida"

    async def test_missing_key_in_body_is_not_power(self) -> None:
        rig = _Rig({"tv.key.v1": _ok})
        await rig.runner.execute(Command(id=_id("p2"), type="tv.key.v1", body={}))
        assert rig.power.persisted == 0
        assert rig.last.status is ResultStatus.OK

    async def test_power_match_is_exact_case_sensitive(self) -> None:
        rig = _Rig({"tv.key.v1": _ok})
        await rig.runner.execute(_cmd("p3", key="power"))
        assert rig.power.persisted == 0

    async def test_non_string_key_does_not_crash_the_runner(self) -> None:
        rig = _Rig({"tv.key.v1": _ok})
        await rig.runner.execute(_cmd("p4", key=["POWER"]))
        assert rig.power.persisted == 0
        assert len(rig.sender.sent) == 1


class TestExecutorException:
    async def test_exception_becomes_failed_with_its_message_on_the_wire(self) -> None:
        async def boom(command: Command) -> CommandResult:
            raise ValueError("corpo quebrado")

        rig = _Rig({"tv.key.v1": boom})
        await rig.runner.execute(_cmd("e1"))
        assert rig.last.status is ResultStatus.FAILED
        body = rig.sender.sent[0]["body"]
        assert body["ok"] is False
        assert body["error"]["message"] == "corpo quebrado"

    async def test_exception_with_empty_message_still_answers_failed(self) -> None:
        async def boom(command: Command) -> CommandResult:
            raise RuntimeError

        rig = _Rig({"tv.key.v1": boom})
        await rig.runner.execute(_cmd("e2"))
        assert rig.last.status is ResultStatus.FAILED
        assert len(rig.sender.sent) == 1
        assert rig.sender.sent[0]["body"]["error"]["code"] == "failed"

    async def test_cancelled_error_is_not_swallowed(self) -> None:
        async def cancelled(command: Command) -> CommandResult:
            raise asyncio.CancelledError

        rig = _Rig({"tv.key.v1": cancelled})
        with pytest.raises(asyncio.CancelledError):
            await rig.runner.execute(_cmd("e3"))
        assert rig.remembered == []
        assert rig.sender.sent == []

    async def test_send_failure_after_remember_keeps_the_result(self) -> None:
        rig = _Rig({"tv.key.v1": _ok})
        rig.sender.error = RuntimeError("socket")
        with pytest.raises(RuntimeError):
            await rig.runner.execute(_cmd("e4"))
        assert rig.last.status is ResultStatus.OK

    async def test_detached_logs_unexpected_send_failure(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        rig = _Rig({"tv.key.v1": _ok})
        rig.sender.error = RuntimeError("socket")
        with caplog.at_level(logging.ERROR, logger="uniover_agent.core.command_runner"):
            await rig.runner.execute_detached(_cmd("e5"))
        assert "falha ao responder" in caplog.text
        assert f"id={_id('e5')}" in caplog.text


class TestDeadline:
    """Prazo 0: expira na primeira volta do laço, sem esperar tempo de relógio."""

    async def test_expired_deadline_answers_tv_unreachable_once(self) -> None:
        rig = _Rig({"tv.key.v1": _never}, timeout=0)
        await rig.runner.execute_detached(_cmd("t1", key="MUTE"))
        assert rig.last.status is ResultStatus.FAILED
        assert rig.last.code == "tv_unreachable"
        assert len(rig.remembered) == 1
        assert len(rig.sender.sent) == 1
        assert rig.sender.sent[0]["body"]["error"]["code"] == "tv_unreachable"

    async def test_expired_deadline_uses_respond_instead_of_sending(self) -> None:
        rig = _Rig({"tv.key.v1": _never}, timeout=0)
        got: list[CommandResult] = []
        await rig.runner.execute_detached(
            _cmd("t2", key="MUTE"), respond=lambda c, r, reply: got.append(r)
        )
        assert [r.code for r in got] == ["tv_unreachable"]
        assert rig.sender.sent == []

    async def test_expired_deadline_uses_direct_reply(self) -> None:
        rig = _Rig({"tv.key.v1": _never}, timeout=0)
        got: list[CommandResult] = []

        async def reply(command: Command, result: CommandResult) -> None:
            got.append(result)

        await rig.runner.execute_detached(_cmd("t3", key="MUTE"), reply)
        assert [r.code for r in got] == ["tv_unreachable"]
        assert rig.sender.sent == []

    async def test_pc_prefix_ignores_the_deadline(self) -> None:
        rig = _Rig({"pc.key.v1": _ok}, timeout=0)
        await rig.runner.execute_detached(_cmd("t4", "pc.key.v1", key="A"))
        assert rig.last.status is ResultStatus.OK

    async def test_timeout_error_from_the_send_is_not_taken_for_the_deadline(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        rig = _Rig({"tv.key.v1": _ok}, timeout=30)
        rig.sender.error = TimeoutError("envio")
        with caplog.at_level(logging.ERROR, logger="uniover_agent.core.command_runner"):
            await rig.runner.execute_detached(_cmd("t5", key="MUTE"))
        assert rig.last.status is ResultStatus.OK
        assert "falha ao responder" in caplog.text

    async def test_deadline_reply_failure_is_swallowed_by_detached(self) -> None:
        rig = _Rig({"tv.key.v1": _never}, timeout=0)
        rig.sender.error = RuntimeError("socket")
        await rig.runner.execute_detached(_cmd("t6", key="MUTE"))
        assert rig.last.code == "tv_unreachable"

    async def test_power_id_persisted_even_when_the_deadline_cuts_the_key(self) -> None:
        rig = _Rig({"tv.key.v1": _never}, timeout=0)
        await rig.runner.execute_detached(_cmd("t7", key="POWER"))
        assert rig.power.persisted == 1
        assert rig.last.code == "tv_unreachable"

    @pytest.mark.xfail(
        strict=True,
        reason=(
            "defeito: o prazo que estoura durante o envio troca o resultado já guardado (ok) "
            "por tv_unreachable e responde uma segunda vez"
        ),
    )
    async def test_deadline_during_send_keeps_the_result_already_remembered(self) -> None:
        rig = _Rig({"tv.key.v1": _ok}, timeout=0)
        rig.sender.hang = True
        await rig.runner.execute_detached(_cmd("t8", key="MUTE"))
        assert [r.status for _, r in rig.remembered] == [ResultStatus.OK]


class TestRepeatedResult:
    async def test_same_id_executes_and_answers_each_time(self) -> None:
        calls: list[str] = []

        async def counting(command: Command) -> CommandResult:
            calls.append(command.id)
            return CommandResult(command.id, ResultStatus.OK)

        rig = _Rig({"tv.key.v1": counting})
        await rig.runner.execute(_cmd("r1", key="MUTE"))
        await rig.runner.execute(_cmd("r1", key="MUTE"))
        assert calls == [_id("r1")] * 2
        assert len(rig.sender.sent) == 2
        assert {m["correlationId"] for m in rig.sender.sent} == {_id("r1")}

    async def test_repeated_id_remembers_the_latest_result(self) -> None:
        outcomes = iter([ResultStatus.FAILED, ResultStatus.OK])

        async def flaky(command: Command) -> CommandResult:
            return CommandResult(command.id, next(outcomes))

        rig = _Rig({"tv.key.v1": flaky})
        await rig.runner.execute(_cmd("r2", key="MUTE"))
        await rig.runner.execute(_cmd("r2", key="MUTE"))
        assert [r.status for _, r in rig.remembered] == [ResultStatus.FAILED, ResultStatus.OK]

    async def test_runner_does_not_deduplicate_power(self) -> None:
        # A recusa do id repetido é do leitor; se chegar aqui, o runner executa de novo.
        rig = _Rig({"tv.key.v1": _ok})
        await rig.runner.execute(_cmd("r3", key="POWER"))
        await rig.runner.execute(_cmd("r3", key="POWER"))
        assert rig.power.persisted == 2
        assert len(rig.sender.sent) == 2
