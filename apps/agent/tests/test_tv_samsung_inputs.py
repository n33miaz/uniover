"""The inputs of a Samsung TV by name, read on the TV's own `com.samsung.tv.mobilebff` channel.

The answers in `fixtures/samsung_inputs` follow the published format of that channel; they were not
recorded on a TV of this project. The TV is a local TLS server with a certificate made here.
"""

import asyncio
import contextlib
import json
import logging
import ssl
import threading
import time
from collections.abc import AsyncIterator, Callable, Iterator
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from websocket import WebSocket
from websockets.exceptions import ConnectionClosed
from websockets.sync.server import ServerConnection, serve

from uniover_agent.adapters import tv_samsung, tv_samsung_channel, tv_samsung_inputs
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import SAMSUNG_TIMEOUT_SECONDS
from uniover_agent.adapters.tv_samsung_inputs import SamsungInputs, _InputsWs, read_sources
from uniover_agent.adapters.tv_samsung_pin import open_samsung_tls
from uniover_agent.adapters.tv_samsung_steps import OpenSteps
from uniover_agent.composition import samsung_inputs as inputs_module
from uniover_agent.composition.samsung_tokens import save_samsung_token, select_samsung_token
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.tv.inputs import INPUTS_CAPABILITY
from uniover_agent.ports import TvUnreachable
from uniover_agent.ports.tv_inputs import INPUT_NAME_MAX, TvInput, TvInputs

from .support import AGENT_ID
from .test_tv_samsung_pin import throwaway_certificate

FIXTURES = Path(__file__).parent / "fixtures" / "samsung_inputs"
HOST = "192.168.0.11"
TV_ID, OTHER_ID = "67247843-5ca9-4fef-9bd4-6226bd0e1bd0", "12ce8c0c-730b-4300-84e7-3ae19e12e536"
TOKEN = "saved-token-123"
REQUEST_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea0"
COMMAND_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1"
REFUSED = "samsung-inputs-refused:tv"
NAMES = ("Sala TV", "Console Azul", "Caixa Verde")
# How long the agent listens to a TV that will say nothing. Every other step has the time limit of
# production: a busy machine may take longer than this to connect or to answer.
SILENCE_SECONDS = 0.4


