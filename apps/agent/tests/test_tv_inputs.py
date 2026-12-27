"""As entradas da TV: só as que a TV diz ter, por família, e a troca só para uma delas.

As respostas do Roku seguem a documentação do ECP (`/query/apps` lista as entradas com
`type="tvin"`); a da Android TV segue o `dump` do `TvInputHardwareManager` do AOSP.
"""

import logging
from typing import Any

import httpx
import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvAdb, FakeTvRemote
from uniover_agent.adapters.tv_adb import AdbTv
from uniover_agent.adapters.tv_adb_inputs import INPUTS_COMMAND, parse_inputs
from uniover_agent.adapters.tv_roku import RokuDriver
from uniover_agent.composition.connection_capabilities import declarable_capabilities
from uniover_agent.composition.tv import build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.tv.inputs import (
    INPUTS_CAPABILITY,
    tv_input_select_handler,
    tv_inputs_refresh_handler,
)
from uniover_agent.core.tv.session import TvSessionManager
from uniover_agent.ports import AdbCommandFailed, AdbUnauthorized, TvUnreachable
from uniover_agent.ports.tv_inputs import TvInput, TvInputs

from .support import AGENT_ID
from .support_adb import ADB, HOST, FakeAdbRunner, ok, open_gate, shell

COMMAND_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1"
REQUEST_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea0"

ROKU_APPS = """<?xml version="1.0" encoding="UTF-8" ?>
<apps>
  <app id="tvinput.hdmi1" type="tvin" version="1.0.0">Videogame</app>
  <app id="tvinput.hdmi3" type="tvin" version="1.0.0">HDMI 3</app>
  <app id="tvinput.cvbs" type="tvin" version="1.0.0">AV</app>
  <app id="tvinput.dtv" type="tvin" version="1.0.0">Antena</app>
  <app id="12" type="appl" version="4.1.218">Netflix</app>
</apps>"""

HDMI1 = "com.example.tvinput/.hdmi.HdmiInputService/HW5"
HDMI2 = "com.example.tvinput/.hdmi.HdmiInputService/HW6"
AV = "com.example.tvinput/.av.AvInputService/HW3"
TUNER = "com.example.tvinput/.tuner.TunerService/HW1"
ANDROID_DUMP = f"""User Ids (Current user: 0):
  0
UserState (0):
  inputMap: inputId -> TvInputState
    com.example.iptv/.Service: info: TvInputInfo{{id=com.example.iptv/.Service, pkg=x}}; state: 0
  mainSessionToken: null
TvInputHardwareManager Info:
  mConnections: deviceId -> Connection
    5: Connection{{ mHardwareInfo: TvInputHardwareInfo {{id=5, type=9, hdmi_port=1}} }}
  mHardwareList:
    TvInputHardwareInfo {{id=1, type=2, audio_type=0, audio_addr=, cable_connection_status=0}}
    TvInputHardwareInfo {{id=2, type=2, audio_type=0, audio_addr=, cable_connection_status=0}}
    TvInputHardwareInfo {{id=6, type=9, audio_type=0, audio_addr=, hdmi_port=2}}
    TvInputHardwareInfo {{id=5, type=9, audio_type=0, audio_addr=, hdmi_port=1}}
    TvInputHardwareInfo {{id=3, type=3, audio_type=0, audio_addr=, cable_connection_status=0}}
    TvInputHardwareInfo {{id=8, type=9, audio_type=0, audio_addr=, hdmi_port=3}}
  mHdmiDeviceList:
  mHardwareInputIdMap: deviceId -> inputId
    1: {TUNER}
    2: com.example.tvinput/.tuner.TunerService/HW2
    3: {AV}
    5: {HDMI1}
    6: {HDMI2}
  mHdmiInputIdMap: id -> inputId
    65540: com.example.tvinput/.hdmi.HdmiInputService/HDMI100004
  mInputMap: inputId -> inputInfo
"""


