"""The Tuya probe, against announcements made up here and sent on loopback (synthetic data only)."""

import binascii
import hashlib
import importlib.util
import ipaddress
import json
import socket
import struct
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

TOOL = Path(__file__).resolve().parents[1] / "tools" / "probe_tuya.py"
KEY = hashlib.md5(b"yGAdlopoPVldABfn", usedforsecurity=False).digest()
NONCE = b"synthetic-12"
DEVICE_ID = "synthetic0device0a1b2"
OTHER_ID = "synthetic0device0c3d4"
KNOWN_KEY = "7vx4ulan46paequq"
UNKNOWN_KEY = "syntheticproduct"
HOME = [ipaddress.IPv4Interface("192.168.0.10/24")]
# A network of one address: its broadcast address is itself, so nothing leaves the machine.
LOOPBACK = [ipaddress.IPv4Interface("127.0.0.1/32")]


def load_tool() -> ModuleType:
    spec = importlib.util.spec_from_file_location("probe_tuya", TOOL)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["probe_tuya"] = module
    spec.loader.exec_module(module)
    return module


tool = load_tool()


def body(version: str, device: str = DEVICE_ID, product: str = UNKNOWN_KEY) -> bytes:
    fields = {"ip": "192.168.0.77", "gwId": device, "productKey": product, "version": version}
    return json.dumps(fields).encode()


def ecb(data: bytes) -> bytes:
    fill = 16 - len(data) % 16
    encryptor = Cipher(algorithms.AES(KEY), modes.ECB()).encryptor()  # noqa: S305
    return encryptor.update(data + bytes([fill]) * fill) + encryptor.finalize()


def frame_55aa(payload: bytes) -> bytes:
    data = struct.pack(">5I", 0x55AA, 0, 0x13, len(payload) + 12, 0) + payload
    return data + struct.pack(">2I", binascii.crc32(data), 0xAA55)


def frame_6699(payload: bytes) -> bytes:
    header = struct.pack(">IHIII", 0x6699, 0, 0, 0x13, len(payload) + 28)
    return header + NONCE + AESGCM(KEY).encrypt(NONCE, payload, header[4:]) + b"\x00\x00\x99\x66"


def announcement(version: str, device: str = DEVICE_ID, product: str = UNKNOWN_KEY) -> bytes:
    data = body(version, device, product)
    if version == "3.1":
        return frame_55aa(data)
    return frame_6699(data) if version == "3.5" else frame_55aa(ecb(data))


def send(port: int, *messages: bytes) -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
        for message in messages:
            sender.sendto(message, ("127.0.0.1", port))


def read(message: bytes, address: str) -> Any:
    fields = tool.read_message(message)
    return None if fields is None else tool.announced_device(fields, address)


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


@pytest.mark.parametrize("version", ["3.1", "3.2", "3.3", "3.4", "3.5"])
def test_reads_the_announcement_of_each_version(version: str) -> None:
    device = read(announcement(version), "192.168.0.77")

    assert device == tool.Device(DEVICE_ID, "192.168.0.77", version, UNKNOWN_KEY)


@pytest.mark.parametrize(
    "message",
    [
        pytest.param(frame_6699(b"\x00\x00\x00\x00" + body("3.5")), id="return code"),
        pytest.param(frame_6699(body("3.5") + b"\x00\x00"), id="zeros at the end"),
        pytest.param(ecb(body("3.5")), id="no frame"),
    ],
)
def test_reads_the_other_shapes_of_a_message(message: bytes) -> None:
    assert read(message, "192.168.0.77").id == DEVICE_ID


@pytest.mark.parametrize("version", ["3.1", "3.3", "3.5"])
def test_a_message_cut_anywhere_is_ignored(version: str) -> None:
    message = announcement(version)

    for size in range(len(message)):
        assert read(message[:size], "192.168.0.77") is None


@pytest.mark.parametrize("version", ["3.1", "3.3", "3.5"])
def test_a_message_with_a_changed_byte_is_ignored(version: str) -> None:
    message = bytearray(announcement(version))
    message[40] ^= 0x01

    assert read(bytes(message), "192.168.0.77") is None


