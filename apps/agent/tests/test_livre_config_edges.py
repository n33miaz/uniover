"""Casos de borda do escritor da configuração do launcher (ausente, corrompida, fora da faixa)."""

import json
from typing import Any

import pytest

from uniover_agent.core.tv.livre_config import (
    MAX_HIDDEN,
    MAX_ITEMS,
    PHOTO_NAME,
    InvalidConfigError,
    build_launcher_config,
    is_valid_package_name,
)


def build(body: Any, revision: int = 1, *, photo: bool = False) -> dict[str, Any]:
    return build_launcher_config(json.dumps(body), revision, photo=photo)


def packages(count: int) -> list[str]:
    return [f"com.app{i}" for i in range(count)]


@pytest.mark.parametrize("text", ["", "   ", "\n", "null", "true", "1", '"{}"', "[]", "{"])
def test_missing_or_non_object_text_is_refused(text: str) -> None:
    with pytest.raises(InvalidConfigError):
        build_launcher_config(text, 1, photo=False)


@pytest.mark.parametrize(
    "text",
    ['{"clock":{"enabled":true', '{"clock":{"enabled":true}}}', "{'clock':{}}", '{"a":NaN,}'],
)
def test_truncated_or_corrupted_json_is_refused(text: str) -> None:
    with pytest.raises(InvalidConfigError, match="não é JSON"):
        build_launcher_config(text, 1, photo=False)


def test_the_error_message_never_carries_the_content() -> None:
    with pytest.raises(InvalidConfigError) as caught:
        build_launcher_config('{"clock":{"size":"SEGREDO-123"}}', 1, photo=False)

    assert "SEGREDO-123" not in str(caught.value)


def test_empty_document_only_has_schema_and_revision() -> None:
    assert build({}, 7) == {"schema": 1, "revision": 7}


def test_absent_sections_are_not_invented() -> None:
    written = build({"clock": {}})

    assert written == {"schema": 1, "revision": 1, "clock": {}}


@pytest.mark.parametrize("section", ["clock", "wallpaper", "apps", "icons", "builtin", "sleep"])
@pytest.mark.parametrize("value", [None, [], "x", 1, True])
def test_a_section_that_is_not_an_object_is_refused(section: str, value: Any) -> None:
    with pytest.raises(InvalidConfigError, match="objeto esperado"):
        build({section: value})


@pytest.mark.parametrize("revision", [0, 1, 2147483647])
def test_revision_limits_are_accepted(revision: int) -> None:
    assert build({}, revision)["revision"] == revision


@pytest.mark.parametrize("revision", [-1, 2147483648, 2**63, 1.0, "1", None])
def test_revision_outside_the_range_or_type_is_refused(revision: Any) -> None:
    with pytest.raises(InvalidConfigError, match="revision"):
        build({}, revision)


@pytest.mark.parametrize("angle", [0, 45, 90, 135, 180, 225, 270, 315])
def test_every_valid_angle_is_accepted(angle: int) -> None:
    assert build({"wallpaper": {"angle": angle}})["wallpaper"]["angle"] == angle


@pytest.mark.parametrize("angle", [-45, -1, 1, 44, 46, 316, 360, 90.0, 90.5, "90", True, None])
def test_invalid_angles_are_refused(angle: Any) -> None:
    with pytest.raises(InvalidConfigError, match="angle"):
        build({"wallpaper": {"angle": angle}})


@pytest.mark.parametrize("dim", [0, 0.0, 0.4, 0.8, 1e-9])
def test_dim_limits_are_accepted(dim: float) -> None:
    assert build({"wallpaper": {"dim": dim}})["wallpaper"]["dim"] == dim


@pytest.mark.parametrize("dim", [-0.01, 0.81, 1, 1e999, -1e999, "0.5", None, False, True])
def test_dim_outside_the_range_or_type_is_refused(dim: Any) -> None:
    with pytest.raises(InvalidConfigError, match="dim"):
        build_launcher_config(
            '{"wallpaper":{"dim":' + json.dumps(dim).replace("Infinity", "1e999") + "}}",
            1,
            photo=False,
        )


