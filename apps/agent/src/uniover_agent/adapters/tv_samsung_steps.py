"""How long each step of opening the Samsung TV session took, for the log of the session.

Only names fixed in the code and durations: never an address, a token, a name or a key.
"""

import contextlib
import time
from collections.abc import Callable, Iterator


class OpenSteps:
    """The steps of one opening, in the order they ended.

    Each opening has its own: a thread left behind by an earlier one never writes in the next.
    """

    def __init__(self, monotonic: Callable[[], float] = time.monotonic) -> None:
        self._monotonic = monotonic
        self._taken: list[tuple[str, float]] = []

    @property
    def taken(self) -> tuple[tuple[str, float], ...]:
        """Name and seconds of each step."""
        return tuple(self._taken)

    @contextlib.contextmanager
    def measure(self, name: str) -> Iterator[None]:
        """Records the step only when it ends well: a failed opening has nothing to report."""
        started = self._monotonic()
        yield
        self._taken.append((name, self._monotonic() - started))
