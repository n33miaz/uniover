"""The robot vacuum of version 3.3, against a false one on loopback (synthetic data only)."""

import logging
import traceback
from collections.abc import AsyncIterator, Awaitable
from typing import Any

import pytest

from uniover_agent.adapters import local_networks, vacuum_tuya
from uniover_agent.adapters.local_networks import LocalInterface
from uniover_agent.adapters.vacuum_tuya import TuyaVacuum, home_addresses
from uniover_agent.ports.vacuum import Controls, VacuumReading, VacuumRefused, VacuumRobot

from .support_vacuum import (
    COMMAND,
    EMPTY_ADDRESS,
    KEY,
    OTHER_KEY,
    READ,
    FakeRobot,
    announcement,
    announcing,
    free_port,
    robot_at,
    vacuum_for,
)

# Long enough for a busy machine to answer on loopback, for the cases where nobody answers.
SHORT = 1.0
BROKEN = ["silent", "late", "closed", "cut", "checksum", "huge", "short"]


@pytest.fixture
async def robot() -> AsyncIterator[FakeRobot]:
    async with FakeRobot() as fake:
        yield fake
        assert fake.wrong == []


async def refusal(work: Awaitable[Any]) -> str:
    with pytest.raises(VacuumRefused) as refused:
        await work
    assert str(refused.value) == refused.value.code, "only the code"
    return refused.value.code


def value(controls: Controls, control: str) -> Any:
    return next(item["value"] for item in controls if item["id"] == control)


def test_the_limits_are_the_ones_of_the_phone() -> None:
    assert (vacuum_tuya.STEP_SECONDS, vacuum_tuya.LISTEN_SECONDS) == (3.0, 20.0)
    assert (vacuum_tuya.ROBOT_PORT, vacuum_tuya.PORTS) == (6668, (6666, 6667, 7000))


# --- reading ---


async def test_reads_in_one_connection_past_a_report_that_is_not_the_answer(
    robot: FakeRobot,
) -> None:
    reading = await vacuum_for(robot).read(robot_at())

    assert value(reading.controls, "battery") == 87
    assert reading.address == "127.0.0.1"
    assert (robot.connections, robot.commands) == (1, [])


@pytest.mark.parametrize("fault", BROKEN)
async def test_an_answer_that_does_not_come_whole_is_unreachable(
    robot: FakeRobot, fault: str
) -> None:
    robot.faults[READ] = fault
    vacuum = vacuum_for(robot, step=SHORT)

    assert await refusal(vacuum.read(robot_at())) == "unreachable"
    assert await refusal(vacuum.command(robot_at(), "dock", None)) == "unreachable"
    assert robot.commands == []


async def test_a_late_answer_is_not_the_one_of_the_next_reading(robot: FakeRobot) -> None:
    robot.faults[READ] = "late"
    vacuum = vacuum_for(robot, step=SHORT)
    assert await refusal(vacuum.read(robot_at())) == "unreachable"

    robot.faults.clear()
    robot.points["8"] = 50
    robot.release.set()

    assert value((await vacuum.read(robot_at())).controls, "battery") == 50


@pytest.mark.parametrize("fault", ["no state", "deep", "empty"])
async def test_what_the_key_opens_and_is_no_state_failed(robot: FakeRobot, fault: str) -> None:
    robot.faults[READ] = fault

    assert await refusal(vacuum_for(robot).read(robot_at())) == "failed"


@pytest.mark.parametrize(
    "fields",
    [{"version": "3.4"}, {"version": ""}, {"product": "pu5cpxucdrdrr21a"}, {"product": ""}],
)
async def test_an_unknown_product_or_version_gets_no_connection(
    robot: FakeRobot, fields: dict[str, str]
) -> None:
    vacuum = vacuum_for(robot)

    assert await refusal(vacuum.read(robot_at(**fields))) == "not_known"
    assert await refusal(vacuum.command(robot_at(**fields), "cleaning", True)) == "not_known"
    assert (robot.connections, robot.received) == (0, 0)


# --- the key ---


async def test_a_key_that_the_robot_refused_is_not_tried_again_there(robot: FakeRobot) -> None:
    vacuum = vacuum_for(robot)
    wrong = robot_at(key=OTHER_KEY)

    assert await refusal(vacuum.read(wrong)) == "not_paired"
    assert await refusal(vacuum.read(wrong)) == "not_paired"
    assert await refusal(vacuum.command(wrong, "cleaning", True)) == "not_paired"
    assert (robot.connections, robot.commands) == (1, [])

    assert (await vacuum.read(robot_at())).controls
    assert robot.connections == 2


