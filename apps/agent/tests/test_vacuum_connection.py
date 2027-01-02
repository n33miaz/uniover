"""The robot vacuum in the agent as it runs: order of the messages, erasing and the `hello`."""

import asyncio
import json
import logging
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.composition import connection as connection_module
from uniover_agent.composition import connection_startup
from uniover_agent.composition import vacuum as vacuum_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers
from uniover_agent.config import Settings
from uniover_agent.core import api_features
from uniover_agent.core.link_swap import HANDOVER_ACCEPTED_TYPE, RESTART_NOTICE_TYPE
from uniover_agent.core.vacuum_keys import LIST_NAME, VacuumVault
from uniover_agent.ports.vacuum import VacuumRobot

from .support import AGENT_ID, TOKEN, FakeApi, dump, envelope
from .support_handover_run import (
    LISTED,
    accept,
    features_of,
    next_frame,
    pc_input_patch,
    ready_mark_written,
    wait_until,
)
from .support_pc_composition import FakeInput
from .support_tv_access import FakeWindow
from .support_vacuum_keys import CONTENT, FIRST, ROBOT, BrokenStore, FakeVacuum, seal

ENTRY = f"vacuum:{ROBOT}"
KEPT = VacuumRobot(**CONTENT)
VACUUM = frozenset({"vacuum.v1"})


class Home:
    def __init__(self) -> None:
        self.window, self.vacuum, self.store = FakeWindow(), FakeVacuum(), BrokenStore()
        self.store.set(AGENT_ID, TOKEN)

    def kept(self) -> set[str]:
        """What the vault has of the robots."""
        return {name for name in self.store.names if name.startswith("vacuum")}


@pytest.fixture
def home(monkeypatch: pytest.MonkeyPatch) -> Home:
    made = Home()
    monkeypatch.setattr(vacuum_module, "AccessCodeWindow", lambda **_: made.window)
    monkeypatch.setattr(vacuum_module, "TuyaVacuum", lambda: made.vacuum)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(VACUUM))
    pc_input_patch(monkeypatch, FakeInput())
    return made


@pytest.fixture
def debug() -> Iterator[None]:
    """The root at `DEBUG`, with the libraries held as the program holds them."""
    silence_noisy_loggers()
    root = logging.getLogger()
    before = root.level
    root.setLevel(logging.DEBUG)
    yield
    root.setLevel(before)


class Api:
    """Sends requests over one connection and keeps every frame of the agent."""

    def __init__(self, connection: ServerConnection) -> None:
        self.connection, self.seen = connection, list[Any]()
        self._number = 0

    async def hello(self) -> dict[str, Any]:
        return dict(await next_frame(self.connection, "agent.hello.v1", self.seen))

    async def ask(self, kind: str, **body: Any) -> dict[str, Any]:
        self._number += 1
        request = envelope(kind, body, id=f"0192f1e4-0000-7000-8000-{self._number:012}")
        await self.connection.send(dump(request))
        while True:
            result = await next_frame(self.connection, "command.result.v1", self.seen)
            if result["correlationId"] == request["id"]:
                return dict(result["body"])

    def types_of(self, number: int) -> list[str]:
        """What answered the request of this number, in the order of arrival."""
        wanted = f"0192f1e4-0000-7000-8000-{number:012}"
        return [each["type"] for each in self.seen if each["correlationId"] == wanted]

    async def give_key(self) -> dict[str, Any]:
        await self.ask("vacuum.key.begin.v1", transferId=FIRST, robotId=ROBOT, name="Sala")
        (offer,) = [each for each in self.seen if each["type"] == "vacuum.key.offer.v1"]
        sealed = seal(offer["body"]["publicKey"], agent=AGENT_ID)
        return await self.ask("vacuum.key.put.v1", transferId=FIRST, robotId=ROBOT, sealed=sealed)


