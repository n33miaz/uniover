"""Turning off a TV this PC drove and is not driving now, in one short session of its own.

Only a permission that TV already gave, and that works, opens the session: without one nothing is
sent, because a TV asked by a stranger shows a question to whoever is in front of it. The TV driven
now is not read, and its session stays as it is.
"""

import asyncio
import logging
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from typing import Final

from uniover_agent.adapters.known_tvs import (
    DEFAULT_TV_NAME,
    TvRecord,
    load_known_tvs,
    tv_ids,
)
from uniover_agent.adapters.tv_locate import build_liveness, read_samsung
from uniover_agent.adapters.tv_pairing import is_paired
from uniover_agent.adapters.tv_remote_v2 import STANDBY_KEY, AndroidTvRemoteV2
from uniover_agent.adapters.tv_samsung import SamsungTvDriver, brief_client
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.composition.samsung_access import samsung_cert_check, samsung_client_name_key
from uniover_agent.composition.samsung_tokens import (
    KeptPermission,
    SavedToken,
    change_phone_permission,
    find_phone_permission,
    mark_parked_samsung,
    parked_samsung_token,
    renew_parked_samsung_token,
    samsung_identity_of,
    samsung_waits_accept,
)
from uniover_agent.composition.tv_parked import ParkedTvs, known_of, opaque_ids
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import Command, CommandResult, Handler, ResultStatus, TvSessionManager
from uniover_agent.core.command_runner import AGENT_STOPPING, STOPPING_MESSAGE
from uniover_agent.core.tv.handlers import POWER_OFF_MESSAGES
from uniover_agent.core.tv.permission import SamsungAccess
from uniover_agent.core.tv.question_target import NOT_SELECTED_MESSAGE, TV_NOT_SELECTED
from uniover_agent.core.tv.session_defaults import POWER_REPEAT_SECONDS
from uniover_agent.core.tv.session_types import TV_PERMISSION_NEEDED, PowerOffResult
from uniover_agent.ports import Clock, SecretStore

_log = logging.getLogger(__name__)

# The whole session: the API waits 30 s for the answer.
PARKED_OFF_SECONDS: Final = 20.0
_NO_PERMISSION: Final = "este PC não tem uma permissão que sirva para esta TV; nada foi enviado"


@dataclass(frozen=True, slots=True)
class _Permission:
    """What opens a Samsung: a token, the name it was given to and the certificate of the TV."""

    saved: SavedToken
    client_name: str
    # The name of this PC it is kept under, or the entry of the phone it came from.
    source: str | KeptPermission


