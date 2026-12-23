"""Which Samsung TV each token in the vault belongs to.

The agent drives one TV at a time through the `samsung:<name>` slot. The slot records the TV it
belongs to (`tv_id_hint`, else the MAC), and pointing the PC at another TV keeps the previous
token under that TV, so coming back to a TV paired before needs no new accept on the TV. The mark
that a TV waits for an accept (`samsung-permission:<name>`) moves in and out of its slot likewise.
"""

from uniover_agent.config import Settings
from uniover_agent.core.tv.locator import normalize_id
from uniover_agent.ports import SecretStore

PERMISSION_MARK_NEEDED = "needed"


def samsung_token_name(tv_name: str) -> str:
    """Nome estável no Cofre de Credenciais, separado do token do agente."""
    return f"samsung:{tv_name}"


def samsung_owner_key(tv_name: str) -> str:
    """The TV (identity) the token in `samsung_token_name` belongs to."""
    return f"samsung-owner:{tv_name}"


def samsung_kept_key(tv_name: str, identity: str) -> str:
    """The token of a TV this PC paired before and is not driving now."""
    return f"samsung:{tv_name}@{identity}"


def samsung_permission_slot(tv_name: str) -> str:
    """The mark that the TV driven now waits for somebody's accept."""
    return f"samsung-permission:{tv_name}"


def _kept_permission_key(tv_name: str, identity: str) -> str:
    return f"samsung-permission:{tv_name}@{identity}"


def samsung_identity(settings: Settings) -> tuple[str, ...]:
    """The configured TV's identifiers (`tv_id_hint` first, then the MAC); empty when unknown.

    Either one names the TV: the agent learns the identifier after the MAC (or the other way).
    """
    return samsung_identity_of(settings.tv_id_hint, settings.tv_mac)


def samsung_identity_of(*names: str | None) -> tuple[str, ...]:
    """The names in one form: MAC with colons, identifier without `uuid:`, all lowercase."""
    found = (normalize_id(raw.lower()).lower() for raw in names if raw)
    return tuple(dict.fromkeys(value for value in found if value))


def _kept_token(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> str | None:
    """Earlier versions named the entry with the configuration's own spelling: tried last."""
    older = (name for key in identity for name in (f"uuid:{key}", key.replace(":", "-")))
    for name in (*identity, *older):
        if token := secrets.get(samsung_kept_key(tv_name, name)):
            return token
    return None


def select_samsung_token(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...]
) -> tuple[str | None, bool]:
    """The token to offer the configured TV and whether it is known to be this TV's.

    A token that belongs to another TV is never offered: it is kept under that TV. A token saved
    before tokens recorded their TV comes back unconfirmed (the right TV accepts it with no prompt).
    """
    slot = samsung_token_name(tv_name)
    active = secrets.get(slot)
    if not identity:
        # Nothing to compare with yet (a TV set by address only): the slot holds the only token
        # this TV can have, and the first connection records its TV (`build_samsung_tv`).
        return active, active is not None
    recorded = secrets.get(samsung_owner_key(tv_name))
    owner = next(iter(samsung_identity_of(recorded)), None)
    if active is not None and owner in identity:
        if recorded != identity[0]:
            save_samsung_token(secrets, tv_name, identity, active)
        return active, True
    if active is not None and owner is not None:
        secrets.set(samsung_kept_key(tv_name, owner), active)
        marked = secrets.get(samsung_permission_slot(tv_name)) is not None
        _set_mark(secrets, _kept_permission_key(tv_name, owner), marked)
    kept = _kept_token(secrets, tv_name, identity)
    if kept is not None:
        save_samsung_token(secrets, tv_name, identity, kept)
        _restore_permission(secrets, tv_name, identity)
        return kept, True
    if active is not None and owner is None:
        return active, False
    if active is not None:
        secrets.delete(slot)
        secrets.delete(samsung_owner_key(tv_name))
        _restore_permission(secrets, tv_name, identity)
    return None, False


def mark_samsung_permission(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], needed: bool
) -> None:
    """Records whether the TV driven now waits for an accept, for the slot and for that TV."""
    names = (_kept_permission_key(tv_name, key) for key in identity)
    for name in (samsung_permission_slot(tv_name), *names):
        _set_mark(secrets, name, needed)


def _restore_permission(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> None:
    """Another TV took the slot: its own mark replaces the previous TV's."""
    marked = any(secrets.get(_kept_permission_key(tv_name, key)) is not None for key in identity)
    _set_mark(secrets, samsung_permission_slot(tv_name), marked)


def _set_mark(secrets: SecretStore, name: str, needed: bool) -> None:
    if needed:
        secrets.set(name, PERMISSION_MARK_NEEDED)
    else:
        secrets.delete(name)


def save_samsung_token(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], token: str
) -> None:
    """Stores the token the TV accepted as the configured TV's (and in that TV's own slot)."""
    secrets.set(samsung_token_name(tv_name), token)
    if not identity:
        secrets.delete(samsung_owner_key(tv_name))
        return
    secrets.set(samsung_owner_key(tv_name), identity[0])
    # Under every identifier: the config may later keep only one of them.
    for key in identity:
        secrets.set(samsung_kept_key(tv_name, key), token)


def keep_samsung_token_names(
    secrets: SecretStore, tv_name: str, names: tuple[str, ...], token: str
) -> None:
    """The TV just opened with `token` and named itself (its id, its Wi-Fi MAC): the token stays
    findable under each name, so a config that later holds another MAC (the TV moved from Wi-Fi
    to the cable) or only the id still finds it with no new accept on the TV."""
    for key in names:
        kept = samsung_kept_key(tv_name, key)
        if secrets.get(kept) != token:
            secrets.set(kept, token)


def set_aside_samsung_token(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> None:
    """Before another TV takes the slot, a token saved before owners stays with `identity`'s TV."""
    active = secrets.get(samsung_token_name(tv_name))
    if active is not None and secrets.get(samsung_owner_key(tv_name)) is None:
        for key in identity:
            secrets.set(samsung_kept_key(tv_name, key), active)


def kept_samsung_tokens(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...]
) -> dict[str, str | None]:
    """What each of the TV's names holds now, to undo a token saved under the wrong TV."""
    return {key: secrets.get(samsung_kept_key(tv_name, key)) for key in identity}


def move_samsung_token(
    secrets: SecretStore,
    tv_name: str,
    displaced: dict[str, str | None],
    identity: tuple[str, ...],
    token: str,
) -> None:
    """The TV that gave `token` is `identity`, not the configured one: that one gets back the
    tokens it had (`displaced`) and the new token is recorded for the TV that gave it."""
    for key, previous in displaced.items():
        if previous is None:
            secrets.delete(samsung_kept_key(tv_name, key))
        else:
            secrets.set(samsung_kept_key(tv_name, key), previous)
    save_samsung_token(secrets, tv_name, identity, token)
