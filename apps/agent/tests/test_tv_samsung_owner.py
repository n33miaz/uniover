"""The Samsung token in the vault belongs to one TV: switching TVs never reuses another TV's token.

A PC that drove Samsung A and is pointed at Samsung B (`tv-find`) used to keep A's token in the
single `samsung:<name>` slot, so `tv-pair --if-needed` said "already paired" and B never got its
token. Each token now records the TV it belongs to, and the tokens of the other TVs stay in the
vault, so going back to a TV paired before needs no accept on the TV.
"""

from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import save_samsung_token, select_samsung_token
from uniover_agent.composition.tv import build_tv, tv_pair
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.tv.locator import TvIdentity

from .support import AGENT_ID

TV_A = "67247843-5ca9-4fef-9bd4-6226bd0e1bd0"
TV_B = "12ce8c0c-730b-4300-84e7-3ae19e12e536"


def settings_for(identity: str) -> Settings:
    return Settings(tv_kind="samsung", tv_host="192.168.0.12", tv_id_hint=identity)


class FakePairing:
    """Records which stored token each pairing offered; returns the token the TV hands out."""

    def __init__(self, result: str) -> None:
        self.result = result
        self.offered: list[str | None] = []

    async def __call__(self, host: str, name: str, *, token: str | None = None) -> str:
        del host, name
        self.offered.append(token)
        return self.result


