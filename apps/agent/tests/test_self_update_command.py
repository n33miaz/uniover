"""Self update: the command line."""

from pathlib import Path

import pytest

from uniover_agent.adapters.update_basics import UpdateResult
from uniover_agent.composition import maintenance as maintenance_module
from uniover_agent.composition.system import EXIT_OK
from uniover_agent.main import main


def test_the_self_update_command_always_exits_zero_and_says_what_happened(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    seen: dict[str, object] = {}

    def fake(
        source: Path,
        *,
        sync: bool,
        channel: str,
        ignore_deferral: bool = False,
        staged: bool = False,
    ) -> UpdateResult:
        seen.update(source=source, sync=sync, channel=channel)
        return UpdateResult(False, "não atualizei agora: sem rede")

    monkeypatch.setattr(maintenance_module, "self_update", fake)
    assert main(["self-update", "--no-sync"]) == EXIT_OK
    assert "sem rede" in capsys.readouterr().out
    assert seen == {
        "source": tmp_path / "localappdata" / "UniOver" / "app",
        "sync": False,
        "channel": "develop",
    }
    assert main(["self-update"]) == EXIT_OK
    assert seen["sync"] is True


def test_the_command_prepares_the_new_version_and_only_applies_it_when_asked(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    calls: list[str] = []

    def prepare(source: Path, **kwargs: object) -> UpdateResult:
        calls.append(f"preparar staged={kwargs['staged']}")
        return UpdateResult(False, "a versão nova está preparada")

    def apply(source: Path, **kwargs: object) -> UpdateResult:
        calls.append(f"trocar forcar={kwargs['ignore_deferral']}")
        return UpdateResult(False, "a TV está em uso")

    monkeypatch.setattr(maintenance_module, "self_update", prepare)
    monkeypatch.setattr(maintenance_module, "apply_prepared", apply)
    assert main(["self-update"]) == EXIT_OK
    assert "preparada" in capsys.readouterr().out
    monkeypatch.setenv("UNIOVER_UPDATE_FORCE", "1")
    assert main(["self-update", "--apply"]) == EXIT_OK
    assert "TV" in capsys.readouterr().out
    # O dia a dia só prepara (com o agente servindo); a troca é outro pedido.
    assert calls == ["preparar staged=True", "trocar forcar=True"]
