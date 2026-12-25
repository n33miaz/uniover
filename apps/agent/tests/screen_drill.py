"""The parts the screen drill swaps in the agent and in its screen worker: the picture and the link.

The picture is synthetic and carries the time it was taken, so whoever reads the canvas knows
whether it is new. The link is the real `aiortc` one, on the loopback; `cut` makes every socket open
at that moment go silent for good, in both processes, as when the path under a connection vanishes.
"""

import time
from pathlib import Path
from typing import Any, Final

from PIL import Image, ImageDraw

from uniover_agent.adapters import pc_direct_aiortc
from uniover_agent.core.pc import lan

# The drill's folder, shared by the spec, the agent and the worker.
FOLDER_ENV: Final = "UNIOVER_SCREEN_DRILL_DIR"
CUT_FILE: Final = "cut"

WIDTH, HEIGHT = 640, 360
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
