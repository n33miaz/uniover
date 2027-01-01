"""When each step of this start happened, for the start lines of the supervisor and of the agent.

The supervisor only sees the process it opened; these are the steps inside it, in Unix seconds:
`python` (the interpreter was created), `code` (first line of the package), `main` (the command
started), `imports` (everything the connection needs is loaded), `ask` (the connection to the API
was requested) and `connected` (the API has the first `hello`: the PC can be controlled).
"""

import logging
import os
import time
from typing import Final

from uniover_agent import CODE_AT

_log = logging.getLogger("uniover_agent")

_STEPS: Final[dict[str, float]] = {"code": CODE_AT}
_ORDER: Final = (
    *("task", "launcher", "supervisor"),
    *("python", "code", "main", "imports", "ask", "connected"),
)
_state: Final = {"first": False, "reported": False}


def note(name: str) -> None:
    """The first time counts: a reconnection or a TV that moved is not a start."""
    _STEPS.setdefault(name, time.time())


def note_process() -> None:
    from uniover_agent.adapters import windows_scheduling  # noqa: PLC0415 - Windows only

    created = windows_scheduling.process_started_at()
    if created is not None:
        _STEPS.setdefault("python", created)


def steps() -> dict[str, float]:
    return {name: round(at, 3) for name, at in _STEPS.items()}


def note_sign_in() -> None:
    """This is the first agent of the launcher, not one reopened after an update or a fall."""
    _state["first"] = True


def report() -> None:
    """Writes the `partida:` line of `agent.log`, once: seconds since the first step known.

    Asks Windows about other processes: call it off the event loop, after the connection."""
    if _state["reported"]:
        return
    _state["reported"] = True
    times = dict(_STEPS)
    if _state["first"]:
        from uniover_agent.adapters import windows_scheduling  # noqa: PLC0415 - Windows only

        times |= windows_scheduling.launch_times(os.environ)
    zero = min(times.values())
    words = [f"{name}_s={times[name] - zero:.1f}" for name in _ORDER if name in times]
    _log.info("partida: kind=%s %s", "sign_in" if _state["first"] else "restart", " ".join(words))
