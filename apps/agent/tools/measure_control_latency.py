"""Control latency read from the agent's own log. It opens no connection and sends nothing.

Usage (from `apps/agent`; older files first, as the log rotates):

    uv run python tools/measure_control_latency.py agent.log.2 agent.log.1 agent.log [--grace 15]

* `negotiation`: from the offer to the direct channel being ready;
* `tv session`: from the first command (or the page opening) to the TV accepting keys;
* `tv keys`: end to end inside the agent, one sample per minute with use (p50 and p95 of each);
* `returns`: a TV channel closed because the page was hidden, and how long until the next one was
  ready. `--grace` says how many of those absences a channel kept for that long would have covered.

Only durations and counts are printed: no address, session or key.
"""

import argparse
import math
import re
import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Final

DEFAULT_GRACE_SECONDS: Final = 15.0
# A longer absence is another use of the app, not a return to it.
RETURN_LIMIT_SECONDS: Final = 300.0

_STAMP = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}) ")
_OPENED = re.compile(r"canal direto aberto \(.*negociação ([\d.]+) s\)")
_HIDDEN = re.compile(r"canal direto fechado \(.*motivo peer_hidden; escopos tv;")
_SESSION = re.compile(r"sessão da TV aberta em ([\d.]+) s")
_KEYS = re.compile(r"teclas da TV no último minuto: .*ponta a ponta p50 (\d+)/p95 (\d+)/")


@dataclass
class Measured:
    negotiation: list[float] = field(default_factory=list)
    tv_session: list[float] = field(default_factory=list)
    keys_p50: list[float] = field(default_factory=list)
    keys_p95: list[float] = field(default_factory=list)
    # Seconds from the close to the next channel ready, and how many of them were the absence.
    reopened: list[float] = field(default_factory=list)
    away: list[float] = field(default_factory=list)

    def covered(self, grace: float) -> int:
        return sum(1 for seconds in self.away if seconds <= grace)


def percentile(values: Sequence[float], fraction: float) -> float:
    """Nearest rank, as the agent does for its own key summary."""
    ordered = sorted(values)
    return ordered[max(0, math.ceil(fraction * len(ordered)) - 1)]


def read_log(lines: Iterable[str]) -> Measured:
    measured = Measured()
    hidden_at: datetime | None = None
    for line in lines:
        stamp = _STAMP.match(line)
        if stamp is None:
            continue
        if found := _OPENED.search(line):
            negotiation = float(found[1])
            measured.negotiation.append(negotiation * 1000)
            now = datetime.strptime(stamp[1], "%Y-%m-%d %H:%M:%S,%f")
            if hidden_at is not None:
                gap = (now - hidden_at).total_seconds()
                if 0 <= gap <= RETURN_LIMIT_SECONDS:
                    measured.reopened.append(gap)
                    measured.away.append(max(0.0, gap - negotiation))
            hidden_at = None
        elif _HIDDEN.search(line):
            hidden_at = datetime.strptime(stamp[1], "%Y-%m-%d %H:%M:%S,%f")
        elif found := _SESSION.search(line):
            measured.tv_session.append(float(found[1]) * 1000)
        elif found := _KEYS.search(line):
            measured.keys_p50.append(float(found[1]))
            measured.keys_p95.append(float(found[2]))
    return measured


def report(measured: Measured, grace: float) -> list[str]:
    def row(name: str, values: Sequence[float]) -> str:
        if not values:
            return f"{name}: no sample"
        low, high = percentile(values, 0.5), percentile(values, 0.95)
        return f"{name}: n {len(values)}, p50 {low:.0f} ms, p95 {high:.0f} ms"

    return [
        row("negotiation", measured.negotiation),
        row("tv session", measured.tv_session),
        row("tv keys, p50 of each minute", measured.keys_p50),
        row("tv keys, p95 of each minute", measured.keys_p95),
        row("close to ready again, when hidden", [gap * 1000 for gap in measured.reopened]),
        f"returns: {len(measured.away)}, covered by {grace:g} s: {measured.covered(grace)}",
    ]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Control latency from the agent log")
    parser.add_argument("logs", type=Path, nargs="+", help="log files, the oldest first")
    parser.add_argument("--grace", type=float, default=DEFAULT_GRACE_SECONDS)
    options = parser.parse_args(argv)
    lines: list[str] = []
    for path in options.logs:
        lines += path.read_text(encoding="utf-8", errors="replace").splitlines()
    sys.stdout.write("\n".join(report(read_log(lines), options.grace)) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
