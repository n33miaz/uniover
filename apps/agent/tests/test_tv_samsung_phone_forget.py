"""Removing the phone's permission removes it under every id of the TV, and its token is bounded.

Same composed agent and local TV as `test_tv_samsung_phone`. Every key and token is invented.
"""

import json
import logging

import pytest

from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import opaque_id
from uniover_agent.composition.samsung_tokens import find_phone_permission
from uniover_agent.composition.system import silence_noisy_loggers

from .support_tv_access import FIRST
from .test_tv_samsung_phone import (  # noqa: F401 - `home` is a fixture
    DEVICE,
    OTHER_ID,
    TV_ID,
    Home,
    _is_slot,
    home,
)

# The id of this TV in a search that did not learn its identifier the same way.
FOUND_ID = opaque_id(DiscoveredTv("192.168.0.30", "samsung", ("synthetic-found-0003",)))
LONGEST = "t" * 128
TOO_LONG = "t" * 129


def slots(home: Home) -> list[str]:  # noqa: F811
    return sorted(key for key in home.secrets() if _is_slot(key))


@pytest.mark.parametrize("removed_by", [TV_ID, FOUND_ID], ids=["driven-id", "found-id"])
@pytest.mark.parametrize("kept_under", [(FOUND_ID,), (TV_ID, FOUND_ID)], ids=["one", "both"])
async def test_drop_through_either_id_removes_the_permission(
    home: Home,  # noqa: F811
    kept_under: tuple[str, ...],
    removed_by: str,
) -> None:
    for tv_id in kept_under:
        home.keep(tv_id)
    home.start()
    await home.driver.connect()
    # The search shows the TV at the address of this PC under both.
    assert home.setup.phone is not None
    home.setup.phone.is_this_tv = lambda tv_id: tv_id in (TV_ID, FOUND_ID)
    assert await home.drop(FIRST, removed_by) == "ok"
    assert slots(home) == []
    assert not home.driver.connected
    assert home.driver.permission_needed
    await home.close()
    home.start()
    assert home.setup.phone is not None
    assert home.setup.phone.choose() is None
    assert home.driver.permission_needed


async def test_drop_of_this_tv_leaves_the_permission_of_another(home: Home) -> None:  # noqa: F811
    home.keep(FOUND_ID)
    home.keep(OTHER_ID, "synthetic-device-0002")
    home.start()
    assert await home.drop() == "ok"
    assert slots(home) == [f"samsung-phone:{OTHER_ID}"]


@pytest.mark.parametrize(("token", "code"), [(LONGEST, "ok"), (TOO_LONG, "sealed_invalid")])
async def test_the_first_delivery_takes_a_token_up_to_the_contract(
    home: Home,  # noqa: F811
    token: str,
    code: str,
) -> None:
    home.start()
    assert await home.deliver(token=token) == code


@pytest.mark.parametrize(("token", "fits"), [(LONGEST, True), (TOO_LONG, False)])
async def test_the_token_the_tv_answers_in_the_proof_is_bounded(
    home: Home,  # noqa: F811
    token: str,
    fits: bool,
    caplog: pytest.LogCaptureFixture,
) -> None:
    silence_noisy_loggers()
    caplog.set_level(logging.DEBUG)
    home.tv.hands_out = token
    home.start()
    assert await home.deliver() == "ok"
    kept = home.kept()
    assert kept is not None
    assert kept.permission.token == (token if fits else home.permission().token)
    assert token not in caplog.text


@pytest.mark.parametrize(("token", "fits"), [(LONGEST, True), (TOO_LONG, False)])
async def test_the_token_the_tv_renews_in_use_is_bounded(
    home: Home,  # noqa: F811
    token: str,
    fits: bool,
    caplog: pytest.LogCaptureFixture,
) -> None:
    silence_noisy_loggers()
    caplog.set_level(logging.DEBUG)
    home.keep()
    home.tv.hands_out = token
    home.start()
    await home.driver.connect()
    kept = home.kept()
    assert kept is not None
    assert kept.permission.token == (token if fits else home.permission().token)
    assert token not in caplog.text


@pytest.mark.parametrize(("token", "fits"), [(LONGEST, True), (TOO_LONG, False)])
def test_a_stored_entry_is_read_only_with_a_token_of_the_contract(
    home: Home,  # noqa: F811
    token: str,
    fits: bool,
) -> None:
    home.keep()
    entry = home.store.get(f"samsung-phone:{TV_ID}")
    assert entry is not None
    home.store.set(f"samsung-phone:{TV_ID}", json.dumps(json.loads(entry) | {"token": token}))
    found = find_phone_permission(home.store, (TV_ID,), (DEVICE,))
    assert (found is not None) is fits
