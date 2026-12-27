"""The parts the screen drill swaps in the agent and in its screen worker: the picture and the link.

The picture is synthetic and carries the time it was taken, so whoever reads the canvas knows
whether it is new. The link is the real `aiortc` one, on the loopback; `cut` makes every socket open
at that moment go silent for good, in both processes, as when the path under a connection vanishes.
"""

import os
import time
from dataclasses import dataclass, replace
from pathlib import Path
from statistics import median
from typing import Any, Final

from PIL import Image, ImageDraw

from uniover_agent.adapters import pc_direct_aiortc
from uniover_agent.adapters.pc_screen_frame import FrameRequest, changed_areas, encode_frame
from uniover_agent.core.pc import lan

# The drill's folder, shared by the spec, the agent and the worker.
FOLDER_ENV: Final = "UNIOVER_SCREEN_DRILL_DIR"
CUT_FILE: Final = "cut"

# At this size the digits of the last second are half of the blocks: most pictures go as blocks.
WIDTH, HEIGHT = 1280, 720
COLUMNS, ROWS = 8, 6
TIME_BITS: Final = 42
CHECK_BITS: Final = COLUMNS * ROWS - TIME_BITS


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def picture(taken_ms: int) -> Image.Image:
    """Black and white cells, the highest bit first: the time in ms, then its remainder by 61."""
    word = (taken_ms << CHECK_BITS) | (taken_ms % 61)
    image = Image.new("RGB", (WIDTH, HEIGHT))
    draw = ImageDraw.Draw(image)
    wide, high = WIDTH // COLUMNS, HEIGHT // ROWS
    for cell in range(COLUMNS * ROWS):
        if word >> (COLUMNS * ROWS - 1 - cell) & 1:
            x, y = cell % COLUMNS * wide, cell // COLUMNS * high
            draw.rectangle((x, y, x + wide - 1, y + high - 1), fill=(255, 255, 255))
    return image


@dataclass(frozen=True)
class TypingCost:
    images: int
    whole_bytes: int
    median_bytes: int
    most_bytes: int
    compare_ms: float


def typing_cost() -> TypingCost:
    """Types a line on a synthetic 2560x1440 desktop and asks for a 1280 px image after each key."""
    text = "def total(values: list[int]) -> int: ..."
    screen = Image.new("RGB", (2560, 1440), "#1e1e1e")
    draw = ImageDraw.Draw(screen)
    for row in range(0, 1440, 28):
        draw.text(
            (40, row), f"{row:04} " + "the quick brown fox jumps " * 3, "#d4d4d4", font_size=20
        )
    draw.rectangle((40, 700, 2520, 740), fill="#1e1e1e")
    asked = FrameRequest(1280, 10, 0, False)
    whole = shown = encode_frame(screen, asked)
    sizes, times = [], []
    for end in range(1, len(text) + 1):
        draw.text((40, 705), text[:end], "#d4d4d4", font_size=20)
        before = shown.image
        shown = encode_frame(screen, replace(asked, base=0, shown=before), shown.crc)
        assert before is not None and shown.image is not None and shown.jpeg is not None
        sizes.append(len(shown.jpeg))
        started = time.perf_counter()
        changed_areas(before, shown.image)
        times.append(1000 * (time.perf_counter() - started))
    return TypingCost(
        len(sizes), len(whole.jpeg or b""), int(median(sizes)), max(sizes), median(times)
    )


def report_typing(folder: Path) -> None:
    """Writes the cost of typing once, in the drill's folder and in the summary of the run."""
    kept = folder / "typing.md"
    if kept.exists():
        return
    cost = typing_cost()
    table = (
        "| Typing at 1280 px | Whole image (bytes) | Median (bytes) | Largest (bytes) "
        "| Comparing, median (ms) |\n|---|---|---|---|---|\n"
        f"| {cost.images} images | {cost.whole_bytes} | {cost.median_bytes} | {cost.most_bytes} "
        f"| {cost.compare_ms:.1f} |\n\n"
    )
    kept.write_text(table, encoding="utf-8")
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary).open("a", encoding="utf-8") as output:
            output.write(table)


def last_cut_ns(folder: Path) -> int:
    """When the link was last cut (0: never)."""
    try:
        return (folder / CUT_FILE).stat().st_mtime_ns
    except FileNotFoundError:
        return 0


def use_drill_link(folder: Path) -> None:
    """Loads the WebRTC library as the agent does, on the loopback and with the cut."""
    pc_direct_aiortc._load_once()
    import aioice.ice  # noqa: PLC0415 - after the agent's own loading

    aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"]
    lan.ALLOW_LOOPBACK = True
    protocol: Any = aioice.ice.StunProtocol
    made, received = protocol.connection_made, protocol.datagram_received
    send_data, send_stun = protocol.send_data, protocol.send_stun

    def silent(self: Any) -> bool:
        return bool(self.drill_opened_ns < last_cut_ns(folder))

    def connection_made(self: Any, transport: Any) -> None:
        self.drill_opened_ns = time.time_ns()
        made(self, transport)

    def datagram_received(self: Any, data: Any, addr: Any) -> None:
        if not silent(self):
            received(self, data, addr)

    async def sent_data(self: Any, data: bytes, addr: Any) -> None:
        if not silent(self):
            await send_data(self, data, addr)

    def sent_stun(self: Any, message: Any, addr: Any) -> None:
        if not silent(self):
            send_stun(self, message, addr)

    protocol.connection_made = connection_made
    protocol.datagram_received = datagram_received
    protocol.send_data = sent_data
    protocol.send_stun = sent_stun
