"""Ponte do desktop seguro: quadros, pedidos, limites e a contagem da auditoria."""

import io
import json
from collections.abc import Callable

import pytest

from uniover_agent.core.pc.secure_desktop import (
    HEADER,
    MAX_BODY_BYTES,
    MAX_EVENTS,
    PROTOCOL_VERSION,
    SECRET_BYTES,
    AuditCounters,
    CaptureRequest,
    Hello,
    InputEvent,
    InputRequest,
    ProtocolError,
    RateLimiter,
    capture_message,
    encode_message,
    hello_message,
    input_message,
    parse_request,
    read_message,
)

SECRET = bytes(range(SECRET_BYTES))


def _reader(data: bytes) -> Callable[[int], bytes]:
    stream = io.BytesIO(data)

    def read_exact(size: int) -> bytes:
        chunk = stream.read(size)
        if len(chunk) != size:
            raise EOFError
        return chunk

    return read_exact


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


# --- quadros ----------------------------------------------------------------------------------


def test_frame_round_trip_with_body() -> None:
    data = encode_message({"op": "state"}, b"abc")
    header, body = read_message(_reader(data), max_body=MAX_BODY_BYTES)
    assert header == {"op": "state"}
    assert body == b"abc"


def test_frame_rejects_oversized_json_before_reading_it() -> None:
    data = HEADER.pack(10_000_000, 0)
    with pytest.raises(ProtocolError):
        read_message(_reader(data))


def test_frame_rejects_oversized_body() -> None:
    data = HEADER.pack(2, 10) + b"{}"
    with pytest.raises(ProtocolError):
        read_message(_reader(data), max_body=5)


def test_frame_rejects_non_object_json() -> None:
    raw = json.dumps([1]).encode()
    with pytest.raises(ProtocolError):
        read_message(_reader(HEADER.pack(len(raw), 0) + raw))


def test_frame_decodes_raw_utf8_and_ascii_escaped() -> None:
    raw = '{"op":"state","name":"á"}'.encode()
    header, _ = read_message(_reader(HEADER.pack(len(raw), 0) + raw))
    assert header["name"] == "á"
    escaped = b'{"op":"state","name":"\\u00e1"}'
    header, _ = read_message(_reader(HEADER.pack(len(escaped), 0) + escaped))
    assert header["name"] == "á"


def test_frame_rejects_bad_utf8_and_deep_nesting() -> None:
    bad = b'{"op":"\xff"}'
    with pytest.raises(ProtocolError):
        read_message(_reader(HEADER.pack(len(bad), 0) + bad))
    deep = b"[" * 20_000 + b"]" * 20_000
    with pytest.raises(ProtocolError):
        read_message(_reader(HEADER.pack(len(deep), 0) + deep), max_json=len(deep))


def test_hello_rejects_whitespace_secret_of_right_length() -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "hello", "v": PROTOCOL_VERSION, "secret": " " * (SECRET_BYTES * 2)})


def test_frame_truncated_is_eof() -> None:
    data = encode_message({"op": "state"})[:-1]
    with pytest.raises(EOFError):
        read_message(_reader(data))


# --- pedidos ----------------------------------------------------------------------------------


def test_input_message_round_trip() -> None:
    events = [InputEvent("mouse", 0x8001 | 0x4000, 100, 200), InputEvent("keyboard", 0x2, vk=0x0D)]
    request = parse_request(input_message(events))
    assert request == InputRequest(tuple(events))


@pytest.mark.parametrize(
    "event",
    [
        ["mouse", 0x10000, 0, 0, 0, 0, 0],  # flag fora do conjunto
        ["keyboard", 0x10, 0, 0, 0, 0x41, 0],  # flag de teclado desconhecida
        ["keyboard", 0, 5, 0, 0, 0x41, 0],  # teclado com deslocamento
        ["mouse", 0, 0, 0, 0, 0x41, 0],  # mouse com tecla
        ["mouse", 0, True, 0, 0, 0, 0],  # booleano não é número
        ["mouse", 0, 0, 0, 0, 0],  # campos de menos
        ["pen", 0, 0, 0, 0, 0, 0],
    ],
)
def test_input_rejects_malformed_events(event: list[object]) -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "input", "events": [event]})


