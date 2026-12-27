"""Only the blocks that changed since the image on show at the phone (`base` of `s.get`)."""

import asyncio
import struct
import sys
from collections.abc import AsyncIterator
from io import BytesIO
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image, ImageChops, ImageDraw

from uniover_agent.adapters import pc_screen_frame
from uniover_agent.adapters.pc_screen_frame import (
    FRAME_HEADER,
    Capture,
    FrameRequest,
    encode_frame,
)
from uniover_agent.adapters.pc_screen_monitors import Monitor
from uniover_agent.adapters.pc_screen_worker import Probes
from uniover_agent.composition import pc as pc_composition
from uniover_agent.composition.connection_capabilities import declarable_capabilities
from uniover_agent.config import Settings
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.direct_messages import PC_SCREEN_BLOCKS_CAPABILITY

from . import screen_drill as drill
from .test_pc_devices import Memory, Prompt
from .test_pc_direct_composition import build
from .test_pc_screen_worker import eventually, session

WIDTH, HEIGHT = 1280, 720
type Part = tuple[int, int, int, int, bytes]


def desktop(tone: str = "#202020") -> Image.Image:
    image = Image.new("RGB", (WIDTH, HEIGHT), tone)
    draw = ImageDraw.Draw(image)
    for line in range(0, HEIGHT, 24):
        draw.text((8, line), f"{line} the quick brown fox " * 6, fill="#d0d0d0")
    return image


def typed(image: Image.Image, *spots: tuple[int, int]) -> Image.Image:
    after = image.copy()
    draw = ImageDraw.Draw(after)
    for x, y in spots:
        draw.rectangle((x, y, x + 9, y + 15), fill="#ffffff")
    return after


def request(**changes: Any) -> FrameRequest:
    return FrameRequest(**{"width": WIDTH, "fps": 10, "marker": 0, "reset": False, **changes})


def blocks(before: Image.Image, after: Image.Image, **changes: Any) -> Capture:
    return encode_frame(after, request(base=7, shown=before, **changes))


def parts_of(shot: Capture) -> list[Part]:
    """Reads the body as the phone does."""
    assert shot.jpeg is not None
    body = shot.jpeg
    base, count = struct.unpack_from(">HH", body)
    assert base == shot.base
    offset = 4 + 12 * count
    parts = []
    for index in range(count):
        x, y, width, height, size = struct.unpack_from(">HHHHI", body, 4 + 12 * index)
        parts.append((x, y, width, height, body[offset : offset + size]))
        offset += size
    assert offset == len(body)
    return parts


def opened(jpeg: bytes) -> Image.Image:
    with Image.open(BytesIO(jpeg)) as image:
        return image.convert("RGB")


def jpeg_of(image: Image.Image) -> bytes:
    whole = encode_frame(image, request()).jpeg
    assert whole is not None
    return whole


def rebuilt(before: Image.Image, shot: Capture) -> Image.Image:
    canvas = opened(jpeg_of(before))
    for x, y, width, height, jpeg in parts_of(shot):
        part = opened(jpeg)
        assert part.size == (width, height)
        canvas.paste(part, (x, y))
    return canvas


def test_the_base_and_the_rectangles_rebuild_the_whole_image() -> None:
    before = desktop()
    after = typed(before, (300, 200), (900, 700), (1270, 0))

    shot = blocks(before, after)

    assert shot.base == 7
    assert rebuilt(before, shot).tobytes() == opened(jpeg_of(after)).tobytes()


def test_colours_differ_from_the_whole_image_only_at_the_edge_of_a_block() -> None:
    before = desktop("#264f78")
    after = typed(before, (300, 200))

    difference = ImageChops.difference(
        rebuilt(before, blocks(before, after)), opened(jpeg_of(after))
    )

    # The decoder smooths the colour across the edge of a block: one pixel of a few tones.
    assert max(difference.tobytes()) <= 24
    assert sum(difference.convert("L").histogram()[1:]) <= 4 * 128


def test_neighbour_blocks_are_joined_and_cut_to_what_changed_inside_the_image() -> None:
    before = desktop()
    # Two across, the same two one row below, and the lower right corner, where the row is shorter.
    after = typed(before, (130, 130), (260, 130), (130, 260), (260, 260), (1270, 700))

    assert [part[:4] for part in parts_of(blocks(before, after))] == [
        (128, 128, 144, 160),
        (1264, 688, 16, 32),
    ]


def test_more_than_half_of_the_blocks_changed_brings_a_whole_image() -> None:
    before = desktop()
    every = [(x, y) for y in range(0, HEIGHT, 128) for x in range(0, WIDTH, 128)]
    assert len(every) == 60

    half = blocks(before, typed(before, *((x + 20, y + 20) for x, y in every[:30])))
    more = blocks(before, typed(before, *((x + 20, y + 20) for x, y in every[:31])))

    assert (half.base, more.base) == (7, None)
    assert more.jpeg is not None and opened(more.jpeg).size == (WIDTH, HEIGHT)


