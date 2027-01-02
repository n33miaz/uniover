"""A vault that fails halfway never costs the permission that a Samsung TV gave.

No test opens the real vault, the network or a TV.
"""

import contextlib
from collections.abc import Callable

import pytest

from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.adapters.tv_samsung import SAMSUNG_CLIENT_NAME, SamsungTvDriver
from uniover_agent.composition.samsung_tokens import (
    samsung_certificate,
    save_samsung_token,
    select_samsung_token,
)
from uniover_agent.core.tv.prompt_lease import PromptGuard

from .support_tv_samsung import FakeSamsungClient, factory, power_on


class FailingStore(FakeSecretStore):
    """A vault that refuses to write some of its entries."""

    def __init__(self) -> None:
        super().__init__()
        self.refuses: Callable[[str], bool] = lambda _name: False

    def set(self, name: str, value: str) -> None:
        if self.refuses(name):
            raise OSError("vault")
        super().set(name, value)


def paired() -> FailingStore:
    store = FailingStore()
    save_samsung_token(store, "tv", ("id",), "token-a", "cert-a")
    return store


@pytest.mark.parametrize("failing", ["samsung:tv", "samsung-cert:tv", "samsung-cert:tv@id"])
@pytest.mark.parametrize("token", ["token-a", "token-b"])
def test_a_failed_save_leaves_a_whole_pair(failing: str, token: str) -> None:
    store = paired()
    fails = [failing]
    store.refuses = lambda name: name in fails and bool(fails.pop())
    with contextlib.suppress(OSError):  # the same token is not written again
        save_samsung_token(store, "tv", ("id",), token, "cert-b")
    chosen = select_samsung_token(store, "tv", ("id",))[0]
    assert (chosen, samsung_certificate(store, "tv")) in {("token-a", "cert-a"), (token, "cert-b")}


@pytest.mark.parametrize("left", ["samsung-cert:tv", "samsung-cert:tv@id"])
def test_a_token_left_without_its_certificate_comes_back_whole(left: str) -> None:
    store = paired()
    store.delete(left)
    assert select_samsung_token(store, "tv", ("id",)) == ("token-a", True)
    assert samsung_certificate(store, "tv") == "cert-a"


def test_half_a_pair_never_replaces_the_kept_one_of_its_tv() -> None:
    store = paired()
    store.delete("samsung-cert:tv")
    assert select_samsung_token(store, "tv", ("other",)) == (None, False)
    assert select_samsung_token(store, "tv", ("id",)) == ("token-a", True)
    assert samsung_certificate(store, "tv") == "cert-a"


async def test_a_fresh_accept_works_when_the_vault_does_not_save_it() -> None:
    saved: list[str] = []
    broken = True

    def save(token: str) -> None:
        if broken:
            raise OSError("vault")
        saved.append(token)

    async def accepted(_current: str | None, _asked: Callable[[], None]) -> str:
        return "token-b"

    driver = SamsungTvDriver(
        "192.168.0.11",
        "token-a",
        SAMSUNG_CLIENT_NAME,
        factory=factory(FakeSamsungClient(token="token-b")),
        fetch_power=power_on,
        save_token=save,
        permission_needed=True,
        request_token=accepted,
        guard=PromptGuard.at_terminal(),
    )
    await driver.request_permission()
    assert not driver.permission_needed
    broken = False
    await driver.connect()
    # The next session writes what the vault refused.
    assert saved == ["token-b"]
    await driver.disconnect()
