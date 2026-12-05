"""O "Parar de mostrar a tela" sobrevive à renovação periódica da sessão: a visualização mantém o
identificador entre um processo da tela e o seguinte, o agente segura o pedido de parar na troca, e
o app recebe um aviso próprio (`stopped`) em vez de uma falha. A legenda do ícone nomeia o aparelho.
"""

import asyncio
import json
import logging
import mmap
import sys
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime
from functools import partial
from typing import Any
from unittest.mock import AsyncMock

import pytest

from uniover_agent.adapters import pc_screen_presence
from uniover_agent.adapters.pc_screen_presence import (
    STOP_DELIVERED,
    STOP_OWNER,
    STOP_TRAY,
    VIEWER_MAX_CHARS,
    clean_viewer_name,
    keep_screen_stop,
    read_viewing,
    request_screen_stop,
    screen_indicator,
    viewing_session,
)
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.adapters.pc_screen_worker import Capture, Offer, Probes, ScreenSession
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct import DirectRefused, DirectSettings
from uniover_agent.core.tray_model import VIEWER_TOOLTIP_LIMIT, TrayInputs, view_of
from uniover_agent.ports.pc_direct import ScreenViewing

from .test_pc_direct import SESSION, Lab, _Approvals, settle
from .test_pc_screen_lifecycle import FakeScreen, FakeSubprocess, patch_worker_process
from .test_pc_screen_stop import run_session, until
from .test_pc_screen_worker import session

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="objetos nomeados do Windows")
_DEVICE = "iphone-da-casa"
_NAME = "Celular da sala"
_VIEWING = "0123456789abcdef" * 2
_RENEWAL = 0.3


class Keeper:
    """O dono do pedido de parar, falso: anota o que segura e o que solta; `asked` é a parada já
    pedida pelo dono."""

    def __init__(self) -> None:
        self.kept: list[str] = []
        self.released: list[str] = []
        self.asked: set[str] = set()
        self.failed: set[str] = set()

    def __call__(self, viewing: str) -> Any:
        self.kept.append(viewing)
        keeper = self

        class Hold:
            def asked(self) -> bool:
                if viewing in keeper.failed:
                    raise RuntimeError("motivo reservado")
                return viewing in keeper.asked

            def release(self) -> None:
                keeper.released.append(viewing)

        return Hold()


@pytest.fixture
async def viewing_lab() -> AsyncIterator[tuple[Lab, list[FakeScreen], Keeper]]:
    screens: list[FakeScreen] = []

    def factory() -> FakeScreen:
        screens.append(FakeScreen())
        return screens[-1]

    lab = Lab(
        DirectSettings(tick_seconds=0.005, screen_renewal_seconds=_RENEWAL),
        screen_factory=factory,
    )
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    keeper = Keeper()
    lab.service._keep_screen_stop = keeper
    await lab.open_authenticated(device_id=_DEVICE, device_name=_NAME, clock=False)
    try:
        yield lab, screens, keeper
    finally:
        await lab.aclose()


async def screen_offer(lab: Lab, screen_id: str, parent: str = SESSION) -> None:
    await lab.service.open(
        screen_id,
        "OFFER-SCREEN",
        "TOKEN-SCREEN",
        15,
        90,
        scopes=["screen"],
        parent_session_id=parent,
        device_id=_DEVICE,
    )


def viewing_of(screen: FakeScreen) -> ScreenViewing:
    viewing = screen.viewings[-1]
    assert viewing is not None
    return viewing


# -- o agente: a mesma visualização nas renovações -----------------------------------------------


