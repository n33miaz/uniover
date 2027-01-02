"""The TVs this PC drove and is not driving now (`tvs.json`): followed, and turned on when asked.

Everything here reads who a TV says it is, or sends the wake packet a person asked for. No session
is opened with one of these TVs here (`tv_parked_off` does) and none of them is asked anything.
"""

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable
from functools import partial
from pathlib import Path
from typing import cast

from uniover_agent.adapters.arp import arp_table
from uniover_agent.adapters.known_tvs import TvRecord, parked_tvs, remember_tvs, tv_ids
from uniover_agent.adapters.tv_discovery import DiscoveredTv, TvKindName
from uniover_agent.adapters.tv_locate import build_locator, identify_tv, read_samsung
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.adapters.wol import send_wake_on_lan
from uniover_agent.config import Settings
from uniover_agent.core import Command, CommandResult, Handler, ResultStatus, TvKnown
from uniover_agent.core.command_runner import AGENT_STOPPING, STOPPING_MESSAGE
from uniover_agent.core.tv.locator import Located
from uniover_agent.core.tv.question_target import NOT_SELECTED_MESSAGE, TV_NOT_SELECTED
from uniover_agent.core.tv.session_types import TV_UNREACHABLE, PowerOnResult
from uniover_agent.core.tv.session_wake import WAKE_ON_LAN_REPEAT_SECONDS, WAKE_ON_LAN_WAIT_SECONDS
from uniover_agent.ports import Clock

_log = logging.getLogger(__name__)

Find = Callable[[str], Awaitable[Located | None]]


def _kind(record: TvRecord) -> TvKindName:
    return cast(TvKindName, record["tv_kind"])


def known_of(record: TvRecord) -> TvKnown:
    return TvKnown(record.get("tv_id_hint"), record.get("tv_mac"))


def opaque_ids(record: TvRecord) -> set[str]:
    known = known_of(record)
    values = [value for value in (known.hint, *known.macs) if value]
    return {opaque_id(DiscoveredTv(record["tv_host"], _kind(record), (v,))) for v in values}


