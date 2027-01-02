"""Which Samsung TV each token in the vault belongs to.

The agent drives one TV at a time through the `samsung:<name>` slot. The slot records the TV it
belongs to (`tv_id_hint`, else the MAC), and pointing the PC at another TV keeps the previous
token under that TV, so coming back to a TV paired before needs no new accept on the TV. The marks
that a TV waits for an accept (`samsung-permission:<name>`) and that it refused the channel of the
inputs (`samsung-inputs-refused:<name>`) move in and out of their slots likewise.

Beside each token goes the certificate the TV showed when it accepted it (`samsung-cert:<name>`):
the token is sent only to a TV that shows that one. Both are always written together.

The permission a TV gave to the phone (ADR 0062) has a slot of its own (`samsung-phone:<tvId>`), one
entry by the opaque id the API knows the TV by; `samsung-phone-of:<name>` leads to it from each name
the TV gives itself. Nothing here moves one kind of permission into the slot of the other.
"""

import contextlib
import json
from collections.abc import Iterable
from dataclasses import asdict, replace
from typing import NamedTuple

from uniover_agent.config import Settings
from uniover_agent.core.tv.access import PhonePermission, phone_token_fits
from uniover_agent.core.tv.locator import normalize_id
from uniover_agent.core.tv.permission import PermissionMark
from uniover_agent.ports import SecretStore

PERMISSION_MARK_NEEDED = "needed"
# The TV configured when certificates began to be remembered; written once and never removed.
SAMSUNG_FIRST_START_KEY = "samsung-cert-first-start"


class SavedToken(NamedTuple):
    token: str
    certificate: str | None


class KeptPermission(NamedTuple):
    """A permission of the phone in the vault. `delivery` installed it, and only its `drop` erases
    it; `None` in an entry written before deliveries were recorded."""

    tv_id: str
    permission: PhonePermission
    refused: bool
    delivery: str | None
    # It did not open, without a refusal: it rests, and then a person's command tries it.
    mark: PermissionMark | None = None


def samsung_token_name(tv_name: str) -> str:
    """Nome estável no Cofre de Credenciais, separado do token do agente."""
    return f"samsung:{tv_name}"


def samsung_owner_key(tv_name: str) -> str:
    """The TV (identity) the token in `samsung_token_name` belongs to."""
    return f"samsung-owner:{tv_name}"


def samsung_kept_key(tv_name: str, identity: str) -> str:
    """The token of a TV this PC paired before and is not driving now."""
    return f"samsung:{tv_name}@{identity}"


def _certificate_key(token_key: str) -> str:
    return f"samsung-cert:{token_key.removeprefix('samsung:')}"


def samsung_certificate(secrets: SecretStore, tv_name: str) -> str | None:
    """The certificate remembered with the token in `samsung_token_name`."""
    return secrets.get(_certificate_key(samsung_token_name(tv_name)))


def _read(secrets: SecretStore, key: str) -> SavedToken | None:
    token = secrets.get(key)
    return SavedToken(token, secrets.get(_certificate_key(key))) if token else None


def _write(secrets: SecretStore, key: str, saved: SavedToken | None) -> None:
    """The certificate goes last and an old one goes first: stopping halfway leaves a token
    without a certificate (which is not sent), never one paired with another TV's. A vault that
    fails on the way gets back what it had."""
    before = _read(secrets, key)
    if before == saved:
        return
    if before and saved and before.token == saved.token and saved.certificate is not None:
        secrets.set(_certificate_key(key), saved.certificate)
        return
    try:
        _replace(secrets, key, saved)
    except Exception:
        with contextlib.suppress(Exception):
            _replace(secrets, key, before)
        raise


def _replace(secrets: SecretStore, key: str, saved: SavedToken | None) -> None:
    secrets.delete(_certificate_key(key))
    if saved is None:
        secrets.delete(key)
        return
    secrets.set(key, saved.token)
    if saved.certificate is not None:
        secrets.set(_certificate_key(key), saved.certificate)


def record_first_start(secrets: SecretStore, tv_name: str, tv_host: str | None) -> None:
    """Names the TV configured now, once: a token saved before certificates were remembered may
    still go to it, one time (`first_use_allowed`), and to no TV configured later."""
    if secrets.get(SAMSUNG_FIRST_START_KEY) is None:
        secrets.set(SAMSUNG_FIRST_START_KEY, json.dumps([tv_name, tv_host]))


def first_use_allowed(secrets: SecretStore, tv_name: str, tv_host: str) -> bool:
    return secrets.get(SAMSUNG_FIRST_START_KEY) == json.dumps([tv_name, tv_host])


def samsung_permission_slot(tv_name: str) -> str:
    """The mark that the TV driven now waits for somebody's accept."""
    return f"samsung-permission:{tv_name}"


