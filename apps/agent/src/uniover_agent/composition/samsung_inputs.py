"""Joins the inputs of a Samsung TV (`tv_samsung_inputs`, off by default) to the TV of the agent."""

import logging
from collections.abc import Callable

from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_inputs import SamsungInputs
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.composition.samsung_tokens import (
    mark_samsung_inputs_refused,
    samsung_identity_of,
    samsung_inputs_slot,
)
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.core.tv.inputs import INPUTS_CAPABILITY
from uniover_agent.ports import SecretStore

_log = logging.getLogger(__name__)


def forget_samsung_inputs_refusal(
    secrets: SecretStore, tv_name: str, identity: tuple[str, ...]
) -> None:
    """A new pairing: the TV may be asked again. The vault failing here never undoes the pairing."""
    try:
        mark_samsung_inputs_refused(secrets, tv_name, identity, False)
    except Exception as exc:
        _log.warning("não consegui apagar a recusa das entradas da TV (%s)", type(exc).__name__)


def attach_samsung_inputs(  # noqa: PLR0913 - what the remote channel of the same TV uses
    setup: TvSetup,
    secrets: SecretStore,
    remote: SamsungTvDriver,
    *,
    host: str,
    tv_name: str,
    client_name: str,
    token: Callable[[], str | None],
    pin: SamsungPin | None,
) -> SamsungInputs:
    """Reads the list when the remote channel opens; the capability waits for a list with items."""

    def announce() -> None:
        for hook in setup.adb_declared:
            hook()

    def listed() -> None:
        if INPUTS_CAPABILITY not in setup.capabilities:
            setup.capabilities.append(INPUTS_CAPABILITY)
            announce()

    def refused() -> None:
        # Out of the `hello` first: a vault that fails must not leave a button that does nothing.
        if INPUTS_CAPABILITY in setup.capabilities:
            setup.capabilities = [c for c in setup.capabilities if c != INPUTS_CAPABILITY]
            announce()
        identity = samsung_identity_of(setup.known.hint, setup.known.mac)
        mark_samsung_inputs_refused(secrets, tv_name, identity, True)

    inputs = SamsungInputs(
        host,
        client_name,
        token=token,
        ready=lambda: remote.connected and remote.permission_granted,
        pin=pin,
        refused=secrets.get(samsung_inputs_slot(tv_name)) is not None,
        on_refused=refused,
        on_listed=listed,
    )
    setup.manager.subscribe(inputs.on_state)
    setup.closers.append(inputs.aclose)
    # The answer of the TV may take seconds: the keys do not wait behind it.
    setup.background_commands |= {"tv.inputs.refresh.v1", "tv.input.select.v1"}
    return inputs