def test_input_rejects_oversized_batch() -> None:
    events = [["keyboard", 0, 0, 0, 0, 0x41, 0]] * (MAX_EVENTS + 1)
    with pytest.raises(ProtocolError):
        parse_request({"op": "input", "events": events})


@pytest.mark.parametrize(
    "bbox",
    [[0, 0, 0, 10], [10, 0, 0, 10], [0, 0, 20000, 10], [0, 0, 1], [0, 0, 16384, 16384]],
)
def test_capture_rejects_bad_bbox(bbox: list[int]) -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "capture", "bbox": bbox})


def test_hello_requires_hex_secret_of_right_size() -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "hello", "v": 1, "secret": "ab"})
    with pytest.raises(ProtocolError):
        parse_request({"op": "hello", "v": 1, "secret": "zz" * SECRET_BYTES})


def test_unknown_op_is_rejected() -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "exec", "cmd": "calc"})


def test_hello_and_capture_messages_round_trip() -> None:
    assert parse_request(hello_message(SECRET)) == Hello(PROTOCOL_VERSION, SECRET)
    assert parse_request(capture_message((-10, 0, 90, 50))) == CaptureRequest(-10, 0, 90, 50)


# --- limites e auditoria ----------------------------------------------------------------------


def test_rate_limiter_refills_up_to_burst() -> None:
    clock = Clock()
    limiter = RateLimiter(rate=2.0, burst=3.0, monotonic=clock)
    assert limiter.take(3.0)
    assert not limiter.take()
    clock.now = 0.5
    assert limiter.take()
    assert not limiter.take()
    clock.now = 100.0
    assert limiter.take(3.0)
    assert not limiter.take()


def test_audit_counters_summary_and_reset() -> None:
    audit = AuditCounters()
    assert not audit.busy()
    audit.connections = 1
    audit.input_events = 2
    audit.reject("rate")
    audit.reject("rate")
    audit.desktops.add("Winlogon")
    assert audit.busy()
    assert audit.summary() == (
        "conexões=1 recusadas=0 lotes=0 eventos=2 capturas=0 rejeitados=[rate=2] desktops=Winlogon"
    )
    audit.reset()
    assert not audit.busy()
    assert audit.summary().endswith("rejeitados=[] desktops=-")


@pytest.mark.parametrize(
    "field_name, value",
    [
        ("connections", 1),
        ("refused", 1),
        ("input_batches", 1),
        ("input_events", 1),
        ("captures", 1),
        ("rejected", {"rate": 1}),
        ("desktops", {"Winlogon"}),
    ],
)
def test_audit_busy_covers_every_field(field_name: str, value: object) -> None:
    audit = AuditCounters()
    assert not audit.busy()
    setattr(audit, field_name, value)
    assert audit.busy()


def test_read_message_rejects_body_by_default() -> None:
    data = HEADER.pack(2, 1) + b"{}" + b"x"
    with pytest.raises(ProtocolError):
        read_message(_reader(data))
    _, body = read_message(_reader(data), max_body=MAX_BODY_BYTES)
    assert body == b"x"


def test_rate_limiter_ignores_backward_clock_step() -> None:
    clock = Clock()
    clock.now = 10.0
    limiter = RateLimiter(rate=1.0, burst=2.0, monotonic=clock)
    assert limiter.take(1.0)
    clock.now = 5.0
    assert limiter.take(1.0)
    assert not limiter.take(1.0)


@pytest.mark.parametrize("amount", [0.0, -1.0, float("nan"), float("inf")])
def test_rate_limiter_rejects_invalid_amount(amount: float) -> None:
    limiter = RateLimiter(rate=1.0, burst=3.0, monotonic=Clock())
    assert not limiter.take(amount)
    assert limiter.take(3.0)


def test_audit_summary_sanitizes_desktop_names() -> None:
    audit = AuditCounters()
    audit.desktops.add("Winlogon\r\nforged=1,x y")
    line = audit.summary()
    assert "\n" not in line
    assert "\r" not in line
    assert "forged=1" not in line
    assert "Winlogon??forged?1?x?y" in line