def fixture(name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    return data


class InputsTv:
    """A TV with the remote channel, always accepted, and the channel of the inputs."""

    def __init__(self, folder: Path, name: str = "tv") -> None:
        self.opening: str | None = "channel-accepted"  # `None`: it says nothing
        self.listing: str | None = "list"
        self.launching: str | None = "launch-ok"
        self.moves = True
        self.release = threading.Event()  # the list waits for it when `holds`
        self.holds = False
        self.asked = threading.Event()
        self.reached = threading.Event()  # the agent knows that the channel of the inputs answered
        self.current: str | None = None
        self.paths: list[str] = []
        self.closed = 0
        self.requests: list[tuple[str, dict[str, Any]]] = []
        self.keys: list[str] = []
        pem, self.certificate = throwaway_certificate(folder, name)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(pem)
        self._server = serve(self._attend, "127.0.0.1", 0, ssl=context)
        self.port: int = self._server.socket.getsockname()[1]
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    @property
    def input_channels(self) -> int:
        return sum("com.samsung.tv.mobilebff" in path for path in self.paths)

    @property
    def launches(self) -> list[dict[str, Any]]:
        return [params for name, params in self.requests if name == "launch.extsource"]

    def answer_to(self, request: str) -> str | None:
        return self.listing if request == "get.extsources" else self.launching

    def _attend(self, connection: ServerConnection) -> None:
        assert connection.request is not None
        path = connection.request.path
        self.paths.append(path)
        with contextlib.suppress(ConnectionClosed):
            if "samsung.remote.control" in path:
                connection.send(json.dumps(fixture("channel-accepted")))
                for message in connection:
                    self.keys.append(json.loads(message)["params"].get("DataOfCmd", ""))
                return
            if self.opening is not None:
                connection.send(json.dumps(fixture(self.opening)))
            for message in connection:
                self._answer(connection, json.loads(message))
        self.closed += 1

    def _answer(self, connection: ServerConnection, message: dict[str, Any]) -> None:
        assert message["method"] == "ms.channel.emit"
        assert message["params"]["event"] == "/sec/tv/appdata/mobilebff"
        assert message["params"]["to"] == "host"
        request = json.loads(message["params"]["data"])
        assert request["version"] == "0.2"
        self.requests.append((request["id"], request["params"]))
        self.asked.set()
        if self.holds:
            assert self.release.wait(5)
        name = self.answer_to(request["id"])
        if request["id"] == "launch.extsource" and self.moves:
            self.current = request["params"]["requestId"]
        if name is None:
            return
        # A notice nobody asked for comes first, as the TV does every few seconds.
        self._emit(connection, {"id": "notify.update", "seqId": "0", "response": {}})
        if name.startswith("channel-"):
            connection.send(json.dumps(fixture(name)))
            return
        answer = fixture(name) | {"seqId": request["seqId"]}
        if self.current is not None and isinstance(answer["response"], list):
            for item in answer["response"]:
                item["currentSource"] = str(item["sourceId"] == self.current).lower()
        self._emit(connection, answer)

    @staticmethod
    def _emit(connection: ServerConnection, data: dict[str, Any]) -> None:
        event = {"event": "/sec/tv/appdata/mobilebff", "from": "host", "data": json.dumps(data)}
        connection.send(json.dumps(event))

    def close(self) -> None:
        self.release.set()
        self._server.shutdown()


@pytest.fixture
def tv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[InputsTv]:
    local = InputsTv(tmp_path)

    def open_local(
        _host: str, port: int, timeout: float | None, steps: OpenSteps | None = None
    ) -> tuple[ssl.SSLSocket, str]:
        assert port == 8002
        return open_samsung_tls("127.0.0.1", local.port, timeout, steps)

    class Client(_InputsWs):
        """Waits less only for what the TV was told not to say."""

        def _await_connect(self, connection: WebSocket, deadline: float) -> None:
            local.reached.set()
            if local.opening is None:
                deadline = time.monotonic() + SILENCE_SECONDS
            super()._await_connect(connection, deadline)

        def request(self, name: str, params: dict[str, Any]) -> dict[str, Any] | None:
            silent = local.answer_to(name) is None
            self.timeout = SILENCE_SECONDS if silent else SAMSUNG_TIMEOUT_SECONDS
            return super().request(name, params)

    monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", open_local)
    monkeypatch.setattr(tv_samsung_inputs, "_InputsWs", Client)
    monkeypatch.setattr(inputs_module, "SamsungInputs", partial(SamsungInputs, confirm_seconds=0.4))
    yield local
    local.close()


class Agent:
    """One start of the agent, composed as in production."""

    def __init__(self, store: FakeSecretStore, *, on: bool = True) -> None:
        self.transport = FakeTransport()
        clock = FakeClock()
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
        config = Settings(tv_kind="samsung", tv_host=HOST, tv_id_hint=TV_ID, tv_samsung_inputs=on)
        setup = build_tv(config, clock, self.transport, envelopes, store)
        assert setup is not None
        self.setup: TvSetup = setup
        self.hellos = 0
        self.setup.adb_declared.append(self._hello)

    def _hello(self) -> None:
        self.hellos += 1

    @property
    def declared(self) -> bool:
        return INPUTS_CAPABILITY in self.setup.capabilities

    async def open(self) -> None:
        """Opens the remote channel and waits for whatever it started."""
        await self.setup.manager.wake()
        await self.settle()

    async def reopen(self) -> None:
        async def nothing() -> None:
            return None

        await self.setup.manager.while_closed(nothing)
        await self.open()

    async def settle(self) -> None:
        reading = [task for task in asyncio.all_tasks() if task.get_name() == "samsung-inputs"]
        if reading:
            await asyncio.wait(reading, timeout=5)

    async def run(self, message_type: str, **body: str) -> tuple[ResultStatus, str]:
        command = Command(COMMAND_ID, message_type, body)
        result = await self.setup.handlers[message_type](command)
        return result.status, result.code

    async def close(self) -> None:
        for closer in self.setup.closers:
            await closer()
        await self.setup.manager.aclose()


Start = Callable[..., Agent]


@pytest.fixture
async def start(isolated_env: Path) -> AsyncIterator[Start]:
    del isolated_env
    agents: list[Agent] = []

    def make(store: FakeSecretStore, *, on: bool = True) -> Agent:
        agents.append(Agent(store, on=on))
        return agents[-1]

    yield make
    for agent in agents:
        await agent.close()


def paired(tv: InputsTv) -> FakeSecretStore:
    store = FakeSecretStore()
    save_samsung_token(store, "tv", (TV_ID,), TOKEN, tv.certificate)
    return store


async def powered_on(_host: str) -> dict[str, Any]:
    return {"device": {"PowerState": "on"}}


async def until(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not condition():  # noqa: ASYNC110 - the change comes from another thread
            await asyncio.sleep(0.01)


# --- What the TV answers --------------------------------------------------------------------------


def test_the_list_is_mapped_by_connector() -> None:
    found = read_sources(fixture("list")["response"])
    assert found is not None
    inputs, sources = found
    assert inputs == TvInputs(
        (
            TvInput("TV", "antenna", None, "Sala TV"),
            TvInput("HDMI1", "hdmi", 1, "Console Azul"),
            TvInput("HDMI3", "hdmi", 3, "Caixa Verde"),
        ),
        "TV",
    )
    assert sources["HDMI3"] == "s/source.layer.hdmi@HDMI3"


def test_a_suffix_and_a_repeated_entry_are_one_input() -> None:
    found = read_sources(fixture("list-with-suffix")["response"])
    assert found is not None
    inputs, sources = found
    assert inputs == TvInputs(
        (
            TvInput("HDMI1", "hdmi", 1, "Console Azul"),
            TvInput("AV", "av", None, None),
            TvInput("DLNA", "other", None, "Outra"),
        ),
        "HDMI1",
    )
    assert sources["HDMI1"] == "s/source.layer.hdmi@HDMI1/1"


def test_the_name_and_the_list_keep_to_the_limits_of_the_contract() -> None:
    entries = [{"sourceId": f"s/x@HDMI{n}", "title": "n" * 90} for n in range(1, 41)]
    entries.insert(0, {"sourceId": "s/x@with space", "title": "out of the contract"})
    found = read_sources(entries)
    assert found is not None
    assert len(found[0].items) == 32
    assert found[0].items[0] == TvInput("HDMI1", "hdmi", 1, "n" * INPUT_NAME_MAX)


@pytest.mark.parametrize("name", ["list-other-shape", "list-unknown-items"])
def test_another_shape_is_not_a_list(name: str) -> None:
    assert read_sources(fixture(name)["response"]) is None


def test_only_the_two_messages_can_be_sent() -> None:
    with pytest.raises(ValueError, match="fora da lista"):
        _InputsWs(HOST).request("set.settings.data", {})


# --- Listing and declaring ------------------------------------------------------------------------


async def test_the_inputs_are_declared_only_after_the_tv_listed_them(
    tv: InputsTv, start: Start, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="uniover_agent")
    agent = start(paired(tv))
    assert not agent.declared
    assert tv.paths == []
    await agent.open()
    assert agent.declared
    assert agent.hellos == 1
    assert tv.input_channels == 1
    assert [name for name, _ in tv.requests] == ["get.extsources"]
    lines = [line for line in caplog.messages if line.startswith("entradas da TV Samsung")]
    assert lines == ["entradas da TV Samsung: 3 (1 antenna, 2 hdmi); a atual veio"]
    assert not any(name in caplog.text for name in (*NAMES, TOKEN, HOST))
    # The remote channel stays the one that was open.
    await agent.run("tv.key.v1", key="VOLUME_UP")
    assert sum("samsung.remote.control" in path for path in tv.paths) == 1


async def test_the_list_reaches_the_api(tv: InputsTv, start: Start) -> None:
    agent = start(paired(tv))
    await agent.open()
    status, _ = await agent.run("tv.inputs.refresh.v1", requestId=REQUEST_ID)
    assert status is ResultStatus.OK
    sent = [m["body"] for m in agent.transport.sent if m["type"] == "tv.inputs.v1"]
    assert [item["id"] for item in sent[0]["inputs"]] == ["TV", "HDMI1", "HDMI3"]
    assert sent[0]["current"] == "TV"
    assert agent.hellos == 1


@pytest.mark.parametrize(
    ("listing", "said"),
    [
        ("list-empty", "nenhuma"),
        ("list-other-shape", "outro formato"),
        ("list-unknown-items", "outro formato"),
    ],
)
async def test_an_empty_list_or_another_shape_declares_nothing(
    tv: InputsTv, start: Start, caplog: pytest.LogCaptureFixture, listing: str, said: str
) -> None:
    caplog.set_level(logging.INFO)
    tv.listing = listing
    store = paired(tv)
    agent = start(store)
    await agent.open()
    assert tv.input_channels == 1
    assert not agent.declared
    assert agent.hellos == 0
    assert store.get(REFUSED) is None
    assert f"entradas da TV Samsung: {said}" in caplog.text


async def test_a_key_goes_out_while_the_list_waits(tv: InputsTv, start: Start) -> None:
    agent = start(paired(tv))
    tv.holds = True
    await agent.setup.manager.wake()
    assert await asyncio.to_thread(tv.asked.wait, 5)
    status, _ = await agent.run("tv.key.v1", key="VOLUME_UP")
    assert status is ResultStatus.OK
    await until(lambda: tv.keys == ["KEY_VOLUP"])
    assert not agent.declared
    tv.release.set()
    await agent.settle()
    assert agent.declared
    # The commands do not hold the queue of the keys either.
    assert {"tv.inputs.refresh.v1", "tv.input.select.v1"} <= agent.setup.background_commands


async def test_off_opens_sends_declares_and_stores_nothing(tv: InputsTv, start: Start) -> None:
    store = paired(tv)
    before = dict(store._data)
    agent = start(store, on=False)
    await agent.open()
    assert agent.setup.manager.snapshot().connection == "hot"
    assert tv.input_channels == 0
    assert not agent.declared
    assert not {"tv.inputs.refresh.v1", "tv.input.select.v1"} & agent.setup.handlers.keys()
    assert not any("inputs" in key for key in store._data.keys() - before.keys())


# --- Never asking for permission ------------------------------------------------------------------


@pytest.mark.parametrize("opening", ["channel-refused", "channel-timed-out", None])
async def test_a_refusal_or_a_permission_request_is_stored_until_a_new_pairing(
    tv: InputsTv,
    start: Start,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
    opening: str | None,
) -> None:
    caplog.set_level(logging.INFO)
    tv.opening = opening
    store = paired(tv)
    agent = start(store)
    await agent.open()
    await until(lambda: tv.closed == 1)
    assert tv.requests == []
    assert not agent.declared
    assert store.get(REFUSED) is not None
    assert store.get(f"{REFUSED}@{TV_ID}") is not None
    assert "entradas da TV Samsung: recusou" in caplog.text
    # The remote channel was not touched by it.
    assert agent.setup.manager.snapshot().connection == "hot"
    assert store.get("samsung-permission:tv") is None

    tv.opening = "channel-accepted"
    again = start(store)
    await again.open()
    assert tv.input_channels == 1
    assert (await again.run("tv.inputs.refresh.v1", requestId=REQUEST_ID))[1] == "unsupported"
    assert tv.input_channels == 1

    assert again.setup.leases is not None
    again.setup.leases.grant("screen", 30)
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", powered_on)
    assert (await again.run("tv.permission.request.v1"))[0] is ResultStatus.OK
    await until(lambda: store.get(REFUSED) is None)
    assert store.get(f"{REFUSED}@{TV_ID}") is None
    await start(store).open()
    assert tv.input_channels >= 2


async def test_a_refusal_after_the_list_takes_the_capability_back(
    tv: InputsTv, start: Start
) -> None:
    store = paired(tv)
    agent = start(store)
    await agent.open()
    assert agent.declared
    tv.listing = "channel-refused"
    status, code = await agent.run("tv.inputs.refresh.v1", requestId=REQUEST_ID)
    assert (status, code) == (ResultStatus.FAILED, "unsupported")
    assert not agent.declared
    assert agent.hellos == 2
    assert store.get(REFUSED) is not None


async def test_silence_is_remembered_only_until_the_next_start(
    tv: InputsTv, start: Start, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    tv.listing = None
    store = paired(tv)
    agent = start(store)
    await agent.open()
    assert "entradas da TV Samsung: sem resposta" in caplog.text
    assert not agent.declared
    assert store.get(REFUSED) is None
    await agent.reopen()
    assert tv.input_channels == 1
    tv.listing = "list"
    again = start(store)
    await again.open()
    assert again.declared


async def test_another_certificate_gets_no_token(
    tv: InputsTv, start: Start, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = InputsTv(tmp_path, "other")
    opened = 0

    def open_local(
        _host: str, _port: int, timeout: float | None, steps: OpenSteps | None = None
    ) -> tuple[ssl.SSLSocket, str]:
        nonlocal opened
        opened += 1
        port = tv.port if opened == 1 else other.port
        return open_samsung_tls("127.0.0.1", port, timeout, steps)

    monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", open_local)
    store = paired(tv)
    agent = start(store)
    await agent.open()
    other.close()
    assert opened == 2
    assert other.paths == []
    assert not agent.declared
    # It was not this TV that answered: nothing is recorded against it.
    assert store.get(REFUSED) is None
    assert agent.setup.manager.snapshot().connection == "hot"


async def test_nothing_is_opened_without_the_remote_channel(tv: InputsTv) -> None:
    inputs = SamsungInputs(HOST, "UniOver", token=lambda: TOKEN, ready=lambda: False)
    with pytest.raises(TvUnreachable, match="controle remoto"):
        await inputs.list_inputs()
    assert tv.paths == []


async def test_stopping_the_agent_ends_a_pending_opening(tv: InputsTv, start: Start) -> None:
    tv.opening = None
    store = paired(tv)
    agent = start(store)
    await agent.setup.manager.wake()
    await until(lambda: tv.reached.is_set() and tv.input_channels == 1)
    await agent.close()
    await until(lambda: tv.closed == 1)
    # The TV may already show the prompt: the next start does not open the channel again.
    assert store.get(REFUSED) is not None


def test_a_vault_that_fails_does_not_undo_a_pairing(caplog: pytest.LogCaptureFixture) -> None:
    class Broken(FakeSecretStore):
        def delete(self, name: str) -> None:
            raise RuntimeError(name)

    inputs_module.forget_samsung_inputs_refusal(Broken(), "tv", (TV_ID,))
    assert "não consegui apagar a recusa" in caplog.text


def test_the_refusal_stays_with_its_tv() -> None:
    store = FakeSecretStore()
    save_samsung_token(store, "tv", (TV_ID,), TOKEN)
    store.set(REFUSED, "refused")
    select_samsung_token(store, "tv", (OTHER_ID,))
    assert store.get(REFUSED) is None
    select_samsung_token(store, "tv", (TV_ID,))
    assert store.get(REFUSED) is not None


# --- Changing -------------------------------------------------------------------------------------


async def test_the_change_is_sent_once_and_confirmed(tv: InputsTv, start: Start) -> None:
    agent = start(paired(tv))
    await agent.open()
    assert await agent.run("tv.input.select.v1", inputId="HDMI3") == (ResultStatus.OK, "")
    assert tv.launches == [{"requestId": "s/source.layer.hdmi@HDMI3"}]


async def test_an_id_outside_the_list_is_refused_without_sending(
    tv: InputsTv, start: Start
) -> None:
    agent = start(paired(tv))
    await agent.open()
    status, code = await agent.run("tv.input.select.v1", inputId="HDMI2")
    assert (status, code) == (ResultStatus.REJECTED, "invalid_target")
    assert tv.launches == []


@pytest.mark.parametrize("launching", ["launch-ok", "launch-refused", None])
async def test_no_change_is_an_error_and_is_not_sent_again(
    tv: InputsTv, start: Start, launching: str | None
) -> None:
    tv.moves, tv.launching = False, launching
    agent = start(paired(tv))
    await agent.open()
    status, _ = await agent.run("tv.input.select.v1", inputId="HDMI3")
    assert status is ResultStatus.FAILED
    assert len(tv.launches) == 1
    assert agent.declared


async def test_a_lost_answer_counts_when_the_tv_shows_the_input(tv: InputsTv, start: Start) -> None:
    tv.launching = None
    agent = start(paired(tv))
    await agent.open()
    assert await agent.run("tv.input.select.v1", inputId="HDMI1") == (ResultStatus.OK, "")
    assert len(tv.launches) == 1
