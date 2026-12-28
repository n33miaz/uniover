"""What the table says of a robot vacuum: the words that are shown and the points that are sent."""

import json
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.vacuum_tuya import products
from uniover_agent.core import EnvelopeGate
from uniover_agent.core.vacuum import controls_of, points_of
from uniover_agent.ports.vacuum import VacuumRefused

from .support_vacuum import KNOWN, STATE

CONTRACT = Path(__file__).resolve().parents[3] / "contracts" / "vacuum" / "products.json"
EXAMPLE = CONTRACT.parents[1] / "agent" / "examples" / "valid" / "vacuum.state.v1.json"
PACKAGED = Path(__file__).resolve().parents[1] / "src/uniover_agent/adapters/vacuum_products.json"
ENTRIES = products()[KNOWN]
IDS = "cleaning dock state battery locate suction water error minutes area".split()


def values(points: dict[str, Any]) -> dict[str, Any]:
    return {item["id"]: item["value"] for item in controls_of(ENTRIES, points) if "value" in item}


@pytest.mark.skipif(not CONTRACT.is_file(), reason="contracts/ is out of reach")
def test_the_packaged_table_is_the_one_of_the_contract() -> None:
    assert PACKAGED.read_bytes() == CONTRACT.read_bytes()


def test_the_table_is_read_from_the_package() -> None:
    assert list(products()) == [KNOWN]


def test_says_what_the_table_has_in_its_order_and_nothing_else() -> None:
    assert [item["id"] for item in controls_of(ENTRIES, STATE)] == IDS
    assert values(STATE) == {
        "cleaning": False,
        "state": "charging",
        "battery": 87,
        "suction": "medium",
        "water": "low",
        "error": "none",
        "minutes": 42,
        "area": 31,
    }


def test_a_control_has_only_the_fields_that_it_has() -> None:
    controls = {item["id"]: item for item in controls_of(ENTRIES, {})}

    assert controls["dock"] == {
        "id": "dock",
        "kind": "action",
        "place": "main",
        "label": "Voltar à Base",
    }
    assert controls["battery"] == {
        "id": "battery",
        "kind": "info",
        "place": "main",
        "label": "Bateria",
        "value": None,
        "unit": "%",
    }
    words = [option["id"] for option in controls["state"]["options"]]
    assert words.count("cleaning") == 1
    assert "unit" not in controls["state"]
    assert "options" not in controls["cleaning"]


@pytest.mark.parametrize("points", [STATE, {}, STATE | {"28": 3, "5": "smart", "1": True}])
def test_what_is_read_fits_the_message_of_the_contract(points: dict[str, Any]) -> None:
    uuid = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f"
    EnvelopeGate("pc-casa").check_outbound(
        {
            "v": 1,
            "id": uuid,
            "type": "vacuum.state.v1",
            "source": "agent:pc-casa",
            "target": "api",
            "ts": "2026-12-28T14:00:00Z",
            "correlationId": uuid,
            "body": {"robotId": uuid, "controls": controls_of(ENTRIES, points)},
        }
    )


@pytest.mark.skipif(not EXAMPLE.is_file(), reason="contracts/ is out of reach")
def test_gives_the_example_of_the_contract() -> None:
    example = json.loads(EXAMPLE.read_text(encoding="utf-8"))

    # The robot of the example says nothing of its water.
    points = {name: raw for name, raw in STATE.items() if name != "10"}
    assert controls_of(ENTRIES, points) == example["body"]["controls"]


@pytest.mark.parametrize(
    ("raw", "word"),
    [
        ("standby", "standby"),
        ("smart", "cleaning"),
        ("part_clean", "cleaning"),
        ("select_room", "rooms"),
        ("goto_charge", "returning"),
        ("a word of tomorrow", None),
        (3, None),
        (None, None),
        ([], None),
    ],
)
def test_the_state_is_a_word_of_the_table(raw: object, word: str | None) -> None:
    assert values({"5": raw})["state"] == word


@pytest.mark.parametrize(
    ("bits", "word"),
    [
        (0, "none"),
        (2, "leftWheelUp"),
        (512, "bumper"),
        (131072, "chargePort"),
        (256, "other"),
        (64 | 128, "cliff"),
        (1 | 1024, "dustBox"),
        ("2", None),
        (True, None),
        (2.0, None),
        (2**31, None),
    ],
)
def test_the_error_is_the_first_bit_of_the_table(bits: object, word: str | None) -> None:
    assert values({"28": bits})["error"] == word


def test_what_is_missing_or_of_another_type_is_null() -> None:
    odd = {"1": 1, "5": 3, "6": -1, "7": 2**31, "8": "87", "9": "hurricane", "10": True, "28": "2"}

    assert set(values(odd).values()) == {None}
    assert set(values({}).values()) == {None}


@pytest.mark.parametrize(
    ("points", "cleaning"),
    [
        ({"1": True, "2": False}, True),
        ({"1": True, "2": True}, False),
        ({"1": False, "2": False}, False),
        ({"1": True}, True),
        ({"1": True, "2": 0}, False),
        ({"2": False}, None),
    ],
)
def test_it_only_cleans_while_it_is_not_paused(
    points: dict[str, Any], cleaning: bool | None
) -> None:
    assert values(points)["cleaning"] is cleaning


@pytest.mark.parametrize(
    ("control", "value", "points"),
    [
        ("cleaning", True, {"1": True, "2": False}),
        ("cleaning", False, {"1": False, "2": True}),
        ("dock", None, {"4": "chargego"}),
        ("locate", None, {"11": True}),
        ("suction", "low", {"9": "gentle"}),
        ("water", "medium", {"10": "middle"}),
    ],
)
def test_each_command_has_its_points(control: str, value: Any, points: dict[str, Any]) -> None:
    assert points_of(ENTRIES, control, value) == points


@pytest.mark.parametrize(
    ("control", "value"),
    [
        ("cleaning", "true"),
        ("cleaning", 1),
        ("cleaning", None),
        ("suction", "strong"),
        ("dock", True),
        ("battery", None),
        ("battery", 100),
        ("13", True),
        ("", None),
    ],
)
def test_what_is_outside_the_table_is_invalid(control: str, value: Any) -> None:
    with pytest.raises(VacuumRefused) as refused:
        points_of(ENTRIES, control, value)

    assert refused.value.code == "invalid"
