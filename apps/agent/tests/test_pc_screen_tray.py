"""A tela só sai do PC com o ícone da bandeja vivo: recusa na abertura e fim da transmissão quando
ele some."""

import asyncio
import ctypes
import json
import mmap
import os
import subprocess
import sys
import threading
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import ExitStack, asynccontextmanager, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from uniover_agent.adapters import pc_screen_presence, pc_screen_process, pc_screen_worker
from uniover_agent.adapters.pc_screen_presence import (
    STOP_OWNER,
    STOP_TRAY,
    TRAY_UNAVAILABLE,
    TrayBeat,
    TrayUnavailableError,
    screen_indicator,
    tray_alive,
    viewing_session,
)
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.adapters.pc_screen_worker import Capture, Offer, ScreenSession, Viewing
from uniover_agent.adapters.tray_status import read_tray_inputs
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.core.tray_model import view_of
from uniover_agent.ports.pc_direct import DirectUnavailable

from .support_pc_direct import Lab, _Approvals
from .test_pc_screen_lifecycle import FakeScreen, offer
from .test_pc_screen_stop import run_session
from .test_pc_screen_stop_notice import worker_offer

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="objetos nomeados do Windows")
WORKER = "uniover_agent.adapters.pc_screen_worker"

# Uma bandeja em outro processo: grava um carimbo, diz quem é e espera ser morta (ou o pai sumir).
_OTHER_TRAY = """
import os, sys
from uniover_agent.adapters.pc_screen_presence import TrayBeat
tray = TrayBeat()
tray.beat()
print(os.getpid(), flush=True)
sys.stdin.readline()
"""


@contextmanager
def held_viewing_reader() -> Iterator[None]:
    """Um leitor concorrente (a bandeja) com o mapeamento da visualização aberto, que o mantém vivo
    depois de o processo da tela o fechar."""
    kernel = pc_screen_presence._kernel()
    reader = kernel.OpenFileMappingW(
        pc_screen_presence._FILE_MAP_READ, False, f"{pc_screen_presence._namespace()}.Viewing"
    )
    assert reader
    try:
        yield
    finally:
        kernel.CloseHandle(reader)


async def event_or_end(event: asyncio.Event, session: asyncio.Task[None]) -> None:
    """Espera o evento ou o fim da sessão. Sem prazo do teste: a sessão tem os dela e
    sempre acaba."""
    waiter = asyncio.create_task(event.wait())
    try:
        await asyncio.wait((waiter, session), return_when=asyncio.FIRST_COMPLETED)
    finally:
        waiter.cancel()
    assert event.is_set(), "a sessão acabou antes do evento"


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_without_a_tray_nothing_is_published() -> None:
    assert not tray_alive()
    with pytest.raises(TrayUnavailableError):
        async with screen_indicator():
            pytest.fail("a visualização não pode começar sem a bandeja")
    assert viewing_session() is None


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_a_session_whose_tray_left_before_the_first_frame_sends_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    screen, channel, task = run_session(monkeypatch, screen_indicator)
    channel.message(k="s.get")

    await asyncio.wait_for(task, timeout=2)

    assert channel.sent == []
    screen.peer.close.assert_awaited_once()


