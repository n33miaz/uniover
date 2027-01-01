"""PC control composition: settings and CLI switch."""

import tomllib
from pathlib import Path

import pytest

from uniover_agent.composition.system import (
    EXIT_OK,
)
from uniover_agent.config import Settings
from uniover_agent.main import main


def test_the_shutdown_countdown_has_a_floor() -> None:
    with pytest.raises(ValueError, match="pc_shutdown_delay_seconds"):
        Settings(pc_shutdown_delay_seconds=1)


def test_env_favorites_are_split_on_semicolons(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIOVER_PC_APPS", "A=1; B=2;")
    assert Settings().pc_apps == ["A=1", "B=2"]


def test_the_cli_turns_the_control_on_and_off_in_the_config_file(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["pc-control", "status"]) == EXIT_OK
    assert capsys.readouterr().out.strip() == "ligado"
    assert main(["pc-control", "off"]) == EXIT_OK
    assert tomllib.loads(isolated_env.read_text(encoding="utf-8"))["pc_control"] is False
    capsys.readouterr()
    assert main(["pc-control", "status"]) == EXIT_OK
    assert capsys.readouterr().out.strip() == "desligado"
    assert main(["pc-control", "on"]) == EXIT_OK
    assert tomllib.loads(isolated_env.read_text(encoding="utf-8"))["pc_control"] is True
