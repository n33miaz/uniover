"""The binary messages of the `files` channel, against the documented examples and against abuse."""

import hashlib
import json
import os
import uuid

import pytest

from uniover_agent.core.pc.files import frames
from uniover_agent.core.pc.files.frames import (
    ABORT,
    ACK,
    BLOCK_BYTES,
    END,
    HEADER,
    MAX_MESSAGE,
    BadFrameError,
    Block,
    BlockReceiver,
    abort,
    ack,
    block_frames,
    parse,
)

from .test_pc_files_contract import EXAMPLES, needs_examples

TRANSFER = uuid.UUID("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01").bytes


def block(data: bytes, offset: int = 0) -> Block:
    return Block(offset, data, hashlib.sha256(data).digest())


@needs_examples
def test_the_documented_examples_are_read_and_written_byte_by_byte() -> None:
    text = (EXAMPLES / "files" / "frame.v1.json").read_text(encoding="utf-8")
    for example in json.loads(text)["frames"]:
        raw = bytes.fromhex(example["hex"])
        frame = parse(raw)
        assert (frame.flags, frame.offset) == (example["flags"], example["offset"])
        assert frame.transfer == uuid.UUID(example["transferId"]).bytes
        assert frame.payload.decode() == example["payload"]
        if frame.flags == ACK:
            assert ack(frame.transfer, frame.offset) == raw
        elif frame.flags == ABORT:
            assert abort(frame.transfer, example["payload"]) == raw
        elif frame.flags == END:
            whole = Block(frame.offset, frame.payload, frame.digest)
            assert list(block_frames(frame.transfer, whole)) == [raw]


@pytest.mark.parametrize(
    "size",
    [1, *range(MAX_MESSAGE - 70, MAX_MESSAGE - 34), 2 * MAX_MESSAGE, BLOCK_BYTES - 1, BLOCK_BYTES],
)
def test_a_block_goes_in_messages_that_fit_and_comes_back_equal(size: int) -> None:
    sent = block(os.urandom(size), 3 * BLOCK_BYTES)
    receiver = BlockReceiver(3 * BLOCK_BYTES + size, 3 * BLOCK_BYTES)
    messages = list(block_frames(TRANSFER, sent))
    assert all(len(message) <= MAX_MESSAGE for message in messages)
    received = [receiver.feed(parse(message)) for message in messages]
    assert received[:-1] == [None] * (len(messages) - 1)
    assert received[-1] == sent


def test_a_refused_block_comes_again_and_what_was_on_the_way_is_dropped() -> None:
    first, second = block(b"a" * BLOCK_BYTES), block(b"b" * 9, BLOCK_BYTES)
    receiver = BlockReceiver(BLOCK_BYTES + 9, 0)

    def feed(sent: Block) -> list[Block]:
        found = (receiver.feed(parse(message)) for message in block_frames(TRANSFER, sent))
        return [item for item in found if item is not None]

    assert feed(first) == [first]
    assert receiver.restart() == 0
    assert feed(second) == []
    assert feed(first) == [first]
    assert feed(second) == [second]


def header(**changes: int | bytes) -> bytes:
    fields = {
        "magic": b"UOFF",
        "version": 1,
        "flags": 0,
        "length": 1,
        "transfer": TRANSFER,
        "block": 0,
        "offset": 0,
    }
    return HEADER.pack(*(fields | changes).values())


@pytest.mark.parametrize(
    "raw",
    [
        b"",
        header()[:-1],
        header(),
        header(magic=b"UOSF") + b"x",
        header(version=2) + b"x",
        header(flags=3) + b"x",
        header(flags=8) + b"x",
        header() + b"xy",
        header(length=0),
        header(block=1) + b"x",
        header(offset=BLOCK_BYTES) + b"x",
        header(flags=END) + b"x",
        header(flags=END) + b"x" + bytes(31),
        header(flags=ACK) + b"x",
        header(flags=ACK, length=0, block=1),
        header(flags=ABORT) + b"\n",
        header(flags=ABORT, block=1) + b"x",
        header(length=MAX_MESSAGE - HEADER.size + 1) + bytes(MAX_MESSAGE - HEADER.size + 1),
    ],
)
def test_a_message_that_breaks_the_protocol_is_refused(raw: bytes) -> None:
    with pytest.raises(BadFrameError):
        parse(raw)


@pytest.mark.parametrize("case", ["gap", "too_much", "end_early", "no_end"])
def test_messages_out_of_place_never_make_a_block(case: str) -> None:
    receiver = BlockReceiver(10, 0)
    frame = frames.Frame
    wrong = {
        "gap": frame(0, TRANSFER, 1, b"x"),
        "too_much": frame(END, TRANSFER, 0, b"x" * 11, bytes(32)),
        "end_early": frame(END, TRANSFER, 0, b"x" * 9, bytes(32)),
        "no_end": frame(0, TRANSFER, 0, b"x" * 10),
    }[case]
    with pytest.raises(BadFrameError):
        receiver.feed(wrong)