def roku(apps: str = ROKU_APPS, active: str = "tvinput.hdmi1") -> tuple[RokuDriver, list[str]]:
    posts: list[str] = []

    def reply(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            posts.append(request.url.raw_path.decode())
            return httpx.Response(200)
        body = {
            "/query/apps": apps,
            "/query/active-app": f'<active-app><app id="{active}">x</app></active-app>',
            "/query/device-info": "<device-info><is-tv>true</is-tv></device-info>",
        }.get(request.url.path)
        return httpx.Response(200, text=body) if body else httpx.Response(404)

    return RokuDriver("192.168.0.9", transport=httpx.MockTransport(reply)), posts


# --- Roku ---------------------------------------------------------------------------------------


async def test_roku_lists_only_its_inputs_and_the_current_one() -> None:
    driver, _ = roku()
    assert await driver.list_inputs() == TvInputs(
        (
            TvInput("tvinput.hdmi1", "hdmi", 1, "Videogame"),
            TvInput("tvinput.hdmi3", "hdmi", 3, "HDMI 3"),
            TvInput("tvinput.cvbs", "av", None, "AV"),
            TvInput("tvinput.dtv", "antenna", None, "Antena"),
        ),
        "tvinput.hdmi1",
    )


async def test_roku_in_an_app_has_no_current_input() -> None:
    driver, _ = roku(active="12")
    assert (await driver.list_inputs()).current is None


async def test_a_roku_player_lists_nothing() -> None:
    driver, _ = roku('<apps><app id="12" type="appl">Netflix</app></apps>')
    assert await driver.list_inputs() == TvInputs((), None)


async def test_a_roku_that_does_not_answer_the_list_is_a_failure_and_not_an_empty_list() -> None:
    driver, _ = roku("<other/>")
    with pytest.raises(TvUnreachable):
        await driver.list_inputs()


async def test_roku_changes_only_to_an_input_of_its_list() -> None:
    driver, posts = roku()
    await driver.select_input("tvinput.hdmi3")
    assert posts == ["/launch/tvinput.hdmi3"]
    for other in ("tvinput.hdmi2", "12"):
        with pytest.raises(ValueError, match="entrada"):
            await driver.select_input(other)
    assert posts == ["/launch/tvinput.hdmi3"]


# --- Android TV ---------------------------------------------------------------------------------


def test_android_joins_the_hardware_with_the_input_ids() -> None:
    # Duas sintonias são uma antena só, e o HDMI 3 sem id de entrada não tem como ser aberto.
    assert parse_inputs(ANDROID_DUMP) == TvInputs(
        (
            TvInput(HDMI1, "hdmi", 1, None),
            TvInput(HDMI2, "hdmi", 2, None),
            TvInput(AV, "av", None, None),
            TvInput(TUNER, "antenna", None, None),
        ),
        None,
    )


@pytest.mark.parametrize(
    "dump",
    [
        "",
        "Can't find service: tv_input\n",
        ANDROID_DUMP.split("mHardwareInputIdMap", maxsplit=1)[0],
        ANDROID_DUMP.replace("/HW", "/HW; reboot '"),
    ],
)
def test_android_without_a_proven_input_lists_nothing(dump: str) -> None:
    assert parse_inputs(dump) == TvInputs((), None)


def adb_tv(runner: FakeAdbRunner) -> AdbTv:
    return AdbTv(
        ADB,
        HOST,
        5555,
        **open_gate(),
        timeout=1.0,
        runner=runner,
        monotonic=lambda: 0.0,
        retry_after=30.0,
        close_wait_seconds=0.05,
    )


@pytest.mark.parametrize(
    ("input_id", "command", "answer"),
    [
        (
            HDMI2,
            "am start -a android.intent.action.VIEW -d 'content://android.media.tv/passthrough/"
            "com.example.tvinput%2F.hdmi.HdmiInputService%2FHW6'",
            "Starting: Intent { act=android.intent.action.VIEW }\n",
        ),
        (TUNER, "input keyevent KEYCODE_TV", ""),
    ],
)
async def test_android_changes_to_an_input_of_its_list(
    input_id: str, command: str, answer: str
) -> None:
    runner = FakeAdbRunner()
    runner.connected()
    runner.script[shell(INPUTS_COMMAND)] = ok(ANDROID_DUMP)
    runner.script[shell(command)] = ok(answer)
    await adb_tv(runner).select_input(input_id)
    assert runner.shell_commands()[-1] == command


async def test_android_never_runs_an_id_outside_the_list() -> None:
    runner = FakeAdbRunner()
    runner.connected()
    runner.script[shell(INPUTS_COMMAND)] = ok(ANDROID_DUMP)
    with pytest.raises(ValueError, match="entrada"):
        await adb_tv(runner).select_input("com.example.tvinput/.Other/HW9")
    assert not any(line.startswith("am start") for line in runner.shell_commands())


async def test_android_tells_when_the_tv_refused_the_change() -> None:
    runner = FakeAdbRunner()
    runner.connected()
    runner.script[shell(INPUTS_COMMAND)] = ok(ANDROID_DUMP)
    runner.script[shell("input keyevent KEYCODE_TV")] = ok("Error: Invalid arguments\n")
    with pytest.raises(AdbCommandFailed):
        await adb_tv(runner).select_input(TUNER)


# --- os comandos --------------------------------------------------------------------------------

LISTED = TvInputs((TvInput("tvinput.hdmi1", "hdmi", 1, "Nome secreto"),), "tvinput.hdmi1")


def commands(adb: FakeTvAdb) -> tuple[Any, Any, FakeTransport]:
    manager = TvSessionManager(FakeClock(), FakeTvRemote())
    transport = FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
    refresh = tv_inputs_refresh_handler(manager, adb, transport, envelopes)
    return refresh, tv_input_select_handler(manager, adb), transport


async def test_the_list_goes_to_the_api_before_the_result_and_never_to_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    adb = FakeTvAdb()
    adb.inputs = LISTED
    refresh, _, transport = commands(adb)
    result = await refresh(Command(COMMAND_ID, "tv.inputs.refresh.v1", {"requestId": REQUEST_ID}))
    assert result.status is ResultStatus.OK
    [sent] = transport.sent
    assert sent["type"] == "tv.inputs.v1"
    assert sent["correlationId"] == COMMAND_ID
    assert sent["body"]["requestId"] == REQUEST_ID
    assert sent["body"]["current"] == "tvinput.hdmi1"
    assert sent["body"]["inputs"] == [
        {"id": "tvinput.hdmi1", "kind": "hdmi", "number": 1, "name": "Nome secreto"}
    ]
    assert "Nome secreto" not in caplog.text


async def test_a_failure_of_the_tv_keeps_its_code_and_sends_no_list() -> None:
    adb = FakeTvAdb()
    adb.errors = [AdbUnauthorized("sem permissão")]
    refresh, _, transport = commands(adb)
    result = await refresh(Command(COMMAND_ID, "tv.inputs.refresh.v1", {"requestId": REQUEST_ID}))
    assert (result.status, result.code) == (ResultStatus.FAILED, "adb_unauthorized")
    assert transport.sent == []


async def test_select_answers_what_happened() -> None:
    adb = FakeTvAdb()
    adb.inputs = LISTED
    _, select, _ = commands(adb)

    async def send(body: dict[str, Any]) -> Any:
        return await select(Command(COMMAND_ID, "tv.input.select.v1", body))

    assert (await send({"inputId": "tvinput.hdmi1"})).status is ResultStatus.OK
    assert adb.selected == ["tvinput.hdmi1"]
    for body in ({"inputId": "tvinput.hdmi9"}, {"inputId": 1}, {}):
        result = await send(body)
        assert (result.status, result.code) == (ResultStatus.REJECTED, "invalid_target")
    assert adb.selected == ["tvinput.hdmi1"]


# --- quem declara -------------------------------------------------------------------------------


def test_roku_declares_the_inputs_and_samsung_does_not() -> None:
    def setup(kind: str) -> Any:
        return build_tv(
            Settings(tv_kind=kind, tv_host="192.168.0.9", tv_name="teste"),
            FakeClock(),
            FakeTransport(),
            EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock()),
        )

    tv = setup("roku")
    assert INPUTS_CAPABILITY in tv.capabilities
    assert {"tv.inputs.refresh.v1", "tv.input.select.v1"} <= tv.handlers.keys()


def test_an_older_api_never_sees_the_capability() -> None:
    assert declarable_capabilities([INPUTS_CAPABILITY], lambda _: False) == ()
    assert declarable_capabilities([INPUTS_CAPABILITY], lambda _: True) == (INPUTS_CAPABILITY,)
