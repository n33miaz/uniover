"""The agent's screen worker for the drill: the real `main` without what needs the Windows desktop.

`tests.screen_drill_agent` starts it where the agent starts `pc_screen_worker`.
"""

import asyncio
import contextlib
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from uniover_agent.adapters import pc_screen_worker
from uniover_agent.adapters.pc_screen_frame import Capture, FrameRequest, encode_frame
from uniover_agent.adapters.pc_screen_monitors import Monitor

from . import screen_drill as drill


def capture(request: FrameRequest, previous_crc: int | None = None) -> Capture:
    return encode_frame(drill.picture(drill.now_ms()), request, previous_crc)


def swap_desktop() -> None:
    worker: Any = pc_screen_worker
    worker.capture_frame = capture
    worker.private_bytes = lambda: 42_000_000
    worker.tray_alive = lambda: True
    worker.screen_indicator = lambda *_args, **_kwargs: contextlib.nullcontext()
    worker.list_monitors = lambda: [Monitor(1, 0, 0, drill.WIDTH, drill.HEIGHT, True)]
    worker.read_cursor = lambda: (drill.WIDTH // 2, drill.HEIGHT // 2)
    worker.read_state = lambda: worker.STATE_OK

    class DpiCall:
        argtypes: tuple[Any, ...] = ()

        def __call__(self, _context: Any) -> bool:
            return True

    windll = SimpleNamespace(user32=SimpleNamespace(SetProcessDpiAwarenessContext=DpiCall()))
    worker.ctypes = SimpleNamespace(c_void_p=worker.ctypes.c_void_p, windll=windll)


if __name__ == "__main__":
    swap_desktop()
    drill.use_drill_link(Path(os.environ[drill.FOLDER_ENV]))
    asyncio.run(pc_screen_worker.main())
