"""The first installation: the code window, the candidates and a helper that is late."""

import json
import re
import sys

import pytest

from uniover_agent.adapters.elevated_inputs import EXIT_HELPER_LATE

from .support_unlock_step import (
    AGENT,
    OLD,
    SCRIPT,
    SCRIPTS,
    TRUST,
    Pc,
    _install_log,
    _install_with_candidates,
    _on_screen,
    pc_fixture,  # noqa: F401 - the `pc` fixture
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")


def test_the_first_installation_turns_the_lock_on_in_the_same_elevation(pc: Pc) -> None:
    assert _install_with_candidates(pc, code=TRUST["code"]) == "ok"
    assert json.loads(pc.file.read_bytes()) == {"device": TRUST["device"], "keys": TRUST["keys"]}
    # The window comes from the copy ordinary users cannot change.
    tools = pc.root / "pf" / "UniOver" / "desktop" / "app" / "tools"
    assert f"window from: {tools / 'unlock-trust.ps1'}" in pc.calls
    assert pc.services == ["stop", "start", "stop", "start"]


@pytest.mark.parametrize("earlier", [True, False], ids=["earlier-file", "no-file"])
def test_not_now_installs_the_service_and_leaves_the_lock_as_it_was(pc: Pc, earlier: bool) -> None:
    if earlier:
        pc.file.write_text(OLD, encoding="ascii")
    assert _install_with_candidates(pc) == "ok"
    assert "cancel: Agora não" in pc.calls
    assert len(_on_screen(pc)) == 1
    assert pc.file.exists() is earlier
    if earlier:
        assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.services == ["stop", "start"]


@pytest.mark.parametrize("missing", ["DEVICE", "KEYS"])
def test_without_candidates_the_installation_shows_nothing(pc: Pc, missing: str) -> None:
    assert _install_with_candidates(pc, code=TRUST["code"], without=missing) == "ok"
    assert _on_screen(pc) == []
    assert not pc.file.exists()
    assert pc.services == ["stop", "start"]


@pytest.mark.parametrize("earlier", [True, False], ids=["earlier-file", "no-file"])
def test_a_lock_that_fails_keeps_the_service_and_the_earlier_file(pc: Pc, earlier: bool) -> None:
    if earlier:
        assert pc.run("set") == "ok"
        pc.file.write_text(OLD, encoding="ascii")
    assert _install_with_candidates(pc, code=TRUST["code"], fail="second-start") == "ok"
    assert "NAO esta ligada" in _on_screen(pc)[-1]
    assert pc.names == ({"logs", "unlock.json"} if earlier else {"logs"})
    if earlier:
        assert pc.file.read_text(encoding="ascii") == OLD
    assert "delete" not in pc.calls
    assert pc.services[-2:] == ["stop", "start"]


def test_candidates_out_of_format_do_not_open_the_window(pc: Pc) -> None:
    assert _install_with_candidates(pc, keys="x") == "ok"
    assert _on_screen(pc) == ["message: Não deu certo: chave publica fora do formato"]
    assert not pc.file.exists()


def test_a_service_that_does_not_come_back_is_not_reported_as_installed(pc: Pc) -> None:
    result = _install_with_candidates(pc, code=TRUST["code"], fail="no-restart")
    assert result.startswith("failed: o servico foi instalado, mas nao voltou")
    assert not pc.file.exists()


def test_an_update_refreshes_the_scripts_and_does_not_open_the_window(pc: Pc) -> None:
    tools = pc.root / "pf" / "UniOver" / "desktop" / "app" / "tools"
    tools.mkdir(parents=True)
    for name in SCRIPTS:
        (tools / name).write_text("old", encoding="ascii")
    assert _install_with_candidates(pc, code=TRUST["code"], first=False) == "ok"
    assert _on_screen(pc) == []
    assert not pc.file.exists()
    for name in SCRIPTS:
        assert (tools / name).read_bytes() == (AGENT / "tools" / name).read_bytes()


def test_only_the_code_window_calls_the_step_and_receives_the_candidates() -> None:
    # Whoever picks the PC and the keys signs their own approval, so only the script that checks
    # them against the typed code (test_unlock_trust_step.py) may pass them on.
    text = SCRIPT.read_text(encoding="ascii")
    for name in ("Set-UnlockFile", "Clear-UnlockFile"):
        callers = {
            script.name: [
                line.strip()
                for line in script.read_text(encoding="utf-8-sig").splitlines()
                if name in line and not line.lstrip().startswith("#")
            ]
            for script in (AGENT / "tools").glob("*.ps1")
        }
        found = {script: lines for script, lines in callers.items() if lines}
        assert found.keys() == {SCRIPT.name, "unlock-trust.ps1"}
        assert len(found["unlock-trust.ps1"]) == 1
        assert [line.startswith(f"function {name}") for line in found[SCRIPT.name]] == [True]
    parameters = text[text.index("param(") : text.index("Set-StrictMode")]
    assert re.findall(r"\$(\w*(?:Device|Key)\w*)", parameters) == ["UnlockDevice", "UnlockKeys"]
    uses = [
        line.strip()
        for line in text[text.index("Set-StrictMode") :].splitlines()
        if re.search(r"\$Unlock(Device|Keys)\b", line)
    ]
    # Only the condition that opens the window and the call that hands them over to be checked.
    assert len(uses) == 2
    assert uses[0].endswith("{ Invoke-FirstUnlock }")
    assert "unlock-trust.ps1" in uses[1]


def test_an_install_whose_helper_never_becomes_ready_ends_with_its_own_code(pc: Pc) -> None:
    assert _install_with_candidates(pc, code=TRUST["code"], fail="no-pipe") == "ok"
    assert pc.code == EXIT_HELPER_LATE
    assert "o ajudante nao confirmou a leitura" in _install_log(pc)
    # The service stays as installed, and the first unlock step waits for a helper that answers.
    assert "delete" not in pc.calls
    assert pc.services[-1] == "start"
    assert _on_screen(pc) == []
    assert not pc.file.exists()
