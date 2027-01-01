"""Dublês e o `Lab` de relógios falsos dos testes de validade dos comandos do PC.

A idade é medida com o relógio monotônico do agente contra o `ts` da API, descontada a menor espera
recente: o relógio de parede do PC (adiantado, atrasado, acertado no meio da sessão) não entra.
"""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from uniover_agent.core import Command, Handler
from uniover_agent.core.pc import ClickPacer, ClockOffset, PcApp, PcUseTracker, pc_handlers

from .support import FakeAudio

NOW = datetime(2026, 11, 7, 12, 0, 0, tzinfo=UTC)


class FakeInput:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []

    def move(self, dx: int, dy: int) -> None:
        self.calls.append(("move", dx, dy))

    def scroll(self, horizontal: int, vertical: int) -> None:
        self.calls.append(("scroll", horizontal, vertical))

    def zoom(self, steps: int) -> None:
        self.calls.append(("zoom", steps))

    def click(self, button: str, action: str, modifiers: Sequence[str] = ()) -> None:
        if modifiers:
            self.calls.append(("click", button, action, tuple(modifiers)))
        else:
            self.calls.append(("click", button, action))

    def key(
        self, key: str, modifiers: Sequence[str], *, repeat: int = 1, action: str = "PRESS"
    ) -> None:
        if repeat == 1 and action == "PRESS":
            self.calls.append(("key", key, tuple(modifiers)))
        else:
            self.calls.append(("key", key, tuple(modifiers), repeat, action))

    def type_text(self, text: str) -> None:
        self.calls.append(("text", text))

    def edit_text(self, erase: int, text: str, key: str | None = None) -> None:
        self.calls.append(("edit", erase, text, key))

    def media(self, action: str, steps: int) -> None:
        self.calls.append(("media", action, steps))

    def release_all(self) -> None:
        self.calls.append(("release_all",))

    def release_orphans(self) -> None:
        self.calls.append(("release_orphans",))


class FakePower:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def lock(self) -> None:
        self.calls.append("lock")

    def sleep(self) -> None:
        self.calls.append("sleep")

    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None:
        self.calls.append("schedule")

    def shutdown(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append("shutdown")

    def cancel_shutdown(self, countdown_id: str | None = None) -> bool:
        self.calls.append("cancel")
        return True

    def restart(self, delay_seconds: int, countdown_id: str = "") -> None:
        self.calls.append("restart")

    def hibernation_available(self) -> bool:
        return True

    def hibernate(self) -> None:
        self.calls.append("hibernate")

    def log_off(self) -> None:
        self.calls.append("log_off")

    def monitor_off(self) -> None:
        self.calls.append("monitor_off")


class FakeLauncher:
    def __init__(self) -> None:
        self.opened: list[str] = []

    def launch(self, target: str) -> None:
        self.opened.append(target)


class Lab:
    """Handlers do PC com relógios falsos, que só andam quando se manda.

    `elapsed` é o tempo real decorrido. O relógio da API é `NOW + elapsed - drift - api_step` e o
    monotônico do agente é `mono_origin + elapsed` (a origem é arbitrária, como a de
    `time.monotonic`). O relógio de parede do PC acompanha a API (`drift`) e fica `pc_ahead`
    segundos à frente dela. `api_step` é um salto só do relógio da API.
    """

    def __init__(
        self,
        *,
        pc_ahead: float = 0.0,
        mono_origin: float = 5000.0,
        seeded: bool = True,
        paced: bool = False,
        extra: dict[str, Handler] | None = None,
    ) -> None:
        self.elapsed = 0.0
        self.sleeps: list[float] = []
        self.drift = 0.0
        self.api_step = 0.0
        self.pc_ahead = pc_ahead
        self.skews: list[float] = []
        self.refusals: list[float] = []
        self.unstable: list[int] = []
        self.clock = ClockOffset(
            now=lambda: NOW + timedelta(seconds=self.elapsed - self.drift + self.pc_ahead),
            monotonic=lambda: mono_origin + self.elapsed,
            on_skew=self.skews.append,
            on_refused=self.refusals.append,
            on_unstable=self.unstable.append,
        )
        self.pc = FakeInput()
        self.power = FakePower()
        self.launcher = FakeLauncher()
        self.audio = FakeAudio()
        self.use = PcUseTracker(lambda: mono_origin + self.elapsed)
        # Com `paced`, a espera do intervalo do duplo clique só adianta o relógio falso.
        self.pacer = ClickPacer(lambda: mono_origin + self.elapsed, self._sleep) if paced else None
        self.handlers = dict(
            pc_handlers(
                self.pc,
                self.power,
                self.launcher,
                [PcApp("notas", "Notas", "notepad")],
                shutdown_delay_seconds=30,
                clock=self.clock,
                use=self.use,
                pacer=self.pacer,
                audio=self.audio,
                extra=extra,
            )
        )
        if seeded:
            # A estimativa só existe depois de dois batimentos que concordam.
            self.heartbeat(0.2)
            self.heartbeat(0.2)

    async def _sleep(self, seconds: float) -> None:
        self.sleeps.append(round(seconds, 4))
        self.elapsed += seconds

    def stamp(self, in_flight: float) -> str:
        """O `ts` de uma mensagem que a API montou `in_flight` s antes de chegar."""
        seconds = self.elapsed - self.drift - self.api_step - in_flight
        return (NOW + timedelta(seconds=seconds)).isoformat()

    def heartbeat(self, in_flight: float = 0.2) -> None:
        """Um batimento da API: o único que `ProcessMessage` conta como amostra."""
        self.clock.observe(self.stamp(in_flight))

    def beats(self, count: int, in_flight: float = 0.2, every: float = 25.0) -> None:
        for _ in range(count):
            self.elapsed += every
            self.heartbeat(in_flight)

    def suspend(self, seconds: float, *, monotonic_counts: bool) -> None:
        """O PC dorme `seconds`; a API e o relógio de parede seguem. O monotônico pode parar."""
        if monotonic_counts:
            self.elapsed += seconds
        else:
            self.drift -= seconds

    async def run(
        self, handler: str, body: dict[str, object], in_flight: float | None
    ) -> tuple[str, str]:
        sent_at = None if in_flight is None else self.stamp(in_flight)
        result = await self.handlers[handler](Command("1", handler, body, sent_at=sent_at))
        return result.status.value, result.code
