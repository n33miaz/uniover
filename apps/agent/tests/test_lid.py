"""A escolha da tampa: o padrão segue ligado, cada opção vira o valor certo do `powercfg`."""

import threading
from collections.abc import Sequence

import pytest

from uniover_agent.core.domain import Command, ResultStatus
from uniover_agent.core.pc.lid import (
    DEFAULT_LID_ACTION_AC,
    DEFAULT_LID_ACTION_DC,
    INVALID_LID_ACTION,
    LID_NOT_APPLIED,
    LidAction,
    apply_lid_action,
    lid_commands,
    parse_lid_action,
    pc_lid_handler,
)

POWERCFG = "C:/Windows/System32/powercfg.exe"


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


def test_the_default_keeps_the_pc_running_with_the_lid_closed_on_ac_and_battery() -> None:
    assert DEFAULT_LID_ACTION_AC is LidAction.NOTHING
    assert DEFAULT_LID_ACTION_DC is LidAction.NOTHING
    run = Recorder()

    assert apply_lid_action(run, POWERCFG) == []

    assert run.calls == [
        [POWERCFG, "/setacvalueindex", "SCHEME_CURRENT", "SUB_BUTTONS", "LIDACTION", "0"],
        [POWERCFG, "/setdcvalueindex", "SCHEME_CURRENT", "SUB_BUTTONS", "LIDACTION", "0"],
        [POWERCFG, "/setactive", "SCHEME_CURRENT"],
    ]


@pytest.mark.parametrize(
    ("action", "value"),
    [
        (LidAction.NOTHING, "0"),
        (LidAction.SCREEN_OFF, "0"),
        (LidAction.SLEEP, "1"),
        (LidAction.HIBERNATE, "2"),
    ],
)
def test_each_choice_maps_to_the_windows_lid_value(action: LidAction, value: str) -> None:
    ac, dc, _ = lid_commands(POWERCFG, action, LidAction.SLEEP)
    assert ac[-1] == value
    assert dc[-1] == "1"


def test_nothing_asks_for_admin() -> None:
    everything = " ".join(
        " ".join(argv) for argv in lid_commands(POWERCFG, LidAction.SLEEP, LidAction.SLEEP)
    )
    assert "RunAs" not in everything and "-Verb" not in everything


def test_a_refused_or_missing_powercfg_is_reported_without_raising() -> None:
    assert apply_lid_action(Recorder({"/setdcvalueindex": 1}), POWERCFG) == ["/setdcvalueindex"]
    assert apply_lid_action(Recorder(boom=True), POWERCFG) == [
        "/setacvalueindex",
        "/setdcvalueindex",
        "/setactive",
    ]


@pytest.mark.parametrize("value", ["sleep", "hibernate", "nothing", "screen_off"])
def test_known_choices_parse(value: str) -> None:
    assert parse_lid_action(value) == LidAction(value)


@pytest.mark.parametrize("value", [None, "", "shutdown", 1, "SLEEP"])
def test_anything_else_is_refused(value: object) -> None:
    assert parse_lid_action(value) is None


def command(body: dict[str, object]) -> Command:
    return Command(id="c1", type="pc.power.lid.v1", body=body)


async def test_the_handler_applies_a_valid_choice() -> None:
    seen: list[tuple[LidAction, LidAction]] = []

    def apply(ac: LidAction, dc: LidAction) -> list[str]:
        seen.append((ac, dc))
        return []

    result = await pc_lid_handler(apply)(command({"ac": "nothing", "dc": "sleep"}))

    assert result.status is ResultStatus.OK
    assert seen == [(LidAction.NOTHING, LidAction.SLEEP)]


async def test_the_handler_refuses_an_unknown_choice_without_touching_windows() -> None:
    seen: list[LidAction] = []

    def apply(ac: LidAction, dc: LidAction) -> list[str]:
        seen.append(ac)
        return []

    result = await pc_lid_handler(apply)(command({"ac": "off", "dc": "sleep"}))

    assert result.status is ResultStatus.REJECTED
    assert result.code == INVALID_LID_ACTION
    assert seen == []


async def test_the_handler_reports_a_choice_windows_did_not_take() -> None:
    handle = pc_lid_handler(lambda ac, dc: ["/setactive"])
    result = await handle(command({"ac": "sleep", "dc": "sleep"}))

    assert result.status is ResultStatus.FAILED
    assert result.code == LID_NOT_APPLIED


async def test_the_handler_runs_powercfg_off_the_event_loop_thread() -> None:
    threads: list[int] = []

    def apply(ac: LidAction, dc: LidAction) -> list[str]:
        threads.append(threading.get_ident())
        return []

    result = await pc_lid_handler(apply)(command({"ac": "sleep", "dc": "nothing"}))

    assert result.status is ResultStatus.OK
    assert threads and threads[0] != threading.get_ident()