@pytest.mark.parametrize("text", ["NaN", "Infinity", "-Infinity"])
def test_non_finite_dim_is_refused(text: str) -> None:
    with pytest.raises(InvalidConfigError, match="dim"):
        build_launcher_config('{"wallpaper":{"dim":' + text + "}}", 1, photo=False)


@pytest.mark.parametrize("minutes", [0, 1, 720])
def test_sleep_limits_are_accepted(minutes: int) -> None:
    assert build({"sleep": {"maxMinutes": minutes}})["sleep"]["maxMinutes"] == minutes


@pytest.mark.parametrize("minutes", [-1, 721, 10.0, 1.5, "30", None, False])
def test_sleep_outside_the_range_or_type_is_refused(minutes: Any) -> None:
    with pytest.raises(InvalidConfigError, match="maxMinutes"):
        build({"sleep": {"maxMinutes": minutes}})


@pytest.mark.parametrize("colors", [["#000000"], ["#fff000", "#ABCDEF"], ["#000000"] * 3])
def test_one_to_three_colors_are_accepted(colors: list[str]) -> None:
    assert build({"wallpaper": {"colors": colors}})["wallpaper"]["colors"] == colors


@pytest.mark.parametrize(
    "colors",
    [
        [],
        ["#000000"] * 4,
        ["#fff"],
        ["#12345g"],
        ["#1234567"],
        ["000000"],
        [" #000000"],
        ["#000000\n"],
        [0],
        [None],
        "#000000",
        None,
    ],
)
def test_invalid_colors_are_refused(colors: Any) -> None:
    with pytest.raises(InvalidConfigError, match="colors"):
        build({"wallpaper": {"colors": colors}})


@pytest.mark.parametrize("count", [0, 1, MAX_ITEMS])
def test_items_up_to_the_limit_are_accepted(count: int) -> None:
    assert build({"apps": {"items": packages(count)}})["apps"]["items"] == packages(count)


def test_items_over_the_limit_are_refused() -> None:
    with pytest.raises(InvalidConfigError, match=r"apps.items"):
        build({"apps": {"items": packages(MAX_ITEMS + 1)}})


def test_hidden_accepts_more_than_items_up_to_its_own_limit() -> None:
    assert len(build({"apps": {"hidden": packages(MAX_HIDDEN)}})["apps"]["hidden"]) == MAX_HIDDEN
    with pytest.raises(InvalidConfigError, match=r"apps.hidden"):
        build({"apps": {"hidden": packages(MAX_HIDDEN + 1)}})


def test_a_repeated_package_is_refused_even_at_the_limit() -> None:
    items = [*packages(MAX_ITEMS - 1), "com.app0"]

    with pytest.raises(InvalidConfigError, match="repetido"):
        build({"apps": {"items": items}})


def test_package_names_are_case_sensitive_for_duplicates() -> None:
    assert build({"apps": {"items": ["com.App", "com.app"]}})["apps"]["items"] == [
        "com.App",
        "com.app",
    ]


@pytest.mark.parametrize("item", [None, 1, ["a.b"], {"a": "b"}, True])
def test_non_string_package_items_are_refused(item: Any) -> None:
    with pytest.raises(InvalidConfigError, match="pacote"):
        build({"apps": {"items": [item]}})


@pytest.mark.parametrize(
    "name",
    ["com.app", "a.b", "A.B", "a_b.c_d", "a1.b2", "com.example.app.v2", "a" * 126 + ".b"],
)
def test_valid_package_names(name: str) -> None:
    assert is_valid_package_name(name)


@pytest.mark.parametrize(
    "name",
    [
        "",
        "app",
        ".app",
        "app.",
        "com..app",
        "1com.app",
        "com.1app",
        "com.app-x",
        "com.app ",
        "com.app\n",
        "com.ápp",
        "com/app",
        None,
        1,
        ["a.b"],
    ],
)
def test_invalid_package_names(name: Any) -> None:
    assert not is_valid_package_name(name)


