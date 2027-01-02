"""Self update: the trial marker and the time budget."""

from pathlib import Path

import pytest

from tests.support_self_update import NEW, OLD, Installation
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import SelfUpdateError
from uniover_agent.adapters.update_basics import read_version


@pytest.fixture
def installed(tmp_path: Path) -> Installation:
    return Installation(tmp_path / "UniOver")


def test_the_trial_marker_is_written_before_the_folders_are_swapped(
    installed: Installation,
) -> None:
    order: list[str] = []

    def record(source: Path, sha: str) -> None:
        # Neste instante a versão nova ainda NÃO está no lugar.
        order.append(f"prova {sha[:1]} com versão {read_version(source)[:1]}")  # type: ignore[index]

    assert installed.update(NEW, record_trial=record).updated
    assert order == [f"prova {NEW[:1]} com versão {OLD[:1]}"]
    assert read_version(installed.source) == NEW


def test_the_real_marker_has_the_format_the_supervisor_reads(installed: Installation) -> None:
    assert installed.update(NEW).updated
    marker = installed.base / "runtime" / "update-trial.txt"
    assert marker.read_text(encoding="ascii") == f"{NEW}|0"


def test_a_marker_that_cannot_be_written_aborts_the_swap_and_leaves_the_install_alone(
    installed: Installation,
) -> None:
    def full_disk(_source: Path, _sha: str) -> None:
        raise OSError(28, "No space left on device")

    result = installed.update(NEW, record_trial=full_disk)
    # A versão nova nunca fica no ar sem a prova: nada foi trocado.
    assert not result.updated and result.outcome == "failed"
    assert "prova" in result.message
    assert read_version(installed.source) == OLD
    assert installed.leftovers() == []


def test_a_swap_that_fails_removes_the_marker_of_the_version_that_did_not_come_in(
    installed: Installation, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuses(*_args: object, **_kwargs: object) -> None:
        raise SelfUpdateError("a pasta do agente está em uso; fica para a próxima vez")

    monkeypatch.setattr("uniover_agent.adapters.self_update.swap_directories", refuses)
    result = installed.update(NEW)
    assert not result.updated
    assert not (installed.base / "runtime" / "update-trial.txt").exists()
    assert read_version(installed.source) == OLD


def test_an_update_that_used_up_its_whole_budget_gives_up_before_swapping(
    installed: Installation,
) -> None:
    # A extração/consulta lentas (antivírus, disco no limite) comem o orçamento: a atualização
    # desiste antes de trocar as pastas, em vez de o supervisor matá-la no meio.
    clock = {"now": 0.0}

    def slow_download(sha: str, destination: Path) -> None:
        installed.download(sha, destination)
        clock["now"] += module.WORST_CASE_SECONDS + 1

    result = installed.update(NEW, download=slow_download, monotonic=lambda: clock["now"])
    assert not result.updated and result.outcome == "failed"
    assert "tempo máximo" in result.message
    assert read_version(installed.source) == OLD
    assert installed.leftovers() == []
    assert not (installed.base / "runtime" / "update-trial.txt").exists()


def test_an_update_inside_its_budget_is_not_affected(installed: Installation) -> None:
    clock = {"now": 0.0}
    assert installed.update(NEW, monotonic=lambda: clock["now"]).updated
