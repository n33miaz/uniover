"""The permission of the phone on the Samsung TV of this PC: its proof, its use and its end.

It is used only while the PC has no permission of its own that works, and it never touches that one.
"""

import logging
from collections.abc import Callable
from dataclasses import replace

from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.tv_discovery import DiscoveredTv, TvKindName
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_proof import prove_phone_permission
from uniover_agent.composition.samsung_tokens import (
    change_phone_permission,
    find_phone_permission,
    forget_phone_permission,
    keep_phone_permission,
    phone_permission_ids,
    samsung_identity_of,
)
from uniover_agent.composition.tv_identity import remember_tv_identity
from uniover_agent.core import TvKnown, TvPermission, TvSessionManager
from uniover_agent.core.tv.access import OK, PHONE_PERMISSION_REFUSED, PhonePermission
from uniover_agent.core.tv.permission import SamsungAccess
from uniover_agent.ports import SecretStore

_log = logging.getLogger(__name__)


def driven_ids(host: str, kind: TvKindName, known: TvKnown) -> set[str]:
    """The opaque ids of the TV driven now: by each identifier, and by its address."""
    ids = [(value,) for value in (known.hint, *known.macs) if value]
    return {opaque_id(DiscoveredTv(host, kind, value)) for value in (*ids, ())}


class SamsungPhone:
    """`AccessTv` of a Samsung. `connect` gives it the TV once the rest of the TV exists."""

    _remote: SamsungTvDriver
    _manager: TvSessionManager
    _permission: TvPermission
    # Back to the permission of the PC, which waits for somebody's accept.
    _use_own: Callable[[], None]

    def __init__(
        self, secrets: SecretStore, host: str, known: TvKnown, access: SamsungAccess
    ) -> None:
        self._secrets, self._host, self._known, self._access = secrets, host, known, access
        self.is_this_tv: Callable[[str], bool] = lambda _tv_id: False
        self._used_id: str | None = None

    def connect(
        self,
        remote: SamsungTvDriver,
        manager: TvSessionManager,
        permission: TvPermission,
        use_own: Callable[[], None],
    ) -> None:
        self._remote, self._manager, self._permission = remote, manager, permission
        self._use_own = use_own

    # ---- the one in use ----

    @property
    def in_use(self) -> bool:
        return self._used_id is not None

    def choose(self) -> PhonePermission | None:
        """The permission to use instead of the PC's, which does not work; `None` without one."""
        try:
            found = find_phone_permission(self._secrets, *self._own_tv())
        except Exception as exc:
            _log.warning("não consegui ler a permissão do celular (%s)", type(exc).__name__)
            return None
        if found is None:
            return None
        self._used_id = found[0]
        return found[1]

    def _own_tv(self) -> tuple[list[str], tuple[str, ...]]:
        """The ids and the names of the TV this PC drives."""
        ids = sorted(driven_ids(self._host, "samsung", self._known))
        return ids, samsung_identity_of(self._known.hint, self._known.mac)

    def renew(self, token: str) -> None:
        """The TV gave another token for the same name."""
        if self._used_id is not None:
            change_phone_permission(self._secrets, self._used_id, token=token)

    def refused(self) -> None:
        """The TV no longer takes it: kept, marked, and not tried again."""
        used = self._used_id
        self.leave()
        if used is not None:
            change_phone_permission(self._secrets, used, refused=True)

    def leave(self) -> None:
        if self._used_id is not None:
            self._used_id = None
            self._use_own()

    # ---- `AccessTv` ----

    def asking(self) -> bool:
        return self._permission.in_progress

    def drives(self, tv_id: str) -> bool:
        return self.is_this_tv(tv_id)

    def allowed(self) -> bool:
        return self._access.token is not None and not self._access.needed

    async def prove(self, tv_id: str, permission: PhonePermission) -> str:
        proof = await self._manager.while_closed(
            lambda: prove_phone_permission(self._host, permission, self._known)
        )
        if proof.identity is None or proof.token is None:
            return proof.code
        remember_tv_identity(self._known, proof.identity)
        known = self._known
        names = samsung_identity_of(*proof.identity.ids, proof.identity.mac, known.hint, known.mac)
        keep_phone_permission(
            self._secrets,
            tv_id,
            names,
            replace(permission, token=proof.token),
            refused=proof.code == PHONE_PERMISSION_REFUSED,
        )
        if proof.code == OK:
            RuntimeFlagSignals().request_restart()
        return proof.code

    async def forget(self, tv_id: str) -> None:
        """Of the TV driven now, under every id it has; of another TV, only that id."""
        used = {self._used_id} if self._used_id is not None else set()
        this_tv = tv_id in used or self.is_this_tv(tv_id)
        doomed = {tv_id} | used if this_tv else {tv_id}
        try:
            own = phone_permission_ids(self._secrets, *self._own_tv())
            if this_tv or tv_id in own:
                doomed |= used.union(own)
            for each in sorted(doomed):
                forget_phone_permission(self._secrets, each)
        finally:
            if self._used_id in doomed:
                await self._manager.while_closed(self._stop_using)

    async def _stop_using(self) -> None:
        # A connection that still waits for the TV, or that it accepted and nobody took yet.
        await self._remote.aclose()
        self.leave()
        self._remote.tell_permission()
