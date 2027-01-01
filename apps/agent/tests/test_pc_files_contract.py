"""The `pc.files.*` messages and the `files` channel frame: what the contract takes and refuses."""

import hashlib
import json
import struct
from pathlib import Path
from typing import Any, Final

import pytest

from uniover_agent.contracts.registry import MESSAGE_MODELS
from uniover_agent.core import Accepted, EnvelopeGate, Rejected
from uniover_agent.core.pc.files.paths import FileRefusedError, check_path

ID: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f"
OTHER_ID: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e00"
NOW: Final = "2026-12-23T14:00:00Z"
FOLDER: Final = {"root": "documents", "path": ["Projetos"]}
MAX_SAFE_INTEGER: Final = 2**53 - 1

FROM_API: Final = {
    "pc.files.roots.query.v1",
    "pc.files.list.query.v1",
    "pc.files.change.v1",
    "pc.files.put.begin.v1",
    "pc.files.get.begin.v1",
    "pc.files.cancel.v1",
    "pc.files.access.query.v1",
    "pc.files.access.off.v1",
}
FROM_AGENT: Final = {
    "pc.files.roots.v1",
    "pc.files.list.v1",
    "pc.files.put.ready.v1",
    "pc.files.get.ready.v1",
    "pc.files.access.v1",
}

EXAMPLES: Final = Path(__file__).resolve().parents[3] / "contracts" / "agent" / "examples"
needs_examples = pytest.mark.skipif(
    not EXAMPLES.is_dir(), reason="contracts/ is out of reach (agent tested alone)"
)


@pytest.fixture(scope="module")
def gate() -> EnvelopeGate:
    return EnvelopeGate("pc-casa")


def envelope(message_type: str, body: dict[str, Any], **extra: Any) -> dict[str, Any]:
    from_api = message_type in FROM_API or message_type.startswith("pc.rtc.")
    return {
        "v": 1,
        "id": ID,
        "type": message_type,
        "source": "api" if from_api else "agent:pc-casa",
        "target": "agent:pc-casa" if from_api else "api",
        "ts": NOW,
        "correlationId": None if from_api else OTHER_ID,
        **extra,
        "body": body,
    }


def accepts(gate: EnvelopeGate, message_type: str, body: dict[str, Any], **extra: Any) -> bool:
    assert message_type in MESSAGE_MODELS
    message = envelope(message_type, body, **extra)
    if message["source"] == "api":
        outcome = gate.check_inbound(json.dumps(message))
        assert isinstance(outcome, Accepted) or outcome.reason == "fora_do_contrato"
        return not isinstance(outcome, Rejected)
    try:
        gate.check_outbound(message)
    except ValueError:
        return False
    return True


def put(**changes: Any) -> dict[str, Any]:
    body = {"transferId": OTHER_ID, "folder": FOLDER, "name": "foto.jpg", "size": 10}
    return {key: value for key, value in (body | changes).items() if value is not None}


def entry(**changes: Any) -> dict[str, Any]:
    item = {"name": "a.txt", "kind": "file", "size": 1, "modifiedAt": NOW, "onPc": True}
    return {key: value for key, value in (item | changes).items() if value is not None}


def test_the_contract_has_every_file_message() -> None:
    known = {name for name in MESSAGE_MODELS if name.startswith("pc.files.")}
    assert known == FROM_API | FROM_AGENT


@pytest.mark.parametrize(
    "name",
    [
        "foto.jpg",
        "relatório final.pdf",
        ".gitignore",
        "a" * 255,
        "console.txt",
        "com.txt",
        "com10",
        "日本語",
        "nome (2).txt",
        "",
        ".",
        "..",
        "a.",
        "a ",
        "a\\b",
        "a/b",
        "..\\a",
        "../a",
        "C:",
        "a.txt:stream",
        "a*",
        "a?",
        'a"b',
        "a<b",
        "a>b",
        "a|b",
        "a\nb",
        "a\n",
        "\x00",
        "a\x7f",
        "a\x85",
        "a" * 256,
        "con",
        "CON",
        "Nul.txt",
        "NUL .txt",
        "aux.tar.gz",
        "prn",
        "COM1",
        "com0.log",
        "lpt9.txt",
        "lpt¹",
        "CONIN$",
        "conout$.txt",
    ],
)
def test_a_name_on_the_wire_follows_the_rule_of_the_store(gate: EnvelopeGate, name: str) -> None:
    try:
        check_path("C:\\r", [name], max_path=1000)
        expected = True
    except FileRefusedError:
        expected = False
    query = {"folder": {"root": "documents", "path": [name]}}
    assert accepts(gate, "pc.files.list.query.v1", query) is expected
    assert accepts(gate, "pc.files.put.begin.v1", put(name=name)) is expected
    assert accepts(gate, "pc.files.list.v1", {**query, "items": [entry(name=name)], "at": NOW}) is (
        expected
    )


