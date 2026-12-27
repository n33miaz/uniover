"""The approval between the API and the connections of the agent: a request, codes and proofs."""

import asyncio
import json
import logging
from collections.abc import Sequence
from types import SimpleNamespace
from typing import Any
from uuid import uuid7

import pytest

from tests.test_unlock_client import Helper, _prove
from uniover_agent.adapters import pc_screen_worker_pipe
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.adapters.secure_desktop_client import OwnConnection
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.core import Command, CommandResult, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.pc import unlock_exchange as module
from uniover_agent.core.pc.unlock_exchange import UnlockExchange
from uniover_agent.ports import TransportError

KEY_IDS = ["0123456789abcdef"]


class Sent(list[dict[str, Any]]):
    fail = False

    async def send(self, envelope: dict[str, Any]) -> None:
        if self.fail:
            raise TransportError("fora do ar")
        self.append(envelope)


class Source:
    def __init__(self, *codes: str) -> None:
        self.codes = list(codes)
        self.asked = 0
        self.presented: list[str] = []
        self.hold: asyncio.Event | None = None

    async def unlock_codes(self) -> list[str]:
        self.asked += 1
        if self.hold is not None:
            await self.hold.wait()
        return self.codes

    async def unlock_present(self, proofs: Sequence[str]) -> list[bool]:
        self.presented.extend(proofs)
        return [True] * len(proofs)


class Lab:
    def __init__(self, *sources: Any, key_ids: Sequence[str] = tuple(KEY_IDS)) -> None:
        self.now = 0.0
        self.sent = Sent()
        self.sources = list(sources)
        gate = EnvelopeGate("pc-casa")
        self.exchange = UnlockExchange(
            lambda: self.sources,
            lambda: (2, list(key_ids)),
            self.sent,
            EnvelopeFactory("pc-casa", gate, SystemClock()),
            monotonic=lambda: self.now,
        )

    async def request(self, request_id: str) -> CommandResult:
        return await self.exchange.request(
            Command(str(uuid7()), "pc.unlock.request.v1", {"requestId": request_id})
        )

    async def proofs(self, request_id: str, proofs: list[str]) -> CommandResult:
        body = {"requestId": request_id, "proofs": proofs}
        return await self.exchange.proofs(Command(str(uuid7()), "pc.unlock.proofs.v1", body))


A, B, C = ("aa" * 32, "bb" * 32, "cc" * 32)


def proof(code: str) -> str:
    return f"01{code}7800{'ab' * 64}"


async def test_the_codes_of_every_connection_go_out_and_each_proof_returns_to_its_own() -> None:
    agent, screen = Source(A), Source(B, C)
    lab = Lab(agent, screen)
    request_id = str(uuid7())
    assert agent.asked == 0
    assert (await lab.request(request_id)).status == "ok"
    assert lab.sent[0]["type"] == "pc.unlock.codes.v1"
    assert lab.sent[0]["body"] == {
        "requestId": request_id,
        "session": 2,
        "keyIds": KEY_IDS,
        "codes": [A, B, C],
    }
    assert (await lab.proofs(request_id, [proof(A), proof(B), proof(C)])).status == "ok"
    assert agent.presented == [proof(A)]
    assert screen.presented == [proof(B), proof(C)]
    assert lab.sent[1]["type"] == "pc.unlock.result.v1"
    assert lab.sent[1]["body"] == {"requestId": request_id, "accepted": [True, True, True]}


async def test_a_late_unknown_or_repeated_request_id_is_refused_with_a_fixed_code() -> None:
    source = Source(A)
    lab = Lab(source)
    request_id = str(uuid7())
    assert (await lab.proofs(request_id, [proof(A)])).code == module.UNLOCK_UNKNOWN_REQUEST
    await lab.request(request_id)
    assert (await lab.proofs(str(uuid7()), [proof(A)])).code == module.UNLOCK_UNKNOWN_REQUEST
    lab.now = module.PROOF_WAIT_SECONDS
    assert (await lab.proofs(request_id, [proof(A)])).code == module.UNLOCK_UNKNOWN_REQUEST
    assert source.presented == []
    await lab.request(request_id)
    assert (await lab.proofs(request_id, [proof(A)])).status == "ok"
    assert (await lab.proofs(request_id, [proof(A)])).code == module.UNLOCK_UNKNOWN_REQUEST
    assert source.presented == [proof(A)]