def test_package_name_length_limit_is_255() -> None:
    at_limit = "a." + "b" * 253
    over_limit = "a." + "b" * 254

    assert len(at_limit) == 255
    assert is_valid_package_name(at_limit)
    assert not is_valid_package_name(over_limit)


@pytest.mark.parametrize(
    ("section", "field", "value"),
    [
        ("clock", "size", "small"),
        ("clock", "size", "large"),
        ("clock", "format", "auto"),
        ("wallpaper", "type", "solid"),
        ("apps", "mode", "all"),
        ("icons", "shape", "circle"),
        ("icons", "labels", "never"),
    ],
)
def test_enum_edges_are_accepted(section: str, field: str, value: str) -> None:
    assert build({section: {field: value}})[section][field] == value


@pytest.mark.parametrize("value", ["", "Small", "SMALL", " small", None, 1, True, ["small"], {}])
def test_enum_values_must_match_exactly(value: Any) -> None:
    with pytest.raises(InvalidConfigError, match=r"clock.size"):
        build({"clock": {"size": value}})


@pytest.mark.parametrize("value", [0, 1, "true", None, [], "false"])
def test_booleans_do_not_accept_other_types(value: Any) -> None:
    with pytest.raises(InvalidConfigError, match="booleano"):
        build({"builtin": {"sleep": value}})


def test_unknown_fields_are_refused_in_every_section() -> None:
    with pytest.raises(InvalidConfigError, match="campo desconhecido"):
        build({"sleep": {"maxMinutes": 1, "extra": 1}})
    with pytest.raises(InvalidConfigError, match="campo desconhecido"):
        build({"wallpaper": {"photo": "evil.jpg"}})
    with pytest.raises(InvalidConfigError, match="campo desconhecido"):
        build({"schema": 1})


def test_the_api_cannot_choose_the_photo_file_name() -> None:
    with pytest.raises(InvalidConfigError):
        build({"wallpaper": {"type": "photo", "photo": "../../x.jpg"}}, photo=True)


def test_photo_name_is_only_added_for_photo_type_with_photo() -> None:
    assert build({"wallpaper": {"type": "photo"}}, photo=True)["wallpaper"]["photo"] == PHOTO_NAME
    assert "photo" not in build({"wallpaper": {}}, photo=True)["wallpaper"]
    assert "photo" not in build({"clock": {}}, photo=True).get("wallpaper", {})


def test_sections_come_out_sorted_after_schema_and_revision() -> None:
    written = build({"sleep": {}, "clock": {}, "apps": {}})

    assert list(written) == ["schema", "revision", "apps", "clock", "sleep"]


def test_the_result_does_not_alias_the_input_lists() -> None:
    items = ["com.app"]
    document = {"apps": {"items": items}}

    written = build_launcher_config(json.dumps(document), 1, photo=False)
    written["apps"]["items"].append("com.other")

    assert items == ["com.app"]


def test_duplicate_json_keys_keep_the_last_value() -> None:
    written = build_launcher_config('{"sleep":{"maxMinutes":1,"maxMinutes":2}}', 1, photo=False)

    assert written["sleep"]["maxMinutes"] == 2


def test_integer_text_over_the_parser_digit_limit_is_refused() -> None:
    text = '{"sleep":{"maxMinutes":' + "9" * 5000 + "}}"

    with pytest.raises(InvalidConfigError):
        build_launcher_config(text, 1, photo=False)


@pytest.mark.xfail(
    strict=True,
    raises=RecursionError,
    reason="deeply nested input raises RecursionError instead of InvalidConfigError (#2084)",
)
def test_deeply_nested_json_is_refused_with_the_config_error() -> None:
    text = "[" * 1_000_000

    with pytest.raises(InvalidConfigError):
        build_launcher_config(text, 1, photo=False)