def test_too_many_rectangles_bring_a_whole_image(monkeypatch: pytest.MonkeyPatch) -> None:
    before = desktop()
    after = typed(before, (20, 20), (300, 20), (600, 20))
    monkeypatch.setattr(pc_screen_frame, "MAX_PARTS", 3)
    assert blocks(before, after).base == 7
    monkeypatch.setattr(pc_screen_frame, "MAX_PARTS", 2)
    assert blocks(before, after).base is None


@pytest.mark.parametrize("changes", [{"reset": True}, {"marker": 3}, {"width": 640}])
def test_a_reset_a_mark_or_another_size_brings_a_whole_image(changes: dict[str, Any]) -> None:
    before = desktop()
    shot = blocks(before, typed(before, (20, 20)), **changes)
    assert shot.base is None
    assert shot.jpeg is not None and opened(shot.jpeg).width == changes.get("width", WIDTH)


def test_typing_at_1280_pixels_stays_under_10_kb_per_image() -> None:
    cost = drill.typing_cost()
    assert cost.images == 40
    assert cost.whole_bytes > 90_000
    assert cost.most_bytes < 10_000


LEFT, RIGHT = Monitor(1, 0, 0, WIDTH, HEIGHT, True), Monitor(2, WIDTH, 0, WIDTH, HEIGHT, False)


class Phone:
    """Asks for one image at a time and keeps the header of each answer."""

    def __init__(self) -> None:
        self.screen, self.channel = session("192.168.1.6")
        self.screen.authorized = True
        self.screen.ready.set()
        self.picture = desktop()

    def capture(self, asked: FrameRequest, previous: int | None) -> Capture:
        return encode_frame(self.picture, asked, previous)

    async def ask(self, **fields: Any) -> tuple[int, int] | str:
        """The version and the sequence of the image that came, or the text."""
        self.channel.sent.clear()
        self.channel.message(k="s.get", fps=10, **{"monitor": 1, **fields})
        await eventually(lambda: bool(self.channel.sent))
        await asyncio.sleep(0)
        first = self.channel.sent[0]
        if isinstance(first, str):
            return first
        _, version, _, _, _, sequence, _ = FRAME_HEADER.unpack_from(first)
        return version, sequence


@pytest.fixture
async def phone() -> AsyncIterator[Phone]:
    made = Phone()
    probes = Probes(monitors=lambda: [LEFT, RIGHT])
    task = asyncio.create_task(made.screen.send_frames(made.capture, lambda: 0, probes))
    await eventually(lambda: bool(made.channel.sent))
    try:
        yield made
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_the_image_on_show_is_the_base_of_the_next_one(phone: Phone) -> None:
    assert await phone.ask(reset=True) == (1, 1)
    phone.picture = typed(phone.picture, (20, 20))
    assert await phone.ask(base=1) == (2, 2)
    assert "s.same" in str(await phone.ask(base=2))
    phone.picture = typed(phone.picture, (300, 20))
    assert await phone.ask(base=2) == (2, 3)


async def test_a_base_that_is_not_the_last_image_brings_a_whole_one(phone: Phone) -> None:
    await phone.ask(reset=True)
    phone.picture = typed(phone.picture, (20, 20))
    await phone.ask(base=1)

    # Also with nothing new on the PC: the phone still shows the image before.
    assert await phone.ask(base=1) == (1, 3)
    assert await phone.ask(base=9) == (1, 4)


async def test_another_monitor_a_reset_or_a_mark_brings_a_whole_image(phone: Phone) -> None:
    await phone.ask(reset=True)
    phone.picture = typed(phone.picture, (20, 20))
    assert await phone.ask(base=1, monitor=2) == (1, 2)
    assert await phone.ask(base=2, monitor=2, reset=True) == (1, 3)
    assert "s.stat" in str(await phone.ask(base=3, monitor=2, marker=5))
    phone.picture = typed(phone.picture, (300, 20))
    # The marked image has other pixels: it is no base.
    assert await phone.ask(base=4, monitor=2) == (1, 5)


async def test_a_phone_of_before_only_gets_whole_images(phone: Phone) -> None:
    assert await phone.ask(reset=True) == (1, 1)
    phone.picture = typed(phone.picture, (20, 20))
    assert await phone.ask() == (1, 2)
    assert "s.same" in str(await phone.ask())


async def test_the_sequence_that_wrapped_is_still_a_base(phone: Phone) -> None:
    phone.screen.sequence = 0xFFFF
    assert await phone.ask(reset=True) == (1, 0)
    phone.picture = typed(phone.picture, (20, 20))
    assert await phone.ask(base=0) == (2, 1)


def test_a_pc_that_shows_its_screen_declares_the_blocks_once_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_composition, "sys", SimpleNamespace(platform="win32", stderr=sys.stderr))
    pc = build(Settings(), devices=DeviceApprovals(Memory(), Prompt(), ask_on_pc=True))
    assert pc is not None

    assert PC_SCREEN_BLOCKS_CAPABILITY in pc.capabilities
    older_api = declarable_capabilities(
        pc.capabilities, lambda name: name != PC_SCREEN_BLOCKS_CAPABILITY
    )
    assert PC_SCREEN_BLOCKS_CAPABILITY not in older_api
    assert PC_SCREEN_BLOCKS_CAPABILITY in declarable_capabilities(pc.capabilities, lambda _: True)
