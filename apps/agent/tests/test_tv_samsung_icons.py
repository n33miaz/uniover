"""The icons of a Samsung TV: how they are sent, kept, asked again and told in the log."""

import asyncio
import base64
import logging
import socket
import threading
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import tv_icon_files, tv_samsung_messages
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_icon_files import TvIconFiles
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import build_tv
from uniover_agent.config import Settings
from uniover_agent.core import AppEntry, Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.domain import TvState
from uniover_agent.core.envelopes import serialized_size
from uniover_agent.core.tv import samsung_icons
from uniover_agent.core.tv.apps import AppsMemory
from uniover_agent.core.tv.icons import MAX_ENVELOPE_BYTES
from uniover_agent.core.tv.samsung_apps import SamsungTvApps
from uniover_agent.ports import AppIcon

from .support import AGENT_ID
from .support_icons import png_bytes
from .support_tv_samsung import FakeSamsungClient, factory, power_on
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


async def test_a_refresh_without_an_icon_keeps_the_known_one() -> None:
    icon = png()
    transport = FakeTransport()
    memory = AppsMemory(icons={"samsung.app.id1": icon})
    apps = SamsungTvApps(Awake(), Listing("2", "1"), transport, envelopes(), memory=memory)
    await apps.publish(await apps.refresh())
    assert sent_icons(transport) == [{"samsung.app.id1": icon.data}]
    assert [app.label for app in apps.cache or []] == ["App 1", "App 2"]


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


def answering(*replies: list[bytes]) -> Callable[[socket.socket], None]:
    """A TV that says `replies[n]` when the request number n reaches it."""

    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED)
        for reply in replies:
            assert connection.recv(4096)
            connection.sendall(b"".join(reply))

    return talk


def test_an_icon_nobody_asked_for_is_not_kept(tv: Tv) -> None:
    tv.after_handshake = answering([answer("noise", "/9.png"), answer("first", "/1.png")], [])
    client = tv.client()
    client.open()
    assert client.app_icon("/1.png") == "first"
    assert client.app_icon("/9.png") is None


def test_an_icon_that_is_not_ascii_is_refused(tv: Tv) -> None:
    tv.after_handshake = answering([answer("\u00e9" * 100, "/1.png")])
    client = tv.client()
    client.open()
    assert client.app_icon("/1.png") is None


@pytest.mark.parametrize("named", [True, False])
def test_an_answer_without_an_image_says_there_is_no_icon(tv: Tv, named: bool) -> None:
    data = {"iconPath": "/1.png"} if named else {}
    tv.after_handshake = answering([event("ed.apps.icon", data=data)])
    client = tv.client()
    client.open()
    assert client.app_icon("/1.png") == ""


def test_late_icons_nobody_asks_again_make_room_for_new_ones(
    tv: Tv, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tv_samsung_messages, "SAMSUNG_ICON_SECONDS", 0.2)
    monkeypatch.setattr(tv_samsung_messages, "SAMSUNG_ICON_CACHE_MAX_BYTES", 10)
    tv.after_handshake = answering(
        [answer("zero", "/0.png")],
        [],
        [answer("a" * 8, "/1.png"), answer("b", "/2.png")],
        [answer("c" * 8, "/3.png")],
    )
    client = tv.client()
    client.open()
    assert client.app_icon("/0.png") == "zero"
    assert client.app_icon("/1.png") is None
    assert client.app_icon("/2.png") == "b"
    assert client.app_icon("/3.png") == "c" * 8


def test_repeated_lists_and_late_answers_do_not_stop_the_icons(
    tv: Tv, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tv_samsung_messages, "SAMSUNG_ICON_SECONDS", 0.2)
    tv.after_handshake = answering(
        [answer("zero", "/0.png")],
        [],
        [answer("late", "/1.png"), answer("second", "/2.png")],
        [answer("again", "/1.png")],
    )
    client = tv.client()
    client.open()
    assert client.app_icon("/0.png") == "zero"
    assert client.app_icon("/1.png") is None
    client.icon_catalog(())  # a list by REST has no icons
    client.icon_catalog(["/1.png", "/2.png"])
    assert client.app_icon("/2.png") == "second"
    assert client.app_icon("/1.png") == "again"


