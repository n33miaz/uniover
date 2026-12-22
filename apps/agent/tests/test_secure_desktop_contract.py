"""Paridade do broker do desktop seguro: `contracts/agent/secure-desktop` contra `parse_request`.

O pipe liga o agente ao próprio ajudante e não passa pelo `EnvelopeGate`: o broker lê cada quadro à
mão em `parse_request`. Aqui os dois lados recebem a mesma entrada e precisam concordar. A única
folga permitida é o esquema aceitar o que o parser recusa nas regras que o JSON Schema não expressa
(`SCHEMA_ONLY_GAPS`): nada que o broker execute fica fora do esquema.
"""

import ast
import copy
import inspect
import json
import textwrap
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, cast, get_args

import pytest
from jsonschema import Draft202012Validator

from uniover_agent.adapters.pc_inputs import text_inputs
from uniover_agent.core.pc.secure_desktop import (
    COORD_LIMIT,
    KEYBOARD_FLAGS,
    MAX_EVENTS,
    MOUSE_FLAGS_ALL,
    PROTOCOL_VERSION,
    SECRET_BYTES,
    InputEvent,
    Op,
    ProtocolError,
    capture_message,
    challenge_message,
    hello_message,
    input_message,
    parse_request,
    unlock_message,
)
from uniover_agent.core.pc.unlock_gate import PROOF

SECURE = Path(__file__).resolve().parents[3] / "contracts" / "agent" / "secure-desktop"

pytestmark = pytest.mark.skipif(
    not SECURE.is_dir(), reason="pasta contracts/ fora do alcance (app testado sozinho)"
)

SECRET_HEX = "0123456789abcdef" * 4
KEY = ["keyboard", 0, 0, 0, 0, 65, 0]
MOVE = ["mouse", 1, 10, 10, 0, 0, 0]


def read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def load_schemas() -> dict[str, tuple[str, dict[str, Any]]]:
    """`op` -> (nome do esquema, esquema)."""
    if not SECURE.is_dir():
        return {}
    schemas: dict[str, tuple[str, dict[str, Any]]] = {}
    for path in sorted((SECURE / "messages").glob("*.schema.json")):
        schema = read(path)
        schemas[schema["properties"]["op"]["const"]] = (
            path.name.removesuffix(".schema.json"),
            schema,
        )
    return schemas


SCHEMAS = load_schemas()
VALIDATORS = {op: Draft202012Validator(schema) for op, (_, schema) in SCHEMAS.items()}


def load(folder: str) -> list[tuple[str, dict[str, Any]]]:
    if not SECURE.is_dir():
        return []
    return [(p.name, read(p)) for p in sorted((SECURE / "examples" / folder).glob("*.json"))]


def schema_accepts(document: dict[str, Any]) -> bool:
    op = document.get("op")
    validator = VALIDATORS.get(op) if isinstance(op, str) else None
    return validator is not None and bool(validator.is_valid(document))


def parser_accepts(document: dict[str, Any]) -> bool:
    try:
        parse_request(document)
    except ProtocolError:
        return False
    return True


def hello(**fields: Any) -> dict[str, Any]:
    return {"op": "hello", "v": PROTOCOL_VERSION, "secret": SECRET_HEX} | fields


def events(*batch: Any) -> dict[str, Any]:
    return {"op": "input", "events": list(batch)}


def capture(*bbox: Any) -> dict[str, Any]:
    return {"op": "capture", "bbox": list(bbox)}