@pytest.mark.parametrize(
    "folder",
    [
        {"root": "C:\\Users", "path": []},
        {"root": "c:", "path": []},
        {"root": "/home", "path": []},
        {"root": "documents\n", "path": []},
        {"root": "", "path": []},
        {"root": "a" * 41, "path": []},
        {"root": "documents", "path": "Projetos\\2026"},
        {"root": "documents", "path": ["a"] * 121},
        {"root": "documents"},
        {"path": ["Projetos"]},
        {"root": "documents", "path": [], "fullPath": "C:\\Users"},
        "C:\\Users",
    ],
)
def test_an_address_is_a_root_id_plus_names(gate: EnvelopeGate, folder: Any) -> None:
    assert not accepts(gate, "pc.files.list.query.v1", {"folder": folder})


def test_the_root_itself_can_be_listed(gate: EnvelopeGate) -> None:
    assert accepts(gate, "pc.files.list.query.v1", {"folder": {"root": "inbox", "path": []}})


def test_a_root_shows_only_its_id_and_label(gate: EnvelopeGate) -> None:
    def roots(*items: dict[str, Any]) -> bool:
        return accepts(gate, "pc.files.roots.v1", {"roots": list(items), "at": NOW})

    assert roots()
    assert roots({"id": "inbox", "label": "Arquivos recebidos"})
    assert not roots({"id": "documents", "label": "C:\\Users\\ana\\Documents"})
    assert not roots({"id": "documents", "label": "Documentos", "path": "C:\\Users"})
    assert not roots(*({"id": f"r{n}", "label": "x"} for n in range(25)))


@pytest.mark.parametrize("message_type", sorted(FROM_API))
def test_every_command_carries_the_device_and_the_operation(message_type: str) -> None:
    # The PC approves each phone, so the command has to say which one is asking.
    assert {"deviceId", "deviceName", "operationId"} <= {
        field.alias or name for name, field in MESSAGE_MODELS[message_type].model_fields.items()
    }


CHANGE: Final = {"changeId": OTHER_ID, "folder": FOLDER}
TO: Final = {"root": "pictures", "path": []}


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({"kind": "folder", "newName": "Fotos"}, True),
        ({"kind": "folder"}, False),
        ({"kind": "folder", "newName": "Fotos", "names": ["a"]}, False),
        ({"kind": "folder", "newName": "Fotos", "to": TO}, False),
        ({"kind": "rename", "names": ["a"], "newName": "b"}, True),
        ({"kind": "rename", "names": ["a", "c"], "newName": "b"}, False),
        ({"kind": "rename", "names": ["a"]}, False),
        ({"kind": "rename", "newName": "b"}, False),
        ({"kind": "rename", "names": ["a"], "newName": "b", "conflict": "replace"}, False),
        ({"kind": "rename", "names": ["a"], "newName": "..\\b"}, False),
        ({"kind": "move", "names": ["a", "b"], "to": TO}, True),
        ({"kind": "move", "names": ["a"], "to": TO, "conflict": "replace"}, True),
        ({"kind": "move", "names": ["a"]}, False),
        ({"kind": "copy", "names": ["a"], "to": TO, "conflict": "refuse"}, True),
        ({"kind": "copy", "to": TO}, False),
        ({"kind": "copy", "names": ["a"], "to": TO, "newName": "b"}, False),
        ({"kind": "copy", "names": ["a"], "to": TO, "conflict": "overwrite"}, False),
        ({"kind": "recycle", "names": ["a"]}, True),
        ({"kind": "recycle", "names": [f"f{n}" for n in range(100)]}, True),
        ({"kind": "recycle", "names": [f"f{n}" for n in range(101)]}, False),
        ({"kind": "recycle", "names": ["a", "a"]}, False),
        ({"kind": "recycle", "names": []}, False),
        ({"kind": "recycle"}, False),
        ({"kind": "recycle", "names": ["a"], "to": TO}, False),
        ({"kind": "delete", "names": ["a"]}, False),
        ({"kind": "open", "names": ["a"]}, False),
        ({"names": ["a"]}, False),
    ],
)
def test_each_change_has_only_its_own_fields(
    gate: EnvelopeGate, fields: dict[str, Any], expected: bool
) -> None:
    assert accepts(gate, "pc.files.change.v1", {**CHANGE, **fields}) is expected


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (put(), True),
        (put(size=0), True),
        (put(size=MAX_SAFE_INTEGER, conflict="rename"), True),
        (put(conflict="ask"), False),
        (put(size=-1), False),
        (put(size=MAX_SAFE_INTEGER + 1), False),
        (put(size=1.5), False),
        (put(transferId="../../x"), False),
        (put(transferId=None), False),
        (put(name=None), False),
        (put(size=None), False),
    ],
)
def test_a_send_says_what_it_is_before_any_byte(
    gate: EnvelopeGate, body: dict[str, Any], expected: bool
) -> None:
    assert accepts(gate, "pc.files.put.begin.v1", body) is expected


