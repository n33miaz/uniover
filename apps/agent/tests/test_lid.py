"""A escolha da tampa: lida do Windows, trocada só a pedido, com o valor certo do `powercfg`."""

import json
import subprocess
import sys
import threading
from collections.abc import Sequence
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import installation, pc_lid_windows
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_windows import WindowsPcLid
from uniover_agent.composition.connection_capabilities import API_LISTED_CAPABILITIES
from uniover_agent.composition.pc import PcSetup, build_pc
from uniover_agent.config import Settings
from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelope_gate import Accepted, EnvelopeGate, Rejected
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.pc.lid import (
    INVALID_LID_ACTION,
    LID_NOT_APPLIED,
    LID_NOT_READ,
    PC_LID_CAPABILITY,
    PC_LID_STATE_TYPE,
    PC_LID_TYPE,
    LidAction,
    LidEnvelopes,
    LidPresence,
    LidState,
    apply_lid_action,
    lid_commands,
    parse_lid_action,
    parse_lid_state,
    pc_lid_handler,
)
from uniover_agent.ports import TransportError
from uniover_agent.ports.pc import PcUnsupported

from .support import AGENT_ID, FakeAudio, dump, envelope
from .support_pc_composition import FakeInput, FakeLauncher, FakePower

POWERCFG = "C:/Windows/System32/powercfg.exe"
SCHEME = "381b4222-f694-41f0-9685-ff5bb260df2e"
NOW = datetime(2026, 11, 14, 14, tzinfo=UTC)
REQUEST = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f"

# A saída do `powercfg /qh`, em inglês e num Windows em português: só os números são iguais.
ENGLISH = """
Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)
  Subgroup GUID: 4f971e89-eebd-4455-a8de-9e59040e7347  (Power buttons and lid)
    GUID Alias: SUB_BUTTONS
    Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)
      GUID Alias: LIDACTION
      Possible Setting Index: 000
      Possible Setting Friendly Name: Do nothing
      Possible Setting Index: 001
      Possible Setting Friendly Name: Sleep
    Current AC Power Setting Index: 0x00000000
    Current DC Power Setting Index: 0x00000001
"""
PORTUGUESE = """
GUID do Esquema de Energia: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)
      \ufffdndice de Configura\ufffd\ufffdo Poss\ufffdvel: 003
    \ufffdndice de Configura\ufffd\ufffdes de Corrente Alternada Atual: 0x00000003
    \ufffdndice de Configura\ufffd\ufffdes de Corrente Cont\ufffdnua Atual: 0x00000002
"""


class Recorder:
    def __init__(self, codes: dict[str, int] | None = None, boom: bool = False) -> None:
        self.calls: list[list[str]] = []
        self.codes = codes or {}
        self.boom = boom

    def __call__(self, argv: Sequence[str]) -> int:
        self.calls.append(list(argv))
        if self.boom:
            raise OSError("powercfg sumiu")
        return self.codes.get(argv[1], 0)


class FakeLid:
    """O Windows de mentira: guarda a escolha e anota cada troca."""

    def __init__(self, ac: LidAction = LidAction.SLEEP, dc: LidAction = LidAction.SLEEP) -> None:
        self.state: LidState | None = LidState(ac, dc)
        self.applied: list[tuple[LidAction | None, LidAction | None]] = []
        self.failed: list[str] = []
        self.stuck = False
        self.threads: set[int] = set()

    def present(self) -> bool:
        return True

    def read(self) -> LidState | None:
        self.threads.add(threading.get_ident())
        return self.state

    def apply(self, ac: LidAction | None, dc: LidAction | None) -> list[str]:
        self.threads.add(threading.get_ident())
        self.applied.append((ac, dc))
        # Um passo recusado (reaplicar o plano) não impede o valor de ficar gravado.
        if not self.stuck and self.state is not None:
            self.state = LidState(ac or self.state.ac, dc or self.state.dc)
        return self.failed


class Outbox:
    def __init__(self, broken: bool = False) -> None:
        self.sent: list[dict[str, Any]] = []
        self.broken = broken

    async def send(self, message: dict[str, Any]) -> None:
        if self.broken:
            raise TransportError("sem conexão")
        self.sent.append(message)


