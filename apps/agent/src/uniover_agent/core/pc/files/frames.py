"""The binary messages of the `files` channel (`UOFF`, described in `contracts/README.md`)."""

import re
import struct
from collections.abc import Iterator
from typing import Final, NamedTuple

MAGIC: Final = b"UOFF"
VERSION: Final = 1
HEADER: Final = struct.Struct(">4sBBH16sIQ")
MIDDLE, END, ACK, ABORT = 0, 1, 2, 4
MAX_MESSAGE: Final = 16 * 1024
BLOCK_BYTES: Final = 1024 * 1024
_DIGEST_BYTES: Final = 32
_REASON: Final = re.compile(rb"[a-z_]{1,40}")
_MAX_PAYLOAD: Final = MAX_MESSAGE - HEADER.size


class BadFrameError(ValueError):
    """The other end broke the protocol: the channel has to close."""


class Frame(NamedTuple):
    flags: int
    transfer: bytes
    offset: int
    payload: bytes = b""
    digest: bytes = b""


class Block(NamedTuple):
    offset: int
    data: bytes
    digest: bytes


def parse(raw: bytes) -> Frame:
    """The message, or `BadFrameError` if anything in it is not what the contract says."""
    if not HEADER.size <= len(raw) <= MAX_MESSAGE:
        raise BadFrameError("size")
    magic, version, flags, length, transfer, block, offset = HEADER.unpack_from(raw)
    if (magic, version) != (MAGIC, VERSION) or flags not in {MIDDLE, END, ACK, ABORT}:
        raise BadFrameError("header")
    payload, digest = raw[HEADER.size : HEADER.size + length], raw[HEADER.size + length :]
    if len(payload) != length or len(digest) != (_DIGEST_BYTES if flags == END else 0):
        raise BadFrameError("length")
    if flags == ACK:
        valid = not payload and block == _blocks(offset)
    elif flags == ABORT:
        valid = _REASON.fullmatch(payload) is not None and block == offset == 0
    else:
        valid = bool(payload) and block == offset // BLOCK_BYTES
    if not valid:
        raise BadFrameError("content")
    return Frame(flags, transfer, offset, payload, digest)


def _blocks(offset: int) -> int:
    """The block that begins at `offset`; after the last one, the number of blocks."""
    return -(-offset // BLOCK_BYTES)


def _pack(flags: int, transfer: bytes, block: int, offset: int, payload: bytes = b"") -> bytes:
    return HEADER.pack(MAGIC, VERSION, flags, len(payload), transfer, block, offset) + payload


def ack(transfer: bytes, offset: int) -> bytes:
    return _pack(ACK, transfer, _blocks(offset), offset)


def abort(transfer: bytes, reason: str) -> bytes:
    return _pack(ABORT, transfer, 0, 0, reason.encode("ascii"))


def block_frames(transfer: bytes, block: Block) -> Iterator[bytes]:
    """The messages of one block, made one at a time; the last one carries the SHA-256."""
    number, position, view = block.offset // BLOCK_BYTES, 0, memoryview(block.data)
    while len(view) - position > _MAX_PAYLOAD - _DIGEST_BYTES:
        # What is left has to fit the last message together with the SHA-256, and not be empty.
        size = min(_MAX_PAYLOAD, len(view) - position - 1)
        payload = bytes(view[position : position + size])
        yield _pack(MIDDLE, transfer, number, block.offset + position, payload)
        position += size
    yield _pack(END, transfer, number, block.offset + position, bytes(view[position:])) + (
        block.digest
    )


class BlockReceiver:
    """Puts the messages of one file together again, block by block; never holds more than one."""

    def __init__(self, size: int, offset: int) -> None:
        self._size = size
        # The block being put together and the one given last.
        self._start = self._given = offset
        self._data = bytearray()
        # After a refused block, what was already on the way is dropped until it comes again.
        self._skipping = False

    def restart(self) -> int:
        """The last block given was refused: it has to come again, from the offset returned."""
        self._start, self._skipping = self._given, True
        self._data = bytearray()
        return self._start

    def feed(self, frame: Frame) -> Block | None:
        """The whole block when `frame` ends it."""
        if self._skipping:
            if frame.offset != self._start:
                return None
            self._skipping = False
        expected = min(BLOCK_BYTES, self._size - self._start)
        filled = len(self._data) + len(frame.payload)
        if (
            frame.offset != self._start + len(self._data)
            or filled > expected
            or (frame.flags == END) != (filled == expected)
        ):
            raise BadFrameError("order")
        self._data += frame.payload
        if frame.flags != END:
            return None
        block = Block(self._start, bytes(self._data), frame.digest)
        self._given = self._start
        self._start += len(self._data)
        self._data = bytearray()
        return block