@windows_only
@pytest.mark.parametrize("death", ["suspend", "withdraw", "hung"])
async def test_the_transmission_ends_when_the_tray_dies_mid_view(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat, death: str
) -> None:
    monkeypatch.setattr(pc_screen_worker, "capture_frame", lambda _r, _p: Capture(1, 1, 1, b"j"))
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)
    # O carimbo só envelhece quando o teste manda: numa máquina lenta ele não vence antes da hora.
    clock = pc_screen_presence.tray_tick()
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: clock)
    live_tray.beat()
    shown = asyncio.Event()
    answers: list[str | None] = []

    @asynccontextmanager
    async def indicator() -> AsyncIterator[Callable[[], str | None]]:
        async with screen_indicator() as must_stop:

            def asked() -> str | None:
                answers.append(must_stop())
                return answers[-1]

            shown.set()
            yield asked

    screen, channel, task = run_session(monkeypatch, indicator)
    try:
        await event_or_end(shown, task)
        assert viewing_session() is not None
        channel.message(k="s.get")
        await event_or_end(channel.frame_sent, task)
        assert not task.done()

        # Sem o leitor preso aqui, o resultado dependeria de a leitura de outra thread coincidir com
        # o fim da visualização.
        with held_viewing_reader():
            if death == "hung":
                # O objeto segue lá, mas o carimbo para de ser renovado.
                clock += round(pc_screen_presence.TRAY_STALE_SECONDS * 1000) + 1
            else:
                getattr(live_tray, death)()
            await task

            # Foi a falta da bandeja que encerrou a sessão, não um prazo dela.
            assert answers[-1] == STOP_TRAY
            assert screen.closed.is_set()
            screen.peer.close.assert_awaited_once()
            assert viewing_session() is None
        sent = len(channel.sent)
        channel.message(k="s.get")
        assert screen.requests.empty() and len(channel.sent) == sent
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@windows_only
@pytest.mark.parametrize("death", ["suspend", "withdraw", "hung"])
async def test_the_end_of_the_transmission_does_not_depend_on_the_clock_of_the_test(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat, death: str
) -> None:
    # Máquina carregada, sem carga: o relógio do laço salta 3 s depois de o quadro ser pedido.
    loop = asyncio.get_running_loop()
    real_time = loop.time
    ahead = 0.0
    monkeypatch.setattr(loop, "time", lambda: real_time() + ahead)
    refresh = ScreenSession.refresh_monitors
    passed = asyncio.Event()

    async def slow_refresh(self: ScreenSession) -> None:
        nonlocal ahead
        await refresh(self)
        if self.frames_since_refresh and not passed.is_set():
            ahead += 3
            passed.set()
            await asyncio.sleep(0.05)

    monkeypatch.setattr(pc_screen_worker, "MONITOR_RECHECK_FRAMES", 1)
    monkeypatch.setattr(ScreenSession, "refresh_monitors", slow_refresh)
    await test_the_transmission_ends_when_the_tray_dies_mid_view(monkeypatch, live_tray, death)
    assert passed.is_set()


@windows_only
async def test_a_tray_that_keeps_beating_keeps_the_view_open(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat
) -> None:
    clock = 1_000_000
    checked = asyncio.Event()

    def fake_tick(_kernel: object = None) -> int:
        return clock

    original_tray_alive = pc_screen_presence._tray_alive

    def tracked_tray_alive(kernel: object) -> bool:
        result = original_tray_alive(kernel)
        checked.set()
        return result

    monkeypatch.setattr(pc_screen_presence, "tray_tick", fake_tick)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", tracked_tray_alive)
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 1.0)
    live_tray.beat()
    screen, _channel, task = run_session(monkeypatch, screen_indicator)
    try:
        # Bem além da validade de um carimbo: só as renovações seguram a sessão.
        for _ in range(10):
            checked.clear()
            await asyncio.wait_for(checked.wait(), timeout=2)
            clock += 200  # 0.2 s no relógio controlado
            live_tray.beat()
        assert not task.done() and not screen.closed.is_set()
        assert viewing_session() is not None
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_a_tray_that_does_not_acknowledge_refuses_the_viewing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tray = pc_screen_presence.TrayBeat()
    tray.beat()
    assert tray_alive()
    # Reduz o tempo limite para o teste ser rápido.
    monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 0.1)
    try:
        with pytest.raises(TrayUnavailableError, match="não confirmou"):
            async with screen_indicator():
                pytest.fail("a visualização não pode começar sem a confirmação da bandeja")
        assert viewing_session() is None
    finally:
        tray.withdraw()