async def test_a_list_by_rest_empties_the_catalog_until_the_next_list_of_the_channel() -> None:
    client = FakeSamsungClient()
    driver = SamsungTvDriver(
        "192.168.0.11",
        "t",
        "U",
        factory=factory(client),
        fetch_power=power_on,
        rest_transport=httpx.MockTransport(lambda _request: httpx.Response(404)),
    )
    await driver.connect()
    client.apps = []
    await driver.app_list()
    client.apps = [{"appId": "1", "name": "App 1", "icon": "/1.png"}]
    await driver.app_list()
    assert client.catalogs == [set(), {"/1.png"}]
    await driver.aclose()


def test_outstanding_icon_paths_are_bounded(tv: Tv) -> None:
    client = tv.client()
    for n in range(100):
        client._remember_icon_request(f"/{n}.png")
    assert len(client._icon_paths) <= 64


def test_icon_cache_has_an_aggregate_byte_limit(tv: Tv) -> None:
    client = tv.client()
    for n in range(3):
        client._remember_icon_request(f"/{n}.png")
        client._note_icon({"iconPath": f"/{n}.png", "imageBase64": "a" * 2_000_000})
    assert sum(len(image) for image in client._icons.values()) <= (
        tv_samsung_messages.SAMSUNG_ICON_CACHE_MAX_BYTES
    )


def test_removed_catalog_paths_do_not_keep_late_icons(tv: Tv) -> None:
    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED)
        time.sleep(0.05)
        connection.sendall(answer("late", "/1.png"))

    tv.after_handshake = talk
    client = tv.client()
    client.open()
    client.icon_catalog(["/2.png"])
    assert client.app_icon("/1.png") is None
    assert "/1.png" not in client._icons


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


# --- the background pass --------------------------------------------------------------------------


class Source(Listing):
    """A TV with a channel: lists apps with a path, and answers for the icons it was given."""

    def __init__(self, *app_ids: str) -> None:
        super().__init__(*app_ids)
        for item in self.items:
            item["icon"] = f"/{item['appId']}.png"
        self.connected = True
        self.apps_by_rest = False
        self.icons: dict[str, str] = {}
        self.asked: list[str] = []
        self.on_ask: Callable[[], None] = lambda: None

    async def app_icon(self, icon_path: str) -> str | None:
        self.asked.append(icon_path)
        self.on_ask()
        await asyncio.sleep(0)
        return self.icons.get(icon_path)

    def gives(self, app_id: str, data: bytes) -> None:
        self.icons[f"/{app_id}.png"] = base64.b64encode(data).decode()


class Bench:
    def __init__(self, source: Source, folder: Path) -> None:
        self.source = source
        self.transport = FakeTransport()
        self.apps = SamsungTvApps(
            Awake(),
            source,
            self.transport,
            envelopes(),
            icon_source=source,
            icon_files=TvIconFiles(folder, "samsung"),
        )
        assert self.apps.icons is not None
        self.icons = self.apps.icons

    async def list(self) -> None:
        await self.apps.publish(await self.apps.refresh())

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        task = asyncio.create_task(self.icons.run())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def until(condition: Callable[[], bool]) -> None:
    for _ in range(1000):
        if condition():
            return
        await asyncio.sleep(0.005)
    raise AssertionError("it did not happen in time")


def package(app_id: str) -> str:
    return f"samsung.app.id{app_id}"