@pytest.mark.parametrize("wrong", [[proof(B)], [proof(A), proof(B)], [proof(B), proof(A)]])
async def test_proofs_that_do_not_answer_the_codes_sent_are_not_delivered(wrong: list[str]) -> None:
    source = Source(A)
    lab = Lab(source)
    request_id = str(uuid7())
    await lab.request(request_id)
    assert (await lab.proofs(request_id, wrong)).code == module.UNLOCK_MISMATCH
    assert source.presented == []


async def test_one_request_at_a_time_and_a_newer_one_replaces_the_abandoned() -> None:
    source = Source(A)
    source.hold = asyncio.Event()
    lab = Lab(source)
    first, second = str(uuid7()), str(uuid7())
    running = asyncio.create_task(lab.request(first))
    await asyncio.sleep(0)
    assert (await lab.request(second)).code == module.UNLOCK_BUSY
    source.hold.set()
    assert (await running).status == "ok"
    # The API gave up on the first and asks again: only the newest is in progress.
    assert (await lab.request(second)).status == "ok"
    assert (await lab.proofs(first, [proof(A)])).code == module.UNLOCK_UNKNOWN_REQUEST
    assert (await lab.proofs(second, [proof(A)])).status == "ok"


async def test_without_codes_keys_or_connection_nothing_stays_in_progress() -> None:
    assert (await Lab(Source()).request(str(uuid7()))).code == module.UNLOCK_NO_CODES
    source = Source(A)
    off = Lab(source, key_ids=())
    # The keys belong to the connection that gave the codes: without them, no code leaves the PC.
    assert (await off.request(str(uuid7()))).code == module.UNLOCK_NO_CODES
    assert off.sent == []
    lab, request_id = Lab(source), str(uuid7())
    lab.sent.fail = True
    assert (await lab.request(request_id)).status == "failed"
    assert (await lab.proofs(request_id, [proof(A)])).code == module.UNLOCK_UNKNOWN_REQUEST


async def test_proofs_that_arrive_before_the_codes_finish_sending_are_delivered() -> None:
    source = Source(A)
    lab, request_id = Lab(source), str(uuid7())
    early: list[CommandResult] = []

    class Quick(Sent):
        async def send(self, envelope: dict[str, Any]) -> None:
            if envelope["type"] == "pc.unlock.codes.v1":
                early.append(await lab.proofs(request_id, [proof(A)]))

    lab.exchange._sender = Quick()
    assert (await lab.request(request_id)).status == "ok"
    assert [result.status for result in early] == ["ok"]
    assert source.presented == [proof(A)]


async def test_a_failed_send_does_not_drop_a_newer_request() -> None:
    source = Source(A)
    lab, newer = Lab(source), str(uuid7())
    sent = lab.sent

    class Failing(Sent):
        async def send(self, envelope: dict[str, Any]) -> None:
            lab.exchange._sender = sent
            assert (await lab.request(newer)).status == "ok"
            raise TransportError("fora do ar")

    lab.exchange._sender = Failing()
    assert (await lab.request(str(uuid7()))).status == "failed"
    assert (await lab.proofs(newer, [proof(A)])).status == "ok"


async def test_a_connection_that_does_not_answer_does_not_hold_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "STEP_SECONDS", 0.01)
    stuck = Source(B)
    stuck.hold = asyncio.Event()
    lab = Lab(Source(A), stuck)
    assert (await lab.request(str(uuid7()))).status == "ok"
    assert lab.sent[0]["body"]["codes"] == [A]


# --- the channel between the agent process and the screen process ---------------------------------


class Stdin:
    """What the agent writes goes straight to the worker function, as `_read_pipe` hands it over."""

    def __init__(self, process: PipedScreen, helper: Helper) -> None:
        self.process, self.client = process, helper.client()

    def write(self, data: bytes) -> None:
        pc_screen_worker_pipe.answer_unlock(
            data.rstrip(b"\n"), self.process.reply, lambda: self.client
        )

    async def drain(self) -> None:
        return None

    def close(self) -> None:
        self.process.stdout.feed_eof()


