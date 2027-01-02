"""Estado da auto-atualização: comando `self-update`."""

import json
from pathlib import Path

import pytest

from uniover_agent.adapters.update_basics import UpdateResult
from uniover_agent.adapters.update_status import default_status_path
from uniover_agent.composition import maintenance as maintenance_module
from uniover_agent.composition.maintenance import update_agent
from uniover_agent.composition.system import EXIT_OK
from uniover_agent.main import main

from .support_update_status import LATEST


def test_the_command_records_updating_and_then_the_result(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: list[str] = []

    def fake(
        source: Path,
        *,
        sync: bool,
        channel: str,
        ignore_deferral: bool = False,
        staged: bool = False,
    ) -> UpdateResult:
        seen.append(json.loads(default_status_path().read_text(encoding="utf-8"))["outcome"])
        return UpdateResult(False, "ok", "up_to_date", latest=LATEST)

    monkeypatch.setattr(maintenance_module, "self_update", fake)
    assert update_agent(sync=True) == EXIT_OK
    assert seen == ["updating"]
    state = json.loads(default_status_path().read_text(encoding="utf-8"))
    assert (state["outcome"], state["latestSha"]) == ("up_to_date", LATEST)


def test_an_unexpected_crash_in_the_update_is_recorded_and_still_exits_zero(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def boom(
        source: Path,
        *,
        sync: bool,
        channel: str,
        ignore_deferral: bool = False,
        staged: bool = False,
    ) -> UpdateResult:
        raise RuntimeError("segredo uo_dev_XYZ")

    monkeypatch.setattr(maintenance_module, "self_update", boom)
    assert main(["self-update"]) == EXIT_OK
    state = json.loads(default_status_path().read_text(encoding="utf-8"))
    assert state["outcome"] == "failed"
    assert "uo_dev_XYZ" not in state["reason"] and "RuntimeError" in state["reason"]
    assert "continua valendo" in capsys.readouterr().out


def test_a_broken_state_folder_never_stops_the_update_itself(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def explode(*args: object) -> None:
        raise OSError("disco cheio")

    monkeypatch.setattr(maintenance_module, "record_updating", explode)
    monkeypatch.setattr(maintenance_module, "record_result", explode)
    monkeypatch.setattr(
        maintenance_module,
        "self_update",
        lambda source, *, sync, channel, ignore_deferral=False, staged=False: UpdateResult(
            True, "agente atualizado"
        ),
    )
    assert update_agent(sync=True) == EXIT_OK
    assert "agente atualizado" in capsys.readouterr().out


def test_a_deferred_check_gives_back_the_state_that_was_there_without_a_failure_label(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A volta atrás acabou de ser gravada pelo supervisor; a checagem que adia a mesma versão não
    # pode trocá-la por "falha" (nem deixar "atualizando").
    path = default_status_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"outcome": "rolled_back", "rolledBack": True, "blockedSha": None}),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        maintenance_module,
        "self_update",
        lambda source, *, sync, channel, ignore_deferral=False, staged=False: UpdateResult(
            False, "adiada", "deferred", latest=LATEST
        ),
    )
    assert update_agent(sync=True) == EXIT_OK
    state = json.loads(path.read_text(encoding="utf-8"))
    assert (state["outcome"], state["latestSha"]) == ("rolled_back", LATEST)
    # Neutro, mas o dono vê por que não há atualização.
    assert "adiada" in state["reason"]


def test_the_owners_update_now_reaches_the_update_as_a_bypass_of_the_deferral(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[bool] = []

    def fake(
        source: Path,
        *,
        sync: bool,
        channel: str,
        ignore_deferral: bool = False,
        staged: bool = False,
    ) -> UpdateResult:
        seen.append(ignore_deferral)
        return UpdateResult(False, "ok", "up_to_date", latest=LATEST)

    monkeypatch.setattr(maintenance_module, "self_update", fake)
    update_agent(sync=True)
    monkeypatch.setenv("UNIOVER_UPDATE_FORCE", "1")
    update_agent(sync=True)
    assert seen == [False, True]