# Entradas em que esquema e parser dão o mesmo veredito.
AGREED: list[Any] = [
    # hello: qualquer versão de 16 bits passa na forma (a troca de versão é do `BrokerSession`).
    pytest.param(hello(), True, id="hello"),
    pytest.param(hello(secret=SECRET_HEX.upper()), True, id="hello-uppercase-secret"),
    pytest.param(hello(v=0), True, id="hello-v-0"),
    pytest.param(hello(v=0xFFFF), True, id="hello-v-max"),
    pytest.param(hello(v=PROTOCOL_VERSION + 1), True, id="hello-other-version"),
    pytest.param(hello(extra=1), True, id="hello-extra-field"),
    pytest.param(hello(v=-1), False, id="hello-v-negative"),
    pytest.param(hello(v=0x10000), False, id="hello-v-too-big"),
    pytest.param(hello(v="1"), False, id="hello-v-string"),
    pytest.param(hello(v=True), False, id="hello-v-bool"),
    pytest.param({"op": "hello", "secret": SECRET_HEX}, False, id="hello-no-v"),
    pytest.param({"op": "hello", "v": 1}, False, id="hello-no-secret"),
    pytest.param(hello(secret=SECRET_HEX[:-1]), False, id="hello-secret-63"),
    pytest.param(hello(secret=SECRET_HEX + "0"), False, id="hello-secret-65"),
    pytest.param(hello(secret="g" * 64), False, id="hello-secret-not-hex"),
    pytest.param(hello(secret="ab " * 21 + "a"), False, id="hello-secret-spaces"),
    pytest.param(hello(secret=SECRET_HEX[:-1] + "\n"), False, id="hello-secret-newline"),
    # O `$` do `re` do Python casa antes de um `\n` final; o tamanho fixo fecha a brecha.
    pytest.param(hello(secret=SECRET_HEX + "\n"), False, id="hello-secret-trailing-newline"),
    pytest.param(hello(secret=int(SECRET_HEX, 16)), False, id="hello-secret-number"),
    # state
    pytest.param({"op": "state"}, True, id="state"),
    pytest.param({"op": "state", "desktop": "winlogon"}, True, id="state-extra-field"),
    # op
    pytest.param({}, False, id="no-op"),
    pytest.param({"op": None}, False, id="op-null"),
    pytest.param({"op": "State"}, False, id="op-wrong-case"),
    pytest.param({"op": "exec", "cmd": "calc"}, False, id="op-unknown"),
    # input: lote
    pytest.param(events(KEY) | {"extra": 1}, True, id="input-extra-field"),
    pytest.param(events(*[KEY] * MAX_EVENTS), True, id="input-256-events"),
    pytest.param(events(*[KEY] * (MAX_EVENTS + 1)), False, id="input-257-events"),
    pytest.param(events(), False, id="input-no-events"),
    pytest.param({"op": "input"}, False, id="input-events-missing"),
    pytest.param({"op": "input", "events": {"0": KEY}}, False, id="input-events-object"),
    pytest.param(events("keyboard"), False, id="input-event-not-list"),
    pytest.param(events(KEY[:6]), False, id="input-event-6-fields"),
    pytest.param(events([*KEY, 0]), False, id="input-event-8-fields"),
    pytest.param(events(["pen", 0, 0, 0, 0, 0, 0]), False, id="input-kind-unknown"),
    pytest.param(events([None, 0, 0, 0, 0, 0, 0]), False, id="input-kind-null"),
    # input: mouse
    pytest.param(events(["mouse", MOUSE_FLAGS_ALL, 0, 0, 0, 0, 0]), True, id="mouse-all-flags"),
    pytest.param(
        events(["mouse", 1, COORD_LIMIT, -COORD_LIMIT, 0, 0, 0]), True, id="mouse-coord-edges"
    ),
    pytest.param(events(["mouse", 0x800, 0, 0, -(1 << 31), 0, 0]), True, id="mouse-data-min"),
    pytest.param(events(["mouse", 0x800, 0, 0, (1 << 31) - 1, 0, 0]), True, id="mouse-data-max"),
    pytest.param(events(["mouse", 0x200, 0, 0, 0, 0, 0]), False, id="mouse-flag-0200"),
    pytest.param(events(["mouse", 0x400, 0, 0, 0, 0, 0]), False, id="mouse-flag-0400"),
    pytest.param(events(["mouse", 0x10000, 0, 0, 0, 0, 0]), False, id="mouse-flags-17-bits"),
    pytest.param(events(["mouse", -1, 0, 0, 0, 0, 0]), False, id="mouse-flags-negative"),
    pytest.param(events(["mouse", 1, COORD_LIMIT + 1, 0, 0, 0, 0]), False, id="mouse-dx-over"),
    pytest.param(events(["mouse", 1, 0, -COORD_LIMIT - 1, 0, 0, 0]), False, id="mouse-dy-under"),
    pytest.param(events(["mouse", 0x800, 0, 0, 1 << 31, 0, 0]), False, id="mouse-data-over"),
    pytest.param(
        events(["mouse", 0x800, 0, 0, -(1 << 31) - 1, 0, 0]), False, id="mouse-data-under"
    ),
    pytest.param(events(["mouse", 1, 0, 0, 0, 65, 0]), False, id="mouse-with-vk"),
    pytest.param(events(["mouse", 1, 0, 0, 0, 0, 30]), False, id="mouse-with-scan"),
    pytest.param(events(["mouse", 1, True, 0, 0, 0, 0]), False, id="mouse-dx-bool"),
    pytest.param(events(["mouse", 1, 0, "0", 0, 0, 0]), False, id="mouse-dy-string"),
    # input: teclado
    pytest.param(events(["keyboard", KEYBOARD_FLAGS, 0, 0, 0, 0xFE, 0xFFFF]), True, id="key-edges"),
    pytest.param(events(["keyboard", 0x10, 0, 0, 0, 65, 0]), False, id="key-flag-0010"),
    pytest.param(events(["keyboard", 0x8000, 0, 0, 0, 65, 0]), False, id="key-flag-8000"),
    pytest.param(events(["keyboard", 0, 1, 0, 0, 65, 0]), False, id="key-with-dx"),
    pytest.param(events(["keyboard", 0, 0, -1, 0, 65, 0]), False, id="key-with-dy"),
    pytest.param(events(["keyboard", 0, 0, 0, 120, 65, 0]), False, id="key-with-data"),
    pytest.param(events(["keyboard", 0, 0, 0, 0, 0xFF, 0]), False, id="key-vk-255"),
    pytest.param(events(["keyboard", 0, 0, 0, 0, 65, 0x10000]), False, id="key-scan-over"),
    pytest.param(events(["keyboard", 0, 0, 0, 0, None, 0]), False, id="key-vk-null"),
    pytest.param(events(["keyboard", 0, 0, 0, 0, -1, 0]), False, id="key-vk-negative"),
    pytest.param(events(["keyboard", 0, 0, 0, 0, 65, -1]), False, id="key-scan-negative"),
    # Texto Unicode: vk = 0 e o caractere em `scan` (`text_inputs`) é um evento válido.
    pytest.param(events(["keyboard", 4, 0, 0, 0, 0, 65]), True, id="key-unicode-vk-0"),
    pytest.param(events(["keyboard", 0, 0, 0, 0, 0, 0]), True, id="key-all-zero"),
    # capture: forma e alcance de cada lado
    pytest.param(capture(-10, 0, 90, 50), True, id="capture"),
    pytest.param(capture(0, 0, 640, 480) | {"extra": 1}, True, id="capture-extra-field"),
    pytest.param(capture(*[-COORD_LIMIT] * 2, *[1 - COORD_LIMIT] * 2), True, id="capture-low-edge"),
    pytest.param(capture(*[COORD_LIMIT - 1] * 2, *[COORD_LIMIT] * 2), True, id="capture-high-edge"),
    pytest.param({"op": "capture"}, False, id="capture-no-bbox"),
    pytest.param({"op": "capture", "bbox": {"left": 0}}, False, id="capture-bbox-object"),
    pytest.param(capture(0, 0, 10), False, id="capture-3-sides"),
    pytest.param(capture(0, 0, 10, 10, 10), False, id="capture-5-sides"),
    pytest.param(capture(0, 0, COORD_LIMIT + 1, 10), False, id="capture-side-over"),
    pytest.param(capture(-COORD_LIMIT - 1, 0, 10, 10), False, id="capture-side-under"),
    pytest.param(capture(0, False, 10, 10), False, id="capture-side-bool"),
    pytest.param(capture(0, 0, "10", 10), False, id="capture-side-string"),
]