async def test_a_key_that_changed_stops_the_command_before_it_is_sent(robot: FakeRobot) -> None:
    robot.key = OTHER_KEY

    assert await refusal(vacuum_for(robot).command(robot_at(), "cleaning", True)) == "not_paired"
    assert robot.commands == []


@pytest.mark.parametrize("key", ["", "Synthetic+Key#0", "Synthetic+Key#012", "Synthétic+Key#01"])
async def test_what_cannot_be_a_key_gets_no_connection(robot: FakeRobot, key: str) -> None:
    assert await refusal(vacuum_for(robot).read(robot_at(key=key))) == "failed"
    assert robot.connections == 0


async def test_the_key_is_in_no_log_text_or_exception(
    robot: FakeRobot, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    vacuum = vacuum_for(robot, step=SHORT)
    accented = "Synthétic+Key#01"
    said = [repr(robot_at()), str(robot_at()), repr(vacuum)]

    async def keep(work: Awaitable[Any]) -> None:
        try:
            said.append(repr(await work))
        except VacuumRefused as refused:
            logging.getLogger("test").debug("refused", exc_info=refused)
            error: BaseException | None = refused
            while error is not None:
                said.extend([repr(error), str(error), *traceback.format_exception(error)])
                error = error.__context__

    await keep(vacuum.read(robot_at()))
    await keep(vacuum.command(robot_at(), "dock", None))
    await keep(vacuum.read(robot_at(key=accented)))
    await keep(vacuum.read(robot_at(key=OTHER_KEY)))
    for fault in ("silent", "cut", "deep"):
        robot.faults[COMMAND if fault == "silent" else READ] = fault
        await keep(vacuum.command(robot_at(), "dock", None))

    everything = "\n".join([*said, caplog.text])
    assert "refused" in caplog.text
    for key in (KEY, OTHER_KEY, accented):
        assert key not in everything
        assert key.encode().hex() not in everything


# --- commands ---


async def test_a_command_reads_sends_once_and_reads_again(robot: FakeRobot) -> None:
    controls = await vacuum_for(robot).command(robot_at(), "cleaning", True)

    assert value(controls, "cleaning") is True
    assert robot.commands == [{"1": True, "2": False}]
    assert robot.connections == 1


async def test_what_is_outside_the_table_is_refused_without_a_connection(robot: FakeRobot) -> None:
    vacuum = vacuum_for(robot)

    assert await refusal(vacuum.command(robot_at(), "suction", "strong")) == "invalid"
    assert await refusal(vacuum.command(robot_at(), "battery", None)) == "invalid"
    assert robot.connections == 0


@pytest.mark.parametrize("fault", BROKEN)
async def test_a_command_without_an_answer_is_uncertain_and_goes_once(
    robot: FakeRobot, fault: str
) -> None:
    robot.faults[COMMAND] = fault

    vacuum = vacuum_for(robot, step=SHORT)

    assert await refusal(vacuum.command(robot_at(), "dock", None)) == "uncertain"
    assert robot.commands == [{"4": "chargego"}]
    assert robot.connections == 1


@pytest.mark.parametrize("fault", [*BROKEN, "no state"])
async def test_a_command_that_is_not_confirmed_by_the_reading_is_uncertain(
    robot: FakeRobot, fault: str
) -> None:
    robot.faults_after_command[READ] = fault

    vacuum = vacuum_for(robot, step=SHORT)

    assert await refusal(vacuum.command(robot_at(), "dock", None)) == "uncertain"
    assert robot.commands == [{"4": "chargego"}]


async def test_a_command_that_the_robot_refuses_failed(robot: FakeRobot) -> None:
    robot.faults[COMMAND] = "refused"

    assert await refusal(vacuum_for(robot).command(robot_at(), "cleaning", True)) == "failed"
    assert len(robot.commands) == 1


# --- addresses ---


@pytest.mark.parametrize(
    ("address", "allowed"),
    [
        ("192.168.0.77", True),
        ("192.168.0.10", False),
        ("192.168.0.255", False),
        ("192.168.1.77", False),
        ("203.0.113.5", False),
        ("127.0.0.1", False),
        ("robot.local", False),
        ("fd00::1", False),
        ("", False),
    ],
)
def test_only_private_addresses_of_the_networks_of_the_pc_are_contacted(
    monkeypatch: pytest.MonkeyPatch, address: str, allowed: bool
) -> None:
    cards = [LocalInterface("192.168.0.10", 24), LocalInterface("203.0.113.9", 24)]
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: cards)

    assert home_addresses()(address) is allowed