class ParkedTvs:
    """The records of `tvs.json` but the one of the TV driven now, read again at each use."""

    def __init__(
        self, config: Path, settings: Settings, clock: Clock, *, leaving: Callable[[], bool]
    ) -> None:
        self.config, self._settings, self._clock = config, settings, clock
        self._leaving = leaving
        # The search of each TV keeps its own pace between turns.
        self._searches: dict[frozenset[str], Find] = {}
        self._turn = 0
        self._waking: dict[str, asyncio.Task[None]] = {}

    def named(self, tv_id: str) -> TvRecord | None:
        """The TV with that opaque id; `None` when no record has it, or more than one does."""
        found = [record for record in parked_tvs(self.config) if tv_id in opaque_ids(record)]
        return found[0] if len(found) == 1 else None

    # ---- where it is ----

    async def _is_at(self, host: str, record: TvRecord) -> bool:
        identity = await identify_tv(_kind(record), host)
        return identity is not None and known_of(record).matches(identity)

    async def silent(self, tv_id: str) -> bool:
        """Is it a TV this PC knows that answers nowhere this PC would look?"""
        record = self.named(tv_id)
        return record is not None and await self.address_of(record) is None

    async def address_of(self, record: TvRecord) -> str | None:
        """Where this very TV answers: where it was last seen, or at an address that Windows has for
        it now."""
        try:
            table = await arp_table()
        except OSError:
            table = {}
        hosts = [
            record["tv_host"],
            *(h for mac in known_of(record).macs for h in table.get(mac, [])),
        ]
        for host in dict.fromkeys(hosts):
            if await self._is_at(host, record):
                return host
        return None

    async def step(self) -> None:
        """Looks for one of the TVs; the next call looks for the next one."""
        records = parked_tvs(self.config)
        if not records or self._leaving():
            return
        record = records[self._turn % len(records)]
        self._turn += 1
        if await self._is_at(record["tv_host"], record):
            return
        located = await self._search_of(record)(record["tv_host"])
        # The file may have changed during the search: a TV chosen meanwhile is not parked any more.
        if located is None or self._leaving() or record not in parked_tvs(self.config):
            return
        moved = {**record, "tv_host": located.host}
        if located.mac:
            moved.setdefault("tv_mac", located.mac)
        remember_tvs(self.config, moved)
        _log.info("uma TV que este PC não controla agora mudou de endereço; guardei o novo")

    def _search_of(self, record: TvRecord) -> Find:
        key = frozenset(tv_ids(record))
        if key not in self._searches:
            self._searches[key] = build_locator(
                _kind(record),
                record["tv_host"],
                known_of(record),
                self._clock,
                empty_searches_limit=self._settings.tv_locator_empty_searches,
                slow_search_seconds=self._settings.tv_locator_slow_search_seconds,
            ).find
        return self._searches[key]

    async def follow(self) -> None:
        while True:
            await self._clock.sleep(self._settings.tv_parked_check_seconds)
            try:
                await self.step()
            except OSError as exc:
                _log.warning("não consegui seguir as outras TVs (%s)", type(exc).__name__)

    # ---- turning it on ----

    async def _is_on(self, record: TvRecord) -> bool:
        if _kind(record) == "samsung":
            return await read_samsung(record["tv_host"], known_of(record)) == "on"
        return False  # the others do not say it without a session

    async def power_on(self, record: TvRecord) -> PowerOnResult | None:
        """The wake packet to the hardware address of this TV; `None` when none could leave."""
        mac = next(iter(known_of(record).macs), None)
        if mac is None:
            return None
        if mac in self._waking:
            return PowerOnResult.WAKING
        if await self._is_on(record):
            return PowerOnResult.ALREADY_ON
        if not await send_wake_on_lan(mac, record["tv_host"]):
            return None
        _log.info("pediram para ligar uma TV que este PC não controla agora; enviei o sinal a ela")
        if mac not in self._waking:
            task = asyncio.create_task(self._repeat(mac, record))
            self._waking[mac] = task
            task.add_done_callback(lambda _done: self._waking.pop(mac, None))
        return PowerOnResult.WAKING

    async def _repeat(self, mac: str, record: TvRecord) -> None:
        """One packet may be lost, and a TV may obey only some time after it was turned off."""
        until = self._clock.monotonic() + WAKE_ON_LAN_WAIT_SECONDS
        while True:
            await self._clock.sleep(WAKE_ON_LAN_REPEAT_SECONDS)
            if self._clock.monotonic() >= until or await self._is_on(record):
                return
            await send_wake_on_lan(mac, record["tv_host"])

    def stop_waking(self, record: TvRecord) -> None:
        """Somebody wants it off now: no packet of an earlier request may turn it on again."""
        for mac in known_of(record).macs:
            if (task := self._waking.get(mac)) is not None:
                task.cancel()

    async def aclose(self) -> None:
        for task in list(self._waking.values()):
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task


def power_on_the_named_tv(
    handler: Handler,
    parked: ParkedTvs,
    leaving: Callable[[], bool],
    is_this_tv: Callable[[str], bool],
) -> Handler:
    """`tv.power.on.v1` for the TV it names; `handler` turns on the one driven now.

    A request that names none is for the TV driven now, unless the PC is leaving it.
    """

    async def handle(command: Command) -> CommandResult:
        answer = partial(CommandResult, command.id)
        tv_id = command.body.get("tvId")
        if tv_id is None or is_this_tv(tv_id):
            if leaving():
                return answer(ResultStatus.FAILED, STOPPING_MESSAGE, AGENT_STOPPING)
            return await handler(command)
        record = parked.named(tv_id)
        if record is None:
            return answer(ResultStatus.REJECTED, NOT_SELECTED_MESSAGE, TV_NOT_SELECTED)
        result = await parked.power_on(record)
        if result is None:
            return answer(
                ResultStatus.FAILED,
                "não consegui enviar o sinal de ligar a esta TV",
                TV_UNREACHABLE,
            )
        detail = (
            "a TV já estava ligada" if result is PowerOnResult.ALREADY_ON else "a TV está ligando"
        )
        return answer(ResultStatus.FAILED, detail, result.value)

    return handle