# O esquema aceita e o parser recusa: regras que o JSON Schema não escreve. O parser decide.
SCHEMA_ONLY_GAPS: list[Any] = [
    # JSON Schema conta 1.0 como inteiro; o broker exige `int` de verdade (`type(value) is int`).
    pytest.param(hello(v=float(PROTOCOL_VERSION)), id="hello-v-float"),
    pytest.param(events(["mouse", 1.0, 0, 0, 0, 0, 0]), id="mouse-flags-float"),
    pytest.param(capture(0.0, 0, 10, 10), id="capture-side-float"),
    # Regras entre lados do recorte: largura e altura de 1 a 16384, largura x altura x 3 no corpo.
    pytest.param(capture(90, 0, -10, 50), id="capture-inverted"),
    pytest.param(capture(0, 0, 0, 10), id="capture-zero-width"),
    pytest.param(capture(0, 10, 10, 10), id="capture-zero-height"),
    pytest.param(capture(0, 0, 16385, 1), id="capture-side-16385"),
    pytest.param(capture(0, 0, 16384, 16384), id="capture-body-too-big"),
]


# Nomes que o despacho poderia aceitar além dos literais do próprio `parse_request`.
EXTRA_OP_CANDIDATES = ("status", "ping", "exec", "key", "type", "click", "close", "")


