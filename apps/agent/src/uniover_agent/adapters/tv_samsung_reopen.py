"""When a Samsung TV that does not finish opening the remote is cut by standby or asking.

A TV that accepts the WebSocket and then stays silent shows (or will show) the "Allow" prompt, so
the opening is never repeated by the agent. While the TV may still answer on that connection the
permission is not marked, and an accept that arrives there becomes the session. A refusal, or a
wait that ends with no accept, marks the permission as needed, and the agent does not touch a marked
TV by itself: a phone on the waiting screen asks (`tv.permission.lease.v1`) or, after a rest, one
command of a person tries it once, until the TV itself refused twice. A TV in standby is not marked:
it answers the socket and stays silent without having asked anything, so it is opened again once,
when it comes back.
"""

from collections.abc import Callable
from typing import Final, Literal

PermissionReason = Literal["refused", "timeout", "ms.channel.timeOut", "certificate", "saved"]

PERMISSION_MARKED: Final = "tv.permission_marked"
PERMISSION_RECOVERED: Final = "tv.permission_recovered"


class SamsungReopen:
    """The memory of one TV; no network and no timers of its own."""

    def __init__(self, monotonic: Callable[[], float]) -> None:
        self._monotonic = monotonic
        # An unmarked TV whose opening was cut by standby: one more opening when it comes back.
        self._cut_by_standby = False
        self._last_good_at: float | None = None

    @property
    def seconds_since_good(self) -> float | None:
        return None if self._last_good_at is None else self._monotonic() - self._last_good_at

    def cut_by_standby(self) -> None:
        self._cut_by_standby = True

    def clear(self) -> None:
        """The episode ended (the TV opened, was marked, refused, or a person asked)."""
        self._cut_by_standby = False

    def opened(self) -> None:
        self.clear()
        self._last_good_at = self._monotonic()

    def due(self, *, returned: bool) -> bool:
        """The TV answers now: is the one automatic opening due? Never for a marked TV."""
        if returned and self._cut_by_standby:
            self._cut_by_standby = False
            return True
        return False
