"""The capabilities of the `hello`, in order, for what the API lists at that moment.

The `hello` of a PC with no TV and no PC control is in `test_tv_search_without_tv.py`.
"""

from dataclasses import replace
from pathlib import Path

from uniover_agent.composition.connection_capabilities import (
    API_LISTED_CAPABILITIES,
    hello_capabilities,
)
from uniover_agent.composition.tv_search import TvSearch
from uniover_agent.config import Settings
from uniover_agent.core.diagnostics import DIAGNOSTICS_CAPABILITY

from .test_pc_direct_composition import build
from .test_startup_delivery import Delivery


async def test_the_hello_follows_what_the_api_lists_each_time_it_is_built(tmp_path: Path) -> None:
    listed = API_LISTED_CAPABILITIES | {DIAGNOSTICS_CAPABILITY}
    api = Delivery(tmp_path, self_care=True, api_features=listed)
    settings = Settings(update_handover=True, net_wake=True)
    tv = TvSearch({}, ("tv.remote", "tv.pair.v1", "tv.select.v1"), frozenset())
    asked: list[str] = []

    def absent() -> bool:
        asked.append("pc.power.hibernate.v1")
        return False

    built = build(settings)
    assert built is not None
    pc = replace(
        built,
        capabilities=["pc.control.v1", "pc.key.v2", "pc.power.hibernate.v1"],
        conditions={"pc.power.hibernate.v1": absent},
    )

    def hello() -> tuple[str, ...]:
        return hello_capabilities(
            settings, api.features, api.delivery, tv=tv, pc=pc, tv_direct=["tv.rtc.v1"]
        )

    assert hello() == (
        "transport.keepalive.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "tv.remote",
        "pc.control.v1",
    )
    # The PC is not asked about what the API would refuse.
    assert asked == []

    await api.features.refresh()
    assert hello() == (
        "transport.keepalive.v1",
        "transport.restart.v1",
        "transport.swap.v1",
        "command.once.v1",
        "agent.handover.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "net.wake.v1",
        "agent.diagnostics.v1",
        "tv.remote",
        "tv.pair.v1",
        "tv.select.v1",
        "pc.control.v1",
        "pc.key.v2",
        "tv.rtc.v1",
    )
    assert asked == ["pc.power.hibernate.v1"]