async def ask(lid: FakeLid, body: dict[str, object], outbox: Outbox | None = None) -> CommandResult:
    envelopes = LidEnvelopes(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock(NOW))
    handler = pc_lid_handler(lid, outbox or Outbox(), envelopes)
    return await handler(Command(id=REQUEST, type=PC_LID_TYPE, body=body))


@pytest.mark.parametrize(
    ("action", "value"),
    [(LidAction.NOTHING, "0"), (LidAction.SLEEP, "1"), (LidAction.HIBERNATE, "2")],
)
def test_each_choice_maps_to_the_windows_lid_value(action: LidAction, value: str) -> None:
    assert lid_commands(POWERCFG, action, LidAction.SLEEP) == [
        [POWERCFG, "/setacvalueindex", "SCHEME_CURRENT", "SUB_BUTTONS", "LIDACTION", value],
        [POWERCFG, "/setdcvalueindex", "SCHEME_CURRENT", "SUB_BUTTONS", "LIDACTION", "1"],
        [POWERCFG, "/setactive", "SCHEME_CURRENT"],
    ]


def test_a_side_that_was_not_chosen_is_left_alone() -> None:
    assert [argv[1] for argv in lid_commands(POWERCFG, None, LidAction.SLEEP)] == [
        "/setdcvalueindex",
        "/setactive",
    ]
    assert lid_commands(POWERCFG, None, None) == []


def test_a_refused_or_missing_powercfg_is_reported_without_raising() -> None:
    sleep = LidAction.SLEEP
    refused = Recorder({"/setdcvalueindex": 1})
    assert apply_lid_action(refused, POWERCFG, sleep, sleep) == ["/setdcvalueindex"]
    assert apply_lid_action(Recorder(boom=True), POWERCFG, sleep, sleep) == [
        "/setacvalueindex",
        "/setdcvalueindex",
        "/setactive",
    ]


@pytest.mark.parametrize("value", ["sleep", "hibernate", "nothing"])
def test_known_choices_parse(value: str) -> None:
    assert parse_lid_action(value) == LidAction(value)


# `screen_off` é o mesmo que `nothing` para o Windows; `shutdown` só se lê, nunca se escolhe daqui.
@pytest.mark.parametrize("value", [None, "", "shutdown", "screen_off", 1, "SLEEP"])
def test_anything_else_is_refused(value: object) -> None:
    assert parse_lid_action(value) is None


def test_the_present_choice_is_read_whatever_the_language_of_windows() -> None:
    assert parse_lid_state(ENGLISH) == LidState(LidAction.NOTHING, LidAction.SLEEP)
    assert parse_lid_state(PORTUGUESE) == LidState(LidAction.SHUTDOWN, LidAction.HIBERNATE)


@pytest.mark.parametrize(
    "output",
    ["", "0x00000001", "0x00000001\n0x00000001\n0x00000002", "0x00000001\n0x00000009"],
)
def test_an_output_that_does_not_say_both_sides_is_not_guessed(output: str) -> None:
    assert parse_lid_state(output) is None


async def test_reading_sends_the_present_choice_and_changes_nothing() -> None:
    lid, outbox = FakeLid(LidAction.SHUTDOWN, LidAction.HIBERNATE), Outbox()

    result = await ask(lid, {}, outbox)

    assert result.status is ResultStatus.OK
    assert lid.applied == []
    (message,) = outbox.sent
    assert message["type"] == PC_LID_STATE_TYPE
    assert message["correlationId"] == REQUEST
    assert message["body"] == {
        "ac": "shutdown",
        "dc": "hibernate",
        "at": "2026-11-14T14:00:00.000Z",
    }


async def test_a_change_touches_only_the_chosen_side_and_answers_what_is_valid_now() -> None:
    lid, outbox = FakeLid(), Outbox()

    result = await ask(lid, {"ac": "nothing"}, outbox)

    assert result.status is ResultStatus.OK
    assert lid.applied == [(LidAction.NOTHING, None)]
    assert (outbox.sent[0]["body"]["ac"], outbox.sent[0]["body"]["dc"]) == ("nothing", "sleep")