def samsung_inputs_slot(tv_name: str) -> str:
    """The mark that the TV driven now refused the channel of the inputs, or asked to allow it."""
    return f"samsung-inputs-refused:{tv_name}"


def _mark_slots(tv_name: str) -> tuple[str, ...]:
    return samsung_permission_slot(tv_name), samsung_inputs_slot(tv_name)


def _kept_mark_key(slot: str, identity: str) -> str:
    return f"{slot}@{identity}"


def samsung_identity(settings: Settings) -> tuple[str, ...]:
    """The configured TV's identifiers (`tv_id_hint` first, then the MAC); empty when unknown.

    Either one names the TV: the agent learns the identifier after the MAC (or the other way).
    """
    return samsung_identity_of(settings.tv_id_hint, settings.tv_mac)


def samsung_identity_of(*names: str | None) -> tuple[str, ...]:
    """The names in one form: MAC with colons, identifier without `uuid:`, all lowercase."""
    found = (normalize_id(raw.lower()).lower() for raw in names if raw)
    return tuple(dict.fromkeys(value for value in found if value))


def _kept_token(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> SavedToken | None:
    """Earlier versions named the entry with the configuration's own spelling: tried last. One
    with its certificate comes first: the other may be half of a save that stopped."""
    older = (name for key in identity for name in (f"uuid:{key}", key.replace(":", "-")))
    found = [_read(secrets, samsung_kept_key(tv_name, name)) for name in (*identity, *older)]
    kept = [saved for saved in found if saved is not None]
    return next((saved for saved in kept if saved.certificate), kept[0] if kept else None)


def adopt_samsung_token(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], others: Iterable[str]
) -> str | None:
    """The token of this very TV, kept under another name of this PC, is kept under `tv_name` too.

    Earlier versions drove every TV under one name, so a TV that got its own later would ask for an
    accept it already gave. Returns the name it was under; `None` when `tv_name` has a token of
    this TV (or one whose TV is unknown) or no other name does. The other name loses nothing.
    """
    owner = next(iter(samsung_identity_of(secrets.get(samsung_owner_key(tv_name)))), None)
    active = secrets.get(samsung_token_name(tv_name)) is not None
    if not identity or (active and (owner is None or owner in identity)):
        return None
    if _kept_token(secrets, tv_name, identity) is not None:
        return None
    for other in dict.fromkeys(others):
        saved = _kept_token(secrets, other, identity) if other != tv_name else None
        if saved is None:
            continue
        for key in identity:
            _write(secrets, samsung_kept_key(tv_name, key), saved)
        for mark, theirs in zip(_mark_slots(tv_name), _mark_slots(other), strict=True):
            value = _kept_mark(secrets, theirs, identity)
            for key in identity:
                _set_mark(secrets, _kept_mark_key(mark, key), value)
        return other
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
    half = active is not None and samsung_certificate(secrets, tv_name) is None
    if active is not None and owner in identity:
        whole = _kept_token(secrets, tv_name, identity) if half else None
        if whole is not None and whole.certificate is not None:
            save_samsung_token(secrets, tv_name, identity, *whole)
            return whole.token, True
        if recorded != identity[0]:
            certificate = samsung_certificate(secrets, tv_name)
            save_samsung_token(secrets, tv_name, identity, active, certificate)
        return active, True
    if active is not None and owner is not None:
        former = _kept_token(secrets, tv_name, (owner,)) if half else None
        if former is None or former.certificate is None:
            _write(secrets, samsung_kept_key(tv_name, owner), _read(secrets, slot))
        for mark in _mark_slots(tv_name):
            _set_mark(secrets, _kept_mark_key(mark, owner), secrets.get(mark))
    kept = _kept_token(secrets, tv_name, identity)
    if kept is not None:
        save_samsung_token(secrets, tv_name, identity, *kept)
        _restore_marks(secrets, tv_name, identity)
        return kept.token, True
    if active is not None and owner is None:
        return active, False
    if active is not None:
        _write(secrets, slot, None)
        secrets.delete(samsung_owner_key(tv_name))
        _restore_marks(secrets, tv_name, identity)
    return None, False