async def test_icons_survive_a_restart_even_when_the_list_comes_by_rest(tmp_path: Path) -> None:
    source = Source("1")
    source.gives("1", png().data)
    before = Bench(source, tmp_path)
    async with before.running():
        await before.list()
        await until(lambda: any(tmp_path.glob("*.icon")))

    def respond(request: httpx.Request) -> httpx.Response:
        found = request.url.path.endswith("/1")
        return httpx.Response(200, json={"name": "App 1"}) if found else httpx.Response(404)

    driver = SamsungTvDriver(
        "192.168.0.11",
        "t",
        "U",
        factory=factory(FakeSamsungClient()),
        fetch_power=power_on,
        app_ids=("1",),
        rest_transport=httpx.MockTransport(respond),
    )
    transport = FakeTransport()
    files = TvIconFiles(tmp_path, "samsung")
    after = SamsungTvApps(
        Awake(), driver, transport, envelopes(), icon_source=driver, icon_files=files
    )
    await after.publish(await after.refresh())
    assert driver.apps_by_rest
    assert sent_icons(transport) == [{package("1"): png().data}]


async def test_a_missing_icon_is_skipped_and_only_it_is_asked_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(samsung_icons, "ICON_RETRY_SECONDS", (0.01, 0.02))
    source = Source(*"123456")
    for app_id in "56":  # four in a row do not come
        source.gives(app_id, png().data)
    bench = Bench(source, tmp_path)
    async with bench.running():
        await bench.list()
        await until(lambda: len(source.asked) >= 14)
        assert source.asked[:6] == [f"/{n}.png" for n in range(1, 7)]
        assert set(source.asked[6:]) == {f"/{n}.png" for n in range(1, 5)}
        for app_id in "1234":
            source.gives(app_id, png(side=8).data)
        await until(lambda: len(list(tmp_path.glob("*.icon"))) == 6)
        asked = len(source.asked)
        await asyncio.sleep(0.1)
        assert len(source.asked) == asked  # nothing else is missing
    assert set().union(*sent_icons(bench.transport)) == {package(n) for n in "123456"}


async def test_a_known_icon_that_does_not_come_is_not_asked_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(samsung_icons, "ICON_RETRY_SECONDS", (0.01,))
    TvIconFiles(tmp_path, "samsung").store("1", png())
    source = Source("1", "2")
    bench = Bench(source, tmp_path)
    async with bench.running():
        await bench.list()
        await until(lambda: len(source.asked) >= 5)
    assert source.asked.count("/1.png") == 1


