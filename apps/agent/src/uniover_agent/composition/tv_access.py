"""Puts together the delivery of the phone's permission (`tv.access.*`) for the TV of this PC."""

from functools import partial

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_access_begins import AccessBegins
from uniover_agent.adapters.tv_access_seal import SealKey
from uniover_agent.adapters.tv_access_window import AccessCodeWindow
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory
from uniover_agent.core.tv.access import ACCESS_CAPABILITY, AccessTv, CodeWindow, TvAccess
from uniover_agent.ports import Clock, Transport


def build_tv_access(  # noqa: PLR0913, PLR0917 - what the delivery talks to
    settings: Settings,
    agent_id: str,
    tv: AccessTv,
    window: CodeWindow,
    transport: Transport,
    envelopes: EnvelopeFactory,
    clock: Clock,
) -> TvAccess:
    runtime = installation_base() / "runtime"
    begins = AccessBegins(runtime, settings.tv_access_begins_per_hour, clock.monotonic)
    new_key = partial(SealKey, agent_id)
    return TvAccess(tv, window, new_key, begins.take, transport, envelopes, clock.monotonic)


def attach_tv_access(setup: TvSetup, settings: Settings, clock: Clock) -> None:
    """Adds `tv.access.*` to a Samsung. The capability leaves only once the API lists it."""
    if setup.phone is None or not settings.agent_id:
        return
    window = AccessCodeWindow()
    access = build_tv_access(
        settings,
        settings.agent_id,
        setup.phone,
        window,
        setup.transport,
        setup.envelopes,
        clock,
    )
    handlers = access.handlers()
    setup.handlers.update(handlers)
    # The window and the TV take seconds: the keys do not wait behind them.
    setup.background_commands.update(handlers)
    setup.capabilities.append(ACCESS_CAPABILITY)
    setup.closers.append(window.aclose)
    setup.connection_lost = access.connection_lost