async def test_a_renewal_keeps_the_viewing_held_and_names_the_device(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    assert first.viewer == _NAME
    assert pc_screen_presence.is_viewing_id(first.id)

    # O app fecha a sessão e abre a seguinte logo em seguida (a renovação dos 75 s).
    await lab.service.close("tela-1")
    await settle()
    await screen_offer(lab, "tela-2")

    assert viewing_of(screens[1]) == first
    # O pedido de parar ficou seguro o tempo todo: um só, nunca solto na troca.
    assert keeper.kept == [first.id]
    assert keeper.released == []


async def test_a_renewal_inherits_a_stop_asked_while_the_previous_session_was_live(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)  # o dono clicou; o app renovou antes de o processo notar
    await lab.service.close("tela-1")
    await screen_offer(lab, "tela-2")

    assert viewing_of(screens[1]).id == first.id
    assert keeper.released == []


@pytest.mark.parametrize("reason", ["peer_failed", "accept_timeout"])
async def test_a_failed_renewal_keeps_the_stop_for_the_next_offer(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper], monkeypatch: pytest.MonkeyPatch, reason: str
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.asked.add(stopped.id)
    await lab.service.close("tela-1")

    offers: list[ScreenViewing] = []

    async def fail_offer(*args: object, viewing: ScreenViewing) -> str:
        offers.append(viewing)
        if reason == "accept_timeout":
            await asyncio.Event().wait()
        raise RuntimeError

    lab.service._settings = replace(lab.service._settings, accept_timeout_seconds=0.02)
    with monkeypatch.context() as patch:
        patch.setattr(FakeScreen, "accept_offer", fail_offer)
        with pytest.raises(DirectRefused) as refusal:
            await screen_offer(lab, "tela-2")
    assert offers == [stopped]
    assert refusal.value.reason == reason
    assert keeper.released == []

    await screen_offer(lab, "tela-3")
    assert viewing_of(screens[2]) == stopped
    assert keeper.kept == [stopped.id]


async def test_a_reported_stop_releases_the_hold_before_the_next_offer(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.asked.add(stopped.id)

    screens[0].reported = True  # o worker reportou `stopped` e encerrou a sessão ativa
    screens[0].stopped.set()
    await asyncio.sleep(_RENEWAL + 0.2)
    assert keeper.released == [stopped.id]

    await screen_offer(lab, "tela-2")
    fresh = viewing_of(screens[1])
    assert fresh.id != stopped.id
    assert keeper.kept == [stopped.id, fresh.id]


async def test_a_stop_reported_to_a_link_the_app_already_replaced_still_reaches_the_renewal(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """O app troca de sessão sozinho e descarta o que vem do canal antigo: o `stopped` que o worker
    deu por entregue ali se perdeu. O pedido segue guardado, e a renovação avisa de novo."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)

    screens[0].reported = True  # o canal antigo ainda aceitava o aviso, que o app já não ouvia
    screens[0].stopped.set()
    await settle()
    assert keeper.released == []

    await screen_offer(lab, "tela-2")  # a renovação do app
    assert viewing_of(screens[1]).id == first.id
    assert keeper.released == []

    # A renovação também entregou o aviso; a visualização só se solta no fim do prazo.
    screens[1].reported = True
    screens[1].stopped.set()
    await settle()
    assert keeper.released == []
    await asyncio.sleep(_RENEWAL + 0.2)
    assert keeper.released == [first.id]


def skew_clock(lab: Lab) -> list[float]:
    """Adianta o relógio do serviço sem esperar: o valor devolvido soma segundos ao real."""
    skew = [0.0]
    lab.service._monotonic = lambda: time.monotonic() + skew[0]
    return skew


async def test_a_stopped_viewing_waits_the_whole_renewal_window_for_the_app(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """O `stopped` saiu para um canal que o app já trocava: a renovação dele (a coleta de
    candidatos e a ida pela API) pode levar quase todo o prazo da renovação e ainda para."""
    lab, screens, keeper = viewing_lab
    lab.service._settings = replace(
        lab.service._settings, screen_renewal_seconds=15.0, idle_seconds=60.0
    )
    skew = skew_clock(lab)
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    screens[0].reported = True
    screens[0].stopped.set()
    await settle()

    skew[0] = 6.0  # a renovação chega 6 s depois, dentro dos 15 s
    await screen_offer(lab, "tela-2")
    assert viewing_of(screens[1]).id == first.id
    assert keeper.released == []


async def test_a_renewal_stop_the_app_also_dropped_still_reaches_the_next_offer(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """Entregue quer dizer só que o aviso saiu pelo canal: o app pode ter trocado de sessão de novo
    (a página some e volta) e descartado também o aviso da renovação. O pedido segue guardado."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    screens[0].reported = True  # o app já tinha trocado de sessão
    screens[0].stopped.set()
    await settle()

    await screen_offer(lab, "tela-2")  # a renovação só avisa, e o app troca outra vez
    screens[1].reported = True
    screens[1].stopped.set()
    await settle()

    await screen_offer(lab, "tela-3")  # a página voltou: o app abre sozinho
    assert viewing_of(screens[2]).id == first.id
    assert keeper.released == []


async def test_a_reported_stop_with_no_renewal_is_released_after_the_renewal_window(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    screens[0].reported = True
    screens[0].stopped.set()
    await settle()
    assert keeper.released == []

    await asyncio.sleep(_RENEWAL + 0.2)
    assert keeper.released == [first.id]
    await screen_offer(lab, "tela-2")
    assert viewing_of(screens[1]).id != first.id


def report_on_exit(screen: FakeScreen) -> None:
    """A linha `stopped` ainda estava na saída do processo quando a API fechou a sessão: o agente
    só a lê depois da parada."""
    stop = screen.stop

    def stop_then_read() -> None:
        stop()
        screen.reported = True

    screen.stop = stop_then_read  # type: ignore[method-assign]


async def test_an_api_close_ahead_of_the_stopped_line_still_counts_the_stop(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """O app ouviu o aviso e fechou pela API antes de o agente ler a linha `stopped`: o prazo
    conta desse aviso, e as renovações que vierem depois não o estendem."""
    lab, screens, keeper = viewing_lab
    lab.service._settings = replace(
        lab.service._settings, screen_renewal_seconds=15.0, idle_seconds=60.0
    )
    skew = skew_clock(lab)
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    report_on_exit(screens[0])

    await lab.service.close("tela-1")
    await settle()
    assert keeper.released == []

    await screen_offer(lab, "tela-2")  # um pedido logo depois ainda recebe só `stopped`
    assert viewing_of(screens[1]).id == first.id
    skew[0] = 10.0
    await lab.service.close("tela-2")
    await settle()

    skew[0] = 16.0  # passou o prazo contado do primeiro aviso, não do fim da segunda sessão
    await screen_offer(lab, "tela-3")
    assert viewing_of(screens[2]).id != first.id
    assert keeper.released == [first.id]


async def test_a_renewal_whose_screen_process_cannot_start_keeps_the_stop(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    await lab.service.close("tela-1")

    factory = lab.service._screen_factory

    def broken() -> FakeScreen:
        raise OSError

    lab.service._screen_factory = broken
    with pytest.raises(OSError):
        await screen_offer(lab, "tela-2")
    lab.service._screen_factory = factory

    await screen_offer(lab, "tela-3")
    assert viewing_of(screens[1]).id == first.id
    assert keeper.released == []


async def test_a_stop_after_the_last_poll_of_a_session_that_ran_out_reaches_the_renewal(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """O processo da tela chega ao prazo de vida e sai normalmente, sem avisar `stopped`; o dono
    clica entre a última consulta dele e o fim: a renovação ainda para antes de um quadro."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])

    keeper.asked.add(first.id)  # o clique cai depois da última consulta do processo
    screens[0].stopped.set()  # fim pelo prazo de vida: saída normal, sem `stopped`
    await settle()
    assert keeper.released == []  # a parada não foi entregue: segue segura

    await screen_offer(lab, "tela-2")  # a renovação do app
    renewal = viewing_of(screens[1])
    assert renewal.id == first.id
    assert keeper.kept == [first.id]

    # O processo da renovação consulta o mesmo pedido antes do primeiro quadro.
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()
    channel.message(k="s.get")

    def capture(_request: Any, _previous: int | None) -> Capture:
        pytest.fail("nenhum quadro sai depois da parada do dono")

    reason: list[str | None] = [STOP_OWNER if renewal.id in keeper.asked else None]
    await asyncio.wait_for(screen.stream(capture, lambda: 0, stopping_viewing(reason)), timeout=2)
    assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]

    # Entregue a parada, a visualização se solta e o pedido seguinte começa outra.
    screens[1].reported = True
    screens[1].stopped.set()
    await asyncio.sleep(_RENEWAL + 0.2)
    assert keeper.released == [first.id]
    await screen_offer(lab, "tela-3")
    assert viewing_of(screens[2]).id != first.id


async def test_a_failed_stop_check_is_logged_without_the_exception_message(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.failed.add(stopped.id)
    caplog.set_level(logging.DEBUG)

    screens[0].reported = True
    screens[0].stopped.set()
    await settle()

    assert "não foi possível consultar o pedido de parar a tela (RuntimeError)" in [
        record.getMessage() for record in caplog.records
    ]
    assert "motivo reservado" not in caplog.text


async def test_asking_again_right_after_the_stop_starts_a_fresh_viewing(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """A renovação que só levou o aviso não prende o pedido do usuário depois do prazo."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.asked.add(stopped.id)
    await lab.service.close("tela-1")
    await screen_offer(lab, "tela-2")  # a renovação parada: só avisa o app
    screens[1].reported = True
    await lab.service.close("tela-2")
    await asyncio.sleep(_RENEWAL + 0.2)
    assert keeper.released == [stopped.id]

    await screen_offer(lab, "tela-3")  # "Ver a tela" depois do prazo
    fresh = viewing_of(screens[2])
    assert fresh.id != stopped.id
    assert keeper.kept == [stopped.id, fresh.id]


async def test_a_later_offer_is_a_new_viewing_and_the_old_stop_is_released(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    await lab.service.close("tela-1")

    await asyncio.sleep(_RENEWAL + 0.2)
    assert keeper.released == [first.id]  # passou o prazo da renovação: nada fica seguro

    await screen_offer(lab, "tela-2")
    second = viewing_of(screens[1])
    assert second.id != first.id
    assert keeper.kept == [first.id, second.id]


async def test_another_control_channel_starts_another_viewing(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    await lab.service.close("tela-1")

    # A página recarregou: outro canal de controle, mesmo aparelho, logo em seguida.
    await lab.open_authenticated(
        session="outro-canal", device_id=_DEVICE, device_name=_NAME, clock=False
    )
    await screen_offer(lab, "tela-2", parent="outro-canal")

    assert viewing_of(screens[1]).id != first.id
    assert keeper.released == [first.id]


async def test_losing_the_api_releases_the_held_stop(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    lab.service.api_disconnected()
    assert keeper.released == [viewing_of(screens[0]).id]


async def test_the_screen_process_hands_the_viewing_and_the_device_to_the_worker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(stdout_lines=[b'{"sdp": "resposta-sdp"}\n'])
    patch_worker_process(monkeypatch, fake_proc)
    await ScreenProcess().accept_offer(
        "sdp", "token", 10, 60, viewing=ScreenViewing(_VIEWING, _NAME)
    )
    offer = json.loads(fake_proc.stdin.written[0])
    assert (offer["viewing"], offer["viewer"]) == (_VIEWING, _NAME)


# -- o processo da tela -----------------------------------------------------------------------


def worker_offer(**extra: Any) -> bytes:
    data = {"sdp": "s", "token": "t", "tokenTtlSeconds": 10, "maxLifetimeSeconds": 60, **extra}
    return json.dumps(data).encode()


def test_the_worker_takes_only_a_well_formed_viewing_and_a_one_line_name() -> None:
    offer = Offer.parse(worker_offer(viewing=_VIEWING, viewer="  Celular\n\x1b[31mda\tsala  "))
    assert offer.viewing == _VIEWING
    assert offer.viewer == "Celular [31mda sala"
    assert Offer.parse(worker_offer()).viewing is None
    for bad in ["A" * 32, "a" * 31, "..\\Global\\x" + "a" * 21, 7]:
        with pytest.raises(ValueError, match="inválida"):
            Offer.parse(worker_offer(viewing=bad))


def test_a_long_name_is_cut_and_an_empty_one_is_dropped() -> None:
    assert clean_viewer_name("x" * 200) == "x" * VIEWER_MAX_CHARS
    assert clean_viewer_name(" \u200b\n ") is None
    assert clean_viewer_name(None) is None


def texts(sent: list[str | bytes]) -> list[dict[str, Any]]:
    return [json.loads(item) for item in sent if isinstance(item, str)]


def stopping_viewing(reason: list[str | None]) -> Any:
    @asynccontextmanager
    async def viewing() -> AsyncIterator[Callable[[], str | None]]:
        yield lambda: reason[0]

    return viewing


async def streaming(
    reason: list[str | None],
) -> tuple[ScreenSession, Any, asyncio.Task[None]]:
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()

    def capture(_request: Any, _previous: int | None) -> Capture:
        return Capture(1, 128, 72, b"jpeg")

    task = asyncio.create_task(screen.stream(capture, lambda: 0, stopping_viewing(reason)))
    channel.message(k="s.get")
    await until(lambda: any(isinstance(item, bytes) for item in channel.sent))
    return screen, channel, task


async def test_the_owner_stop_tells_the_app_and_closes_without_another_frame() -> None:
    reason: list[str | None] = [None]
    screen, channel, task = await streaming(reason)

    reason[0] = STOP_OWNER
    await asyncio.wait_for(task, timeout=2)

    assert screen.closed.is_set()
    assert channel.sent[-1] == json.dumps({"k": "s.state", "state": "stopped"})
    assert texts(channel.sent).count({"k": "s.state", "state": "stopped"}) == 1


@pytest.mark.parametrize(
    ("stop", "buffered", "delivered"),
    [(STOP_OWNER, 0, True), (STOP_OWNER, 1, False), (STOP_TRAY, 0, False)],
    ids=["drained", "drain-timeout", "tray-closed"],
)
async def test_the_worker_tells_the_agent_only_when_the_owner_stop_reached_the_app(
    monkeypatch: pytest.MonkeyPatch, stop: str, buffered: int, delivered: bool
) -> None:
    screen, channel = session("192.168.1.6")
    screen.peer.close = AsyncMock()
    channel.bufferedAmount = buffered

    async def answer(_sdp: str) -> str:
        return "resposta"

    monkeypatch.setattr(screen, "answer", answer)
    replies: list[dict[str, str]] = []

    def reply(data: dict[str, str]) -> None:
        replies.append(data)
        channel.message(k="auth", token="bilhete-de-teste")

    offer = Offer.parse(worker_offer(token="bilhete-de-teste"))
    await asyncio.wait_for(
        screen.run(offer, asyncio.Event(), reply, stopping_viewing([stop]), Probes()), timeout=2
    )

    assert replies[0] == {"sdp": "resposta"}
    assert ({"k": STOP_DELIVERED} in replies) is delivered
    if stop == STOP_OWNER:
        assert texts(channel.sent) == [{"k": "s.state", "state": "stopped"}]
        assert await screen.report_state("stopped") is delivered
    if delivered:
        assert replies[-1] == {"k": STOP_DELIVERED}


async def test_an_owner_stop_on_an_open_channel_is_reported_as_delivered() -> None:
    screen, channel = session("192.168.1.6")

    channel.bufferedAmount = 1
    notice = asyncio.create_task(screen.report_state("stopped"))
    await until(lambda: bool(channel.sent))
    assert not notice.done()
    assert not screen.closed.is_set()

    channel.bufferedAmount = 0
    channel.handlers["bufferedamountlow"]()
    assert await asyncio.wait_for(notice, timeout=2) is True
    assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert screen.closed.is_set()


async def test_an_owner_stop_on_a_closing_channel_stays_pending_for_the_renewal() -> None:
    """Com o canal já fechando, o aviso não sai: o worker não diz ao agente que entregou, e a
    renovação seguinte, que ainda vê o pedido do dono, avisa o app."""
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()
    channel.readyState = "closing"

    def capture(_request: Any, _previous: int | None) -> Capture:
        pytest.fail("nenhum quadro sai de uma visualização parada")

    await asyncio.wait_for(
        screen.stream(capture, lambda: 0, stopping_viewing([STOP_OWNER])), timeout=2
    )

    assert channel.sent == []
    assert screen.closed.is_set()
    assert screen.stop_delivered is False
    # Outro chamador do mesmo estado também não toma o aviso como entregue.
    assert await screen.report_state("stopped") is False

    renewal, renewal_channel = session("192.168.1.6")
    renewal.authorized = True
    renewal.ready.set()
    await asyncio.wait_for(
        renewal.stream(capture, lambda: 0, stopping_viewing([STOP_OWNER])), timeout=2
    )

    assert renewal_channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert renewal.stop_delivered is True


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


async def test_a_vanished_tray_closes_without_claiming_the_owner_stopped() -> None:
    reason: list[str | None] = [None]
    screen, channel, task = await streaming(reason)

    reason[0] = STOP_TRAY
    await asyncio.wait_for(task, timeout=2)

    assert screen.closed.is_set()
    assert {"k": "s.state", "state": "stopped"} not in texts(channel.sent)


async def test_a_renewal_already_stopped_only_tells_the_app() -> None:
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()
    channel.message(k="s.get")

    def capture(_request: Any, _previous: int | None) -> Capture:
        pytest.fail("nenhum quadro sai de uma visualização parada")

    await asyncio.wait_for(
        screen.stream(capture, lambda: 0, stopping_viewing([STOP_OWNER])), timeout=2
    )

    assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert screen.closed.is_set()


# -- os objetos do Windows ------------------------------------------------------------------------


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_a_tray_stop_in_the_renewal_gap_reaches_the_renewal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ponta a ponta: o menu mostrava a sessão que acabou; o pedido vale para a seguinte."""
    hold = keep_screen_stop(_VIEWING)
    try:
        first, _channel, first_task = run_session(
            monkeypatch, partial(screen_indicator, _VIEWING, _NAME)
        )
        await until(viewing_session)
        assert read_viewing() == (_VIEWING, _NAME)
        # A renovação encerra o processo da tela; o menu ainda mostra a visualização.
        first.closed.set()
        await asyncio.wait_for(first_task, timeout=2)
        assert viewing_session() is None

        assert not hold.asked()
        assert request_screen_stop(_VIEWING)
        assert hold.asked()  # o agente vê a parada pedida na troca

        second, channel, second_task = run_session(
            monkeypatch, partial(screen_indicator, _VIEWING, _NAME)
        )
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


@windows_only
@pytest.mark.usefixtures("private_screen_names")
def test_a_viewing_published_without_the_name_is_still_read() -> None:
    """Um processo da tela anterior publica só o identificador: o ícone segue mostrando a parada."""
    name = f"{pc_screen_presence._namespace()}.Viewing"
    with mmap.mmap(-1, 32, tagname=name) as shared:
        shared.write(_VIEWING.encode("ascii"))
        assert read_viewing() == (_VIEWING, None)
        assert viewing_session() == _VIEWING


# -- a legenda do ícone -------------------------------------------------------------------------


def tray_inputs(viewer: str | None) -> TrayInputs:
    return TrayInputs(
        now=datetime(2026, 12, 4, 10, 0, tzinfo=UTC),
        connected=True,
        screen_session=_VIEWING,
        screen_viewer=viewer,
    )


def test_the_tooltip_names_the_device_that_sees_the_screen() -> None:
    assert view_of(tray_inputs(_NAME)).title == f"UniOver: tela vista por {_NAME}"


def test_the_tooltip_fits_the_visual_host_even_with_a_long_name() -> None:
    title = view_of(tray_inputs("Notebook " * 10)).title
    assert len(title) <= VIEWER_TOOLTIP_LIMIT
    assert title.startswith("UniOver: tela vista por Notebook")


def test_without_a_name_the_tooltip_stays_generic() -> None:
    assert view_of(tray_inputs(None)).title == "UniOver: um aparelho está vendo a tela"
