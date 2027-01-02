"""O mundo falso e as fixtures dos testes do controlador do ícone."""

from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from uniover_agent.adapters.tray_controller import (
    VIEWING_MESSAGE,
    VIEWING_TITLE,
    TrayController,
    TrayEnv,
)
from uniover_agent.core.tray_model import TrayInputs
from uniover_agent.ports.diagnostics import Severity

NOW = datetime(2026, 10, 31, 15, 0, tzinfo=UTC)
FIRST = "a" * 32
SECOND = "b" * 32
BALLOON = (VIEWING_MESSAGE, VIEWING_TITLE)


class World:
    """Os falsos do controlador: nada de Windows, de navegador nem de arquivo fora de `tmp_path`."""

    def __init__(self, base: Path) -> None:
        self.base = base
        self.inputs = TrayInputs(now=NOW, connected=True, since=NOW, power="on", tv_name="Sala")
        self.opened_urls: list[str] = []
        self.opened_files: list[Path] = []
        self.balloons: list[tuple[str, str]] = []
        # Falso: o ícone ainda não existe na bandeja (nada é entregue).
        self.deliver = True
        self.records: list[tuple[str, Severity, str]] = []
        self.stopped = 0
        self.now = NOW
        self.stop_requests: list[str] = []
        # Falso: aquela visualização já tinha acabado quando o pedido chegou.
        self.stop_reaches = True
        self.lock_installed = False
        self.lock_requests: list[str] = []
        self.switch_lock: Callable[[], str] = lambda: ""
        # Nulo: o padrão do `TrayEnv`, o mesmo do ícone de verdade.
        self.automatic_balloons: bool | None = None

    def env(self) -> TrayEnv:
        env = TrayEnv(
            base=self.base,
            now=lambda: self.now,
            read_inputs=lambda _: self.inputs,
            open_url=self.opened_urls.append,
            open_file=self.opened_files.append,
            notify=self._notify,
            stop=self._stop,
            stop_screen=self._stop_screen,
            record=lambda kind, severity, detail: self.records.append((kind, severity, detail)),
            site_url="https://uniover.example",
            version=lambda: "b" * 40,
            lock_installed=lambda: self.lock_installed,
            switch_lock=self._switch_lock,
        )
        if self.automatic_balloons is not None:
            env.automatic_balloons = self.automatic_balloons
        return env

    def _notify(self, message: str, title: str) -> bool:
        if self.deliver:
            self.balloons.append((message, title))
        return self.deliver

    def _switch_lock(self, state: str) -> str:
        self.lock_requests.append(state)
        return self.switch_lock()

    def _stop(self) -> None:
        self.stopped += 1

    def _stop_screen(self, session: str) -> bool:
        self.stop_requests.append(session)
        return self.stop_reaches

    def viewing(self, session: str | None, after: float = 2) -> None:
        """Passa o tempo e diz quem está vendo na próxima leitura."""
        self.now += timedelta(seconds=after)
        self.inputs = replace(self.inputs, now=self.now, screen_session=session)

    def controller(self) -> TrayController:
        return TrayController(self.env())

    def runtime_files(self) -> set[str]:
        runtime = self.base / "runtime"
        return {item.name for item in runtime.iterdir()} if runtime.exists() else set()


@pytest.fixture
def world(tmp_path: Path) -> World:
    return World(tmp_path)


@pytest.fixture
def automatic_balloons(world: World) -> None:
    world.automatic_balloons = True