def dispatch_candidates() -> set[str]:
    """Todo literal de texto do `parse_request` real, `Op` e os esquemas: o que o despacho cita."""
    tree = ast.parse(textwrap.dedent(inspect.getsource(parse_request)))
    literals = {
        n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)
    }
    return literals | set(get_args(Op)) | set(SCHEMAS) | set(EXTRA_OP_CANDIDATES)


def dispatched_ops(parse: Callable[[Mapping[str, Any]], object], candidates: set[str]) -> set[str]:
    """As operações que `parse` aceita de fato: cada candidata, no lugar do `op` de cada exemplo."""
    accepted = set()
    for candidate in candidates:
        for _, document in load("valid"):
            try:
                parse({**document, "op": candidate})
            except ProtocolError:
                continue
            accepted.add(candidate)
            break
    return accepted


def test_every_parser_operation_has_a_schema() -> None:
    """O conjunto vem do despacho real do parser (sondado), não só do tipo `Op` nem de uma lista."""
    parser_ops = dispatched_ops(parse_request, dispatch_candidates())
    assert parser_ops
    assert parser_ops == set(get_args(Op))
    assert set(SCHEMAS) == parser_ops
    assert {document["op"] for _, document in load("valid")} == parser_ops


def test_an_operation_dispatched_outside_op_is_caught() -> None:
    """O ramo de `state` aceitando também `status`, com `Op` intacto, deixa o conjunto diferente."""

    def mutated(header: Mapping[str, Any]) -> object:
        return parse_request({**header, "op": "state"} if header.get("op") == "status" else header)

    ops = dispatched_ops(mutated, dispatch_candidates())
    assert "status" in ops
    assert ops != set(SCHEMAS)


STATE_BRANCH = '    if op == "state":\n'
# `status` com campo próprio: trocar só o `op` dos exemplos válidos nunca chega a esse ramo.
STATE_BRANCH_WITH_STATUS = (
    '    if op == "status" and type(header.get("session")) is int:\n'
    "        return StateRequest()\n" + STATE_BRANCH
)


def parse_request_with(old: str, new: str) -> Callable[[Mapping[str, Any]], object]:
    """O `parse_request` real com um trecho trocado, compilado no próprio módulo do broker."""
    source = textwrap.dedent(inspect.getsource(parse_request))
    assert source.count(old) == 1
    namespace = dict(vars(inspect.getmodule(parse_request)))
    exec(compile(source.replace(old, new), "<mutated parse_request>", "exec"), namespace)  # noqa: S102 - fonte do próprio repositório
    return cast("Callable[[Mapping[str, Any]], object]", namespace["parse_request"])