@pytest.mark.parametrize(
    "message",
    [
        pytest.param(b"", id="empty"),
        pytest.param(b"not of this protocol", id="other text"),
        pytest.param(frame_55aa(b""), id="no payload"),
        pytest.param(struct.pack(">4I", 0x55AA, 0, 0x13, 0) + b"\x00" * 16, id="no length"),
        pytest.param(struct.pack(">IHIII", 0x6699, 0, 0, 0x13, 3) + b"\x00" * 9, id="short GCM"),
        pytest.param(frame_55aa(b"{not json}"), id="not json"),
        pytest.param(frame_55aa(b'{"a":' * 20_000 + b"}"), id="nested too deep"),
        pytest.param(frame_55aa(ecb(b"[1]")), id="a list"),
        pytest.param(frame_55aa(b'{"from":"app","ip":"192.168.0.5"}'), id="question of an app"),
        pytest.param(frame_55aa(b'{"gwId":7}'), id="id of another type"),
        pytest.param(frame_55aa(b'{"gwId":"a1b2"}'), id="id that four characters show whole"),
        pytest.param(frame_55aa(b'{"gwId":"synthetic\\u001b[2J"}'), id="id with a terminal code"),
    ],
)
def test_what_is_no_announcement_is_ignored(message: bytes) -> None:
    assert read(message, "192.168.0.77") is None


def test_a_field_that_is_missing_or_not_plain_text_is_unknown() -> None:
    message = frame_55aa(json.dumps({"gwId": DEVICE_ID, "productKey": "a\x1b[2J"}).encode())

    device = read(message, "192.168.0.77")

    assert device == tool.Device(DEVICE_ID, "192.168.0.77", None, None)
    assert tool.line(device, full=False) == "version ?  productKey ?  id ...a1b2"


@pytest.mark.parametrize(
    ("address", "inside"),
    [("192.168.0.77", True), ("192.168.1.77", False), ("203.0.113.5", False), ("::1", False)],
)
def test_only_an_address_of_the_home_network_is_taken(address: str, inside: bool) -> None:
    assert tool.at_home(address, HOME) is inside


def test_the_home_networks_are_private(monkeypatch: pytest.MonkeyPatch) -> None:
    cards = [("192.168.0.10", 24), ("203.0.113.5", 24)]
    monkeypatch.setattr(tool, "scan_targets", lambda: cards)

    assert tool.home_networks() == HOME


@pytest.fixture
def listener() -> Iterator[socket.socket]:
    with tool.open_port(0) as opened:
        yield opened


def test_a_message_from_outside_the_home_network_is_refused(listener: socket.socket) -> None:
    send(listener.getsockname()[1], announcement("3.3"))

    assert tool.listen([listener], HOME, 0.2) == ([], 0)


def test_two_announcements_of_one_device_are_one(listener: socket.socket) -> None:
    question = frame_6699(b'{"from":"app","ip":"192.168.0.5"}')
    messages = [announcement("3.3")] * 2 + [announcement("3.5", OTHER_ID), question, b"broken"]
    send(listener.getsockname()[1], *messages)

    devices, unread = tool.listen([listener], LOOPBACK, 0.2)

    assert [device.id for device in devices] == [DEVICE_ID, OTHER_ID]
    assert unread == 1


def test_asks_once_with_a_message_that_devices_read(listener: socket.socket) -> None:
    assert tool.ask(LOOPBACK, listener.getsockname()[1]) is True

    message = listener.recv(4096)
    prefix, _, _, command, length = struct.unpack(">IHIII", message[:18])
    question = AESGCM(KEY).decrypt(message[18:30], message[30:-4], message[4:18])
    assert (prefix, command, length) == (0x6699, 0x25, len(message) - 22)
    assert json.loads(question) == {"from": "app", "ip": "127.0.0.1"}
    with pytest.raises(BlockingIOError):
        listener.recv(4096)


def test_a_question_that_cannot_leave_is_said() -> None:
    # An address of documentation: no card of this machine has it.
    assert tool.ask([ipaddress.IPv4Interface("192.0.2.1/32")], 9) is False


