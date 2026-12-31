"""Intervalo entre cliques no canal direto: espera medida, soltura e fechamento (sem rede)."""

import asyncio

from uniover_agent.core import ClickPacer
from uniover_agent.ports import INPUT_CHANNEL

from .support_pc_direct import SESSION, Lab, settle


class PacerLab:
    """Relógio falso e espera presa: o teste decide quando a espera do intervalo termina."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.sleeps: list[float] = []
        self.cancelled = 0
        self.gate = asyncio.Event()

    def monotonic(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(round(seconds, 4))
        try:
            await self.gate.wait()
        except asyncio.CancelledError:
            self.cancelled += 1  # a espera foi cortada (soltura que entrou ou canal que fechou)
            raise

    def pacer(self) -> ClickPacer:
        return ClickPacer(self.monotonic, self.sleep)


async def test_the_second_tap_waits_for_the_measured_gap_through_the_channel() -> None:
    fake = PacerLab()
    lab = Lab(pacer=fake.pacer())
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}, "first"))
        await settle()
        fake.now += 0.04  # o segundo toque chegou 40 ms depois do primeiro
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v2", {"button": "LEFT", "gapMs": 150}, "second")
        )
        await settle()

        assert fake.sleeps == [0.11], "espera os 110 ms que faltam para os 150 medidos"
        assert lab.pc.calls == [("click", "LEFT", "CLICK")], "o segundo ainda não saiu"
        assert [a["i"] for a in peer.acks()] == ["first"]

        fake.gate.set()
        await settle()
        assert lab.pc.calls == [("click", "LEFT", "CLICK"), ("click", "LEFT", "CLICK")]
        assert [a["i"] for a in peer.acks()] == ["first", "second"]
        assert all(a["ok"] for a in peer.acks())
    finally:
        fake.gate.set()
        await lab.aclose()


async def test_a_click_waiting_for_its_gap_is_dropped_when_the_channel_closes() -> None:
    fake = PacerLab()
    lab = Lab(pacer=fake.pacer())
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}, "first"))
        await settle()
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v2", {"button": "LEFT", "gapMs": 300}, "second")
        )
        await settle()
        assert fake.sleeps == [0.3]

        # O canal fecha de verdade (pelo serviço, que solta o que o PC segurava e chama a faixa).
        await lab.service.close(SESSION)
        fake.gate.set()
        await settle()
        assert fake.cancelled == 1, "a espera foi cancelada, não terminou sozinha"

        assert lab.pc.calls[0] == ("click", "LEFT", "CLICK")
        assert ("click", "LEFT", "CLICK") not in lab.pc.calls[1:], "o toque não sai depois do canal"
        assert [a["i"] for a in peer.acks()] == ["first"], "e ninguém é avisado dele"
        assert lab.transport.sent == [], "nunca vira resposta para a API"
        assert lab.process.lane._running_direct is None
    finally:
        fake.gate.set()
        await lab.aclose()


async def test_a_release_never_waits_for_the_pacer() -> None:
    fake = PacerLab()
    lab = Lab(pacer=fake.pacer())
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}, "first"))
        await settle()
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v2", {"button": "LEFT", "gapMs": 400}, "second")
        )
        await settle()
        assert fake.sleeps == [0.4], "a espera do segundo toque começou"
        assert fake.cancelled == 0
        assert lab.pc.calls == [("click", "LEFT", "CLICK")], "esperando o intervalo"

        # Uma soltura entra na faixa: a espera acaba na hora (a espera nunca é aberta pela porta
        # dos fundos: o gate do teste continua fechado) e a soltura sai logo atrás do clique.
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "up")
        )
        await settle()

        assert not fake.gate.is_set()
        assert fake.cancelled == 1, "a espera em curso foi cortada pela soltura"
        assert fake.sleeps == [0.4], "e nenhuma outra começou"
        assert lab.pc.calls == [
            ("click", "LEFT", "CLICK"),
            ("click", "LEFT", "CLICK"),
            ("click", "LEFT", "UP"),
        ]
        assert [a["i"] for a in peer.acks()] == ["first", "second", "up"]
    finally:
        fake.gate.set()
        await lab.aclose()


async def test_clicks_queued_behind_a_release_do_not_start_a_new_wait() -> None:
    fake = PacerLab()
    lab = Lab(pacer=fake.pacer())
    try:
        peer = await lab.open_authenticated()
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}, "first"))
        await settle()
        body = {"button": "LEFT", "gapMs": 400}
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v2", body, "c0"))
        await settle()
        assert fake.sleeps == [0.4], "a primeira espera começou (antes de a soltura entrar)"
        for n in (1, 2):
            peer.phone(INPUT_CHANNEL, lab.command("pc.click.v2", body, f"c{n}"))
        peer.phone(
            INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT", "action": "UP"}, "up")
        )
        await settle()

        # A soltura cortou a espera em curso; os outros cliques já a encontraram na fila.
        assert fake.sleeps == [0.4]
        assert fake.cancelled == 1
        assert lab.pc.calls[-1] == ("click", "LEFT", "UP")
        assert len(lab.pc.calls) == 5
    finally:
        fake.gate.set()
        await lab.aclose()