async def test_repeated_ack_refusals_do_not_open_the_view(monkeypatch: pytest.MonkeyPatch) -> None:
    now = 1.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", lambda _kernel: False)
    kernel = SimpleNamespace()

    assert not await pc_screen_presence._await_ack(kernel, ctypes.c_void_p(1))
    assert not await pc_screen_presence._await_ack(kernel, ctypes.c_void_p(1))


async def test_the_tray_can_close_while_waiting_for_ack(monkeypatch: pytest.MonkeyPatch) -> None:
    now = [0.0]
    alive_checks = [0]

    def monotonic() -> float:
        return now[0]

    def tray_alive_during_wait(_kernel: object) -> bool:
        alive_checks[0] += 1
        return alive_checks[0] == 1

    def wait_for_ack(_handle: int, _timeout_ms: int) -> int:
        now[0] = 0.049
        return 258

    monkeypatch.setattr(time, "monotonic", monotonic)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", tray_alive_during_wait)
    monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 0.05)
    kernel = SimpleNamespace(WaitForSingleObject=wait_for_ack)

    assert not await pc_screen_presence._await_ack(kernel, ctypes.c_void_p(1))
    assert alive_checks == [2]


@pytest.mark.usefixtures("private_screen_names")
def test_viewing_session_rejects_an_invalid_state(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        pc_screen_presence,
        "_read_mapping",
        lambda _kernel, _name, _size: b"not-a-valid-viewing-state",
    )

    assert viewing_session() is None


@windows_only
async def test_a_reader_holding_the_mapping_open_does_not_see_a_finished_viewing(
    live_tray: TrayBeat,
) -> None:
    with ExitStack() as stack:
        async with screen_indicator():
            stack.enter_context(held_viewing_reader())
            assert viewing_session() is not None
        assert viewing_session() is None


async def test_cancelling_ack_wait_keeps_its_handle_open_until_the_worker_finishes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wait_started = threading.Event()
    release_wait = threading.Event()
    wait_finished = threading.Event()

    created = 0
    closed: list[tuple[int, bool]] = []

    def create_event_w(*_args: object) -> int:
        nonlocal created
        created += 1
        return created

    def wait_for_single_object(handle: int, _timeout_ms: int) -> int:
        if handle == 1:
            # O evento de parada da visualização: o dono não pediu para parar.
            return 1
        if handle == 2:
            wait_started.set()
            release_wait.wait()
            wait_finished.set()
            return 1
        return pc_screen_presence._WAIT_OBJECT_0

    def close_handle(handle: int) -> None:
        closed.append((handle, wait_finished.is_set()))

    class FakeMapping:
        def __enter__(self) -> FakeMapping:
            return self

        def __exit__(self, *_args: object) -> None:
            pass

        def __setitem__(self, _key: object, _value: bytes) -> None:
            pass

        def seek(self, _position: int) -> None:
            pass

        def write(self, _data: bytes) -> None:
            pass

    kernel = SimpleNamespace(
        CreateEventW=create_event_w,
        WaitForSingleObject=wait_for_single_object,
        CloseHandle=close_handle,
    )
    monkeypatch.setattr(pc_screen_presence, "_kernel", lambda: kernel)
    monkeypatch.setattr(pc_screen_presence, "_tray_alive", lambda _kernel: True)
    monkeypatch.setattr(pc_screen_presence, "_namespace", lambda: "test")
    monkeypatch.setattr(pc_screen_presence, "wake_tray", lambda: False)
    monkeypatch.setattr(mmap, "mmap", lambda *_args, **_kwargs: FakeMapping())
    monkeypatch.setattr(pc_screen_presence, "TRAY_ACK_TIMEOUT_SECONDS", 5.0)

    async def open_indicator() -> None:
        async with screen_indicator():
            pytest.fail("a cancelled acknowledgement must not open the indicator")

    task = asyncio.create_task(open_indicator())
    try:
        assert await asyncio.to_thread(wait_started.wait, 1)
        task.cancel()
        await asyncio.sleep(0)

        assert not task.done()
        assert closed == []

        release_wait.set()
        with pytest.raises(asyncio.CancelledError):
            await task

        assert closed == [(2, True), (1, True)]
    finally:
        release_wait.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@windows_only
