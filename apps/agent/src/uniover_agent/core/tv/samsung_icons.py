"""The icons of a Samsung TV, asked one by one in the background, after the list is out.

The list never waits for them: it goes with the icons already known (memory, or the disk after a
restart), and the ones the TV sends follow in `tv.apps.v2`. An icon that does not come is skipped
and asked again later, with growing pauses and only while the channel is open: nothing here wakes
the TV.
"""

import asyncio
import base64
import contextlib
import logging
from collections import Counter
from collections.abc import Awaitable, Callable, Mapping
from statistics import median
from typing import Final, Protocol

from uniover_agent.core.domain import TvState
from uniover_agent.core.tv.apps import AppsMemory
from uniover_agent.core.tv.icon_badging import MAX_ICON_BYTES
from uniover_agent.core.tv.icons import validate_icon
from uniover_agent.ports import AppIcon

_log = logging.getLogger(__name__)

# The pauses before the icons that did not come are asked again; the last one repeats.
ICON_RETRY_SECONDS: Final = (30.0, 120.0, 600.0, 3600.0)
# New icons are sent every few, so that the screen does not wait for the whole list.
_BATCH: Final = 8
_RECEIVED, _NO_ANSWER, _TOO_BIG, _BAD_FORMAT = "received", "no answer", "too big", "format"


class IconSource(Protocol):
    """The side of the TV."""

    @property
    def connected(self) -> bool: ...

    @property
    def apps_by_rest(self) -> bool:
        """The last list came by REST, which has no icons."""
        ...

    async def app_icon(self, icon_path: str) -> str | None:
        """The icon in base64, empty if the TV has none; `None` if it did not answer."""
        ...


class IconFiles(Protocol):
    """The icons kept on disk, by app id. Never raises."""

    def load(self, app_id: str) -> bytes | None: ...

    def store(self, app_id: str, icon: AppIcon) -> None: ...


class SamsungIcons:
    def __init__(
        self,
        source: IconSource,
        files: IconFiles,
        memory: AppsMemory,
        publish: Callable[[dict[str, AppIcon]], Awaitable[None]],
    ) -> None:
        self._source = source
        self._files = files
        self._memory = memory
        self._publish = publish
        self._wake = asyncio.Event()
        # What is still to ask: the path of the icon by package. Each list brings a new one.
        self._missing: dict[str, str] = {}
        self._round = 0
        # It is time to ask, but the channel is closed: the next session goes on from here.
        self._due = False
        self._outcomes: dict[str, str] = {}
        self._sizes: list[int] = []

    async def restore(self, ids: Mapping[str, str]) -> None:
        """Brings from the disk what the memory does not have, by package."""
        unknown = {alias: app_id for alias, app_id in ids.items() if alias not in self._icons}
        self._icons.update(await asyncio.to_thread(self._load, unknown))

    def _load(self, ids: Mapping[str, str]) -> dict[str, AppIcon]:
        found = {alias: validate_icon(self._files.load(app_id)) for alias, app_id in ids.items()}
        return {alias: icon for alias, icon in found.items() if icon is not None}

    @property
    def _icons(self) -> dict[str, AppIcon]:
        return self._memory.icons

    def listed(self, paths: dict[str, str]) -> None:
        """A new list: every icon is asked once, known or not, because an app may change it."""
        self._missing, self._round, self._due = paths, 0, False
        self._outcomes, self._sizes = {}, []
        self._wake.set()

    def on_state(self, state: TvState) -> None:
        if state.connection == "hot" and self._due:
            self._wake.set()

    async def run(self) -> None:
        while True:
            waiting = bool(self._missing) and not self._due
            last = len(ICON_RETRY_SECONDS) - 1
            pause = ICON_RETRY_SECONDS[min(max(self._round - 1, 0), last)] if waiting else None
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(pause):
                    await self._wake.wait()
            self._wake.clear()
            try:
                await self._pass()
            except Exception:
                # Nothing here stops the agent; the next list, or the next pause, tries again.
                _log.exception("falha ao obter os ícones da TV Samsung")
                self._round += not self._wake.is_set()

    async def _pass(self) -> None:
        missing = self._missing
        fresh: dict[str, AppIcon] = {}
        for alias, path in list(missing.items()):
            self._due = not self._source.connected
            if self._due:
                break
            encoded = await self._source.app_icon(path)
            if missing is not self._missing:
                break  # a newer list: the loop starts again with it
            icon, outcome = self._read(encoded)
            self._outcomes[alias] = outcome
            # Only what has no icon at all is worth another request.
            if encoded is not None or alias in self._icons:
                del missing[alias]
            if icon is not None and icon != self._icons.get(alias):
                fresh[alias] = icon
            if len(fresh) >= _BATCH:
                await self._deliver(fresh)
                fresh = {}
        await self._deliver(fresh)
        if missing is self._missing and not self._due:
            self._tell()
            self._round += 1

    def _read(self, encoded: str | None) -> tuple[AppIcon | None, str]:
        if encoded is None:
            return None, _NO_ANSWER
        try:
            data = base64.b64decode(encoded, validate=True)
        except ValueError:
            return None, _BAD_FORMAT
        if data:
            self._sizes.append(len(data))
        if len(data) > MAX_ICON_BYTES:
            return None, _TOO_BIG
        icon = validate_icon(data)
        return icon, _BAD_FORMAT if icon is None else _RECEIVED

    async def _deliver(self, fresh: dict[str, AppIcon]) -> None:
        if not fresh:
            return
        self._icons.update(fresh)
        ids = dict(self._memory.ids)
        await self._publish(fresh)
        await asyncio.to_thread(self._store, {ids[a]: i for a, i in fresh.items() if a in ids})

    def _store(self, icons: Mapping[str, AppIcon]) -> None:
        for app_id, icon in icons.items():
            self._files.store(app_id, icon)

    def _tell(self) -> None:
        """One line per list, at the end of its first pass: never an address, a name or an image."""
        count = Counter(self._outcomes.values())
        reused = sum(
            alias in self._icons and self._outcomes.get(alias) != _RECEIVED
            for alias in self._memory.ids
        )
        sizes = self._sizes
        _log.log(
            logging.INFO if self._round == 0 else logging.DEBUG,
            "ícones da TV Samsung: lista por %s, %d apps, %d pedidos, %d recebidos, "
            "%d reaproveitados do disco; recusados: %d sem resposta, %d grandes demais, "
            "%d de outro formato; bytes: menor %d, mediana %d, maior %d",
            "REST" if self._source.apps_by_rest else "canal do controle",
            len(self._memory.ids),
            len(self._outcomes),
            count[_RECEIVED],
            reused,
            count[_NO_ANSWER],
            count[_TOO_BIG],
            count[_BAD_FORMAT],
            min(sizes, default=0),
            median(sizes) if sizes else 0,
            max(sizes, default=0),
        )