async def run_with(home: Home, script: Any, handover: bool = False, **settings: Any) -> int:
    async with FakeApi(script) as server:
        made = Settings(api_url=server.http_url, agent_id=AGENT_ID, allow_insecure=True, **settings)
        return await asyncio.wait_for(run(made, lambda: home.store, handover=handover), 30)


@pytest.mark.usefixtures("debug")
async def test_the_key_serves_until_the_credential_is_refused(
    home: Home, caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    log = tmp_path / "robot.log"
    log.write_text(f"before {' '.join(CONTENT.values())} after\n", encoding="utf-8")
    answers: list[dict[str, Any]] = []
    kept: list[bool] = []
    apis: list[Api] = []

    async def script(connection: ServerConnection) -> None:
        api = Api(connection)
        apis.append(api)
        await api.hello()
        answers.append(await api.give_key())
        kept.append(ENTRY in home.kept())
        answers.append(await api.ask("vacuum.read.v1", robotId=ROBOT))
        answers.append(
            await api.ask("vacuum.command.v1", robotId=ROBOT, control="power", value=True)
        )
        home.vacuum.answer = RuntimeError(" ".join(CONTENT.values()))
        answers.append(await api.ask("vacuum.command.v1", robotId=ROBOT, control="power"))
        answers.append(await api.ask("vacuum.read.v1", robotId=ROBOT))
        answers.append(await api.ask("agent.logs.request.v1", requestId=FIRST, lines=200))
        await connection.close(4403, "revoked")

    code = await run_with(home, script, log_file=str(log))
    assert code == EXIT_CREDENTIAL_REJECTED
    codes = [each.get("error", {}).get("code", "ok") for each in answers]
    assert codes == ["ok", "ok", "ok", "uncertain", "failed", "ok"]
    assert kept == [True]
    (api,) = apis
    assert api.types_of(1) == ["vacuum.key.offer.v1", "command.result.v1"]
    assert api.types_of(3) == ["vacuum.state.v1", "command.result.v1"]
    assert api.types_of(4) == ["vacuum.state.v1", "command.result.v1"]
    assert api.types_of(7) == ["agent.logs.v1", "command.result.v1"]
    (sent,) = [each["body"] for each in api.seen if each["type"] == "agent.logs.v1"]
    assert "before" in json.dumps(sent)
    assert "after" in json.dumps(sent)
    assert home.kept() == set()
    assert home.window.ended
    said = "\n".join([caplog.text, json.dumps(api.seen), json.dumps(answers)])
    assert "vacuum.command.v1" in caplog.text
    for private in (CONTENT["key"], CONTENT["device"], CONTENT["address"]):
        assert private not in said


async def test_a_lost_connection_ends_the_open_delivery(home: Home) -> None:
    begin = {"transferId": FIRST, "robotId": ROBOT, "name": "Sala"}
    codes: list[str] = []

    async def script(connection: ServerConnection) -> None:
        api = Api(connection)
        await api.hello()
        again = bool(codes)
        for _ in range(1 if again else 2):
            result = await api.ask("vacuum.key.begin.v1", **begin)
            codes.append(result.get("error", {}).get("code", "ok"))
        await connection.close(*((4403, "revoked") if again else (4411, "server-restart")))

    await run_with(home, script)
    assert codes == ["ok", "busy", "ok"]


async def test_a_key_proved_after_the_connection_fell_is_not_kept(home: Home) -> None:
    fell = asyncio.Event()
    kept: list[set[str]] = []
    home.vacuum.during = fell.wait

    async def script(connection: ServerConnection) -> None:
        api = Api(connection)
        await api.hello()
        if not home.vacuum.read_robots:
            giving = asyncio.create_task(api.give_key())
            await wait_until(lambda: bool(home.vacuum.read_robots))
            giving.cancel()
            await connection.close(4411, "server-restart")
            return
        fell.set()
        # The list of the API still has the robot: it would not erase the key.
        await api.ask("vacuum.keep.v1", robotIds=[ROBOT])
        kept.append(home.kept())
        await connection.close(4403, "revoked")

    await run_with(home, script)
    assert kept == [set()]


@pytest.mark.parametrize("old_closes", [True, False], ids=["old closed", "old open"])
async def test_after_a_swap_a_key_is_kept_only_if_its_link_can_still_answer(
    home: Home, old_closes: bool
) -> None:
    proved, swapped, checked = asyncio.Event(), asyncio.Event(), asyncio.Event()
    kept: list[set[str]] = []
    results: list[dict[str, Any]] = []
    home.vacuum.during = proved.wait

    async def old(connection: ServerConnection) -> None:
        api = Api(connection)
        await api.hello()
        giving = asyncio.create_task(api.give_key())
        await wait_until(lambda: bool(home.vacuum.read_robots))
        giving.cancel()
        await asyncio.gather(giving, return_exceptions=True)
        await connection.send(dump(envelope(RESTART_NOTICE_TYPE, {"serverInstance": "old"})))
        await swapped.wait()
        if old_closes:
            await connection.close(4411, "server-restart")
            await asyncio.sleep(0.5)  # the agent lets its side go
            proved.set()
        else:
            proved.set()
            results.append(await next_frame(connection, "command.result.v1", api.seen))
        await checked.wait()

    async def new(connection: ServerConnection) -> None:
        api = Api(connection)
        hello = await api.hello()
        body = {"instanceId": hello["body"]["instanceId"]}
        accepted = envelope(HANDOVER_ACCEPTED_TYPE, body, correlation_id=hello["id"])
        await connection.send(dump(accepted))
        swapped.set()
        if old_closes:
            results.append(await next_frame(connection, "command.result.v1", api.seen))
        else:
            await wait_until(lambda: bool(results))
        kept.append(home.kept())
        checked.set()
        await connection.close(4403, "revoked")

    async def script(connection: ServerConnection) -> None:
        assert connection.request is not None
        await (new if connection.request.path.endswith("/handover") else old)(connection)

    await run_with(home, script)
    assert results[0]["body"]["ok"] is not old_closes
    assert kept == [set() if old_closes else {LIST_NAME, ENTRY}]


async def test_a_slow_clean_up_neither_stops_the_loop_nor_the_handover(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    go = threading.Event()
    released: list[bool] = []
    real_get = home.store.get

    def slow_get(name: str) -> str | None:
        if name == LIST_NAME and not released:
            released.append(go.wait(3))
        return real_get(name)

    monkeypatch.setattr(home.store, "get", slow_get)
    monkeypatch.setattr(connection_startup, "VACUUM_TAKE_OVER_SECONDS", 0.1, raising=False)
    monkeypatch.setattr(connection_module, "acquire_slug", lambda agent_id: True)
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED | VACUUM))

    async def script(connection: ServerConnection) -> None:
        await accept(connection, await Api(connection).hello())
        await wait_until(ready_mark_written)
        go.set()
        await wait_until(lambda: bool(released))
        await connection.close(4403, "revoked")

    await run_with(home, script, handover=True, update_handover=True)
    assert released == [True]  # the loop ran while the vault did not answer