@pytest.mark.usefixtures("private_screen_names")
async def test_closing_the_pipe_while_the_ack_is_pending_ends_the_session_promptly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A bandeja está viva, mas não confirma a visualização.
    tray = pc_screen_presence.TrayBeat()
    tray.beat()
    pipe_closed = asyncio.Event()
    loop = asyncio.get_running_loop()
    published: list[str] = []

    def wake() -> bool:
        viewing = viewing_session()
        assert viewing is not None
        published.append(viewing)
        loop.call_soon(pipe_closed.set)
        return False

    monkeypatch.setattr(pc_screen_presence, "wake_tray", wake)
    screen, channel, task = run_session(monkeypatch, screen_indicator, pipe_closed)
    try:
        started = time.monotonic()
        await asyncio.wait_for(task, timeout=1)
        assert time.monotonic() - started < 1.0
        assert pipe_closed.is_set()
        assert channel.sent == []
        screen.peer.close.assert_awaited_once()
        assert viewing_session() is None
        (viewing,) = published
        assert not pc_screen_presence.acknowledge_viewing(viewing)
        assert not pc_screen_presence.request_screen_stop(viewing)
    finally:
        tray.withdraw()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@windows_only
@pytest.mark.usefixtures("private_screen_names")
def test_a_killed_tray_process_stops_counting_at_once() -> None:
    other = subprocess.Popen(  # noqa: S603 - o próprio interpretador dos testes
        [sys.executable, "-c", _OTHER_TRAY],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert other.stdout is not None
        # O número vem do próprio processo: o `python.exe` do ambiente pode ser só um lançador.
        pid = int(other.stdout.readline())
        assert tray_alive()

        os.kill(pid, 9)  # no Windows, `TerminateProcess`: nenhuma limpeza do lado dele
        other.wait(timeout=30)

        # O carimbo ainda seria recente; quem some é o objeto, junto com o processo.
        assert not tray_alive()
    finally:
        other.kill()
        other.communicate(timeout=30)


@windows_only
async def test_only_the_same_installation_can_see_and_signal_the_view(
    tmp_path: Path, live_tray: TrayBeat
) -> None:
    probe = """
import json, sys
from uniover_agent.adapters import pc_screen_presence as p
viewing = sys.argv[1]
print(json.dumps([p.tray_alive(), p.viewing_session(), p.wake_tray(),
                  p.acknowledge_viewing(viewing), p.request_screen_stop(viewing)]))
"""
    async with screen_indicator() as must_stop:
        viewing = viewing_session()
        assert viewing is not None
        for home, same in ((tmp_path / "copia", False), (tmp_path, True)):
            result = await asyncio.to_thread(
                subprocess.run,  # o próprio interpretador dos testes
                [sys.executable, "-c", probe, viewing],
                env={**os.environ, "UNIOVER_HOME": str(home)},
                capture_output=True,
                text=True,
                check=True,
                timeout=30,
            )
            assert json.loads(result.stdout) == [same, viewing if same else None, same, same, same]
            assert (must_stop() == STOP_OWNER) is same


@windows_only
def test_an_old_beat_does_not_count(monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat) -> None:
    assert tray_alive()
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 0.05)
    # O relógio do Windows anda em passos de uns 16 ms.
    time.sleep(0.2)
    assert not tray_alive()
    live_tray.beat()
    monkeypatch.setattr(pc_screen_presence, "TRAY_STALE_SECONDS", 10.0)
    assert tray_alive()


@windows_only
def test_a_delayed_beat_expires_from_when_it_was_received(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat
) -> None:
    now = 19_000
    monkeypatch.setattr(pc_screen_presence, "tray_tick", lambda _kernel=None: now)
    live_tray.beat(10_000)
    assert tray_alive()
    now = 20_001
    assert not tray_alive()