def test_both_ways_say_where_the_transfer_goes_on(gate: EnvelopeGate) -> None:
    begin = {"transferId": OTHER_ID, "folder": FOLDER, "name": "foto.jpg", "offset": 1048576}
    assert accepts(gate, "pc.files.get.begin.v1", begin)
    assert not accepts(gate, "pc.files.get.begin.v1", begin | {"offset": -1})
    ready = {"transferId": OTHER_ID, "offset": 1048576, "at": NOW}
    assert accepts(gate, "pc.files.put.ready.v1", ready)
    assert accepts(gate, "pc.files.put.ready.v1", ready | {"missingBytes": 1})
    assert not accepts(gate, "pc.files.put.ready.v1", ready | {"missingBytes": 0})
    assert accepts(gate, "pc.files.get.ready.v1", ready | {"size": 3000000})
    assert not accepts(gate, "pc.files.get.ready.v1", ready)


def test_a_list_page_has_up_to_a_hundred_items_and_an_opaque_cursor(gate: EnvelopeGate) -> None:
    def page(count: int, **extra: Any) -> bool:
        items = [entry(name=f"f{n}") for n in range(count)]
        body = {"folder": FOLDER, "items": items, "at": NOW, **extra}
        return accepts(gate, "pc.files.list.v1", body)

    assert page(0)
    assert page(100, cursor="100")
    assert not page(101)
    for cursor in ("", "C:\\Users", "100\n", "a" * 201):
        assert not page(1, cursor=cursor)
        query = {"folder": FOLDER, "cursor": cursor}
        assert not accepts(gate, "pc.files.list.query.v1", query)
    assert accepts(gate, "pc.files.list.query.v1", {"folder": FOLDER, "order": "recent"})
    assert not accepts(gate, "pc.files.list.query.v1", {"folder": FOLDER, "order": "size"})


@pytest.mark.parametrize("field", ["name", "kind", "size", "modifiedAt", "onPc"])
def test_a_listed_item_is_complete(gate: EnvelopeGate, field: str) -> None:
    body = {"folder": FOLDER, "items": [entry(**{field: None})], "at": NOW}
    assert not accepts(gate, "pc.files.list.v1", body)


@pytest.mark.parametrize(
    ("scopes", "parent", "expected"),
    [
        (["files"], True, True),
        (["files"], False, False),
        (["pc", "files"], True, False),
        (["screen"], True, True),
        (["pc", "tv"], False, True),
    ],
)
def test_the_files_channel_is_its_own_and_hangs_on_the_pc_session(
    gate: EnvelopeGate, scopes: list[str], parent: bool, expected: bool
) -> None:
    body = {
        "sessionId": ID,
        "sdp": "v=0",
        "token": "a" * 43,
        "tokenTtlSeconds": 20,
        "maxLifetimeSeconds": 900,
        "scopes": scopes,
    }
    if parent:
        body["parentSessionId"] = OTHER_ID
    extra = {"deviceId": "3fa9c10d7be2465a"}
    assert accepts(gate, "pc.rtc.offer.v1", body, **extra) is expected


def test_the_access_says_on_or_off_and_nothing_else(gate: EnvelopeGate) -> None:
    for message_type in ("pc.files.access.query.v1", "pc.files.access.off.v1"):
        assert accepts(gate, message_type, {})
        assert not accepts(gate, message_type, {"state": "on"})
    answer = "pc.files.access.v1"
    assert accepts(gate, answer, {"state": "on", "since": NOW, "at": NOW})
    assert accepts(gate, answer, {"state": "off", "at": NOW})
    for body in ({"state": "ask", "at": NOW}, {"at": NOW}, {"state": "on", "since": 1, "at": NOW}):
        assert not accepts(gate, answer, body)


@needs_examples
def test_every_file_message_has_an_invalid_example() -> None:
    documents = map(Path.read_text, (EXAMPLES / "invalid").glob("pc-files-*.json"))
    assert {json.loads(text)["type"] for text in documents} == FROM_API | FROM_AGENT


FRAME: Final = struct.Struct(">4sBBH16sIQ")
END, ACK, ABORT = 1, 2, 4
MAX_MESSAGE: Final = 16 * 1024
BLOCK: Final = 1024 * 1024


@needs_examples
def test_the_frame_examples_follow_the_documented_header() -> None:
    text = (EXAMPLES / "files" / "frame.v1.json").read_text(encoding="utf-8")
    seen = set()
    for example in json.loads(text)["frames"]:
        raw = bytes.fromhex(example["hex"])
        magic, version, flags, length, transfer, block, offset = FRAME.unpack_from(raw)
        payload, rest = raw[FRAME.size : FRAME.size + length], raw[FRAME.size + length :]
        assert (magic, version) == (b"UOFF", 1)
        assert len(raw) <= MAX_MESSAGE
        assert transfer.hex() == example["transferId"].replace("-", "")
        assert (flags, block, offset) == (example["flags"], example["block"], example["offset"])
        assert payload.decode("ascii") == example["payload"]
        assert rest == (hashlib.sha256(payload).digest() if flags == END else b"")
        if flags in (0, END):
            assert offset // BLOCK == block
        seen.add(flags)
    assert seen == {0, END, ACK, ABORT}
