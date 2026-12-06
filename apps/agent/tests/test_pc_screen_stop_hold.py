"""A tela aceita o identificador que se repete e avisa ao agente que entregou a parada."""

import asyncio
import json
import sys
from functools import partial
from unittest.mock import AsyncMock

import pytest

from uniover_agent.adapters.pc_screen_presence import (
    STOP_DELIVERED,
    STOP_OWNER,
    keep_screen_stop,
    request_screen_stop,
    screen_indicator,
    viewing_session,
)
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.adapters.pc_screen_worker import Offer, Probes
from uniover_agent.ports.pc_direct import ScreenViewing

from .test_pc_screen_lifecycle import FakeSubprocess, patch_worker_process
from .test_pc_screen_stop import run_session, until
from .test_pc_screen_stop_notice import stopping_viewing, worker_offer
from .test_pc_screen_worker import session

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="objetos nomeados do Windows")
_VIEWING = "0123456789abcdef" * 2


async def test_the_screen_process_hands_the_viewing_to_the_worker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(stdout_lines=[b'{"sdp": "resposta-sdp"}\n'])
    patch_worker_process(monkeypatch, fake_proc)
    viewing = ScreenViewing(_VIEWING, device_name="Celular da sala")
    await ScreenProcess().accept_offer("sdp", "token", 10, 60, viewing=viewing)
    offer = json.loads(fake_proc.stdin.written[0])
    assert offer["viewing"] == _VIEWING
    assert offer["deviceName"] == viewing.device_name


def test_the_worker_takes_only_a_well_formed_viewing() -> None:
    offer = Offer.parse(worker_offer(viewing=_VIEWING))
    assert offer.viewing == _VIEWING
    assert Offer.parse(worker_offer()).viewing is None
    for bad in ["A" * 32, "a" * 31, "..\\Global\\x" + "a" * 21, 7]:
        with pytest.raises(ValueError, match="inválida"):
            Offer.parse(worker_offer(viewing=bad))


async def test_the_worker_keeps_the_stop_pending_when_the_channel_was_already_closing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    screen, channel = session("192.168.1.6")
    screen.peer.close = AsyncMock()
    channel.readyState = "closing"

    async def answer(_sdp: str) -> str:
        return "resposta"

    monkeypatch.setattr(screen, "answer", answer)
    replies: list[dict[str, str]] = []

    def reply(data: dict[str, str]) -> None:
        replies.append(data)
        channel.message(k="auth", token="bilhete-de-teste")

    offer = Offer.parse(worker_offer(token="bilhete-de-teste"))
    await asyncio.wait_for(
        screen.run(offer, asyncio.Event(), reply, stopping_viewing([STOP_OWNER]), Probes()),
        timeout=2,
    )

    assert replies[0] == {"sdp": "resposta"}
    assert {"k": STOP_DELIVERED} not in replies
    assert channel.sent == []


@pytest.mark.parametrize(
    ("lines", "reported"),
    [
        ([b'{"sdp": "resposta-sdp"}\n', b'{"k": "stopped"}\n'], True),
        ([b'{"sdp": "resposta-sdp"}\n'], False),
    ],
    ids=["parada-entregue", "fim-pelo-prazo"],
)
async def test_the_screen_process_knows_whether_the_stop_was_delivered(
    monkeypatch: pytest.MonkeyPatch, lines: list[bytes], reported: bool
) -> None:
    patch_worker_process(monkeypatch, FakeSubprocess(stdout_lines=lines))
    process = ScreenProcess()
    await process.accept_offer("sdp", "token", 10, 60)
    await process.wait()
    assert process.stop_reported() is reported


async def test_the_screen_process_still_reads_the_stop_line_when_closed_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A API fechou antes da leitura: o processo é encerrado na hora, mas a linha `stopped` que ele
    já deixou na saída ainda é lida, e o erro que vier depois da parada não vai ao registro."""
    records: list[tuple[str, str, str]] = []
    fake = FakeSubprocess(
        stdout_lines=[
            b'{"sdp": "resposta-sdp"}\n',
            b'{"k": "error", "code": "capture_error"}\n',
            b'{"k": "stopped"}\n',
        ]
    )
    patch_worker_process(monkeypatch, fake)
    process = ScreenProcess(record=lambda *entry: records.append(entry))
    await process.accept_offer("sdp", "token", 10, 60)

    process.stop()
    assert fake.terminated
    await process.wait()
    assert process.stop_reported() is True
    assert records == []


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_a_tray_stop_in_the_renewal_gap_reaches_the_renewal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ponta a ponta: o menu mostrava a sessão que acabou; o pedido vale para a seguinte."""
    hold = keep_screen_stop(_VIEWING)
    try:
        first, _channel, first_task = run_session(monkeypatch, partial(screen_indicator, _VIEWING))
        await until(viewing_session)
        assert viewing_session() == _VIEWING
        # A renovação encerra o processo da tela; o menu ainda mostra a visualização.
        first.closed.set()
        await asyncio.wait_for(first_task, timeout=2)
        assert viewing_session() is None

        assert not hold.asked()
        assert request_screen_stop(_VIEWING)
        assert hold.asked()  # o agente vê a parada pedida na troca

        second, channel, second_task = run_session(monkeypatch, partial(screen_indicator, _VIEWING))
        await asyncio.wait_for(second_task, timeout=2)
        assert second.closed.is_set()
        assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
        assert viewing_session() is None  # a renovação parada não volta ao ícone
    finally:
        hold.release()
        hold.release()  # soltar de novo não faz nada
    assert not hold.asked()
    # Solto o dono, o pedido some com ele: nada sobra para a próxima visualização.
    assert not request_screen_stop(_VIEWING)


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_without_the_agent_holding_it_a_stop_in_the_gap_finds_nothing() -> None:
    async with screen_indicator(_VIEWING):
        pass
    assert not request_screen_stop(_VIEWING)


@windows_only
@pytest.mark.usefixtures("private_screen_names")
def test_the_agent_hold_refuses_a_malformed_identifier() -> None:
    for bad in ["", "A" * 32, "a" * 31 + "\\", "a" * 33]:
        with pytest.raises(ValueError, match="inválido"):
            keep_screen_stop(bad)
