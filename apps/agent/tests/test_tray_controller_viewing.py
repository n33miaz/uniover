"""O balão de quem está vendo a tela e o item que para de mostrá-la."""

import pytest

from uniover_agent.core.tray_model import VIEWING_RESUMES_WITHIN

from .support_tray_controller import (
    BALLOON,
    FIRST,
    SECOND,
    World,
)
from .support_tray_controller import automatic_balloons as automatic_balloons  # noqa: PLC0414 - fixture
from .support_tray_controller import world as world  # noqa: PLC0414 - fixture


@pytest.mark.usefixtures("automatic_balloons")
class TestViewingBalloon:
    def test_it_opens_once_when_viewing_starts(self, world: World) -> None:
        controller = world.controller()
        controller.refresh()
        assert world.balloons == []
        for _ in range(3):
            world.viewing(FIRST)
            controller.refresh()

        assert world.balloons == [BALLOON]

    def test_the_session_the_app_renews_is_the_same_viewing(self, world: World) -> None:
        controller = world.controller()
        # A primeira sessão dura a vida inteira dela, com a bandeja lendo a cada 2 s.
        for _ in range(45):
            world.viewing(FIRST)
            controller.refresh()
        world.viewing(None)
        controller.refresh()
        world.viewing(SECOND, after=5)
        controller.refresh()

        assert world.balloons == [BALLOON]

    def test_a_viewing_long_after_the_last_one_warns_again(self, world: World) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()
        world.viewing(None)
        controller.refresh()
        world.viewing(SECOND, after=VIEWING_RESUMES_WITHIN.total_seconds() + 1)
        controller.refresh()

        assert world.balloons == [BALLOON, BALLOON]

    def test_the_same_session_after_a_long_pause_does_not_warn_again(self, world: World) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()
        # O laço ficou parado (ex.: suspensão) com a mesma sessão ainda visível.
        world.viewing(FIRST, after=VIEWING_RESUMES_WITHIN.total_seconds() * 10)
        controller.refresh()
        # A janela passa a contar da última observação: uma troca logo depois ainda emenda.
        world.viewing(SECOND, after=5)
        controller.refresh()

        assert world.balloons == [BALLOON]

    def test_a_different_session_after_a_long_pause_warns(self, world: World) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()
        world.viewing(SECOND, after=VIEWING_RESUMES_WITHIN.total_seconds() + 1)
        controller.refresh()

        assert world.balloons == [BALLOON, BALLOON]

    def test_a_failed_delivery_is_retried_even_for_the_same_session(self, world: World) -> None:
        controller = world.controller()
        world.deliver = False
        world.viewing(FIRST)
        controller.refresh()
        world.viewing(FIRST, after=VIEWING_RESUMES_WITHIN.total_seconds() * 10)
        controller.refresh()
        assert world.balloons == []
        world.deliver = True
        world.viewing(FIRST)
        controller.refresh()
        world.viewing(FIRST)
        controller.refresh()

        assert world.balloons == [BALLOON]

    def test_it_waits_until_the_balloon_can_be_delivered(self, world: World) -> None:
        controller = world.controller()
        world.deliver = False
        world.viewing(FIRST)
        controller.refresh()
        world.deliver = True
        for _ in range(2):
            world.viewing(FIRST)
            controller.refresh()

        assert world.balloons == [BALLOON]

    def test_a_tray_that_opens_in_the_middle_stays_quiet(self, world: World) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh(announce=False)
        world.viewing(FIRST)
        controller.refresh()

        assert world.balloons == []

    def test_a_viewing_that_starts_right_after_the_icon_opens_warns(self, world: World) -> None:
        controller = world.controller()
        controller.refresh(announce=False)
        world.viewing(FIRST)
        controller.refresh()

        assert world.balloons == [BALLOON]


@pytest.mark.usefixtures("automatic_balloons")
class TestStopSharingTheScreen:
    def test_it_asks_to_end_the_viewing_and_leaves_the_tray_and_agent_alone(
        self, world: World
    ) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()

        controller.handle("stop_screen", FIRST)

        assert world.stop_requests == [FIRST]
        assert world.stopped == 0
        assert world.runtime_files() == set()

    def test_an_old_request_is_never_moved_to_the_current_viewing(self, world: World) -> None:
        controller = world.controller()
        world.viewing(SECOND)
        controller.refresh()

        controller.handle("stop_screen", FIRST)

        assert world.stop_requests == [FIRST]

    @pytest.mark.parametrize("session", [None, ""])
    def test_without_a_viewing_in_the_menu_nothing_is_asked(
        self, world: World, session: str | None
    ) -> None:
        controller = world.controller()
        world.viewing(SECOND)
        controller.refresh()

        controller.handle("stop_screen", session)

        assert world.stop_requests == []
        assert world.records == []

    def test_no_balloon_while_the_stopped_viewing_is_still_leaving(self, world: World) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()
        controller.handle("stop_screen", FIRST)
        world.viewing(FIRST)
        controller.refresh()

        assert world.balloons == [BALLOON]

    def test_a_new_request_from_the_device_warns_at_once(self, world: World) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()
        controller.handle("stop_screen", FIRST)
        world.viewing(None)
        controller.refresh()
        world.viewing(SECOND)
        controller.refresh()

        assert world.balloons == [BALLOON, BALLOON]

    def test_a_request_that_arrives_too_late_does_not_repeat_the_warning(
        self, world: World
    ) -> None:
        controller = world.controller()
        world.viewing(FIRST)
        controller.refresh()
        world.stop_reaches = False
        controller.handle("stop_screen", FIRST)
        world.viewing(SECOND)
        controller.refresh()

        # A seguinte emenda na anterior: continua sendo a mesma visualização.
        assert world.balloons == [BALLOON]
