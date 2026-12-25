"""What a command waits for before it leaves the PC, counted in requests and in waits asked for."""

import asyncio
import json
from typing import Any, cast

import httpx
import websocket

from uniover_agent.adapters.tv_roku import RokuDriver
from uniover_agent.adapters.tv_samsung_messages import SAMSUNG_TEXT_SLICE_SECONDS
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs

DEVICE_INFO = b"<device-info><serial-number>S1</serial-number></device-info>"
ACTIVE = b'<active-app><app id="837">YouTube</app></active-app>'


async def test_a_roku_is_asked_who_it_is_and_what_it_shows_together() -> None:
    asked: list[str] = []
    app_asked = asyncio.Event()
    together: list[bool] = []

    async def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.path)
        if request.url.path == "/query/active-app":
            app_asked.set()
            return httpx.Response(200, content=ACTIVE)
        # Asked one after the other, the second question never comes while this one waits.
        try:
            await asyncio.wait_for(app_asked.wait(), 1)
        except TimeoutError:
            together.append(False)
        else:
            together.append(True)
        return httpx.Response(200, content=DEVICE_INFO)

    apps: list[str] = []
    driver = RokuDriver("roku", transport=httpx.MockTransport(answer))
    driver.on_app(apps.append)
    await driver.connect()
    assert together == [True]
    assert apps == ["837"]
    assert sorted(asked) == ["/query/active-app", "/query/device-info"]


class QuietTv:
    """The socket of a TV with its keyboard open: reading when it said nothing waits to the end."""

    def __init__(self, *notices: dict[str, Any]) -> None:
        self.incoming = [json.dumps(notice) for notice in notices]
        self.waited = 0.0
        self.waited_before_text: float | None = None
        self._timeout = 0.0

    def settimeout(self, seconds: float) -> None:
        self._timeout = seconds

    def recv(self) -> str:
        if not self.incoming:
            self.waited += self._timeout
            raise websocket.WebSocketTimeoutException
        return self.incoming.pop(0)

    def send(self, payload: str) -> None:
        if json.loads(payload)["params"].get("TypeOfRemote") == "SendInputString":
            self.waited_before_text = self.waited


def test_a_samsung_text_does_not_wait_for_news_of_the_keyboard_before_it_leaves() -> None:
    tv = QuietTv({"event": "ms.remote.imeStart"})
    client = _SamsungTvWs("tv", token="t", port=8002, timeout=1, name="UniOver", key_press_delay=0)
    client.connection = cast(websocket.WebSocket, tv)
    assert client.send_text("oi") == "sent"
    assert tv.waited_before_text is not None
    assert tv.waited_before_text < SAMSUNG_TEXT_SLICE_SECONDS / 10
    # What the TV says about the text is still waited for.
    assert tv.waited >= SAMSUNG_TEXT_SLICE_SECONDS