@pytest.mark.parametrize("body", [{"ac": "off", "dc": "sleep"}, {"dc": "shutdown"}, {"ac": None}])
async def test_an_unknown_choice_is_refused_without_touching_windows(
    body: dict[str, object],
) -> None:
    lid, outbox = FakeLid(), Outbox()

    result = await ask(lid, body, outbox)

    assert (result.status, result.code) == (ResultStatus.REJECTED, INVALID_LID_ACTION)
    assert lid.applied == [] and outbox.sent == []


async def test_a_choice_powercfg_refused_is_a_failure() -> None:
    lid, outbox = FakeLid(), Outbox()
    lid.failed = ["/setactive"]

    result = await ask(lid, {"ac": "nothing", "dc": "nothing"}, outbox)

    assert (result.status, result.code) == (ResultStatus.FAILED, LID_NOT_APPLIED)
    assert outbox.sent == []


async def test_a_choice_another_rule_of_windows_overrides_is_a_failure() -> None:
    lid = FakeLid()
    lid.stuck = True

    result = await ask(lid, {"dc": "hibernate"})

    assert (result.status, result.code) == (ResultStatus.FAILED, LID_NOT_APPLIED)


async def test_a_choice_that_cannot_be_read_is_a_failure_not_a_guess() -> None:
    lid, outbox = FakeLid(), Outbox()
    lid.state = None

    result = await ask(lid, {}, outbox)

    assert (result.status, result.code) == (ResultStatus.FAILED, LID_NOT_READ)
    assert outbox.sent == []


async def test_an_answer_that_does_not_leave_and_a_system_without_lid_are_told() -> None:
    lost = await ask(FakeLid(), {}, Outbox(broken=True))
    assert (lost.status, lost.code) == (ResultStatus.FAILED, "failed")

    class Elsewhere(FakeLid):
        def read(self) -> LidState | None:
            raise PcUnsupported("só no Windows")

    result = await ask(Elsewhere(), {})
    assert (result.status, result.code) == (ResultStatus.REJECTED, "unsupported")


async def test_powercfg_runs_off_the_event_loop_thread() -> None:
    lid = FakeLid()
    await ask(lid, {"ac": "sleep", "dc": "nothing"})
    assert lid.threads and threading.get_ident() not in lid.threads


def test_the_lid_is_asked_once_and_no_answer_means_no_lid() -> None:
    answers: list[bool] = []

    def read() -> bool:
        answers.append(True)
        return True

    presence = LidPresence(read)
    assert presence() and presence()
    assert len(answers) == 1

    def refuse() -> bool:
        raise OSError("sem resposta")

    assert LidPresence(refuse)() is False


def test_the_contract_only_lets_known_choices_in() -> None:
    gate = EnvelopeGate(AGENT_ID)
    ts = "2026-11-14T14:00:00Z"
    for body in ({}, {"ac": "sleep"}, {"ac": "nothing", "dc": "hibernate"}):
        assert isinstance(gate.check_inbound(dump(envelope(PC_LID_TYPE, body, ts=ts))), Accepted)
    for body in ({"ac": "shutdown"}, {"ac": "screen_off"}, {"scheme": "x"}):
        assert isinstance(gate.check_inbound(dump(envelope(PC_LID_TYPE, body, ts=ts))), Rejected)


# ---- no Windows -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("capabilities", "present"),
    [
        (bytes([0, 0, 1] + [0] * 20), True),
        (bytes([1, 1, 0] + [1] * 20), False),
        (bytes([1, 1]), False),
        (b"", False),
    ],
)
def test_the_pc_has_a_lid_when_windows_says_so(capabilities: bytes, present: bool) -> None:
    # `LidPresent` é o terceiro byte, depois dos botões de ligar e de suspender.
    assert WindowsPcLid(capabilities=lambda: capabilities).present() is present


