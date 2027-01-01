"""What a cleanup of the PC could free: the closed list of folders and the report of sizes.

Every folder is a cache or a temporary one below the local application data of the user. Whatever a
person may have made or kept is left out on purpose: the history and the passwords of a browser,
what a site saved to work offline, and the attachments that Outlook opens from the Internet cache.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final, Literal

Category = Literal["temp", "recycleBin", "browserCache", "systemCache"]
CATEGORIES: Final[tuple[Category, ...]] = ("temp", "recycleBin", "browserCache", "systemCache")
# The same rule as the disk cleanup of Windows: a program may still be using a newer one.
TEMP_DAYS: Final = 7


@dataclass(frozen=True, slots=True)
class Place:
    """One folder with everything below it, or only the files of it that match `files`."""

    category: Category
    # Names below the local application data; a `*` stands for any part of one name.
    parts: tuple[str, ...]
    files: str = ""
    min_days: int = 0


_CHROMIUM: Final = (
    ("Google", "Chrome", "User Data"),
    ("Microsoft", "Edge", "User Data"),
    ("BraveSoftware", "Brave-Browser", "User Data"),
)
PLACES: Final[tuple[Place, ...]] = (
    Place("temp", ("Temp",), min_days=TEMP_DAYS),
    *(
        Place("browserCache", (*browser, profile, cache))
        for browser in _CHROMIUM
        for profile in ("Default", "Profile *")
        for cache in ("Cache", "Code Cache", "GPUCache")
    ),
    Place("browserCache", ("Mozilla", "Firefox", "Profiles", "*", "cache2")),
    Place("systemCache", ("D3DSCache",)),
    Place("systemCache", ("Microsoft", "Windows", "Explorer"), files="thumbcache_*.db"),
)


@dataclass(slots=True)
class CategorySize:
    bytes: int = 0
    items: int = 0
    # Too recent to leave, so outside `bytes`.
    kept_bytes: int = 0
    # Found and not followed.
    links: int = 0
    unreadable: int = 0
    # False when the time ran out: `bytes` is only a part.
    complete: bool = True


@dataclass(frozen=True, slots=True)
class CleanupReport:
    at: float
    sizes: Mapping[Category, CategorySize]

    def as_body(self) -> dict[str, Any]:
        """As in `contracts/pc-cleanup/scan.v1.schema.json`: no name and no path."""
        return {
            "schema": 1,
            "at": datetime.fromtimestamp(self.at, UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "categories": {
                category: {
                    "bytes": size.bytes,
                    "items": size.items,
                    "keptBytes": size.kept_bytes,
                    "links": size.links,
                    "unreadable": size.unreadable,
                    "complete": size.complete,
                }
                for category, size in self.sizes.items()
            },
        }
