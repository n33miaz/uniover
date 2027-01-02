"""The seal of `vacuum.key.put.v1`: the examples of the contract, and what must not open."""

import base64
import json
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from uniover_agent.adapters.vacuum_seal import SealKey
from uniover_agent.core.tv.access import SealedInvalid
from uniover_agent.ports.vacuum import VacuumRobot

from .support_vacuum_keys import (
    AGENT,
    CONTENT,
    FIRST,
    OTHER_ROBOT,
    ROBOT,
    SEAL_FILE,
    SECOND,
    seal,
)

VECTORS: list[dict[str, Any]] = (
    json.loads(SEAL_FILE.read_text(encoding="utf-8"))["vectors"] if SEAL_FILE.is_file() else []
)


@pytest.mark.parametrize("vector", VECTORS, ids=lambda vector: vector["code"])
def test_a_contract_vector_opens_with_its_key_and_gives_its_code(vector: dict[str, Any]) -> None:
    number = int.from_bytes(base64.b64decode(vector["agentPrivateKey"]))
    _, agent, robot, transfer, _ = vector["values"]
    key = SealKey(agent, robot, transfer, ec.derive_private_key(number, ec.SECP256R1()))
    assert (key.public_key, key.code) == (vector["agentPublicKey"], vector["code"])
    assert key.open(vector["sealed"]) == VacuumRobot(**json.loads(vector["content"]))


@pytest.mark.parametrize(
    "content",
    [
        "[]",
        "null",
        "not json",
        json.dumps(list(CONTENT.items())),
        *(json.dumps({**CONTENT, name: ""}) for name in CONTENT),
        *(json.dumps({**CONTENT, name: 5}) for name in CONTENT),
        *(json.dumps({k: v for k, v in CONTENT.items() if k != name}) for name in CONTENT),
        json.dumps({**CONTENT, "extra": "x"}),
        json.dumps({**CONTENT, "key": "\ud800"}),
        json.dumps(CONTENT)[:-1] + ', "key": "second"}',
        "[" * 1400,
    ],
)
def test_what_is_not_the_five_values_is_refused(content: str) -> None:
    key = SealKey(AGENT, ROBOT, FIRST)
    with pytest.raises(SealedInvalid):
        key.open(seal(key.public_key, content))


@pytest.mark.parametrize(
    "other",
    [
        {"purpose": "uniover-tv-access-v1"},
        {"agent": "notebook-do-quarto-2"},
        {"robot": OTHER_ROBOT},
        {"transfer": SECOND},
    ],
    ids=["tv", "pc", "robot", "delivery"],
)
def test_a_text_sealed_for_something_else_does_not_open(other: dict[str, str]) -> None:
    key = SealKey(AGENT, ROBOT, FIRST)
    with pytest.raises(SealedInvalid):
        key.open(seal(key.public_key, **other))


def test_a_key_opens_once() -> None:
    key = SealKey(AGENT, ROBOT, FIRST)
    sealed = seal(key.public_key)
    assert key.open(sealed) == VacuumRobot(**CONTENT)
    with pytest.raises(SealedInvalid):
        key.open(sealed)


def test_a_refused_text_says_nothing_of_what_it_carried() -> None:
    key = SealKey(AGENT, ROBOT, FIRST)
    with pytest.raises(SealedInvalid) as refused:
        key.open(seal(key.public_key, json.dumps({**CONTENT, "extra": "x"})))
    assert refused.value.args == ()
    assert refused.value.__cause__ is None
    assert refused.value.__suppress_context__