Run = Callable[..., tuple[int, str, str]]


@pytest.fixture
def run(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Run:
    """Runs the tool on free ports; the devices of the test answer its question."""

    def start(*arguments: str, answers: tuple[bytes, ...] = ()) -> tuple[int, str, str]:
        def ask(networks: list[ipaddress.IPv4Interface], port: int) -> bool:
            assert (networks, port) == (LOOPBACK, tool.ASK_PORT)
            send(port, *answers)
            return True

        monkeypatch.setattr(tool, "ask", ask)
        code: int = tool.main(["--seconds", "0.2", *arguments])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    ports = (free_port(), free_port(), free_port())
    monkeypatch.setattr(tool, "PORTS", ports)
    monkeypatch.setattr(tool, "ASK_PORT", ports[-1])
    monkeypatch.setattr(tool, "home_networks", lambda: LOOPBACK)
    return start


def test_one_line_for_each_device_without_the_id_or_the_address(run: Run) -> None:
    known = announcement("3.3", product=KNOWN_KEY)

    code, out, _ = run(answers=(known, announcement("3.5", OTHER_ID)))

    assert code == 0
    assert out.splitlines() == [
        f"version 3.3  productKey {KNOWN_KEY}  id ...a1b2  known: Smart 900",
        f"version 3.5  productKey {UNKNOWN_KEY}  id ...c3d4",
    ]


def test_full_shows_the_id_and_the_address(run: Run) -> None:
    _, out, _ = run("--full", answers=(announcement("3.4"),))

    assert out == (f"version 3.4  productKey {UNKNOWN_KEY}  id {DEVICE_ID}  address 127.0.0.1\n")


def test_json_is_one_document_with_the_same(run: Run) -> None:
    known = announcement("3.3", product=KNOWN_KEY)

    _, out, _ = run("--json", answers=(known, b"broken"))
    _, full, _ = run("--json", "--full", answers=(known,))

    device: dict[str, Any] = {"version": "3.3", "productKey": KNOWN_KEY, "known": "Smart 900"}
    assert json.loads(out) == {
        "devices": [device | {"id_end": "a1b2"}],
        "asked": True,
        "ports_not_heard": [],
        "messages_not_read": 1,
    }
    assert DEVICE_ID not in out
    assert "127.0.0.1" not in out
    assert json.loads(full)["devices"] == [
        device | {"id_end": "a1b2", "id": DEVICE_ID, "address": "127.0.0.1"}
    ]


def test_listen_only_does_not_ask(run: Run) -> None:
    code, out, err = run("--listen-only", answers=(announcement("3.5"),))

    assert (code, out) == (1, "")
    assert "no device" in err


def test_a_port_that_is_taken_is_named_and_the_others_go_on(run: Run) -> None:
    taken = tool.PORTS[0]
    with tool.open_port(taken):
        code, out, err = run(answers=(announcement("3.5"),))
        _, document, _ = run("--json", answers=(announcement("3.5"),))

    assert code == 0
    assert len(out.splitlines()) == 1
    assert f"port {taken} " in err
    assert json.loads(document)["ports_not_heard"] == [taken]


def test_no_question_when_its_answer_cannot_be_heard(run: Run) -> None:
    with tool.open_port(tool.ASK_PORT):
        _, document, _ = run("--json")

    assert json.loads(document)["asked"] is False


def test_every_port_taken_is_an_error(run: Run) -> None:
    held = [tool.open_port(port) for port in tool.PORTS]
    try:
        code, out, err = run()
    finally:
        for opened in held:
            opened.close()

    assert (code, out) == (2, "")
    assert all(f"port {port} " in err for port in tool.PORTS)


def test_no_home_network_is_an_error(run: Run, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tool, "home_networks", list)

    code, _, err = run()

    assert code == 2
    assert "home network" in err


@pytest.mark.parametrize("seconds", ["0", "-1", "nan", "inf", "3601", "soon"])
def test_a_time_out_of_range_is_refused(seconds: str) -> None:
    with pytest.raises(SystemExit) as stopped:
        tool.main(["--seconds", seconds])

    assert stopped.value.code == 2