def test_an_operation_with_its_own_field_is_refused_before_dispatch() -> None:
    """Um ramo novo que exige um campo próprio escapa da sondagem; a guarda de `Op` o recusa."""
    mutated = parse_request_with(STATE_BRANCH, STATE_BRANCH_WITH_STATUS)
    assert "status" not in dispatched_ops(mutated, dispatch_candidates())
    with pytest.raises(ProtocolError):
        mutated({"op": "status", "session": 1})
    assert mutated({"op": "state"}) == parse_request({"op": "state"})


NON_OBJECT_ROOTS: list[Any] = [None, [], [{"op": "state"}], "state", 0, 1.5, True]


def refuses_non_objects(validator: Draft202012Validator) -> bool:
    return not any(validator.is_valid(root) for root in NON_OBJECT_ROOTS)


@pytest.mark.parametrize("op", sorted(SCHEMAS))
def test_each_schema_refuses_null_and_non_object_roots(op: str) -> None:
    """Direto no esquema, sem o seletor por `op`: o leitor do pipe só aceita um objeto."""
    assert refuses_non_objects(VALIDATORS[op])


def test_a_root_type_that_allows_null_is_caught() -> None:
    schema = copy.deepcopy(SCHEMAS["state"][1])
    schema["type"] = ["object", "null"]
    assert not refuses_non_objects(Draft202012Validator(schema))


def unicode_text_batch() -> dict[str, Any]:
    """O lote que o agente monta para digitar "A": vk = 0 e o caractere em `scan`."""
    wire = [
        [raw.kind, raw.flags, raw.dx, raw.dy, raw.data, raw.vk, raw.scan]
        for raw in text_inputs("A")
    ]
    return events(*wire)


def test_unicode_text_batch_is_valid_on_both_sides() -> None:
    batch = unicode_text_batch()
    assert all(event[5] == 0 and event[6] == ord("A") for event in batch["events"])
    assert VALIDATORS["input"].is_valid(batch)
    assert parser_accepts(batch)


def test_a_keyboard_vk_minimum_is_caught() -> None:
    schema = copy.deepcopy(SCHEMAS["input"][1])
    schema["properties"]["events"]["items"]["else"]["prefixItems"][5] = {"minimum": 1}
    assert parser_accepts(unicode_text_batch())
    assert not Draft202012Validator(schema).is_valid(unicode_text_batch())


def test_every_schema_is_keyed_by_op_and_stays_bare() -> None:
    for op, (name, schema) in SCHEMAS.items():
        Draft202012Validator.check_schema(schema)
        assert schema["title"] == name
        document = next(d for _, d in load("valid") if d["op"] == op)
        assert VALIDATORS[op].is_valid(document)
        assert not VALIDATORS[op].is_valid({"payload": document})


@pytest.mark.parametrize("op", sorted(SCHEMAS))
def test_each_schema_refuses_a_frame_without_op(op: str) -> None:
    """Julgado pelo próprio esquema, sem o seletor de `schema_accepts` (que já recusa sem `op`)."""
    document = next(d for _, d in load("valid") if d["op"] == op)
    bare = {key: value for key, value in document.items() if key != "op"}
    assert not VALIDATORS[op].is_valid(bare)
    assert not VALIDATORS[op].is_valid({})


@pytest.mark.parametrize(
    ("name", "document"), load("valid"), ids=lambda v: v if isinstance(v, str) else ""
)
def test_every_valid_example_is_accepted_on_both_sides(name: str, document: dict[str, Any]) -> None:
    assert name == f"{SCHEMAS[document['op']][0]}.json"
    assert schema_accepts(document)
    assert parser_accepts(document)