async def test_a_handover_erases_only_after_the_other_process_left(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    # What the other process wrote so far: the line, and not the key yet.
    home.store.set(LIST_NAME, json.dumps([ROBOT]))
    other_left = False
    kept: list[set[str]] = []
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: other_left)
    monkeypatch.setattr(connection_module, "acquire_slug", lambda agent_id: True)
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED | VACUUM))

    async def script(connection: ServerConnection) -> None:
        nonlocal other_left
        await accept(connection, await Api(connection).hello())
        kept.append(home.kept())
        other_left = True
        await wait_until(ready_mark_written)
        kept.append(home.kept())
        await connection.close(4403, "revoked")

    await run_with(home, script, handover=True, update_handover=True)
    assert kept == [{LIST_NAME}, set()]


async def test_a_pc_with_only_the_robot_asks_again_what_the_api_accepts(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = 0

    async def fetch(base_url: str, wait_seconds: float = 10.0) -> frozenset[str] | None:
        nonlocal asked
        asked += 1
        return VACUUM if asked > 3 else None  # the API was asleep

    monkeypatch.setattr(connection_module, "fetch_api_features", fetch)
    monkeypatch.setattr(api_features, "FIRST_RETRY_SECONDS", 0.05)
    declared: list[bool] = []

    async def script(connection: ServerConnection) -> None:
        api = Api(connection)
        declared.append("vacuum.v1" in (await api.hello())["body"]["capabilities"])
        declared.append("vacuum.v1" in (await api.hello())["body"]["capabilities"])
        await connection.close(4403, "revoked")

    await run_with(home, script, pc_control=False, self_care=False)
    assert declared == [False, True]


@pytest.mark.parametrize(
    ("owner", "left"),
    [("another-pc", set()), (AGENT_ID, {LIST_NAME, ENTRY})],
    ids=["another agent", "this agent"],
)
async def test_at_the_start_only_the_key_of_another_agent_is_erased(
    home: Home, owner: str, left: set[str]
) -> None:
    VacuumVault(home.store, owner).keep(ROBOT, KEPT)
    connected = asyncio.Event()

    async def script(_connection: ServerConnection) -> None:
        connected.set()

    running = asyncio.create_task(run_with(home, script))
    await asyncio.wait_for(connected.wait(), 20)
    assert home.kept() == left
    running.cancel()
    await asyncio.gather(running, return_exceptions=True)
    assert home.kept() == left


@pytest.mark.parametrize("control", [True, False])
async def test_a_refused_credential_erases_with_the_switch_off_and_a_bad_vault_stops_nothing(
    home: Home, control: bool
) -> None:
    VacuumVault(home.store, AGENT_ID).keep(ROBOT, KEPT)

    async def script(connection: ServerConnection) -> None:
        await connection.close(4403, "revoked")

    code = await run_with(home, script, vacuum_control=control)
    assert (code, home.kept()) == (EXIT_CREDENTIAL_REJECTED, set())
    home.store.set(LIST_NAME, "not json")
    assert await run_with(home, script, vacuum_control=control) == EXIT_CREDENTIAL_REJECTED


async def test_with_the_switch_off_nobody_gives_or_uses_a_key(home: Home) -> None:
    results: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        api = Api(connection)
        await api.hello()
        results.append(await api.ask("vacuum.read.v1", robotId=ROBOT))
        await connection.close(4403, "revoked")

    await run_with(home, script, vacuum_control=False)
    assert results[0]["ok"] is False
    assert home.vacuum.read_robots == []


async def test_only_an_api_that_lists_it_sees_the_capability(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def body_of(listed: frozenset[str], **settings: Any) -> dict[str, Any]:
        monkeypatch.setattr(connection_module, "fetch_api_features", features_of(listed))
        bodies: list[dict[str, Any]] = []

        async def script(connection: ServerConnection) -> None:
            # The first `hello` may leave before the API says what it accepts.
            api = Api(connection)
            bodies.append((await api.hello())["body"])
            if "agent.diagnostics.v1" not in bodies[-1]["capabilities"]:
                bodies.append((await api.hello())["body"])
            await connection.close(4403, "revoked")

        await run_with(home, script, **settings)
        # New in every run.
        return {**bodies[-1], "instanceId": "", "uptimeSeconds": 0}

    known = frozenset({"agent.diagnostics.v1"})
    off = await body_of(known | VACUUM, vacuum_control=False)
    assert "vacuum.v1" not in off["capabilities"]
    assert dump(await body_of(known)) == dump(off)
    on = {**off, "capabilities": [*off["capabilities"], "vacuum.v1"]}
    assert dump(await body_of(known | VACUUM)) == dump(on)
