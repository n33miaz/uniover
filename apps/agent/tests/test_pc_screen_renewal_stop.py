"""O pedido de parar a tela sobrevive à renovação periódica da sessão."""

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator
from dataclasses import replace
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_presence
from uniover_agent.adapters.pc_screen_presence import STOP_OWNER
from uniover_agent.adapters.pc_screen_worker import Capture
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct_types import DirectRefused, DirectSettings
from uniover_agent.ports.pc_direct import ScreenViewing

from .support_pc_direct import SESSION, Lab, _Approvals, settle
from .test_pc_screen_lifecycle import FakeScreen
from .test_pc_screen_stop_notice import stopping_viewing
from .test_pc_screen_worker import session

_DEVICE = "iphone-da-casa"
_NAME = "Celular da sala"
_RENEWAL = DirectSettings().screen_renewal_seconds


class Clock:
    """O relógio do serviço e dos prazos do laço: o real mais o que o teste adianta. O prazo da
    renovação fica longo para a máquina lenta e termina sem espera quando o teste pede."""

    def __init__(self) -> None:
        self.ahead = 0.0

    def now(self) -> float:
        return time.monotonic() + self.ahead

    async def pass_renewal(self) -> None:
        await settle()  # o que já aconteceu conta antes do salto
        self.ahead += _RENEWAL + 0.2
        await settle()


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
async def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    clock = Clock()
    monkeypatch.setattr(asyncio.get_running_loop(), "time", clock.now)
    return clock


@pytest.fixture
async def viewing_lab(clock: Clock) -> AsyncIterator[tuple[Lab, list[FakeScreen], Keeper]]:
    screens: list[FakeScreen] = []

    def factory() -> FakeScreen:
        screens.append(FakeScreen())
        return screens[-1]

    lab = Lab(
        # O canal de controle sobrevive aos saltos do relógio: só o prazo da renovação termina.
        DirectSettings(tick_seconds=0.005, idle_seconds=120.0, api_grace_seconds=120.0),
        screen_factory=factory,
    )
    lab.service._monotonic = clock.now
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    keeper = Keeper()
    lab.service._keep_screen_stop = keeper
    await lab.open_authenticated(device_id=_DEVICE, device_name=_NAME, clock=False)
    lab.peer.callbacks.on_open()  # the phone only authenticates over an open channel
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