def _holds(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> bool:
    """Is the slot of `tv_name` of this TV? A TV with a name of its own stays there when parked."""
    owner = samsung_identity_of(secrets.get(samsung_owner_key(tv_name)))
    return bool(owner) and owner[0] in identity


def samsung_waits_accept(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> bool:
    """Is the token `tv_name` holds for this TV marked as waiting for an accept?"""
    slot = samsung_permission_slot(tv_name)
    return bool(
        _kept_mark(secrets, slot, identity)
        or (_holds(secrets, tv_name, identity) and secrets.get(slot))
    )


def parked_samsung_token(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...]
) -> SavedToken | None:
    """The token of a TV this PC is not driving now, only read: nothing moves in the vault.

    `None` also when that TV waits for an accept: it would show its question again.
    """
    if samsung_waits_accept(secrets, tv_name, identity):
        return None
    own = _holds(secrets, tv_name, identity)
    saved = _read(secrets, samsung_token_name(tv_name)) if own else None
    if saved is not None and saved.certificate is not None:
        return saved
    return _kept_token(secrets, tv_name, identity) or saved


def renew_parked_samsung_token(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], used: SavedToken, token: str
) -> None:
    """The TV gave another token for `used`: it takes its place wherever that TV's was, and is
    kept under each of its names. A slot that holds another token stays as it is."""
    new, slot = used._replace(token=token), samsung_token_name(tv_name)
    if _read(secrets, slot) == used:
        _write(secrets, slot, new)
    for key in (samsung_kept_key(tv_name, name) for name in identity):
        # Empty when `used` was kept under the spelling of an earlier version.
        if _read(secrets, key) in {used, None}:
            _write(secrets, key, new)


def mark_parked_samsung(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], mark: PermissionMark
) -> None:
    """A TV this PC is not driving now did not take its token, which stays in the vault."""
    slot = samsung_permission_slot(tv_name)
    for key in identity:
        secrets.set(_kept_mark_key(slot, key), mark.encode())
    if _holds(secrets, tv_name, identity):
        secrets.set(slot, mark.encode())


def mark_samsung_permission(
    secrets: SecretStore,
    tv_name: str,
    identity: tuple[str, ...],
    needed: bool,
    mark: PermissionMark | None = None,
) -> None:
    """Records whether the TV driven now waits for an accept, for the slot and for that TV.

    Without a `mark` the one in the vault stays, with its count."""
    slot = samsung_permission_slot(tv_name)
    value = secrets.get(slot) or PERMISSION_MARK_NEEDED
    if mark is not None and mark != PermissionMark.decode(secrets.get(slot)):
        value = mark.encode()
    _mark_everywhere(secrets, slot, identity, value if needed else None)


def mark_samsung_inputs_refused(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], refused: bool
) -> None:
    """Records that the TV refused the channel of the inputs; only a new pairing takes it off."""
    value = PERMISSION_MARK_NEEDED if refused else None
    _mark_everywhere(secrets, samsung_inputs_slot(tv_name), identity, value)


def _mark_everywhere(
    secrets: SecretStore, slot: str, identity: tuple[str, ...], value: str | None
) -> None:
    for name in (slot, *(_kept_mark_key(slot, key) for key in identity)):
        _set_mark(secrets, name, value)


def _restore_marks(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> None:
    """Another TV took the slot: its own marks replace the previous TV's."""
    for slot in _mark_slots(tv_name):
        _set_mark(secrets, slot, _kept_mark(secrets, slot, identity))


def _kept_mark(secrets: SecretStore, slot: str, identity: tuple[str, ...]) -> str | None:
    return next((v for key in identity if (v := secrets.get(_kept_mark_key(slot, key)))), None)


def _set_mark(secrets: SecretStore, name: str, value: str | None) -> None:
    if value is not None:
        secrets.set(name, value)
    else:
        secrets.delete(name)


def save_samsung_token(
    secrets: SecretStore,
    tv_name: str,
    identity: tuple[str, ...],
    token: str,
    certificate: str | None = None,
) -> None:
    """Stores the token the TV accepted as the configured TV's (and in that TV's own slot)."""
    saved = SavedToken(token, certificate)
    if certificate is not None:
        secrets.set(SAMSUNG_FIRST_START_KEY, "[]")
    # Under every identifier: the config may later keep only one of them. Before the slot: a save
    # that stops halfway leaves a whole pair in one of the two.
    for key in identity:
        _write(secrets, samsung_kept_key(tv_name, key), saved)
    _write(secrets, samsung_token_name(tv_name), saved)
    if not identity:
        secrets.delete(samsung_owner_key(tv_name))
        return
    secrets.set(samsung_owner_key(tv_name), identity[0])


def keep_samsung_token_names(
    secrets: SecretStore, tv_name: str, names: tuple[str, ...], token: str
) -> None:
    """The TV just opened with `token` and named itself (its id, its Wi-Fi MAC): the token stays
    findable under each name, so a config that later holds another MAC (the TV moved from Wi-Fi
    to the cable) or only the id still finds it with no new accept on the TV."""
    saved = SavedToken(token, samsung_certificate(secrets, tv_name))
    for key in names:
        _write(secrets, samsung_kept_key(tv_name, key), saved)


def remember_samsung_certificate(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...], certificate: str
) -> None:
    """The certificate for the token in the slot, there and under each name that holds it too.

    It ends the first use, before the token leaves; the empty record is never written again."""
    secrets.set(SAMSUNG_FIRST_START_KEY, "[]")
    slot = samsung_token_name(tv_name)
    token = secrets.get(slot)
    for key in (slot, *(samsung_kept_key(tv_name, name) for name in identity)):
        if token is not None and secrets.get(key) == token:
            _write(secrets, key, SavedToken(token, certificate))


