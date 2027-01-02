"""The words of the window that shows the code of a robot. None opens here."""

from types import SimpleNamespace

import pytest

from uniover_agent.adapters import tv_access_window
from uniover_agent.adapters.pc_dialog import Dialog
from uniover_agent.adapters.tv_access_window import AccessCodeWindow, robot_code_dialog
from uniover_agent.core.tv.access import DELIVERY_SECONDS

CODE = "YPP5-E0JV-FWZ3-VPQ9"


@pytest.mark.parametrize(
    ("portuguese", "heading", "ask", "cancel", "remaining"),
    [
        (
            True,
            "Código para o PC usar o robô Sala {x}",
            "Digite este código no celular. Se não foi você quem pediu, cancele.",
            "Cancelar",
            "Tempo restante: 9 s",
        ),
        (
            False,
            "Code for the PC to use the robot Sala {x}",
            "Type this code on the phone. If you did not ask for it, cancel.",
            "Cancel",
            "Time remaining: 9 s",
        ),
    ],
)
def test_the_window_shows_the_robot_and_the_code_and_only_cancels(  # noqa: PLR0913, PLR0917
    monkeypatch: pytest.MonkeyPatch,
    portuguese: bool,
    heading: str,
    ask: str,
    cancel: str,
    remaining: str,
) -> None:
    monkeypatch.setattr(tv_access_window, "uses_portuguese", lambda: portuguese)
    monkeypatch.setattr(tv_access_window, "time", SimpleNamespace(monotonic=lambda: 100.0))
    dialog = robot_code_dialog("Sa\u202ela {x}", CODE, lambda: None)
    assert dialog.heading == heading
    assert dialog.text == f"{CODE}\n\n{ask}"
    assert dialog.buttons == ((dialog.default, cancel),)
    assert dialog.remaining.format(seconds=9) == remaining
    assert dialog.deadline == 100.0 + DELIVERY_SECONDS


async def test_the_window_uses_the_words_it_was_given() -> None:
    seen: list[Dialog] = []

    def box(dialog: Dialog, _title: str) -> int:
        seen.append(dialog)
        return 7

    window = AccessCodeWindow(box, build=robot_code_dialog)
    await window.show("Sala", CODE, lambda: None)
    await window.aclose()
    assert seen[0].heading == robot_code_dialog("Sala", CODE, lambda: None).heading
