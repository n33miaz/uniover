"""Limites e valores exatos do worker de tela que os outros testes não fixam."""

import asyncio
import io
import json
import struct
import zlib
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image

from uniover_agent.adapters import pc_screen_worker_pipe
from uniover_agent.adapters.pc_screen_worker import (
    FRAME_MAGIC,
    FRAME_VERSION,
    MARKER_CELL,
    MAX_OFFER_BYTES,
    Capture,
    FrameRequest,
    Offer,
    _integer,
    encode_frame,
    frame_header,
)
from uniover_agent.ports.pc_direct import SCREEN_MAX_LIFETIME_SECONDS, SCREEN_PROCESS_MAX_SECONDS


def req(**changes: Any) -> FrameRequest:
    base: dict[str, Any] = {"width": 1280, "fps": 5, "marker": 0, "reset": False}
    return FrameRequest(**base | changes)


def line(**changes: Any) -> bytes:
    data = {"sdp": "v=0", "token": "abc", "tokenTtlSeconds": 30, "maxLifetimeSeconds": 60}
    return json.dumps(data | changes).encode()


@pytest.mark.parametrize("value", [3, 4, 5])
def test_integer_accepts_the_whole_range(value: int) -> None:
    assert _integer(value, 3, 5) == value


@pytest.mark.parametrize("value", [2, 6, True, 4.0, "4", None])
def test_integer_refuses_out_of_range_and_non_integers(value: Any) -> None:
    with pytest.raises(ValueError, match=r"^Valor numérico inválido\.$"):
        _integer(value, 3, 5)


@pytest.mark.parametrize(
    ("field", "limit"),
    [
        ("tokenTtlSeconds", SCREEN_MAX_LIFETIME_SECONDS),
        ("maxLifetimeSeconds", SCREEN_PROCESS_MAX_SECONDS),
    ],
)
def test_offer_lifetimes_are_inclusive_from_one_to_the_maximum(field: str, limit: int) -> None:
    attr = "token_ttl" if field == "tokenTtlSeconds" else "lifetime"
    assert getattr(Offer.parse(line(**{field: 1})), attr) == 1
    assert getattr(Offer.parse(line(**{field: limit})), attr) == limit
    for bad in (0, limit + 1):
        with pytest.raises(ValueError):
            Offer.parse(line(**{field: bad}))


def test_offer_parse_reads_every_field() -> None:
    assert Offer.parse(line(extraRanges=["10.0.0.0/8"])) == Offer(
        "v=0", "abc", 30, 60, ("10.0.0.0/8",)
    )


@pytest.mark.parametrize(
    "changes",
    [{"sdp": 1}, {"token": 1}, {"token": ""}, {"token": "çé"}, {"extraRanges": ["a", 5]}],
)
def test_offer_parse_refuses_a_bad_sdp_token_or_ranges(changes: dict[str, Any]) -> None:
    with pytest.raises(ValueError, match=r"^Oferta inválida\.$"):
        Offer.parse(line(**changes))
    with pytest.raises(ValueError, match=r"^Oferta inválida\.$"):
        Offer.parse(b"[1]")


def test_frame_header_packs_every_field_wraps_the_sequence_and_needs_an_image() -> None:
    capture = Capture(1, 320, 200, b"x" * 77)
    assert frame_header(capture, 0x1_0005) == struct.pack(
        ">4sBBHHHI", FRAME_MAGIC, FRAME_VERSION, 0, 320, 200, 5, 77
    )
    with pytest.raises(ValueError, match=r"^Quadro sem imagem\.$"):
        frame_header(Capture(1, 2, 3, None), 0)


def test_encode_frame_resizes_only_when_wider_keeping_ratio_and_one_pixel_of_height() -> None:
    for size, width, expected in [
        ((1000, 333), 500, (500, 166)),
        ((500, 333), 500, (500, 333)),
        ((4000, 1), 1000, (1000, 1)),
    ]:
        with Image.new("RGB", size, "#336699") as image:
            result = encode_frame(image, req(width=width))
        assert (result.width, result.height) == expected


def test_encode_frame_crc_covers_dimensions_and_pixels_and_skips_only_when_unchanged() -> None:
    with Image.new("L", (64, 32), 120) as gray:
        first = encode_frame(gray, req())
        assert first.crc == zlib.crc32(
            gray.convert("RGB").tobytes(), zlib.crc32(struct.pack(">HH", 64, 32))
        )
        assert encode_frame(gray, req(marker=3)).crc == first.crc
        assert encode_frame(gray, req(), first.crc).jpeg is None
        cases: list[tuple[int | None, dict[str, Any]]] = [
            (first.crc + 1, {}),
            (None, {}),
            (first.crc, {"reset": True}),
            (first.crc, {"marker": 1}),
        ]
        for previous, changes in cases:
            assert encode_frame(gray, req(**changes), previous).jpeg is not None
    assert first.jpeg is not None and first.jpeg[:2] == b"\xff\xd8"


def test_marker_bits_are_drawn_left_to_right_least_significant_first() -> None:
    marker = 0b1010_0000_0000_0101
    with Image.new("RGB", (256, 64), "#808080") as image:
        result = encode_frame(image, req(width=256, marker=marker))
    assert result.jpeg is not None
    with Image.open(io.BytesIO(result.jpeg)) as decoded:
        decoded.load()
        for bit in range(16):
            red = decoded.getpixel((bit * MARKER_CELL + MARKER_CELL // 2, MARKER_CELL // 2))[0]  # type: ignore[index]
            assert abs(red - (255 if marker & (1 << bit) else 0)) < 40, bit
        for point in [(4, MARKER_CELL + 8), (16 * MARKER_CELL + 8, 4)]:
            assert abs(decoded.getpixel(point)[0] - 128) < 20  # type: ignore[index]


async def pipe(
    monkeypatch: pytest.MonkeyPatch, chunks: list[bytes | OSError]
) -> tuple[asyncio.Future[bytes], asyncio.Event, list[tuple[int, int]]]:
    loop = asyncio.get_running_loop()
    offer: asyncio.Future[bytes] = loop.create_future()
    closed = asyncio.Event()
    queue = iter(chunks)
    calls: list[tuple[int, int]] = []

    def read(fd: int, size: int) -> bytes:
        calls.append((fd, size))
        item = next(queue, b"")
        if isinstance(item, OSError):
            raise item
        return item

    monkeypatch.setattr(
        pc_screen_worker_pipe, "sys", SimpleNamespace(stdin=SimpleNamespace(fileno=lambda: 7))
    )
    monkeypatch.setattr(pc_screen_worker_pipe, "os", SimpleNamespace(read=read))
    pc_screen_worker_pipe._read_pipe(loop, offer, closed)
    await asyncio.sleep(0)
    return offer, closed, calls


async def test_read_pipe_limits_the_offer_to_the_maximum_and_always_signals_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offer, closed, calls = await pipe(monkeypatch, [b"sem quebra", b""])
    assert calls == [(7, 4096)] * 2 and not offer.done() and closed.is_set()
    top = b"a" * MAX_OFFER_BYTES
    offer, closed, _ = await pipe(monkeypatch, [top + b"\n", b""])
    assert offer.result() == top and closed.is_set()
    offer, closed, _ = await pipe(monkeypatch, [top + b"a\n", b""])
    assert not offer.done() and closed.is_set()
    offer, closed, _ = await pipe(monkeypatch, [OSError("quebrado")])
    assert not offer.done() and closed.is_set()
