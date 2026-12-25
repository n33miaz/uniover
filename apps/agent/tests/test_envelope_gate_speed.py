"""O portão resolve as referências do contrato uma vez, na partida, e recusa e aceita o mesmo."""

import json
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

from uniover_agent.core import envelope_gate
from uniover_agent.core.envelope_gate import Accepted, EnvelopeGate

from .support import AGENT_ID, dump, envelope

EXAMPLES = Path(__file__).resolve().parents[3] / "contracts" / "agent" / "examples"
FILES = sorted([*(EXAMPLES / "valid").glob("*.json"), *(EXAMPLES / "invalid").glob("*.json")])
COMMANDS: list[tuple[str, dict[str, Any]]] = [
    ("pc.key.v1", {"key": "ENTER"}),
    ("pc.key.v2", {"key": "ALT", "action": "DOWN"}),
    ("pc.pointer.v1", {"dx": 9, "dy": 5}),
    ("pc.text.v1", {"text": "abc"}),
    ("pc.volume.v1", {"level": 40}),
    ("pc.media.v1", {"action": "PLAY_PAUSE"}),
]


@pytest.mark.parametrize(("message_type", "body"), COMMANDS)
def test_a_command_looks_up_no_contract_reference(
    monkeypatch: pytest.MonkeyPatch, message_type: str, body: dict[str, Any]
) -> None:
    gate = EnvelopeGate(AGENT_ID)
    lookups: list[str] = []
    resolver = type(Registry().resolver())
    original = resolver.lookup

    def counted(self: Any, ref: str) -> Any:
        lookups.append(ref)
        return original(self, ref)

    monkeypatch.setattr(resolver, "lookup", counted)

    assert isinstance(gate.check_inbound(dump(envelope(message_type, body))), Accepted)
    assert lookups == []


def _errors(validator: Any, data: Any) -> list[tuple[list[Any], str]]:
    found = (
        (list(error.absolute_path), str(error.validator)) for error in validator.iter_errors(data)
    )
    return sorted(found, key=repr)


def test_the_resolved_contract_gives_the_same_errors_as_the_references() -> None:
    schemas = envelope_gate._load_schemas()
    registry: Registry[Any] = Registry().with_resources(
        [(schema["$id"], Resource.from_contents(schema)) for schema in schemas.values()]
    )
    checker = FormatChecker()
    gate = EnvelopeGate(AGENT_ID)
    compared = 0
    for path in FILES:
        example = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(example, dict):
            continue
        variants = [example, {}]
        variants += [{k: v for k, v in example.items() if k != gone} for gone in example]
        variants += [{**example, name: 7} for name in example]
        variants += [{**example, name: "Não Vale"} for name in (*example, "deviceId", "extra")]
        message_type = str(example.get("type"))
        pairs = [(gate._envelope, schemas["envelope.schema.json"])]
        if message_type in gate._by_type:
            pairs.append((gate._by_type[message_type], schemas[f"{message_type}.schema.json"]))
        for resolved, schema in pairs:
            reference = Draft202012Validator(schema, registry=registry, format_checker=checker)
            for data in variants:
                assert _errors(resolved, data) == _errors(reference, data), path.name
                compared += 1
    assert compared > len(FILES)
