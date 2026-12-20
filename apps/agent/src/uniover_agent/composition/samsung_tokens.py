"""Which Samsung TV each token in the vault belongs to.

The agent drives one TV at a time through the `samsung:<name>` slot. The slot records the TV it
belongs to (`tv_id_hint`, else the MAC), and pointing the PC at another TV keeps the previous
token under that TV, so coming back to a TV paired before needs no new accept on the TV.
"""

from uniover_agent.config import Settings
from uniover_agent.ports import SecretStore


def samsung_token_name(tv_name: str) -> str:
    """Nome estável no Cofre de Credenciais, separado do token do agente."""
    return f"samsung:{tv_name}"


def samsung_owner_key(tv_name: str) -> str:
    """The TV (identity) the token in `samsung_token_name` belongs to."""
    return f"samsung-owner:{tv_name}"


def samsung_kept_key(tv_name: str, identity: str) -> str:
    """The token of a TV this PC paired before and is not driving now."""
    return f"samsung:{tv_name}@{identity}"


def samsung_identity(settings: Settings) -> tuple[str, ...]:
    """The configured TV's identifiers (`tv_id_hint` first, then the MAC); empty when unknown.

    Either one names the TV: the agent learns the identifier after the MAC (or the other way).
    """
    return samsung_identity_of(settings.tv_id_hint, settings.tv_mac)


def samsung_identity_of(*names: str | None) -> tuple[str, ...]:
    found = (raw.strip().lower() for raw in names if raw)
    return tuple(dict.fromkeys(value for value in found if value))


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
    owner = secrets.get(samsung_owner_key(tv_name))
    if active is not None and owner in identity:
        if owner != identity[0]:
            save_samsung_token(secrets, tv_name, identity, active)
        return active, True
    if active is not None and owner is not None:
        secrets.set(samsung_kept_key(tv_name, owner), active)
    kept = next(
        (token for key in identity if (token := secrets.get(samsung_kept_key(tv_name, key)))),
        None,
    )
    if kept is not None:
        save_samsung_token(secrets, tv_name, identity, kept)
        return kept, True
    if active is not None and owner is None:
        return active, False
    if active is not None:
        secrets.delete(slot)
        secrets.delete(samsung_owner_key(tv_name))
    return None, False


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