class PipedScreen:
    returncode = None

    def __init__(self, helper: Helper) -> None:
        self.stdout = asyncio.StreamReader()
        self.stdin = Stdin(self, helper)

    def reply(self, data: dict[str, Any]) -> None:
        self.stdout.feed_data(json.dumps(data).encode() + b"\n")

    def terminate(self) -> None:
        return None


def running_screen(helper: Helper) -> ScreenProcess:
    screen = ScreenProcess()
    screen._process = PipedScreen(helper)  # type: ignore[assignment]
    screen._stdout_task = asyncio.create_task(screen._drain_stdout())
    return screen


async def test_a_whole_approval_opens_input_state_and_capture_and_logs_no_code_or_proof(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    helper = Helper()
    client = helper.client()
    records: list[tuple[str, str, str]] = []
    screen = running_screen(helper)
    screen._record = lambda *fields: records.append(fields)
    lab = Lab(OwnConnection(lambda: client), screen)
    request_id = str(uuid7())
    assert (await lab.request(request_id)).status == "ok"
    codes = lab.sent[0]["body"]["codes"]
    assert len(set(codes)) == 3
    proofs = [_prove(code) for code in codes]
    result = await lab.proofs(request_id, proofs)
    assert lab.sent[1]["body"]["accepted"] == [True, True, True]
    screen.stop()
    assert await asyncio.wait_for(screen.unlock_codes(), 1) == []

    # A connection that breaks and a refused proof also stay out of the log.
    helper.channels[0].close()
    await lab.request(request_id)
    await lab.proofs(request_id, proofs)
    written = caplog.text + repr(records) + repr(result)
    assert "liberação" in caplog.text  # the outcome is there
    for secret in (*codes, *proofs):
        assert secret not in written


async def test_a_screen_that_ends_during_the_question_gives_no_codes() -> None:
    screen = ScreenProcess()
    piped = PipedScreen(Helper())
    piped.stdin.write = lambda data: piped.stdout.feed_eof()  # type: ignore[method-assign]
    screen._process = piped  # type: ignore[assignment]
    screen._stdout_task = asyncio.create_task(screen._drain_stdout())
    assert await asyncio.wait_for(screen.unlock_codes(), 1) == []


@pytest.mark.parametrize(
    "reads",
    [
        [b'{"sdp"', b":1}\n{one", b"}\n{two}\n{cut"],
        [b'{"sdp":1}\n{one}\n{two}\n'],  # requests that came in the same read as the offer
    ],
)
async def test_the_worker_hands_over_whole_lines_after_the_offer(
    monkeypatch: pytest.MonkeyPatch, reads: list[bytes]
) -> None:
    loop = asyncio.get_running_loop()
    offer: asyncio.Future[bytes] = loop.create_future()
    closed = asyncio.Event()
    chunks = iter([*reads, b""])
    monkeypatch.setattr(
        pc_screen_worker_pipe, "sys", SimpleNamespace(stdin=SimpleNamespace(fileno=lambda: 0))
    )
    monkeypatch.setattr(pc_screen_worker_pipe, "os", SimpleNamespace(read=lambda *_: next(chunks)))
    lines: list[bytes] = []
    pc_screen_worker_pipe._read_pipe(loop, offer, closed, lines.append)
    assert await offer == b'{"sdp":1}'
    assert lines == [b"{one}", b"{two}"]


def test_the_worker_answers_anything_it_does_not_understand_with_nothing() -> None:
    replies: list[dict[str, Any]] = []
    for line in (b"{", b"[]", b'{"k":"other"}'):
        pc_screen_worker_pipe.answer_unlock(line, replies.append, lambda: None)
    assert replies == []
    pc_screen_worker_pipe.answer_unlock(
        b'{"k":"unlock.present","id":4,"proofs":["zz"]}', replies.append, Helper().client
    )
    assert replies == [{"k": "unlock.present", "id": 4, "values": [False]}]