async def test_if_needed_leaves_to_the_phone_when_the_token_belongs_to_another_tv(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pairing = FakePairing("token-b")
    monkeypatch.setattr(tv_module, "pair_samsung_tv", pairing)
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    store.set("samsung-owner:tv", TV_A)
    assert await tv_pair(settings_for(TV_B), None, None, secrets=store, if_needed=True) == 0
    assert "já está pareada" not in capsys.readouterr().out
    # TV A's token is never offered to TV B; it stays in the vault for when TV A comes back.
    # TV B is not asked here either: the phone on the waiting screen does it.
    assert pairing.offered == []
    assert store.get("samsung-permission:tv") == "needed"
    assert store.get(f"samsung:tv@{TV_A}") == "token-a"


async def test_if_needed_leaves_a_token_of_unknown_tv_to_the_phone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A token saved before tokens recorded their TV: the wrong TV would ask for "Allow" with nobody
    # warned, so it is only offered with a phone on the waiting screen.
    pairing = FakePairing("token-a")
    monkeypatch.setattr(tv_module, "pair_samsung_tv", pairing)
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    assert await tv_pair(settings_for(TV_B), None, None, secrets=store, if_needed=True) == 0
    assert pairing.offered == []
    assert store.get("samsung:tv") == "token-a"
    assert store.get("samsung-permission:tv") == "needed"


async def test_if_needed_restores_the_token_of_a_tv_paired_before(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    async def never(*_args: object, **_kwargs: object) -> str:
        raise AssertionError("a TV paired before must not ask for an accept again")

    monkeypatch.setattr(tv_module, "pair_samsung_tv", never)
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    store.set("samsung-owner:tv", TV_A)
    store.set(f"samsung:tv@{TV_B}", "token-b")
    assert await tv_pair(settings_for(TV_B), None, None, secrets=store, if_needed=True) == 0
    assert "já está pareada" in capsys.readouterr().out
    assert (store.get("samsung:tv"), store.get("samsung-owner:tv")) == ("token-b", TV_B)
    assert store.get(f"samsung:tv@{TV_A}") == "token-a"


async def test_a_token_saved_under_the_mac_still_belongs_to_the_tv_once_its_id_is_known(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def never(*_args: object, **_kwargs: object) -> str:
        raise AssertionError("learning the TV identifier must not ask for an accept")

    monkeypatch.setattr(tv_module, "pair_samsung_tv", never)
    store = FakeSecretStore()
    store.set("samsung:tv", "token-b")
    store.set("samsung-owner:tv", "74:6d:fa:5d:52:08")
    settings = Settings(
        tv_kind="samsung", tv_host="192.168.0.12", tv_id_hint=TV_B, tv_mac="74:6D:FA:5D:52:08"
    )
    assert await tv_pair(settings, None, None, secrets=store, if_needed=True) == 0
    assert (store.get("samsung:tv"), store.get("samsung-owner:tv")) == ("token-b", TV_B)


async def test_pairing_another_host_never_sends_the_configured_tvs_token(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pairing = FakePairing("token-other")
    monkeypatch.setattr(tv_module, "pair_samsung_tv", pairing)
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    store.set("samsung-owner:tv", TV_A)
    store.set(f"samsung:tv@{TV_A}", "token-a")
    code = await tv_pair(settings_for(TV_A), "192.168.0.99", None, secrets=store, if_needed=True)
    assert code == 0
    assert "já está pareada" not in capsys.readouterr().out
    assert pairing.offered == []
    assert store.get(f"samsung:tv@{TV_A}") == "token-a"


async def test_pairing_another_host_keeps_a_token_saved_before_owners_for_the_configured_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pairing = FakePairing("token-other")
    monkeypatch.setattr(tv_module, "pair_samsung_tv", pairing)
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    assert await tv_pair(settings_for(TV_A), "192.168.0.99", None, secrets=store) == 0
    assert pairing.offered == []
    assert store.get(f"samsung:tv@{TV_A}") == "token-a"


def test_the_token_of_a_tv_is_found_by_either_identifier() -> None:
    store = FakeSecretStore()
    save_samsung_token(store, "tv", (TV_A, "aa:bb:cc:dd:ee:ff"), "token-a")
    store.set("samsung:tv", "token-other")
    store.set("samsung-owner:tv", TV_B)
    # The config kept only the MAC (the identifier was cleared): still the same TV, no new accept.
    assert select_samsung_token(store, "tv", ("aa:bb:cc:dd:ee:ff",)) == ("token-a", True)


def build_with(
    store: FakeSecretStore, monkeypatch: pytest.MonkeyPatch, settings: Settings | None = None
) -> dict[str, Any]:
    seen: dict[str, Any] = {}

    def driver(host: str, token: str | None, name: str, **kwargs: Any) -> object:
        seen.update(kwargs, host=host, token=token)
        raise RuntimeError("stop after the driver arguments")

    monkeypatch.setattr(tv_module, "SamsungTvDriver", driver)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    with pytest.raises(RuntimeError, match="stop after"):
        build_tv(settings or settings_for(TV_B), clock, FakeTransport(), envelopes, store)
    return seen


def test_the_token_a_tv_opened_with_becomes_that_tvs_once_it_says_who_it_is(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    # Configured by address only: the TV names itself on the first connection.
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    settings = Settings(tv_kind="samsung", tv_host="192.168.0.12")
    seen = build_with(store, monkeypatch, settings)
    seen["on_identity"](TvIdentity(ids=(TV_A,), mac="74:6D:FA:5D:52:08"))
    assert store.get("samsung-owner:tv") == TV_A
    assert store.get(f"samsung:tv@{TV_A}") == "token-a"
    assert store.get("samsung:tv@74:6d:fa:5d:52:08") == "token-a"


def test_the_token_is_kept_when_the_mac_changes_between_wifi_and_cable(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    # Paired over Wi-Fi with only the MAC configured: the token was recorded under that MAC.
    wifi, cable = "74:6d:fa:5d:52:08", "74:6d:fa:5d:52:09"
    store = FakeSecretStore()
    save_samsung_token(store, "tv", (wifi,), "token-a")
    seen = build_with(
        store, monkeypatch, Settings(tv_kind="samsung", tv_host="192.168.0.12", tv_mac=wifi)
    )
    assert seen["token"] == "token-a"
    # The token opens and the TV says who it is (its id and its Wi-Fi MAC).
    seen["on_identity"](TvIdentity(ids=(TV_A,), mac=wifi))
    # The TV moves to the cable: the config now holds the id learned and the cable MAC.
    moved = Settings(tv_kind="samsung", tv_host="192.168.0.12", tv_id_hint=TV_A, tv_mac=cable)
    again = build_with(store, monkeypatch, moved)
    assert (again["token"], again["permission_needed"]) == ("token-a", False)


def test_the_agent_never_offers_another_tvs_token(monkeypatch: pytest.MonkeyPatch) -> None:
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    store.set("samsung-owner:tv", TV_A)
    seen = build_with(store, monkeypatch)
    assert (seen["token"], seen["permission_needed"]) == (None, True)
    # The accept asked from the app saves the new token as TV B's, keeping TV A's.
    seen["save_token"]("token-b")
    assert (store.get("samsung:tv"), store.get("samsung-owner:tv")) == ("token-b", TV_B)
    assert store.get(f"samsung:tv@{TV_A}") == "token-a"


def test_the_agent_uses_the_saved_token_of_the_configured_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = FakeSecretStore()
    store.set("samsung:tv", "token-a")
    store.set("samsung-owner:tv", TV_A)
    store.set(f"samsung:tv@{TV_B}", "token-b")
    seen = build_with(store, monkeypatch)
    assert (seen["token"], seen["permission_needed"]) == ("token-b", False)
