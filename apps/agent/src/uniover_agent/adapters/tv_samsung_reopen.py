"""When a Samsung TV that does not finish opening the remote is "not ready" and when it is asking.

A TV that is waking accepts the WebSocket and stays silent, exactly like a TV showing "Allow". With
a stored token the first reading is "not ready": the opening is tried again with growing waits. Only
an explicit refusal, or timeouts that repeat with the TV on and stable, mean a missing permission.
That mark is never final: a spaced check (and one when the TV comes back) tries the token again.

Every try may put the prompt on a TV that really asks, so the number of tries is bounded.
"""

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Final, Literal

PermissionReason = Literal["refused", "timeout", "ms.channel.timeOut", "saved"]

PERMISSION_MARKED: Final = "tv.permission_marked"
PERMISSION_RECOVERED: Final = "tv.permission_recovered"


@dataclass(frozen=True, slots=True)
class SamsungReopenPolicy:
    """The limits; the defaults give a slow TV about a minute and show at most four prompts."""

    # Wait after each unfinished opening (the last one repeats).
    retry_steps: tuple[float, ...] = (3.0, 10.0, 30.0)
    # Unfinished openings with the TV on, and for how long, before the permission is marked.
    timeouts_needed: int = 4
    stable_seconds: float = 40.0
    # Automatic tries per episode when the TV never says it is on (its REST does not answer).
    max_tries: int = 8
    # Spacing of the automatic checks of a marked TV (the last one repeats).
    check_steps: tuple[float, ...] = (300.0, 900.0, 3600.0, 14400.0)
    # A TV that keeps leaving and coming back is not checked more often than this.
    check_gap_seconds: float = 60.0


def _step(steps: tuple[float, ...], index: int) -> float:
    return steps[min(index, len(steps) - 1)]


class SamsungReopen:
    """The counters of one TV; no network and no timers of its own."""

    def __init__(self, policy: SamsungReopenPolicy, monotonic: Callable[[], float]) -> None:
        self._policy = policy
        self._monotonic = monotonic
        # The current episode: openings since the last good session that the TV did not finish.
        self.tries = 0
        self._unresolved = False
        self._timeouts_on = 0
        self._first_on_at = 0.0
        self._next_try_at = 0.0
        # A marked TV: when the next check is due, how many ran and whether one may run now.
        self._checks = 0
        self._next_check_at = -math.inf
        self._last_check_at = -math.inf
        self._armed = False
        self._last_good_at: float | None = None

    @property
    def retry_in(self) -> float | None:
        """Seconds to the next automatic try; `None` when there is nothing to try again."""
        if not self._unresolved or self.tries >= self._policy.max_tries:
            return None
        return self.wait

    @property
    def wait(self) -> float:
        """Seconds during which no opening may reach the TV."""
        return max(0.0, self._next_try_at - self._monotonic()) if self._unresolved else 0.0

    @property
    def seconds_since_good(self) -> float | None:
        return None if self._last_good_at is None else self._monotonic() - self._last_good_at

    def began(self) -> None:
        self.tries += 1
        # Also covers an opening cut short by the caller: the next one still waits.
        self._space_next_try()

    def timed_out(self, power: bool | None) -> bool:
        """The TV accepted the socket and did not finish. `True`: it is time to mark."""
        now = self._monotonic()
        self._unresolved = True
        self._space_next_try()
        if power is not True:
            return False
        if self._timeouts_on == 0:
            self._first_on_at = now
        self._timeouts_on += 1
        return (
            self._timeouts_on >= self._policy.timeouts_needed
            and now - self._first_on_at >= self._policy.stable_seconds
        )

    def retry_now(self) -> None:
        self._next_try_at = self._monotonic()

    def clear(self) -> None:
        """The episode ended (the TV opened, is off, refused, or a person asked)."""
        self.tries = 0
        self._unresolved = False
        self._timeouts_on = 0

    def opened(self) -> None:
        self.clear()
        self._checks = 0
        self._last_good_at = self._monotonic()

    def marked(self) -> None:
        self.clear()
        self._checks = 0
        self._next_check_at = self._monotonic() + _step(self._policy.check_steps, 0)

    def due(self, *, marked: bool, returned: bool) -> bool:
        """The TV answers now: is an automatic opening due? `returned`: it was off or away."""
        now = self._monotonic()
        if not marked:
            if returned and self._unresolved:
                self.clear()
                self._unresolved = True
                self.retry_now()
                return True
            return False
        if now - self._last_check_at < self._policy.check_gap_seconds:
            return False
        if not returned and now < self._next_check_at:
            return False
        if returned:
            self._checks = 0
        self._armed = True
        return True

    def take_check(self) -> bool:
        """Uses the check `due` allowed; a marked TV is not touched without one."""
        if not self._armed:
            return False
        self._armed = False
        now = self._monotonic()
        self._last_check_at = now
        self._next_check_at = now + _step(self._policy.check_steps, self._checks)
        self._checks += 1
        return True

    def _space_next_try(self) -> None:
        self._next_try_at = self._monotonic() + _step(
            self._policy.retry_steps, max(0, self.tries - 1)
        )
