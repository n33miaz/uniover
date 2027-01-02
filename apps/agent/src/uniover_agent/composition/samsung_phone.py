"""The permission of the phone on the Samsung TV of this PC: its proof, its use and its end.

It is used only while the PC has no permission of its own that works, and it never touches that one.
"""

import logging
from collections.abc import Callable
from dataclasses import replace

from uniover_agent.adapters.tv_discovery import DiscoveredTv, TvKindName
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_proof import prove_phone_permission
from uniover_agent.composition.samsung_tokens import (
    KeptPermission,
    change_phone_permission,
    find_phone_permission,
    forget_phone_permission,
    keep_phone_permission,
    phone_permission_ids,
    read_phone_permission,
    samsung_identity_of,
)
from uniover_agent.composition.tv_identity import remember_tv_identity
from uniover_agent.core import TvKnown, TvPermission, TvSessionManager
from uniover_agent.core.tv.access import OK, PHONE_PERMISSION_REFUSED, PhonePermission
from uniover_agent.core.tv.permission import PermissionMark, SamsungAccess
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
    _use_phone: Callable[[PhonePermission], None]

    def __init__(
        self, secrets: SecretStore, host: str, known: TvKnown, access: SamsungAccess
    ) -> None:
        self._secrets, self._host, self._known, self._access = secrets, host, known, access
        self.is_this_tv: Callable[[str], bool] = lambda _tv_id: False
        self._used: KeptPermission | None = None

    def connect(
        self,
        remote: SamsungTvDriver,
        manager: TvSessionManager,
        permission: TvPermission,
        use_own: Callable[[], None],
        use_phone: Callable[[PhonePermission], None],
    ) -> None:
        self._remote, self._manager, self._permission = remote, manager, permission
        self._use_own, self._use_phone = use_own, use_phone

    # ---- the one in use ----

    @property
    def in_use(self) -> bool:
        return self._used is not None

    def choose(self) -> PhonePermission | None:
        """The permission to use instead of the PC's, which does not work; `None` without one."""
        try:
            found = find_phone_permission(self._secrets, *self._own_tv())
        except Exception as exc:
            _log.warning("não consegui ler a permissão do celular (%s)", type(exc).__name__)
            return None
        if found is None:
            return None
        self._used, self._access.mark = found, found.mark
        return found.permission

    def _own_tv(self) -> tuple[list[str], tuple[str, ...]]:
        """The ids and the names of the TV this PC drives."""
        ids = sorted(driven_ids(self._host, "samsung", self._known))
        return ids, samsung_identity_of(self._known.hint, self._known.mac)

    def renew(self, token: str) -> None:
        """The TV gave another token for the same name."""
        if self._used is not None:
            change_phone_permission(self._secrets, self._used, token=token)

    def marked(self, mark: PermissionMark | None) -> None:
        """It did not open, without a refusal (or opened after that): it stays in use."""
        if self._used is not None:
            change_phone_permission(self._secrets, self._used, mark=mark)

    def refused(self) -> None:
        """The TV no longer takes it: kept, marked, and not tried again."""
        used = self._used
        self.leave()
        if used is not None:
            change_phone_permission(self._secrets, used, refused=True)

    def leave(self) -> None:
        if self._used is not None:
            self._used = None
            self._use_own()

    # ---- `AccessTv` ----

    def asking(self) -> bool:
        return self._permission.in_progress

    def drives(self, tv_id: str) -> bool:
        return self.is_this_tv(tv_id)

    def allowed(self) -> bool:
        return self._access.token is not None and not self._access.needed

    async def prove(self, tv_id: str, delivery: str, permission: PhonePermission) -> str:
        proof = await self._manager.while_closed(
            lambda: prove_phone_permission(self._host, permission, self._known)
        )
        if proof.identity is None or proof.token is None:
            return proof.code
        remember_tv_identity(self._known, proof.identity)
        known = self._known
        names = samsung_identity_of(*proof.identity.ids, proof.identity.mac, known.hint, known.mac)
        ids = {tv_id, *phone_permission_ids(self._secrets, self._own_tv()[0], names)}
        refused = proof.code == PHONE_PERMISSION_REFUSED
        if refused and find_phone_permission(self._secrets, sorted(ids), names) is not None:
            return proof.code  # one that the TV did not refuse, maybe of another person, stays
        permission = replace(permission, token=proof.token)
        kept = KeptPermission(tv_id, permission, refused, delivery)
        keep_phone_permission(self._secrets, names, kept)
        # One for each TV: a former one under another id would come back after the drop of this.
        for former in sorted(ids - {tv_id}):
            forget_phone_permission(self._secrets, former)
        if proof.code == OK:
            await self._manager.while_closed(lambda: self._start_using(kept))
        return proof.code

    async def _start_using(self, kept: KeptPermission) -> None:
        """Ends the mark of the PC without a restart; the session opens by itself after it."""
        if self.allowed():
            return  # the PC got one of its own meanwhile, and it comes first
        # A connection of the former permission must not become the session of this one.
        await self._remote.aclose()
        self._used = kept
        self._use_phone(kept.permission)

    async def forget(self, tv_id: str, delivery: str) -> None:
        """What `delivery` installed: of the TV driven now, under every id it has; of another TV,
        only under that id. What any other delivery installed stays."""
        used = self._used
        in_use = used is not None and used.delivery == delivery
        ids = {tv_id} | ({used.tv_id} if used is not None else set())
        try:
            own = phone_permission_ids(self._secrets, *self._own_tv())
            if self.is_this_tv(tv_id) or not ids.isdisjoint(own):
                ids.update(own)
            for each in sorted(ids):
                entry = read_phone_permission(self._secrets, each)
                if entry is not None and entry.delivery == delivery:
                    forget_phone_permission(self._secrets, each)
        finally:
            if in_use:
                await self._manager.while_closed(self._stop_using)

    async def _stop_using(self) -> None:
        # A connection that still waits for the TV, or that it accepted and nobody took yet.
        await self._remote.aclose()
        self.leave()
        self._remote.tell_permission()