async def test_an_address_outside_the_home_gets_no_connection(robot: FakeRobot) -> None:
    vacuum = vacuum_for(robot, home=lambda: lambda _: False)

    assert await refusal(vacuum.read(robot_at())) == "unreachable"
    assert await refusal(vacuum.command(robot_at(), "dock", None)) == "unreachable"
    assert robot.connections == 0


def listening(robot: FakeRobot, **limits: Any) -> tuple[TuyaVacuum, int]:
    port = free_port()
    return vacuum_for(robot, heard=(port,), step=SHORT, **limits), port


async def test_a_reading_follows_the_robot_to_its_new_address(robot: FakeRobot) -> None:
    vacuum, port = listening(robot)

    reading = await announcing(port, announcement(), lambda: vacuum.read(robot_at(EMPTY_ADDRESS)))

    assert reading.address == "127.0.0.1"
    assert value(reading.controls, "battery") == 87
    assert robot.connections == 1


async def test_the_new_address_is_tried_once(robot: FakeRobot) -> None:
    robot.faults[READ] = "closed"
    vacuum, port = listening(robot)
    lost = robot_at(EMPTY_ADDRESS)

    assert await announcing(port, announcement(), lambda: refusal(vacuum.read(lost))) == (
        "unreachable"
    )
    assert robot.connections == 1


async def test_an_announcement_of_the_same_address_brings_no_second_try(robot: FakeRobot) -> None:
    robot.faults[READ] = "closed"
    vacuum, port = listening(robot)

    assert await announcing(port, announcement(), lambda: refusal(vacuum.read(robot_at()))) == (
        "unreachable"
    )
    assert robot.connections == 1


@pytest.mark.parametrize(
    "message",
    [
        pytest.param(announcement("synthetic0device0c3d4"), id="another device"),
        pytest.param(b"not of this protocol", id="other text"),
    ],
)
async def test_what_another_one_announces_is_ignored(robot: FakeRobot, message: bytes) -> None:
    vacuum, port = listening(robot, listen=0.3)
    lost = robot_at(EMPTY_ADDRESS)

    assert await announcing(port, message, lambda: refusal(vacuum.read(lost))) == "unreachable"
    assert robot.connections == 0


async def test_an_announcement_from_outside_the_home_does_not_hide_the_robot(
    robot: FakeRobot,
) -> None:
    outside = "127.0.0.3"
    vacuum, port = listening(robot, home=lambda: lambda address: address != outside)
    lost = robot_at(EMPTY_ADDRESS)

    async def with_the_robot() -> VacuumReading:
        return await announcing(port, announcement(), lambda: vacuum.read(lost))

    reading = await announcing(port, announcement(), with_the_robot, source=outside)

    assert reading.address == "127.0.0.1"


@pytest.mark.parametrize("fields", [{"version": "3.4"}, {"productKey": "other"}, {"version": []}])
async def test_a_robot_that_announces_what_is_not_spoken_gets_no_connection(
    robot: FakeRobot, fields: dict[str, Any]
) -> None:
    vacuum, port = listening(robot)
    lost = robot_at(EMPTY_ADDRESS)

    code = await announcing(port, announcement(**fields), lambda: refusal(vacuum.read(lost)))

    assert code == "not_known"
    assert robot.connections == 0


async def test_a_command_and_a_refused_key_do_not_listen(
    robot: FakeRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    def opened(port: int) -> None:
        raise AssertionError("listened")

    vacuum, _ = listening(robot)
    monkeypatch.setattr(vacuum_tuya, "open_port", opened)

    lost: VacuumRobot = robot_at(EMPTY_ADDRESS)
    assert await refusal(vacuum.command(lost, "dock", None)) == "unreachable"
    assert await refusal(vacuum.read(robot_at(key=OTHER_KEY))) == "not_paired"


async def test_without_a_port_to_listen_to_it_ends_at_once(robot: FakeRobot) -> None:
    vacuum, port = listening(robot)
    with vacuum_tuya.open_port(port):
        assert await refusal(vacuum.read(robot_at(EMPTY_ADDRESS))) == "unreachable"


async def test_a_reading_listens_again_after_one_that_heard_nothing(robot: FakeRobot) -> None:
    vacuum, port = listening(robot, listen=0.5)
    lost = robot_at(EMPTY_ADDRESS)
    assert await refusal(vacuum.read(lost)) == "unreachable"

    reading = await announcing(port, announcement(), lambda: vacuum.read(lost))

    assert reading.address == "127.0.0.1"