async def test_the_pauses_grow(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert list(samsung_icons.ICON_RETRY_SECONDS) == sorted(samsung_icons.ICON_RETRY_SECONDS)
    pauses: list[float | None] = []

    def timeout(seconds: float | None) -> asyncio.Timeout:
        pauses.append(seconds)
        return asyncio.Timeout(None if seconds is None else asyncio.get_running_loop().time())

    bench = Bench(Source("1"), tmp_path)
    monkeypatch.setattr(asyncio, "timeout", timeout)
    async with bench.running():
        await bench.list()
        await until(lambda: len(pauses) >= 7)
    assert pauses[1:7] == [30.0, 120.0, 600.0, 3600.0, 3600.0, 3600.0]


async def test_a_closed_channel_waits_for_the_next_session(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    source = Source("1", "2")
    source.gives("2", png().data)

    def hang_up() -> None:
        source.connected = False

    source.on_ask = hang_up
    bench = Bench(source, tmp_path)
    with caplog.at_level(logging.INFO):
        async with bench.running():
            await bench.list()
            await until(lambda: source.asked == ["/1.png"] and bench.icons._due)
            bench.icons.on_state(TvState("off", None, None, "disconnected"))
            await asyncio.sleep(0.02)
            assert source.asked == ["/1.png"]
            source.on_ask = lambda: None
            source.connected = True
            bench.icons.on_state(TvState("on", None, None, "hot"))
            await until(lambda: bench.icons._round == 1)
    assert sent_icons(bench.transport) == [{package("2"): png().data}]
    assert caplog.text.count("ícones da TV Samsung: lista") == 1


async def test_a_newer_list_replaces_the_pass_under_way(tmp_path: Path) -> None:
    source = Source("1", "2")
    bench = Bench(source, tmp_path)

    def newer() -> None:
        source.on_ask = lambda: None
        bench.icons.listed({package("2"): "/2.png"})

    source.on_ask = newer
    async with bench.running():
        await bench.list()
        await until(lambda: bench.icons._round == 1)
    assert source.asked == ["/1.png", "/2.png"]


async def test_an_icon_that_changed_replaces_the_kept_one(tmp_path: Path) -> None:
    source = Source("1")
    source.gives("1", png().data)
    bench = Bench(source, tmp_path)
    async with bench.running():
        for side in (4, 8, 8):
            source.gives("1", png(side=side).data)
            await bench.list()
            await until(lambda: bench.icons._round == 1)
    new = png(side=8).data
    assert [icons[package("1")] for icons in sent_icons(bench.transport)][-2:] == [new, new]
    assert TvIconFiles(tmp_path, "samsung").load("1") == new


async def test_a_failure_does_not_end_the_task(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(samsung_icons, "ICON_RETRY_SECONDS", (0.01,))
    source = Source("1")
    source.gives("1", png().data)

    def fail() -> None:
        source.on_ask = lambda: None
        raise RuntimeError

    source.on_ask = fail
    bench = Bench(source, tmp_path)
    async with bench.running():
        await bench.list()
        await until(lambda: bool(sent_icons(bench.transport)))
    assert "falha ao obter os ícones da TV Samsung" in caplog.text


async def test_one_line_tells_what_happened_to_the_icons(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    source = Source(*"12345")
    TvIconFiles(tmp_path, "samsung").store("2", png())
    source.gives("1", png(1000).data)
    source.gives("3", png(40_000).data)
    source.gives("4", b"GIF89a")
    source.icons["/5.png"] = "not base64!"
    bench = Bench(source, tmp_path)
    with caplog.at_level(logging.INFO):
        await bench.list()
        await bench.icons._pass()
    (line,) = [r.getMessage() for r in caplog.records if "ícones da TV Samsung" in r.getMessage()]
    assert line == (
        "ícones da TV Samsung: lista por canal do controle, 5 apps, 5 pedidos, 1 recebidos, "
        "1 reaproveitados do disco; recusados: 1 sem resposta, 1 grandes demais, "
        "2 de outro formato; bytes: menor 6, mediana 1000, maior 40000"
    )


async def test_the_line_of_a_list_by_rest_says_so(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    source = Source("1")
    del source.items[0]["icon"]
    source.apps_by_rest = True
    bench = Bench(source, tmp_path)
    with caplog.at_level(logging.INFO):
        await bench.list()
        await bench.icons._pass()
    assert "lista por REST, 1 apps, 0 pedidos" in caplog.text


# --- the files ------------------------------------------------------------------------------------


def test_the_kept_icons_are_bounded_and_leave_the_other_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tv_icon_files, "MAX_ICON_FILES", 3)
    other = tmp_path / "com.app-1.r4.png"
    other.write_bytes(b"x")
    files = TvIconFiles(tmp_path, "samsung")
    for n in range(5):
        files.store(f"../{n}", png())
        time.sleep(0.01)
    assert [files.load(f"../{n}") is not None for n in range(5)] == [False, False, True, True, True]
    assert TvIconFiles(tmp_path, "other").load("../4") is None
    assert len(list(tmp_path.iterdir())) == 4
    assert other.exists()


def test_a_folder_that_cannot_be_used_is_only_logged(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    blocked = tmp_path / "file"
    blocked.write_bytes(b"x")
    files = TvIconFiles(blocked, "samsung")
    files.store("1", png())
    assert "não foi possível guardar o ícone" in caplog.text


async def test_a_damaged_file_is_not_published(tmp_path: Path) -> None:
    files = TvIconFiles(tmp_path, "samsung")
    files.store("1", AppIcon("image/png", b"damaged"))
    bench = Bench(Source("1"), tmp_path)
    await bench.list()
    assert [message["type"] for message in bench.transport.sent] == ["tv.apps.v1"]


# --- the whole agent side -------------------------------------------------------------------------


async def test_the_samsung_setup_asks_for_the_icons_after_the_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = FakeSamsungClient()
    client.apps = [{"appId": "1", "name": "App 1", "icon": "/1.png"}]
    client.icons["/1.png"] = base64.b64encode(png().data).decode()
    remote = SamsungTvDriver(
        "192.168.0.11", "t", "UniOver", factory=factory(client), fetch_power=power_on
    )
    monkeypatch.setattr(tv_module, "SamsungTvDriver", lambda *_args, **_kwargs: remote)
    secrets = FakeSecretStore()
    secrets.set(samsung_token_name("sala"), "t")
    settings = Settings(
        tv_kind="samsung", tv_host="192.168.0.11", tv_name="sala", icons_dir=str(tmp_path)
    )
    transport = FakeTransport()
    setup = build_tv(settings, FakeClock(), transport, envelopes(), secrets)
    assert setup is not None
    tasks = [asyncio.create_task(job()) for job in setup.background]
    refresh = setup.handlers["tv.apps.refresh.v1"]
    assert (await refresh(Command(REQUEST_ID, "tv.apps.refresh.v1", {}))).status == ResultStatus.OK
    await until(lambda: any(tmp_path.glob("tv-samsung-*.icon")))
    assert sent_icons(transport)[-1] == {package("1"): png().data}
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await setup.manager.aclose()


# --- the cache is changed from the event loop while the icon thread uses it -----------------------


def meanwhile(change: Callable[[], None]) -> threading.Thread:
    """Runs `change` in another thread: to its end if nothing holds it back."""
    other = threading.Thread(target=change, daemon=True)
    other.start()
    other.join(0.2)
    return other


def test_a_new_list_waits_for_the_icon_being_kept(tv: Tv, monkeypatch: pytest.MonkeyPatch) -> None:
    client = tv.client()
    client._remember_icon_request("/1.png")
    valid = client._valid_icon_reply
    others: list[threading.Thread] = []

    def and_the_list_changes(path: str, now: float, asked: bool = False) -> bool:
        accepted = valid(path, now, asked)
        others.append(meanwhile(lambda: client.icon_catalog(())))
        return accepted

    monkeypatch.setattr(client, "_valid_icon_reply", and_the_list_changes)
    client._note_icon({"iconPath": "/1.png", "imageBase64": "aaaa"})
    others[0].join(5)
    assert client._icons == {}
    assert client._icon_cache_bytes == 0


def test_a_new_list_waits_for_the_requests_being_read(tv: Tv) -> None:
    client = tv.client()
    others: list[threading.Thread] = []

    class Requests(dict[str, float]):
        def items(self) -> Any:
            for item in super().items():
                if not others:
                    others.append(meanwhile(lambda: client.icon_catalog(())))
                yield item

    client._icon_requests = Requests()
    client._remember_icon_request("/1.png")
    client._remember_icon_request("/2.png")
    others[0].join(5)
    assert client._icon_requests == {}
    assert client._icon_paths == set()


def test_an_icon_evicted_from_the_cache_is_no_longer_asked_for(
    tv: Tv, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tv_samsung_messages, "SAMSUNG_ICON_CACHE_MAX_BYTES", 6)
    client = tv.client()
    for path in ("/1.png", "/2.png"):
        client._remember_icon_request(path)
        client._note_icon({"iconPath": path, "imageBase64": "aaaa"})
    assert list(client._icons) == ["/2.png"]
    assert "/1.png" not in client._icon_paths
    assert "/1.png" not in client._icon_requests