@windows_only
def test_leftover_files_and_an_empty_mapping_are_not_a_tray(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    private_screen_names: str,
) -> None:
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    for name in ("tray-status.json", "tray-host-state.json", "tray-start-request"):
        (runtime / name).write_text("{}", encoding="utf-8")
    assert not tray_alive()

    with mmap.mmap(-1, 8, tagname=private_screen_names):
        assert not tray_alive()  # criado e nunca carimbado


@windows_only
@pytest.mark.usefixtures("private_screen_names")
def test_a_late_beat_never_revives_a_withdrawn_tray() -> None:
    quitting, other = TrayBeat(), TrayBeat()
    try:
        quitting.beat()
        quitting.suspend()
        assert not tray_alive()
        quitting.beat()
        assert tray_alive()
        quitting.withdraw()
        quitting.beat()
        assert not tray_alive()
        # Outro ícone vivo (um novo que já abriu) vale por si.
        other.beat()
        quitting.withdraw()
        assert tray_alive()
    finally:
        quitting.withdraw()
        other.withdraw()


@pytest.mark.parametrize("alive", [False, True], ids=["sem-bandeja", "com-bandeja"])
async def test_the_worker_answers_the_offer_only_with_a_live_tray(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], alive: bool
) -> None:
    offered = {"sdp": "oferta", "token": "bilhete", "tokenTtlSeconds": 10, "maxLifetimeSeconds": 60}

    def read_pipe(
        loop: asyncio.AbstractEventLoop,
        raw: asyncio.Future[bytes],
        _closed: asyncio.Event,
        *_: object,
    ) -> None:
        loop.call_soon_threadsafe(raw.set_result, json.dumps(offered).encode("ascii"))

    started = AsyncMock()
    # O `Mock` aceita a atribuição de `argtypes`, como a função do ctypes.
    user32 = Mock()
    monkeypatch.setattr(pc_screen_worker, "_read_pipe", read_pipe)
    monkeypatch.setattr(pc_screen_worker, "tray_alive", lambda: alive)
    monkeypatch.setattr(
        f"{WORKER}.ctypes",
        SimpleNamespace(windll=SimpleNamespace(user32=user32), c_void_p=lambda value: value),
    )
    monkeypatch.setattr(ScreenSession, "run", started)

    await pc_screen_worker.main()

    printed = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    if alive:
        started.assert_awaited_once()
        assert printed == []
    else:
        started.assert_not_awaited()
        assert [reply["code"] for reply in printed] == [TRAY_UNAVAILABLE]
        assert "sdp" not in printed[0]


@windows_only
async def test_the_tray_tooltip_names_the_viewing_device(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat
) -> None:
    viewing = "a" * 32
    offered = worker_offer(
        viewing=viewing, deviceName="  Celular do " + chr(0x202E) + "escritório\n "
    )
    titles: list[str] = []

    def read_pipe(
        loop: asyncio.AbstractEventLoop,
        raw: asyncio.Future[bytes],
        _closed: asyncio.Event,
        *_: object,
    ) -> None:
        loop.call_soon_threadsafe(raw.set_result, offered)

    async def show(
        _session: ScreenSession,
        _offer: Offer,
        _closed: asyncio.Event,
        _reply: Callable[[dict[str, str]], None],
        indicator: Viewing,
    ) -> None:
        async with indicator():
            view = view_of(read_tray_inputs(datetime.now(UTC)))
            assert view.screen_session == viewing
            titles.append(view.title)

    monkeypatch.setattr(pc_screen_worker, "_read_pipe", read_pipe)
    monkeypatch.setattr(
        f"{WORKER}.ctypes",
        SimpleNamespace(windll=SimpleNamespace(user32=Mock()), c_void_p=lambda value: value),
    )
    monkeypatch.setattr(ScreenSession, "run", show)

    await pc_screen_worker.main()

    assert titles == ["uniover: tela vista por Celular do escritório"]
    assert not read_tray_inputs(datetime.now(UTC)).screen_session


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_a_name_with_only_control_characters_keeps_the_generic_tooltip() -> None:
    async with screen_indicator("b" * 32, device_name="\n\u202e\x07 \t"):
        current = read_tray_inputs(datetime.now(UTC))
        assert current.screen_session == "b" * 32
        assert current.screen_device_name is None
        assert view_of(current).title == "uniover: um aparelho está vendo a tela"


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_the_device_name_belongs_only_to_its_viewing() -> None:
    async with screen_indicator("c" * 32, device_name="Celular da sala"):
        assert pc_screen_presence.viewing_device_name("c" * 32) == "Celular da sala"
        assert pc_screen_presence.viewing_device_name("d" * 32) is None
    assert pc_screen_presence.viewing_device_name("c" * 32) is None


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_a_renewal_without_a_name_clears_the_name_a_reader_still_holds() -> None:
    viewing = "f" * 32
    async with screen_indicator(viewing, device_name="Celular da sala"):
        # Um leitor com o mapeamento aberto o mantém vivo entre as duas sessões.
        held = mmap.mmap(
            -1,
            pc_screen_presence._NAME_BYTES,
            tagname=f"{pc_screen_presence._namespace()}.Viewer.{viewing}",
        )
    try:
        async with screen_indicator(viewing, device_name=None):
            assert pc_screen_presence.viewing_device_name(viewing) is None
    finally:
        held.close()


