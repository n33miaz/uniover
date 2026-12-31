"""A Samsung TV this PC already paired is driven with that permission, whatever its name is now.

Earlier versions drove every TV under one name and kept no name in the list of TVs. Choosing such a
TV in the app gives it a name of its own, and its token must be found all the same.
"""

from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.known_tvs import remember_tvs
from uniover_agent.composition.samsung_access import (
    samsung_client_name_key,
    samsung_permission_key,
)
from uniover_agent.composition.samsung_tokens import (
    mark_samsung_permission,
    samsung_identity_of,
    samsung_kept_key,
    save_samsung_token,
)
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate

from .support import AGENT_ID

FIRST = samsung_identity_of("duid-1", "02:00:5E:10:00:01")
SECOND = samsung_identity_of("duid-2", "02:00:5E:10:00:02")
CERT = "ab" * 32


def start(store: FakeSecretStore, name: str, number: int = 1) -> TvSetup:
    clock = FakeClock()
    setup = build_tv(
        Settings(
            tv_kind="samsung",
            tv_host=f"192.168.0.4{number}",
            tv_name=name,
            tv_id_hint=f"duid-{number}",
            tv_mac=f"02:00:5E:10:00:0{number}",
        ),
        clock,
        FakeTransport(),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        store,
    )
    assert setup is not None
    return setup


def needed(store: FakeSecretStore, name: str, number: int = 1) -> bool:
    driver = start(store, name, number).manager._remote
    return bool(driver.permission_needed)  # type: ignore[attr-defined]


@pytest.fixture
def store() -> FakeSecretStore:
    """Both TVs were paired under the default name; the second one is in the slot."""
    secrets = FakeSecretStore()
    secrets.set(samsung_client_name_key("tv"), "Older name")
    save_samsung_token(secrets, "tv", FIRST, "token-1", CERT)
    save_samsung_token(secrets, "tv", SECOND, "token-2", CERT)
    return secrets


def test_a_tv_paired_under_the_default_name_is_not_asked_again(store: FakeSecretStore) -> None:
    assert not needed(store, "tv-first")
    assert store.get("samsung:tv-first") == "token-1"
    # The TV ties the token to the name of the client: they go together.
    assert store.get(samsung_client_name_key("tv-first")) == "Older name"


def test_a_name_in_the_list_of_tvs_is_searched_too(isolated_env: Path) -> None:
    secrets = FakeSecretStore()
    save_samsung_token(secrets, "sala", FIRST, "token-1", CERT)
    remember_tvs(isolated_env, {"tv_kind": "samsung", "tv_mac": SECOND[1], "tv_name": "sala"})
    assert not needed(secrets, "tv-first")


def test_the_other_tv_keeps_its_own_permission(store: FakeSecretStore) -> None:
    needed(store, "tv-first")
    assert not needed(store, "tv", 2)
    assert store.get("samsung:tv") == "token-2"
    assert store.get(samsung_kept_key("tv", FIRST[0])) == "token-1"
    assert not needed(store, "tv-first")


def test_a_start_that_found_nothing_does_not_hide_the_permission(store: FakeSecretStore) -> None:
    mark_samsung_permission(store, "tv-first", FIRST, needed=True)
    store.set(samsung_client_name_key("tv-first"), "UniOver")
    assert not needed(store, "tv-first")
    assert store.get(samsung_permission_key("tv-first")) is None
    assert store.get(samsung_client_name_key("tv-first")) == "Older name"


def test_a_token_the_tv_refused_stays_kept_and_waits(store: FakeSecretStore) -> None:
    mark_samsung_permission(store, "tv", FIRST, needed=True)
    assert needed(store, "tv-first")
    assert store.get("samsung:tv-first") == "token-1"


def test_a_newer_permission_of_the_name_in_use_wins(store: FakeSecretStore) -> None:
    save_samsung_token(store, "tv-first", FIRST, "newer", CERT)
    assert not needed(store, "tv-first")
    assert store.get("samsung:tv-first") == "newer"


def test_the_permission_of_another_tv_is_never_taken(store: FakeSecretStore) -> None:
    assert needed(store, "tv-third", 3)
    assert store.get("samsung:tv-third") is None
