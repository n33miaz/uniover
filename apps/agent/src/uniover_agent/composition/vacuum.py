"""Puts together the robot vacuum of this PC (`vacuum.*`): the vault, the robot and the window."""

import logging
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from functools import partial

from uniover_agent.adapters.tv_access_window import AccessCodeWindow, robot_code_dialog
from uniover_agent.adapters.vacuum_seal import SealKey
from uniover_agent.adapters.vacuum_tuya import TuyaVacuum
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeGate, Handler
from uniover_agent.core.vacuum_keys import (
    VACUUM_CAPABILITY,
    VacuumEnvelopes,
    VacuumKeys,
    VacuumVault,
)
from uniover_agent.ports import Clock, SecretStore, Transport

_log = logging.getLogger(__name__)


async def _nothing_to_close() -> None:
    return None


@dataclass(frozen=True, slots=True)
class VacuumSetup:
    """With `vacuum_control` off only the vault is left: its keys still leave the log that goes to
    the API, and are erased when the credential is refused."""

    vault: VacuumVault
    handlers: Mapping[str, Handler] = field(default_factory=dict[str, Handler])
    capabilities: tuple[str, ...] = ()
    connection_lost: Callable[[], None] = lambda: None
    connection_fell: Callable[[], None] = lambda: None
    aclose: Callable[[], Awaitable[None]] = _nothing_to_close

    def take_over(self) -> None:
        """This process owns the vault now. Before, in a handover, the other one may be between the
        two writes of a key, and the line that it has just written would be erased."""
        # Its own lines: what goes are the entries of another agent id.
        _erase_others(self.vault, self.vault.ids)

    def known_secrets(self) -> list[str]:
        return self.vault.secrets()

    def forget_all(self) -> None:
        """The credential was refused: this PC is of nobody."""
        _erase_others(self.vault, lambda: [])


def build_vacuum(  # noqa: PLR0913, PLR0917 - what the robot talks to
    settings: Settings,
    agent_id: str,
    secrets: SecretStore,
    transport: Transport,
    gate: EnvelopeGate,
    clock: Clock,
) -> VacuumSetup:
    vault = VacuumVault(secrets, agent_id)
    if not settings.vacuum_control:
        return VacuumSetup(vault)
    window = AccessCodeWindow(build=robot_code_dialog)
    keys = VacuumKeys(
        vault,
        TuyaVacuum(),
        window,
        partial(SealKey, agent_id),
        transport,
        VacuumEnvelopes(agent_id, gate, clock),
        clock.monotonic,
    )
    return VacuumSetup(
        vault,
        keys.handlers(),
        (VACUUM_CAPABILITY,),
        keys.connection_lost,
        keys.connection_fell,
        window.aclose,
    )


def _erase_others(vault: VacuumVault, allowed: Callable[[], list[str]]) -> None:
    """A vault that fails stops nothing: the next start tries again."""
    try:
        vault.retain(allowed())
    except Exception as exc:  # its text could carry what is private
        _log.warning("não consegui apagar chaves de robô do cofre (%s)", type(exc).__name__)
