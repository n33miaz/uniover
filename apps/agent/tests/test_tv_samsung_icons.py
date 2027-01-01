"""The icons of a Samsung TV: how they are sent, kept, asked again and told in the log."""

import base64
import socket
import threading
import time
from collections.abc import Iterator
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import AppEntry, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.envelopes import serialized_size
from uniover_agent.core.tv.apps import AppsMemory
from uniover_agent.core.tv.icons import MAX_ENVELOPE_BYTES
from uniover_agent.core.tv.samsung_apps import SamsungTvApps
from uniover_agent.ports import AppIcon

from .support import AGENT_ID
from .support_icons import png_bytes
from .test_tv_samsung_limits import CONNECTED, Tv, event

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


# --- the channel: whose answer it is, and who goes first ------------------------------------------


@pytest.fixture
def tv() -> Iterator[Tv]:
    tv = Tv()
    yield tv
    tv.close()


def answer(image: str, path: str | None = None) -> bytes:
    data = {"imageBase64": image} | ({"iconPath": path} if path else {})
    return event("ed.apps.icon", data=data)


@pytest.mark.parametrize("named", [True, False])
def test_a_late_answer_is_not_the_icon_of_the_next_app(tv: Tv, named: bool) -> None:
    late = threading.Event()

    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED)
        assert late.wait(5)
        time.sleep(0.1)
        connection.sendall(answer("first", "/1.png" if named else None))
        time.sleep(0.1)
        connection.sendall(answer("second", "/2.png" if named else None))

    tv.after_handshake = talk
    client = tv.client()
    client.open()
    assert client.app_icon("/1.png") is None
    late.set()
    client.timeout = 2
    assert client.app_icon("/2.png") == "second"


def test_a_late_icon_does_not_hide_the_app_list(tv: Tv) -> None:
    listed = {"data": [{"appId": "1", "name": "App", "icon": "/1.png"}]}

    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED + answer("late") + event("ed.installedApp.get", data=listed))

    tv.after_handshake = talk
    client = tv.client()
    client.open()
    assert [app["appId"] for app in client.app_list() or []] == ["1"]


def test_an_icon_that_does_not_come_never_delays_a_text(tv: Tv) -> None:
    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED + event("ms.remote.imeStart"))

    tv.after_handshake = talk
    client = tv.client()
    client.open()
    assert client.connection is not None
    client.timeout = 5
    client.connection.settimeout(5)
    asking = threading.Thread(target=client.app_icon, args=("/1.png",))
    asking.start()
    time.sleep(0.2)
    began = time.monotonic()
    assert client.send_text("oi") == "sent"
    assert time.monotonic() - began < 0.5
    asking.join(10)


def test_a_closed_channel_is_not_opened_for_an_icon(
    tv: Tv, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = tv.client()
    opened: list[bool] = []
    monkeypatch.setattr(client, "open", lambda: opened.append(True))
    assert client.app_icon("/1.png") is None
    assert opened == []