class ParkedPowerOff:
    def __init__(
        self, parked: ParkedTvs, settings: Settings, clock: Clock, secrets: SecretStore | None
    ) -> None:
        self._parked, self._settings, self._clock = parked, settings, clock
        self._secrets = secrets
        self._lock = asyncio.Lock()
        # When each TV may have got the key: it is a switch, and a second one would turn it on.
        # By identifier: a record may gain its MAC between two requests.
        self._pressed: dict[str, float] = {}

    async def power_off(self, record: TvRecord) -> PowerOffResult | None:
        """`None`: no saved permission serves, and nothing was sent to any TV."""
        if record["tv_kind"] == "roku":
            return PowerOffResult.FAILED  # as with the one driven now, which has no such command
        async with self._lock:
            return await self._power_off(record)

    async def _power_off(self, record: TvRecord) -> PowerOffResult | None:
        kind = record["tv_kind"]
        permission = self._samsung_permission(record) if kind == "samsung" else None
        cert_dir = tv_cert_dir(record.get("tv_name", DEFAULT_TV_NAME))
        if permission is None and (kind == "samsung" or not is_paired(cert_dir)):
            return None
        self._parked.stop_waking(record)
        host = await self._parked.address_of(record)
        if host is None:
            return PowerOffResult.OFFLINE
        if permission is not None:
            power = await read_samsung(host, known_of(record))
            if power != "on":
                return {
                    "off": PowerOffResult.ALREADY_OFF,
                    "standby": PowerOffResult.ALREADY_OFF,
                    "unreachable": PowerOffResult.OFFLINE,
                }.get(power, PowerOffResult.UNCERTAIN)
        ids, now = tv_ids(record), self._clock.monotonic()
        if any(now - self._pressed.get(i, float("-inf")) < POWER_REPEAT_SECONDS for i in ids):
            return PowerOffResult.UNCERTAIN
        if permission is None:
            android = AndroidTvRemoteV2(host, self._settings.tv_client_name, cert_dir)
            manager = self._android(host, android)
            result = await self._session(manager, ids)
            # The certificate of this PC is not taken any more.
            refused = manager.snapshot().connection == "not_paired"
            return None if result is PowerOffResult.FAILED and refused else result
        remote = self._samsung(host, record, permission)
        try:
            result = await self._session(self._samsung_session(host, remote), ids)
        finally:
            await remote.aclose()
        return None if result is PowerOffResult.FAILED and remote.permission_needed else result

    async def _session(self, manager: TvSessionManager, ids: set[str]) -> PowerOffResult:
        """Reads, sends the key once and confirms, as with the TV driven now, and closes."""
        result = PowerOffResult.UNCERTAIN
        try:
            async with asyncio.timeout(PARKED_OFF_SECONDS):
                result = await manager.power_off()
        except TimeoutError:
            _log.warning("a TV que este PC não controla agora demorou demais a desligar")
        finally:
            if result in {PowerOffResult.OFF, PowerOffResult.UNCERTAIN}:
                self._pressed.update(dict.fromkeys(ids, self._clock.monotonic()))
            await manager.aclose()
        return result

    def _android(self, host: str, remote: AndroidTvRemoteV2) -> TvSessionManager:
        settings = self._settings
        return TvSessionManager(
            self._clock,
            remote,
            liveness=build_liveness("android", host),
            standby_key=STANDBY_KEY,
            power_off_read_timeout_seconds=settings.tv_power_off_read_timeout_seconds,
            power_off_confirmation_timeout_seconds=settings.tv_power_off_confirmation_timeout_seconds,
        )

    def _samsung_session(self, host: str, remote: SamsungTvDriver) -> TvSessionManager:
        settings = self._settings
        return TvSessionManager(
            self._clock,
            remote,
            liveness=build_liveness("samsung", host),
            power_reader=remote.read_power,
            power_off_read_timeout_seconds=settings.tv_power_off_read_timeout_seconds,
            power_off_confirmation_timeout_seconds=settings.tv_power_off_confirmation_timeout_seconds,
        )

    # ---- the permission of a Samsung ----

    def _samsung_permission(self, record: TvRecord) -> _Permission | None:
        """The one of the PC first, then the one of the phone; only one with no mark serves."""
        secrets = self._secrets
        if secrets is None:
            return None
        identity = samsung_identity_of(record.get("tv_id_hint"), record.get("tv_mac"))
        checked = samsung_cert_check(self._settings)
        others = [tv.get("tv_name") for tv in load_known_tvs(self._parked.config)]
        own = record.get("tv_name", DEFAULT_TV_NAME)
        names = dict.fromkeys(n for n in (own, *others, DEFAULT_TV_NAME) if n is not None)
        for name in names:
            # The TV may keep one token under several names: a mark on one of them speaks for the
            # copies, and only the TV's own name, asked first, may hold a newer one.
            if name != own and any(samsung_waits_accept(secrets, n, identity) for n in names):
                break
            saved = parked_samsung_token(secrets, name, identity)
            # The TV ties the token to the name of the client: with another name it would ask.
            client_name = secrets.get(samsung_client_name_key(name))
            if saved and client_name and (saved.certificate or not checked):
                return _Permission(saved, client_name, name)
        phone = find_phone_permission(secrets, sorted(opaque_ids(record)), identity)
        if phone is None or phone.mark is not None:
            return None
        given = phone.permission
        return _Permission(SavedToken(given.token, given.certificate), given.name, phone)

    def _samsung(self, host: str, record: TvRecord, permission: _Permission) -> SamsungTvDriver:
        saved, source = permission.saved, permission.source
        identity = samsung_identity_of(record.get("tv_id_hint"), record.get("tv_mac"))
        access = SamsungAccess(token=saved.token)
        secrets = self._secrets
        assert secrets is not None  # noqa: S101 - the permission came from it

        def renewed(token: str) -> None:
            if isinstance(source, KeptPermission):
                change_phone_permission(secrets, source, token=token)
            else:
                renew_parked_samsung_token(secrets, source, identity, saved, token)

        def marked(needed: bool) -> None:
            """The TV did not take it: written down, so that the next request does not ask again.
            The permission stays. Another certificate got nothing, so it says nothing of it."""
            if not needed or access.mark is None or access.mark.reason == "certificate":
                return
            if isinstance(source, KeptPermission):
                change_phone_permission(secrets, source, mark=access.mark)
            else:
                mark_parked_samsung(secrets, source, identity, access.mark)

        remote = SamsungTvDriver(
            host,
            saved.token,
            permission.client_name,
            factory=brief_client,
            pin=SamsungPin(saved.certificate) if saved.certificate else None,
            access=access,
            save_token=renewed,
            monotonic=self._clock.monotonic,
            now=lambda: self._clock.now().timestamp(),
        )
        remote.on_permission(marked)
        return remote


def power_off_the_named_tv(
    handler: Handler | None,
    parked: ParkedTvs,
    off: ParkedPowerOff,
    leaving: Callable[[], bool],
    is_this_tv: Callable[[str], bool],
) -> Handler:
    """`tv.power.off.v1` for the TV it names; `handler` turns off the one driven now, if it can."""

    async def handle(command: Command) -> CommandResult:
        answer = partial(CommandResult, command.id, ResultStatus.FAILED)
        if leaving():
            return answer(STOPPING_MESSAGE, AGENT_STOPPING)
        tv_id = command.body.get("tvId")
        if tv_id is None or is_this_tv(tv_id):
            failed = PowerOffResult.FAILED
            none = answer(POWER_OFF_MESSAGES[failed], failed.value)
            return none if handler is None else await handler(command)
        record = parked.named(tv_id)
        if record is None:
            return CommandResult(
                command.id, ResultStatus.REJECTED, NOT_SELECTED_MESSAGE, TV_NOT_SELECTED
            )
        result = await off.power_off(record)
        if result is None:
            return answer(_NO_PERMISSION, TV_PERMISSION_NEEDED)
        if result is PowerOffResult.OFF:
            return CommandResult(command.id, ResultStatus.OK)
        return answer(POWER_OFF_MESSAGES[result], result.value)

    return handle