def set_aside_samsung_token(secrets: SecretStore, tv_name: str, identity: tuple[str, ...]) -> None:
    """Before another TV takes the slot, a token saved before owners stays with `identity`'s TV."""
    active = _read(secrets, samsung_token_name(tv_name))
    if active is not None and secrets.get(samsung_owner_key(tv_name)) is None:
        for key in identity:
            _write(secrets, samsung_kept_key(tv_name, key), active)


def kept_samsung_tokens(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...]
) -> dict[str, SavedToken | None]:
    """What each of the TV's names holds now, to undo a token saved under the wrong TV."""
    return {key: _read(secrets, samsung_kept_key(tv_name, key)) for key in identity}


def move_samsung_token(
    secrets: SecretStore,
    tv_name: str,
    displaced: dict[str, SavedToken | None],
    identity: tuple[str, ...],
    token: str,
) -> None:
    """The TV that gave `token` is `identity`, not the configured one: that one gets back the
    tokens it had (`displaced`) and the new token is recorded for the TV that gave it."""
    certificate = samsung_certificate(secrets, tv_name)
    for key, previous in displaced.items():
        _write(secrets, samsung_kept_key(tv_name, key), previous)
    save_samsung_token(secrets, tv_name, identity, token, certificate)


def _phone_key(tv_id: str) -> str:
    return f"samsung-phone:{tv_id}"


def _phone_name_key(name: str) -> str:
    return f"samsung-phone-of:{name}"


def keep_phone_permission(secrets: SecretStore, names: Iterable[str], kept: KeptPermission) -> None:
    """One entry, so that no stop halfway leaves a token without its certificate, its mark or the
    delivery that installed it."""
    # Without `\u` escapes: an entry of the vault of Windows holds 2,560 bytes.
    entry = {**asdict(kept.permission), "refused": kept.refused, "delivery": kept.delivery}
    if kept.mark is not None:  # an earlier version does not know it
        entry["mark"] = kept.mark.encode()
    secrets.set(_phone_key(kept.tv_id), json.dumps(entry, ensure_ascii=False))
    for name in names:
        secrets.set(_phone_name_key(name), kept.tv_id)


def read_phone_permission(secrets: SecretStore, tv_id: str) -> KeptPermission | None:
    raw = secrets.get(_phone_key(tv_id))
    if raw is None:
        return None
    try:
        entry = json.loads(raw)
        refused, delivery = entry.pop("refused"), entry.pop("delivery", None)
        mark = PermissionMark.decode(entry.pop("mark", None))
        permission = PhonePermission(**entry)
    except ValueError, TypeError, KeyError, AttributeError:
        return None
    if not phone_token_fits(permission.token):
        return None
    return KeptPermission(tv_id, permission, refused is not False, delivery, mark)


def phone_permission_ids(
    secrets: SecretStore, tv_ids: Iterable[str], names: Iterable[str]
) -> tuple[str, ...]:
    """Every id a permission of one TV may be kept under: those its names lead to, then `tv_ids`."""
    named = [found for name in names if (found := secrets.get(_phone_name_key(name)))]
    return tuple(dict.fromkeys((*named, *tv_ids)))


def find_phone_permission(
    secrets: SecretStore, tv_ids: Iterable[str], names: Iterable[str]
) -> KeptPermission | None:
    """The one of this TV that no TV refused."""
    for tv_id in phone_permission_ids(secrets, tv_ids, names):
        entry = read_phone_permission(secrets, tv_id)
        if entry is not None and not entry.refused:
            return entry
    return None


def change_phone_permission(
    secrets: SecretStore,
    used: KeptPermission,
    *,
    token: str | None = None,
    refused: bool = False,
    mark: PermissionMark | None = None,
) -> None:
    """A renewed token or the mark, on the one in use: one that `drop` deleted does not come back,
    and one that another delivery installed in its place stays as it is."""
    if token is not None and not phone_token_fits(token):
        token = None
    entry = read_phone_permission(secrets, used.tv_id)
    if entry is not None and entry.delivery == used.delivery:
        permission = replace(entry.permission, token=token) if token else entry.permission
        kept = entry._replace(permission=permission, refused=refused, mark=mark)
        keep_phone_permission(secrets, (), kept)


def forget_phone_permission(secrets: SecretStore, tv_id: str) -> None:
    secrets.delete(_phone_key(tv_id))
