"""O balão de uma atualização que falhou."""

from datetime import datetime, timedelta

import pytest

from uniover_agent.adapters.tray_controller import NOTIFIED_FILE
from uniover_agent.core.tray_model import TrayInputs

from .support_tray_controller import (
    NOW,
    World,
)
from .support_tray_controller import automatic_balloons as automatic_balloons  # noqa: PLC0414 - fixture
from .support_tray_controller import world as world  # noqa: PLC0414 - fixture


@pytest.mark.usefixtures("automatic_balloons")
class TestUpdateFailureBalloon:
    @staticmethod
    def failed(world: World, when: datetime = NOW) -> None:
        world.inputs = TrayInputs(
            now=NOW, connected=True, since=NOW, update_outcome="failed", update_checked_at=when
        )

    def test_a_failure_opens_one_balloon_and_the_icon_gets_the_seal(self, world: World) -> None:
        self.failed(world)
        controller = world.controller()

        view = controller.refresh()
        controller.refresh()
        controller.refresh()

        assert view.attention
        assert world.balloons == [
            ("A atualização do UniOver falhou. Veja o registro.", "Falha na Atualização")
        ]

    def test_reopening_the_icon_does_not_repeat_the_same_balloon(self, world: World) -> None:
        self.failed(world)
        world.controller().refresh()
        assert (world.base / "runtime" / NOTIFIED_FILE).is_file()

        world.controller().refresh()

        assert len(world.balloons) == 1

    def test_a_new_failure_notifies_again(self, world: World) -> None:
        self.failed(world, NOW - timedelta(hours=3))
        controller = world.controller()
        controller.refresh()
        self.failed(world, NOW - timedelta(hours=1))
        controller.refresh()

        assert len(world.balloons) == 2

    def test_the_first_read_before_the_icon_exists_does_not_swallow_the_balloon(
        self, world: World
    ) -> None:
        """Falha no logon: o supervisor atualiza antes de o ícone abrir; só depois ele avisa."""
        self.failed(world)
        controller = world.controller()

        view = controller.refresh(announce=False)

        assert view.attention
        assert world.balloons == []
        assert not (world.base / "runtime" / NOTIFIED_FILE).exists()
        controller.refresh()
        assert len(world.balloons) == 1

    def test_a_balloon_that_could_not_be_shown_is_tried_again(self, world: World) -> None:
        self.failed(world)
        controller = world.controller()
        world.deliver = False

        controller.refresh()
        controller.refresh()
        assert world.balloons == []
        assert not (world.base / "runtime" / NOTIFIED_FILE).exists()

        world.deliver = True
        controller.refresh()
        controller.refresh()
        assert len(world.balloons) == 1

    def test_a_healthy_update_never_opens_a_balloon(self, world: World) -> None:
        world.inputs = TrayInputs(
            now=NOW, connected=True, since=NOW, update_outcome="updated", update_checked_at=NOW
        )
        world.controller().refresh()

        assert world.balloons == []

    def test_an_unwritable_memory_does_not_repeat_the_balloon_every_tick(
        self, world: World
    ) -> None:
        self.failed(world)
        # `runtime` é um arquivo: a lembrança em disco não pode ser gravada.
        (world.base / "runtime").write_text("nao e pasta", encoding="utf-8")
        controller = world.controller()

        controller.refresh()
        controller.refresh()

        assert len(world.balloons) == 1