@pytest.mark.parametrize(
    ("name", "document"), load("invalid"), ids=lambda v: v if isinstance(v, str) else ""
)
def test_every_invalid_example_is_refused_on_both_sides(
    name: str, document: dict[str, Any]
) -> None:
    assert not schema_accepts(document), f"{name} passou no esquema"
    assert not parser_accepts(document), f"{name} passou no parser"


def test_too_many_events_example_is_one_valid_batch_plus_one_event() -> None:
    document = read(
        SECURE / "examples" / "invalid" / "pc-secure-desktop-input-too-many-events.json"
    )
    assert len(document["events"]) == MAX_EVENTS + 1
    trimmed = {"op": "input", "events": document["events"][:MAX_EVENTS]}
    assert schema_accepts(trimmed)
    assert parser_accepts(trimmed)


@pytest.mark.parametrize(("document", "accepted"), AGREED)
def test_schema_and_parser_agree(document: dict[str, Any], *, accepted: bool) -> None:
    assert schema_accepts(document) is accepted
    assert parser_accepts(document) is accepted


@pytest.mark.parametrize("document", SCHEMA_ONLY_GAPS)
def test_rules_the_schema_cannot_write_stay_in_the_parser(document: dict[str, Any]) -> None:
    assert schema_accepts(document)
    assert not parser_accepts(document)


def flag_edges() -> list[int]:
    """Cada bit sozinho e as duas pontas, por dentro e por fora, de cada faixa de 2048 valores: o
    esquema escreve a máscara de mouse como 32 faixas e a de teclado como 0..15."""
    edges = {-1, 0xFFFF, 0x10000, *range(33), *(1 << bit for bit in range(16))}
    for base in range(0, 0x10001, 2048):
        edges |= {base - 1, base, base + 0x1FF, base + 0x200, base + 0x3FF, base + 0x400}
    return sorted(edges)


@pytest.mark.parametrize("kind", ["mouse", "keyboard"])
def test_flag_values_at_every_mask_edge_get_the_same_verdict(kind: str) -> None:
    template = MOVE if kind == "mouse" else KEY
    mismatches = [
        flags
        for flags in flag_edges()
        if schema_accepts(events([kind, flags, *template[2:]]))
        != parser_accepts(events([kind, flags, *template[2:]]))
    ]
    assert mismatches == []


def test_frames_the_agent_builds_fit_the_schema() -> None:
    secret = bytes(range(SECRET_BYTES))
    built = [
        hello_message(secret),
        {"op": "state"},
        input_message(
            [InputEvent("mouse", 0x8001, 32768, 32768), InputEvent("keyboard", 2, vk=13, scan=28)]
        ),
        capture_message((-1920, 0, 0, 1080)),
        challenge_message(),
        unlock_message(bytes(range(PROOF.size))),
    ]
    for frame in built:
        wire = json.loads(json.dumps(frame))
        assert schema_accepts(wire), frame["op"]
        assert parser_accepts(wire), frame["op"]


def test_schema_bounds_follow_the_broker_constants() -> None:
    hello_schema, input_schema, capture_schema = (
        SCHEMAS[op][1] for op in ("hello", "input", "capture")
    )
    secret = hello_schema["properties"]["secret"]
    assert secret["pattern"] == f"^[0-9A-Fa-f]{{{SECRET_BYTES * 2}}}$"
    assert secret["minLength"] == secret["maxLength"] == SECRET_BYTES * 2
    proof = SCHEMAS["unlock"][1]["properties"]["proof"]
    assert proof["pattern"] == f"^[0-9A-Fa-f]{{{PROOF.size * 2}}}$"
    assert proof["minLength"] == proof["maxLength"] == PROOF.size * 2
    batch = input_schema["properties"]["events"]
    assert batch["maxItems"] == MAX_EVENTS
    for side in [
        *batch["items"]["prefixItems"][2:4],
        *capture_schema["properties"]["bbox"]["prefixItems"],
    ]:
        assert (side["minimum"], side["maximum"]) == (-COORD_LIMIT, COORD_LIMIT)
    assert batch["items"]["else"]["prefixItems"][1]["maximum"] == KEYBOARD_FLAGS