async def test_a_renewal_keeps_the_viewing_held(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    assert pc_screen_presence.is_viewing_id(first.id)
    assert first.device_name == _NAME

    # O app fecha a sessão e abre a seguinte logo em seguida (a renovação dos 75 s).
    await lab.service.close("tela-1")
    await settle()
    await screen_offer(lab, "tela-2")

    assert viewing_of(screens[1]) == first
    # O pedido de parar ficou seguro o tempo todo: um só, nunca solto na troca.
    assert keeper.kept == [first.id]
    assert keeper.released == []


async def test_the_viewing_carries_the_approved_name_not_the_offered_one(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, _ = viewing_lab
    lab.service._devices.names[_DEVICE] = "Celular do João"  # type: ignore[union-attr]
    await screen_offer(lab, "tela-1")

    assert viewing_of(screens[0]).device_name == "Celular do João"
    assert _NAME != "Celular do João"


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


async def test_a_stalled_machine_does_not_end_the_renewal_window(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """A máquina ocupada para o processo inteiro por um instante entre o fim e a renovação."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.asked.add(stopped.id)
    await lab.service.close("tela-1")

    time.sleep(0.4)  # noqa: ASYNC251 - a parada do processo é o próprio cenário
    await screen_offer(lab, "tela-2")

    assert viewing_of(screens[1]) == stopped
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
    clock: Clock,
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.asked.add(stopped.id)

    screens[0].reported = True  # o worker reportou `stopped` e encerrou a sessão ativa
    screens[0].stopped.set()
    await clock.pass_renewal()
    assert keeper.released == [stopped.id]

    await screen_offer(lab, "tela-2")
    fresh = viewing_of(screens[1])
    assert fresh.id != stopped.id
    assert keeper.kept == [stopped.id, fresh.id]


async def test_a_stop_reported_to_a_link_the_app_already_replaced_still_reaches_the_renewal(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
    clock: Clock,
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
    await clock.pass_renewal()
    assert keeper.released == [first.id]


async def test_a_stopped_viewing_waits_the_whole_renewal_window_for_the_app(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
    clock: Clock,
) -> None:
    """O `stopped` saiu para um canal que o app já trocava: a renovação dele (a coleta de
    candidatos e a ida pela API) pode levar quase todo o prazo da renovação e ainda para."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    screens[0].reported = True
    screens[0].stopped.set()
    await settle()

    clock.ahead = 6.0  # a renovação chega 6 s depois, dentro dos 15 s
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
    clock: Clock,
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    screens[0].reported = True
    screens[0].stopped.set()
    await settle()
    assert keeper.released == []

    await clock.pass_renewal()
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
    clock: Clock,
) -> None:
    """O app ouviu o aviso e fechou pela API antes de o agente ler a linha `stopped`: o prazo
    conta desse aviso, e as renovações que vierem depois não o estendem."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    keeper.asked.add(first.id)
    report_on_exit(screens[0])

    await lab.service.close("tela-1")
    await settle()
    assert keeper.released == []

    await screen_offer(lab, "tela-2")  # um pedido logo depois ainda recebe só `stopped`
    assert viewing_of(screens[1]).id == first.id
    clock.ahead = 10.0
    await lab.service.close("tela-2")
    await settle()

    clock.ahead = 16.0  # passou o prazo contado do primeiro aviso, não do fim da segunda sessão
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
    clock: Clock,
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
    await clock.pass_renewal()
    assert keeper.released == [first.id]
    await screen_offer(lab, "tela-3")
    assert viewing_of(screens[2]).id != first.id


async def test_an_unreadable_stop_state_does_not_open_the_touch_controls(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    live = lab.service._current
    assert live is not None
    assert lab.service._screen_open_for(live)

    keeper.failed.add(viewing_of(screens[0]).id)

    assert not lab.service._screen_open_for(live)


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
    clock: Clock,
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
    await clock.pass_renewal()
    assert keeper.released == [stopped.id]

    await screen_offer(lab, "tela-3")  # "Ver a tela" depois do prazo
    fresh = viewing_of(screens[2])
    assert fresh.id != stopped.id
    assert keeper.kept == [stopped.id, fresh.id]


async def test_a_later_offer_is_a_new_viewing_and_the_old_stop_is_released(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
    clock: Clock,
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    await lab.service.close("tela-1")

    await clock.pass_renewal()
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


async def test_a_stop_asked_before_a_brief_api_drop_reaches_the_renewal(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    """O canal de controle sobrevive à queda curta da API: a parada do dono também."""
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    stopped = viewing_of(screens[0])
    keeper.asked.add(stopped.id)  # o dono clicou "Parar" na bandeja

    lab.service.api_disconnected()
    await settle()
    lab.service.api_reconnected()
    await screen_offer(lab, "tela-2")  # o mesmo canal renova dentro do prazo

    assert viewing_of(screens[1]).id == stopped.id
    assert keeper.kept == [stopped.id]
    assert keeper.released == []


async def test_the_end_of_the_screen_during_an_api_drop_releases_the_held_stop(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
    clock: Clock,
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    lab.service.api_disconnected()
    await clock.pass_renewal()
    assert keeper.released == []  # a tela segue com o canal, e a parada do dono com ela

    screens[0].stop()
    await settle()
    await clock.pass_renewal()
    assert keeper.released == [viewing_of(screens[0]).id]


async def test_losing_the_api_without_a_control_channel_releases_the_held_stop(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    await lab.service.close(SESSION)
    await settle()
    assert keeper.released == []  # a visualização ainda espera a renovação

    lab.service.api_disconnected()
    assert keeper.released == [viewing_of(screens[0]).id]


async def test_losing_the_api_before_the_new_channel_opens_releases_the_held_stop(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    await lab.service.close(SESSION)
    await lab.open(session="next-session", device_id=_DEVICE, device_name=_NAME)
    await settle()
    assert keeper.released == []

    lab.service.api_disconnected()
    assert keeper.released == [viewing_of(screens[0]).id]


async def test_a_renewal_already_stopped_does_not_open_the_touch_controls(
    viewing_lab: tuple[Lab, list[FakeScreen], Keeper],
) -> None:
    lab, screens, keeper = viewing_lab
    await screen_offer(lab, "tela-1")
    first = viewing_of(screens[0])
    live = lab.service._current
    assert live is not None
    assert lab.service._screen_open_for(live)

    keeper.asked.add(first.id)
    await lab.service.close("tela-1")
    await settle()
    await screen_offer(lab, "tela-2")

    # A renovação só entrega `stopped`: não há quadro, logo o toque não pode valer.
    assert not lab.service._screen_open_for(live)
