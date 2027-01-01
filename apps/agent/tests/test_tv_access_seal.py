"""The seal of `tv.access.put.v1`: every example of the contract, and what must not open."""

import base64
import json
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from uniover_agent.adapters.tv_access_seal import SealKey
from uniover_agent.core.tv.access import PhonePermission, SealedInvalid

from .support_tv_access import (
    AGENT,
    CONTENT,
    FIRST,
    OTHER_TV,
    SECOND,
    TOKEN,
    TV,
    VECTORS_FILE,
    seal,
)

EXAMPLES: dict[str, Any] = (
    json.loads(VECTORS_FILE.read_text(encoding="utf-8"))
    if VECTORS_FILE.is_file()
    else {"vectors": [], "contents": []}
)
REFUSED = [case for case in EXAMPLES["contents"] if case["rule"] is not None]
ACCEPTED = [case for case in EXAMPLES["contents"] if case["rule"] is None]


def key_of(vector: dict[str, Any]) -> SealKey:
    number = int.from_bytes(base64.b64decode(vector["agentPrivateKey"]))
    _, agent, tv, transfer, _ = vector["values"]
    return SealKey(agent, tv, transfer, ec.derive_private_key(number, ec.SECP256R1()))


@pytest.mark.parametrize("vector", EXAMPLES["vectors"], ids=lambda vector: vector["code"])
def test_a_contract_vector_opens_with_its_key_and_gives_its_code(vector: dict[str, Any]) -> None:
    key = key_of(vector)
    assert (key.public_key, key.code) == (vector["agentPublicKey"], vector["code"])
    assert key.open(vector["sealed"]) == PhonePermission(**json.loads(vector["content"]))


@pytest.mark.parametrize("case", ACCEPTED, ids=lambda case: case["case"])
def test_a_content_of_the_contract_is_accepted(case: dict[str, Any]) -> None:
    key = SealKey(AGENT, TV, FIRST)
    opened = key.open(seal(key.public_key, case["content"]))
    assert opened == PhonePermission(**json.loads(case["content"]))


@pytest.mark.parametrize("case", REFUSED, ids=lambda case: case["case"])
def test_a_content_outside_the_contract_is_refused(case: dict[str, Any]) -> None:
    key = SealKey(AGENT, TV, FIRST)
    with pytest.raises(SealedInvalid):
        key.open(seal(key.public_key, case["content"]))


@pytest.mark.parametrize(
    "content",
    [
        "[]",
        "null",
        "not json",
        json.dumps(list(CONTENT.items())),
        json.dumps({**CONTENT, "token": "\ud800"}),
        json.dumps(CONTENT)[:-1] + ', "token": "second"}',
        "[" * 1400,
    ],
    ids=["list", "null", "text", "pairs", "half-character", "repeated-field", "deep"],
)
def test_what_is_not_one_plain_permission_is_refused(content: str) -> None:
    key = SealKey(AGENT, TV, FIRST)
    with pytest.raises(SealedInvalid):
        key.open(seal(key.public_key, content))


def test_any_character_in_the_token_arrives_as_it_left() -> None:
    key = SealKey(AGENT, TV, FIRST)
    assert key.open(seal(key.public_key)).token == TOKEN


@pytest.mark.parametrize(
    "other",
    [
        {"purpose": "uniover-vacuum-key-v1"},
        {"agent": "notebook-do-quarto-2"},
        {"tv": OTHER_TV},
        {"transfer": SECOND},
    ],
    ids=["vacuum", "pc", "tv", "delivery"],
)
def test_a_text_sealed_for_something_else_does_not_open(other: dict[str, str]) -> None:
    key = SealKey(AGENT, TV, FIRST)
    with pytest.raises(SealedInvalid):
        key.open(seal(key.public_key, **other))


def test_a_text_sealed_for_another_key_does_not_open() -> None:
    with pytest.raises(SealedInvalid):
        SealKey(AGENT, TV, FIRST).open(seal(SealKey(AGENT, TV, FIRST).public_key))


def test_a_key_opens_once_even_when_the_first_text_was_refused() -> None:
    key = SealKey(AGENT, TV, FIRST)
    sealed = seal(key.public_key)
    key.open(sealed)
    with pytest.raises(SealedInvalid):
        key.open(sealed)

    failed = SealKey(AGENT, TV, FIRST)
    with pytest.raises(SealedInvalid):
        failed.open("AAAA")
    with pytest.raises(SealedInvalid):
        failed.open(seal(failed.public_key))


@pytest.mark.parametrize("sealed", ["", "AAAA", "not base64!", "A" * 128])
def test_a_text_that_is_not_a_seal_is_refused(sealed: str) -> None:
    with pytest.raises(SealedInvalid):
        SealKey(AGENT, TV, FIRST).open(sealed)


@pytest.mark.parametrize(
    "ids", [(AGENT + "\n", TV, FIRST), (AGENT, TV + "\n", FIRST), (AGENT, TV, FIRST + "\n")]
)
def test_a_line_break_in_an_id_makes_no_key(ids: tuple[str, str, str]) -> None:
    with pytest.raises(ValueError, match="line break"):
        SealKey(*ids)


def test_what_was_sealed_is_not_in_the_text_form() -> None:
    shown = repr(PhonePermission(**CONTENT))
    assert all(CONTENT[name] not in shown for name in ("device", "certificate"))
    assert "fake" not in shown
