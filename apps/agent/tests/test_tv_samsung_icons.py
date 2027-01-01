"""The icons of a Samsung TV: how they are sent, kept, asked again and told in the log."""

import base64
from typing import Any

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import AppEntry, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.envelopes import serialized_size
from uniover_agent.core.tv.apps import AppsMemory
from uniover_agent.core.tv.icons import MAX_ENVELOPE_BYTES
from uniover_agent.core.tv.samsung_apps import SamsungTvApps
from uniover_agent.ports import AppIcon

from .support import AGENT_ID
from .support_icons import png_bytes

REQUEST_ID = "0192f1e4-0000-7000-8000-000000000001"


class Awake:
    async def wake(self) -> None: ...


class Listing:
    """A TV that lists its apps and says nothing of their icons."""

    def __init__(self, *app_ids: str) -> None:
        self.items: list[dict[str, Any]] = [{"appId": i, "name": f"App {i}"} for i in app_ids]

    async def app_list(self) -> list[dict[str, Any]] | None:
        return [dict(item) for item in self.items]

    async def run_app(self, app_id: str) -> None: ...


def envelopes() -> EnvelopeFactory:
    return EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())


def png(weight: int = 0, side: int = 4) -> AppIcon:
    return AppIcon("image/png", png_bytes(side, side, pad_to=weight))


def sent_icons(transport: FakeTransport) -> list[dict[str, bytes]]:
    """The icons of each `tv.apps.v2`, by package."""
    return [
        {
            app["package"]: base64.b64decode(app["icon"]["data"])
            for app in message["body"]["apps"]
            if "icon" in app
        }
        for message in transport.sent
        if message["type"] == "tv.apps.v2"
    ]


async def test_icons_above_the_message_limit_go_in_several_messages() -> None:
    listed = [AppEntry(f"app.number{n}", f"App {n}") for n in range(6)]
    icons = {app.package: png(20_000) for app in listed}
    transport = FakeTransport()
    memory = AppsMemory(listed=listed, icons=dict(icons))
    apps = SamsungTvApps(Awake(), Listing(), transport, envelopes(), memory=memory)
    await apps.publish(listed)
    assert len(transport.sent) > 1
    for message in transport.sent:
        assert serialized_size(message) <= MAX_ENVELOPE_BYTES
        assert [app["package"] for app in message["body"]["apps"]] == [a.package for a in listed]
    received = {package: data for part in sent_icons(transport) for package, data in part.items()}
    assert received == {package: icon.data for package, icon in icons.items()}
