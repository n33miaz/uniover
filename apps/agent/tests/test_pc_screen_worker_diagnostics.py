"""Cobre os diagnósticos que o worker de tela manda ao agente e a leitura do pipe.

Usa o canal falso de `test_pc_screen_worker.py`.
"""

import asyncio
import ctypes
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, nullcontext
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_worker, pc_screen_worker_pipe
from uniover_agent.adapters.pc_screen_worker import (
    CHUNK_BYTES,
    Capture,
    FrameRequest,
    Offer,
    Probes,
    ScreenSession,
)

from .test_pc_screen_worker import WORKER, Channel, session


async def test_worker_reports_init_timeout_during_sdp_negotiation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Quando o prazo da sessão vence durante a negociação do SDP,
    o worker deve reportar init_timeout.
    """
    loop = asyncio.get_running_loop()
    now = loop.time()
    monkeypatch.setattr(loop, "time", lambda: now)
    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    # Prazo curto: 1 segundo
    offer = Offer("oferta", "bilhete-de-teste", 10, 1)
    # Cria a sessão diretamente com o offer correto (o helper session() usa lifetime=60)
    connection = SimpleNamespace(_nominated={1: SimpleNamespace(remote_addr=("192.168.1.6", 1234))})
    measure = ScreenSession(offer)
    measure.peer = SimpleNamespace(
        connectionState="connected",
        sctp=SimpleNamespace(
            transport=SimpleNamespace(transport=SimpleNamespace(_connection=connection))
        ),
    )
    channel = Channel()
    measure.adopt(channel)
    peer_closed = asyncio.Event()
    answer_started = asyncio.Event()

    async def close_peer() -> None:
        peer_closed.set()

    # A resposta do SDP nunca retorna (bloqueia até o timeout do deadline).
    async def slow_answer(_sdp: str) -> str:
        answer_started.set()
        await asyncio.Event().wait()  # Bloqueia indefinidamente
        return "resposta"

    @asynccontextmanager
    async def viewing() -> AsyncIterator[None]:
        yield

    monkeypatch.setattr(measure.peer, "close", close_peer, raising=False)
    monkeypatch.setattr(measure, "answer", slow_answer)
    channel.message(k="auth", token=offer.token)
    replies: list[dict[str, str]] = []
    task = asyncio.create_task(
        measure.run(offer, asyncio.Event(), replies.append, viewing, Probes())
    )
    try:
        await answer_started.wait()
        # Avança o tempo virtual para além do deadline (1s)
        now = measure.deadline + 0.1
        # Cede controle para o loop processar o timeout
        for _ in range(10):
            await asyncio.sleep(0)
        assert task.done()
        await task
        assert peer_closed.is_set()
        # Deve reportar init_timeout, não ficar em silêncio (o que causaria init_failed no pai).
        assert len(replies) == 1
        assert replies[0]["code"] == "init_timeout"
        assert "Tempo limite" in replies[0]["error"]
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_worker_reports_sdp_syntax_error_diagnostic(monkeypatch: pytest.MonkeyPatch) -> None:
    offer = Offer("oferta-invalida", "bilhete-de-teste", 10, 60)
    measure, _ = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def invalid_answer(_sdp: str) -> str:
        raise ValueError("SDP com sintaxe inválida")

    monkeypatch.setattr(measure, "answer", invalid_answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)

    await measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())
    assert replies == [
        {"error": "Não foi possível aceitar a oferta da tela.", "code": "sdp_syntax"}
    ]


async def test_worker_reports_sdp_failed_diagnostic_on_generic_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, _ = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def failing_answer(_sdp: str) -> str:
        raise RuntimeError("falha genérica de conexão")

    monkeypatch.setattr(measure, "answer", failing_answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)

    await measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())
    assert replies == [
        {"error": "Não foi possível aceitar a oferta da tela.", "code": "sdp_failed"}
    ]


async def test_worker_reports_capture_error_diagnostic_and_stops_on_fatal_exception(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)

    async def failing_capture(_capture: Any, _request: FrameRequest, _previous: Any) -> Capture:
        raise RuntimeError("falha fatal no subsistema de captura")

    monkeypatch.setattr(f"{WORKER}.asyncio.to_thread", failing_capture)
    channel.message(k="auth", token=offer.token)

    task = asyncio.create_task(
        measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())
    )
    await asyncio.sleep(0.01)
    channel.message(k="s.get")

    with pytest.raises(RuntimeError, match="falha fatal no subsistema de captura"):
        await task

    assert replies[-1] == {
        "k": "error",
        "code": "capture_error",
        "error": "Falha no worker de tela.",
        "exception_type": "RuntimeError",
        "file": "test_pc_screen_worker_diagnostics.py",
        "line": str(failing_capture.__code__.co_firstlineno + 1),
    }
    assert "falha fatal no subsistema de captura" not in caplog.text
    assert measure.closed.is_set()


async def test_worker_reports_unavailable_tray_after_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    @asynccontextmanager
    async def unavailable_indicator() -> AsyncIterator[None]:
        assert replies == [{"sdp": "resposta-sdp"}]
        raise RuntimeError("O ícone não confirmou a exibição da tela.")
        yield

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    channel.message(k="auth", token=offer.token)

    await measure.run(offer, asyncio.Event(), replies.append, unavailable_indicator, Probes())

    assert replies[0] == {"sdp": "resposta-sdp"}
    failure = replies[1]
    assert set(failure) == {"k", "code", "error", "exception_type", "file", "line"}
    assert failure["k"] == "error"
    assert failure["code"] == "tray_unavailable"
    assert failure["error"] == "Falha no worker de tela."
    assert failure["exception_type"] == "ScreenIndicatorError"
    assert failure["file"] == "pc_screen_worker.py"
    assert failure["line"].isdigit()
    assert "O ícone não confirmou a exibição da tela." not in json.dumps(failure)
    assert channel.sent == []


async def test_a_monitor_exception_after_the_first_frame_sends_no_other_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_screen_worker, "STOP_INTERVAL", 0.01)
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []
    send = channel.send

    def track(payload: str | bytes) -> None:
        send(payload)
        if isinstance(payload, bytes):
            if measure.sequence == 1:
                channel.message(k="s.get")
            else:
                channel.close()

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    def requested() -> str | None:
        if measure.sequence == 2:
            # O segundo quadro já está pronto. A drenagem e a falha ocorrem na mesma consulta.
            channel.bufferedAmount = 0
            measure.buffer_low.set()
            raise OSError("a consulta da bandeja falhou")
        return None

    def memory() -> int:
        if measure.sequence == 1:
            channel.bufferedAmount = 4 * CHUNK_BYTES
        return 0

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    monkeypatch.setattr(channel, "send", track)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", memory)
    monkeypatch.setattr(pc_screen_worker, "capture_frame", lambda _r, _p: Capture(1, 10, 10, b"j"))
    channel.message(k="auth", token=offer.token)
    channel.message(k="s.get")
    async with asyncio.timeout(2):
        await measure.run(
            offer, asyncio.Event(), replies.append, lambda: nullcontext(requested), Probes()
        )

    assert sum(isinstance(item, bytes) for item in channel.sent) == 1
    answer_reply, failure = replies
    assert answer_reply == {"sdp": "resposta-sdp"}
    assert failure["code"] == "tray_unavailable"
    assert failure["exception_type"] == "OSError"
    assert measure.closed.is_set()


async def test_worker_main_reports_unclassified_exception_safely(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fail_to_start(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("bilhete reservado")

    monkeypatch.setattr(pc_screen_worker, "Thread", fail_to_start)

    with pytest.raises(SystemExit) as exit_info:
        await pc_screen_worker.main()

    assert exit_info.value.code == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "k": "error",
        "code": "unknown",
        "error": "Falha no worker de tela.",
        "exception_type": "RuntimeError",
        "file": "test_pc_screen_worker_diagnostics.py",
        "line": str(fail_to_start.__code__.co_firstlineno + 1),
    }
    assert captured.err == ""


async def test_worker_main_reports_invalid_offer_code(monkeypatch: pytest.MonkeyPatch) -> None:
    replies: list[dict[str, str]] = []

    def mock_print(payload: str, flush: bool = True) -> None:
        replies.append(json.loads(payload))

    class FakeThread:
        def __init__(self, target: Any, args: tuple[Any, ...], daemon: bool) -> None:
            loop, raw, _closed, _answer = args
            loop.call_soon(raw.set_result, b"nao-e-um-json")

        def start(self) -> None:
            pass

    monkeypatch.setattr(pc_screen_worker, "Thread", FakeThread)
    monkeypatch.setattr("builtins.print", mock_print)

    await pc_screen_worker.main()
    assert replies == [{"error": "Oferta inválida.", "code": "invalid_offer"}]


async def test_worker_main_reports_dpi_failure_code(monkeypatch: pytest.MonkeyPatch) -> None:
    replies: list[dict[str, str]] = []

    def mock_print(payload: str, flush: bool = True) -> None:
        replies.append(json.loads(payload))

    raw_payload = json.dumps(
        {
            "sdp": "sdp",
            "token": "token",
            "tokenTtlSeconds": 10,
            "maxLifetimeSeconds": 60,
        }
    ).encode("ascii")

    class FakeThread:
        def __init__(self, target: Any, args: tuple[Any, ...], daemon: bool) -> None:
            loop, raw, _closed, _answer = args
            loop.call_soon(raw.set_result, raw_payload)

        def start(self) -> None:
            pass

    user32_mock = SimpleNamespace(
        SetProcessDpiAwarenessContext=lambda _arg: False,
    )
    monkeypatch.setattr(pc_screen_worker, "Thread", FakeThread)
    monkeypatch.setattr(pc_screen_worker, "tray_alive", lambda: True)
    # `raising=False`: no Linux do CI o `ctypes` não tem `windll`.
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(user32=user32_mock), raising=False)
    monkeypatch.setattr("builtins.print", mock_print)

    await pc_screen_worker.main()
    assert replies == [
        {
            "error": "Não foi possível habilitar as coordenadas físicas da tela.",
            "code": "dpi_failed",
        }
    ]


async def test_pipe_ignores_bytes_after_the_offer_until_eof(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loop = asyncio.get_running_loop()
    offer: asyncio.Future[bytes] = loop.create_future()
    closed = asyncio.Event()
    chunks = iter([b'{"sdp":', b'"oferta"}\nresto', b"mais bytes", b""])
    reads: list[bytes] = []

    def read(_fd: int, _size: int) -> bytes:
        chunk = next(chunks)
        reads.append(chunk)
        return chunk

    monkeypatch.setattr(
        pc_screen_worker_pipe, "sys", SimpleNamespace(stdin=SimpleNamespace(fileno=lambda: 0))
    )
    monkeypatch.setattr(pc_screen_worker_pipe, "os", SimpleNamespace(read=read))
    pc_screen_worker_pipe._read_pipe(loop, offer, closed)

    assert await offer == b'{"sdp":"oferta"}'
    assert reads[-2:] == [b"mais bytes", b""]
    assert closed.is_set()


async def test_a_deeply_nested_unlock_line_is_refused_and_the_pipe_stays_open(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    loop = asyncio.get_running_loop()
    offer: asyncio.Future[bytes] = loop.create_future()
    nested = b"[" * 1_000_000
    valid = b'{"k":"unlock.codes","id":2}'
    reads = iter([b"{}\n", nested + b"\n" + valid + b"\n", b""])
    monkeypatch.setattr(
        pc_screen_worker_pipe, "sys", SimpleNamespace(stdin=SimpleNamespace(fileno=lambda: 0))
    )
    monkeypatch.setattr(pc_screen_worker_pipe, "os", SimpleNamespace(read=lambda *_: next(reads)))
    replies: list[dict[str, Any]] = []
    caplog.set_level("DEBUG")

    pc_screen_worker_pipe._read_pipe(
        loop,
        offer,
        asyncio.Event(),
        lambda line: pc_screen_worker_pipe.answer_unlock(line, replies.append, lambda: None),
    )

    assert replies == [{"k": "unlock.codes", "id": 2, "values": []}]
    assert "[[[[" not in caplog.text