def test_the_adapter_reads_and_changes_through_powercfg_without_asking_for_admin() -> None:
    calls: list[list[str]] = []

    def run(argv: Sequence[str]) -> tuple[int, str]:
        calls.append(list(argv))
        return 0, ENGLISH if argv[1] == "/qh" else ""

    lid = WindowsPcLid(run=run)

    assert lid.read() == LidState(LidAction.NOTHING, LidAction.SLEEP)
    assert [argv[1:] for argv in calls] == [["/qh", "SCHEME_CURRENT", "SUB_BUTTONS", "LIDACTION"]]
    assert lid.apply(None, LidAction.HIBERNATE) == []
    assert [argv[1] for argv in calls[1:]] == ["/setdcvalueindex", "/setactive"]
    assert all(argv[0].endswith("powercfg.exe") for argv in calls)
    assert WindowsPcLid(run=lambda _: (1, ENGLISH)).read() is None


def test_the_lid_of_before_is_kept_for_the_removal(tmp_path: Path) -> None:
    now = {"ac": 1, "dc": 1}

    def run(argv: Sequence[str]) -> tuple[int, str]:
        if argv[1] == "/qh":
            return 0, f"GUID: {SCHEME}\n AC: 0x{now['ac']:08x}\n DC: 0x{now['dc']:08x}\n"
        if argv[1] in ("/setacvalueindex", "/setdcvalueindex"):
            now[argv[1][4:6]] = int(argv[-1])
        return 0, ""

    def saved() -> object:
        return json.loads((tmp_path / "power-previous.json").read_text(encoding="utf-8"))["lid"]

    lid = WindowsPcLid(run=run, keep=partial(installation.save_lid_power, tmp_path))

    lid.apply(LidAction.NOTHING, None)
    assert saved() == {f"{SCHEME}/ac": {"before": 1, "set": 0}}
    # A second request keeps the value from before the first one.
    lid.apply(LidAction.HIBERNATE, None)
    assert saved() == {f"{SCHEME}/ac": {"before": 1, "set": 2}}
    # A value changed in Windows becomes the one to give back.
    now["ac"] = 3
    lid.apply(LidAction.NOTHING, None)
    assert saved() == {f"{SCHEME}/ac": {"before": 3, "set": 0}}


def test_a_powercfg_that_hangs_is_a_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    def hang(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        raise subprocess.TimeoutExpired(args, kwargs["timeout"])

    monkeypatch.setattr(pc_lid_windows, "run_hidden", hang)
    monkeypatch.setattr(sys, "platform", "win32")
    lid = WindowsPcLid()
    with pytest.raises(OSError, match="powercfg"):
        lid.read()
    assert lid.apply(LidAction.SLEEP, None) == ["/setacvalueindex", "/setactive"]


def test_outside_windows_the_lid_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(PcUnsupported):
        WindowsPcLid().read()


# ---- na montagem do agente --------------------------------------------------------------------


def build(lid: FakeLid) -> PcSetup:
    pc = build_pc(
        Settings(pc_direct=False),
        FakeTransport(),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock()),
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        gate=EnvelopeGate(AGENT_ID),
        agent_id=AGENT_ID,
        lid=lid,
    )
    assert pc is not None
    return pc


def test_only_a_pc_with_a_lid_declares_the_capability() -> None:
    class Desktop(FakeLid):
        def present(self) -> bool:
            return False

    notebook, desktop = build(FakeLid()), build(Desktop())
    assert PC_LID_CAPABILITY in notebook.capabilities and PC_LID_TYPE in notebook.handlers
    assert notebook.present(PC_LID_CAPABILITY)
    assert not desktop.present(PC_LID_CAPABILITY)


def test_an_api_that_does_not_know_the_capability_never_gets_it() -> None:
    assert PC_LID_CAPABILITY in API_LISTED_CAPABILITIES


async def test_building_the_agent_reads_and_changes_nothing_until_it_is_asked() -> None:
    lid = FakeLid()
    pc = build(lid)
    assert lid.threads == set()
    result = await pc.handlers[PC_LID_TYPE](Command(REQUEST, PC_LID_TYPE, {"dc": "nothing"}))
    assert result.status is ResultStatus.OK
    assert lid.applied == [(None, LidAction.NOTHING)]