@windows_only
@pytest.mark.usefixtures("private_screen_names")
@pytest.mark.parametrize("raw", [b"\xff\xfe\x00", b"\x00Celular", b"\x1b\x07\x00"])
def test_an_unreadable_published_name_counts_as_no_name(
    monkeypatch: pytest.MonkeyPatch, raw: bytes
) -> None:
    monkeypatch.setattr(pc_screen_presence, "_read_mapping", lambda _kernel, _name, _size: raw)

    assert pc_screen_presence.viewing_device_name("e" * 32) is None


class _Pipe:
    def __init__(self, line: bytes = b"") -> None:
        self.line = line

    def write(self, _data: bytes) -> None:
        pass

    async def drain(self) -> None:
        pass

    def close(self) -> None:
        pass

    async def readline(self) -> bytes:
        return self.line


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        ({"error": "sem ícone", "code": TRAY_UNAVAILABLE}, DirectUnavailable),
        ({"error": "outra falha"}, RuntimeError),
    ],
)
async def test_the_agent_tells_a_missing_tray_from_any_other_refusal(
    monkeypatch: pytest.MonkeyPatch, reply: dict[str, str], expected: type[Exception]
) -> None:
    stderr = asyncio.StreamReader()
    stderr.feed_eof()
    process = SimpleNamespace(
        pid=1,
        stdin=_Pipe(),
        stdout=_Pipe(json.dumps(reply).encode("ascii") + b"\n"),
        stderr=stderr,
        terminate=lambda: None,
        wait=AsyncMock(),
    )
    monkeypatch.setattr(pc_screen_process, "exec_hidden", AsyncMock(return_value=process))
    monkeypatch.setattr(
        pc_screen_process, "ScreenJob", lambda _pid: SimpleNamespace(close=lambda: None)
    )

    with pytest.raises(expected):
        await ScreenProcess().accept_offer("oferta", "bilhete", 10, 60)

    process.wait.assert_awaited()


async def test_a_missing_tray_reaches_the_app_as_unavailable_and_keeps_the_control() -> None:
    class NoTray(FakeScreen):
        async def accept_offer(
            self, sdp: str, token: str, ttl: int, lifetime: int, *, viewing: object = None
        ) -> str:
            raise DirectUnavailable("ícone da bandeja fechado")

    screen = NoTray()
    lab = Lab(screen_factory=lambda: screen)
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    try:
        await lab.open_authenticated(device_id="iphone-da-casa", clock=False)

        with pytest.raises(DirectRefused) as refused:
            await offer(lab)

        assert refused.value.code == "rtc_unavailable"
        assert screen.stopped.is_set()
        assert lab.service.authenticated
    finally:
        await lab.aclose()
