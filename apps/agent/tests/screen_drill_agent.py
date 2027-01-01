"""The agent of the screen drill: the real `run` command, with the drill's PC in place of Windows.

Real: the connection with the API, the hello, the approval of the device, the direct channel with
`aiortc` and the screen process with its own link. Swapped: the ports of the desktop (nothing is
typed, clicked or captured), the credential store and what only Windows has around the worker.
"""

import json
import os
import sys
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from uniover_agent.adapters import pc_screen_process
from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.composition import connection, pc_direct
from uniover_agent.composition import pc as pc_composition
from uniover_agent.main import main

from . import screen_drill as drill
from .support import FakeAudio
from .support_pc_composition import (
    FakeClipboard,
    FakeInput,
    FakeLauncher,
    FakeMediaSession,
    FakePower,
)


class NoLid:
    def present(self) -> bool:
        return False


class NoJob:
    """The job object that ties the worker to the agent exists only on Windows."""

    def __init__(self, _pid: int) -> None: ...

    def close(self) -> None: ...


def swap_windows() -> None:
    process: Any = pc_screen_process
    start = process.exec_hidden

    async def start_drill_worker(*args: str, **kwargs: Any) -> Any:
        real = "uniover_agent.adapters.pc_screen_worker"
        assert real in args, "the agent starts its screen worker in another way"
        kwargs.pop("creationflags", None)
        swapped = ("tests.screen_drill_worker" if arg == real else arg for arg in args)
        return await start(*swapped, **kwargs)

    process.exec_hidden = start_drill_worker
    process.ScreenJob = NoJob
    composition: Any = pc_composition
    # Only the composition of the PC believes it is on Windows: it offers the screen nowhere else.
    composition.sys = SimpleNamespace(platform="win32", stderr=sys.stderr)
    direct: Any = pc_direct
    direct.sys = composition.sys
    composed: Any = connection
    composed.build_pc = partial(
        composition.build_pc,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(hibernation=False),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        foreground=SimpleNamespace(program=lambda: None),
        media_session=FakeMediaSession(),
        clipboard=FakeClipboard(),
        mouse_settings=lambda: None,
        lid=NoLid(),
    )


def run(folder: Path) -> int:
    api = json.loads((folder / "api.json").read_text(encoding="utf-8"))
    os.environ.update(
        UNIOVER_HOME=str(folder / "agent"),
        UNIOVER_CONFIG_FILE=str(folder / "agent" / "config" / "agent.toml"),
        UNIOVER_API_URL=api["url"],
        UNIOVER_ALLOW_INSECURE="true",
        UNIOVER_AGENT_ID=api["agentSlug"],
        UNIOVER_SECURE_DESKTOP_HELPER="false",
        UNIOVER_SELF_CARE="false",
        UNIOVER_STALL_DUMP="false",
        UNIOVER_NET_WAKE="false",
        UNIOVER_PC_FILES="false",
    )
    drill.report_typing(folder)
    drill.use_drill_link(folder)
    swap_windows()
    secrets = FakeSecretStore()
    secrets.set(api["agentSlug"], api["agentToken"])
    return main(["run"], secrets=secrets)


if __name__ == "__main__":
    sys.exit(run(Path(os.environ[drill.FOLDER_ENV])))
