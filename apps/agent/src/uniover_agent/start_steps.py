"""When each step of this start happened, for the supervisor's start line.

The supervisor only sees the process it opened; these are the steps inside it, in Unix seconds:
`python` (the interpreter was created), `code` (first line of the package), `main` (the command
started), `imports` (everything the connection needs is loaded) and `ask` (the connection to the API
was requested).
"""

import time
from typing import Final

from uniover_agent import CODE_AT

_STEPS: Final[dict[str, float]] = {"code": CODE_AT}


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
