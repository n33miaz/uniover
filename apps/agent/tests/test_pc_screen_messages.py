"""Cobre as mensagens puras do worker de tela."""

from uniover_agent.adapters.pc_screen_monitors import Monitor
from uniover_agent.adapters.pc_screen_worker import monitors_message, stat_message
from uniover_agent.core.pc.absolute import layout_print


def test_monitors_message_lists_geometry_and_layout() -> None:
    monitors = [Monitor(1, -1920, 0, 1920, 1080, False), Monitor(2, 0, 0, 2560, 1440, True)]
    message = monitors_message(monitors)
    assert message["k"] == "s.mon"
    assert message["monitors"][0] == {
        "id": 1,
        "width": 1920,
        "height": 1080,
        "primary": False,
        "x": -1920,
        "y": 0,
    }
    assert message["monitors"][1]["primary"] is True
    assert message["layout"] == layout_print(monitors)


def test_stat_message_computes_cpu_percent_and_megabytes() -> None:
    assert stat_message(10, 0.5, 2.0, 3_000_000) == {
        "k": "s.stat",
        "bytes": 10,
        "cpu": 25.0,
        "privateMB": 3.0,
    }


def test_stat_message_without_elapsed_has_no_cpu() -> None:
    assert stat_message(1, 0.5, 0, 0)["cpu"] is None
