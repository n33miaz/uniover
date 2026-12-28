"""What one product of robot vacuum does with each data point, by the table of the contract.

`entries` are the `controls` of a product in `contracts/vacuum/products.json`; the section "Robô
aspirador" of `contracts/README.md` explains each field.
"""

from collections.abc import Mapping, Sequence
from typing import Any, Final

from uniover_agent.ports.vacuum import Controls, Refusal, VacuumRefused

type Entry = Mapping[str, Any]

# The numbers of a robot have 32 bits.
_INTEGER_END: Final = 2**31


def points_of(entries: Sequence[Entry], control: str, value: str | bool | None) -> dict[str, Any]:
    """The points of a command; `INVALID` for what the table does not have."""
    for entry in entries:
        if entry["id"] == control:
            for send in entry.get("sends", ()):
                if _same(send.get("value"), value):
                    return dict(send["points"])
    raise VacuumRefused(Refusal.INVALID)


def controls_of(entries: Sequence[Entry], points: Mapping[str, Any]) -> Controls:
    """The `controls` of `vacuum.state.v1`, from the points that the robot told."""
    controls: Controls = []
    for entry in entries:
        control = {name: entry[name] for name in ("id", "kind", "place", "label")}
        if entry["kind"] != "action":
            control["value"] = _value(entry, points)
        if words := entry.get("words") or entry.get("flags"):
            # Two values of the robot may have the same word.
            labels = {word["id"]: word["label"] for word in words}
            control["options"] = [{"id": word, "label": label} for word, label in labels.items()]
        if "unit" in entry:
            control["unit"] = entry["unit"]
        controls.append(control)
    return controls


def _same(first: object, second: object) -> bool:
    """`1` and `True` are different values for a robot."""
    return type(first) is type(second) and first == second


def _value(entry: Entry, points: Mapping[str, Any]) -> Any:
    """`None`: the robot does not tell it, or says what the table does not have."""
    raw = points.get(entry["point"])
    if entry["kind"] == "switch":
        return _is_on(entry, points) if isinstance(raw, bool) else None
    if "words" in entry:
        return next((word["id"] for word in entry["words"] if _same(word["raw"], raw)), None)
    if type(raw) is not int or not -_INTEGER_END <= raw < _INTEGER_END:
        return None
    if "flags" in entry:
        return next(flag["id"] for flag in entry["flags"] if _is_flagged(flag.get("raw"), raw))
    return raw if raw >= 0 else None


def _is_on(entry: Entry, points: Mapping[str, Any]) -> bool:
    """Every point is as the command would leave it. One that is not told says nothing."""
    on = points_of([entry], entry["id"], True)
    return all(_same(points[name], raw) for name, raw in on.items() if name in points)


def _is_flagged(flag: int | None, bits: int) -> bool:
    """The flag without a number takes what is left."""
    return flag is None or (bits & flag != 0 if flag else bits == 0)
