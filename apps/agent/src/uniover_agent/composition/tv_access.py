"""Puts together the delivery of the phone's permission (`tv.access.*`) for the TV of this PC."""

from functools import partial

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_access_begins import AccessBegins
from uniover_agent.adapters.tv_access_seal import SealKey
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory
from uniover_agent.core.tv.access import AccessTv, CodeWindow, TvAccess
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
