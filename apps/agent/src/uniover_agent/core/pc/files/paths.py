"""Which names and folders the PC file store may touch. Pure rules: any doubt refuses.

A path comes as a root plus a list of names, never as text of the operating system.
"""

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import PureWindowsPath
from typing import Final, Literal

RefusalReason = Literal[
    "busy",
    "changed",
    "cloud",
    "corrupt",
    "denied",
    "exists",
    "hidden",
    "link",
    "missing",
    "name",
    "no_space",
    "place",
    "too_big",
    "too_long",
]

PARTS_FOLDER: Final = ".uniover-partes"
MAX_NAME_UNITS: Final = 255
MAX_PATH_UNITS: Final = 240
# The colon also closes alternate data streams.
_FORBIDDEN: Final = frozenset('\\/:*?"<>|')
_CONTROL_OR_SURROGATE: Final = frozenset({"Cc", "Cs"})
# Windows opens the device whatever the extension; superscript digits count as digits.
_DEVICE: Final = re.compile(r"(?i)(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\..*)?")


class FileRefusedError(Exception):
    """Carries only the reason: a name or a path never reaches a log or the server."""

    def __init__(self, reason: RefusalReason, *, missing: int = 0) -> None:
        super().__init__(reason)
        self.reason: Final = reason
        # Only for `no_space`: how many bytes would have to be freed.
        self.missing: Final = missing


@dataclass(frozen=True, slots=True)
class Places:
    """Folders of this PC that decide which roots are refused."""

    profiles: str
    profile: str
    forbidden: tuple[str, ...]


def utf16_units(text: str) -> int:
    """The length as Windows counts it: a character outside the basic plane is two."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def _valid_name(name: str) -> bool:
    return (
        name.rstrip(". ") == name != ""
        and _FORBIDDEN.isdisjoint(name)
        and _CONTROL_OR_SURROGATE.isdisjoint(map(unicodedata.category, name))
        and _DEVICE.fullmatch(name) is None
        and unicodedata.is_normalized("NFC", name)
        and utf16_units(name) <= MAX_NAME_UNITS
    )


def check_path(root: str, path: Sequence[str], *, max_path: int = MAX_PATH_UNITS) -> None:
    """Raises `FileRefusedError` unless every name of `path` is safe below `root`."""
    if not all(map(_valid_name, path)):
        raise FileRefusedError("name")
    if PARTS_FOLDER in map(str.casefold, path):
        raise FileRefusedError("place")
    if utf16_units("\\".join((root, *path))) > max_path:
        raise FileRefusedError("too_long")


def numbered_name(name: str, number: int) -> str:
    """`nome.txt`, then `nome (2).txt`, for a name already taken in the folder."""
    path = PureWindowsPath(name)
    return name if number == 1 else f"{path.stem} ({number}){path.suffix}"


def _parts(folder: str) -> tuple[str, ...]:
    """The folder split and case folded, or nothing if it is not a plain path on a drive."""
    path = PureWindowsPath(folder)
    if re.fullmatch("[A-Za-z]:", path.drive) is None or not path.root or ".." in path.parts:
        return ()
    return tuple(part.casefold() for part in path.parts)


def root_refused(root: str, places: Places) -> bool:
    """Whether `root` is, holds or sits inside a place that is never reachable."""
    parts, profiles, profile = map(_parts, (root, places.profiles, places.profile))
    forbidden = [_parts(place) for place in places.forbidden]
    if len(parts) <= 1 or not profiles or not profile or not all(forbidden):
        return True
    for place in (*forbidden, (*profile, "appdata")):
        if all(mine == other for mine, other in zip(parts, place, strict=False)):
            return True
    if parts[: len(profile)] == profile:
        return False
    return all(mine == other for mine, other in zip(parts, profiles, strict=False))
