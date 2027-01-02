"""Contents of the state file that the tray host script reads."""

import json
from pathlib import Path
from typing import Any, cast

import pytest

from uniover_agent.adapters import tray_host
from uniover_agent.core.tray_model import FilesItem, TrayView

from .support_tray_host import host_clock  # noqa: F401 - autouse fixture


def test_host_state_keeps_the_menu_model_and_attention(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    view = TrayView("error", True, "uniover: sem conexão - atenção")
    tray_host._write_state(
        state, view, tmp_path, balloon={"title": "Falha", "message": "Veja o registro"}
    )

    data = json.loads(state.read_text(encoding="utf-8"))
    assert data["status"] == "Sem conexão · Atenção"
    assert data["code"] == "error"
    assert data["icon"].endswith("error.ico")
    # Ninguém vendo a tela: o host esconde o item de parar.
    assert data["viewing"] is None
    assert data["lock"] is None
    assert data["files"] is None
    assert [item["action"] for item in data["menu"] if item] == [
        "stop_screen",
        "open",
        "status",
        "log",
        "lock",
        "files",
        "update",
        "restart",
        "quit",
    ]
    assert data["balloon"]["message"] == "Veja o registro"


@pytest.mark.parametrize("state", ["reconnecting", "error"])
def test_an_update_that_ends_disconnected_never_closes_through_green(
    tmp_path: Path, state: str
) -> None:
    state_file = tmp_path / "state.json"
    tray_host._write_state(state_file, TrayView(cast(Any, state), False, "UniOver"), tmp_path)

    data = json.loads(state_file.read_text(encoding="utf-8"))
    closing = [Path(name).name for name in data["spin_out"]]
    assert closing
    assert all(name.startswith("updating-fade-") for name in closing), closing
    assert data["icon"].endswith("error.ico")


def test_host_state_carries_the_state_and_its_short_line(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    view = TrayView(
        "error",
        False,
        "uniover: sem internet em casa",
        "no_internet",
        detail="Sem internet em casa",
    )
    tray_host._write_state(state, view, tmp_path)

    data = json.loads(state.read_text(encoding="utf-8"))
    assert (data["status"], data["detail"]) == ("Sem conexão", "Sem internet em casa")
    # A cor do ponto e o ícone seguem o estado de sempre.
    assert data["code"] == "error"
    assert data["icon"].endswith("error.ico")


@pytest.mark.parametrize("state", ["connected", "reconnecting", "error", "updating"])
def test_host_state_carries_an_ascii_code_the_script_compares_instead_of_the_text(
    tmp_path: Path, state: str
) -> None:
    state_file = tmp_path / "state.json"
    tray_host._write_state(state_file, TrayView(cast(Any, state), False, "UniOver"), tmp_path)

    assert json.loads(state_file.read_text(encoding="utf-8"))["code"] == state


def test_host_state_tells_the_script_which_viewing_the_stop_item_ends(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    view = TrayView("viewing", False, "UniOver", screen_session="a" * 32)
    tray_host._write_state(state, view, tmp_path)

    data = json.loads(state.read_text(encoding="utf-8"))
    assert (data["code"], data["status"]) == ("viewing", "Tela sendo vista")
    assert data["viewing"] == "a" * 32
    assert data["icon"].endswith("connected.ico")
    assert data["menu"][0] == {"action": "stop_screen", "label": "Parar de mostrar a tela"}


@pytest.mark.parametrize(
    ("item", "detail"),
    [
        (FilesItem("off", "01/01/2027"), "Desligar (desde 01/01/2027)"),
        (FilesItem("off"), "Desligar"),
        (FilesItem("on"), "Ligar"),
    ],
)
def test_host_state_tells_the_script_what_the_files_item_does(
    tmp_path: Path, item: FilesItem, detail: str
) -> None:
    state = tmp_path / "state.json"
    tray_host._write_state(state, TrayView("connected", False, "UniOver", files=item), tmp_path)

    data = json.loads(state.read_text(encoding="utf-8"))
    assert data["files"] == {"step": item.step, "detail": detail}


def test_host_state_tells_the_script_what_the_lock_item_does(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    tray_host._write_state(state, TrayView("connected", False, "UniOver", lock="off"), tmp_path)

    data = json.loads(state.read_text(encoding="utf-8"))
    assert data["lock"] == {"step": "off", "label": "Desligar a trava da tela"}
