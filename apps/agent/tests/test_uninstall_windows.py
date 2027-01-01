"""Windows uninstaller: registrations and shortcuts that leave, and repeated runs."""

import re
import subprocess
import sys

import pytest

from uniover_agent.adapters.secret_store_keyring import SERVICE

from .support_uninstall_windows import POWERSHELL, SUPERVISOR, UNINSTALL, Pc, pc

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

__all__ = ["pc"]


def test_both_scripts_parse_and_stay_ascii() -> None:
    for script in (UNINSTALL, SUPERVISOR):
        assert script.read_bytes().isascii()
        check = (
            "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile("
            f"'{script}', [ref]$null, [ref]$e); "
            "if ($e) { $e | ForEach-Object { $_.Message }; exit 1 }"
        )
        done = subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
            [POWERSHELL, "-NoProfile", "-Command", check],
            capture_output=True,
            text=True,
            timeout=60,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        assert done.returncode == 0, done.stdout


def test_the_script_never_prompts_and_never_deletes_blindly() -> None:
    text = UNINSTALL.read_text(encoding="ascii")
    assert "Read-Host" not in text
    assert not re.search(r"Remove-Item[^\n]*-Recurse", text)


def test_the_default_credential_service_is_the_one_the_keyring_store_uses() -> None:
    text = UNINSTALL.read_text(encoding="ascii")
    assert f"[string]$CredentialService = '{SERVICE}'" in text


def test_the_supervisor_registers_a_dynamic_entry_without_fixed_values() -> None:
    text = SUPERVISOR.read_text(encoding="ascii")
    assert "function Ensure-UninstallEntry" in text
    assert re.search(r"(?m)^\s*Ensure-UninstallEntry\s*$", text)
    # Uma partida comum prepara a sessao antes do laco; a rapida deixa marcada para depois.
    assert re.search(r"(?m)^if \(\$script:fastStart\) .+ else \{ Initialize-Session \}$", text)
    assert "[string]$AboutUrl = 'https://" in text
    assert "DisplayVersion = '" not in text
    assert "Get-DisplayVersion" in text
    # A entrada usa o desinstalador da pasta app, nunca um caminho fixo.
    assert "Join-Path $source 'tools\\uninstall-windows.ps1'" in text


def test_without_force_it_removes_the_registrations_and_keeps_the_data(pc: Pc) -> None:
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    calls = pc.calls()
    assert {"stop:uniover", "unregister:uniover", "approval-left:False", "entry-left:False"} <= set(
        calls
    )
    assert "unregister:UniOver agente" not in calls
    assert sorted(c for c in calls if c.startswith("cmdkey:")) == [
        "cmdkey:/delete:device-1@uniover-agent",
        "cmdkey:/delete:uniover-agent",
    ]
    assert not (pc.startup / "uniover.lnk").exists()
    assert (pc.startup / "UniOver Agente.lnk").exists()  # aponta para outro programa
    assert (pc.base / "config" / "agent.toml").exists()
    assert not (pc.base / "launcher.ps1").exists()


@pytest.mark.parametrize(
    "name", ["uniover", "UniOver", "UniOver Agent", "UniOver Agente", "UniOver agente"]
)
def test_what_was_installed_under_any_name_leaves(pc: Pc, name: str) -> None:
    pc.installed_name = name
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    # Para o Windows as letras não mudam o nome: `uniover` acha também a tarefa `UniOver`.
    calls = [call.lower() for call in pc.calls()]
    assert calls.count(f"stop:{name.lower()}") == calls.count(f"unregister:{name.lower()}") == 1
    assert {"approval-left:false", "entry-left:false"} <= set(calls)
    assert not (pc.startup / f"{name}.lnk").exists()


def test_the_shortcut_that_opens_the_tray_program_leaves(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_TEST_TRAY_PROGRAM", "1")
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "approval-left:False" in pc.calls()
    assert not (pc.startup / "uniover.lnk").exists()
    assert (pc.startup / "UniOver Agente.lnk").exists()


def test_the_current_label_of_another_installation_stays(pc: Pc) -> None:
    pc.tray = pc.outside / "tools" / "tray-open.vbs"
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert (pc.startup / "uniover.lnk").exists()
    assert "approval-left:True" in pc.calls()


def test_hidden_mode_without_force_exits_cleanly_without_waiting_for_input(pc: Pc) -> None:
    done = pc.run(timeout=60)  # stdin fechado e sem janela: um Read-Host travaria ou falharia
    assert done.returncode == 0, done.stdout + done.stderr
    assert (pc.base / "config" / "agent.toml").exists()
    assert (pc.base / "runtime").is_dir()


def test_declining_the_question_removes_nothing(pc: Pc) -> None:
    done = pc.run(force=True, decline=True)
    assert done.returncode == 3, done.stdout + done.stderr
    assert not any(c.startswith(("stop:", "unregister:", "cmdkey:")) for c in pc.calls())
    assert {"approval-left:True", "entry-left:True"} <= set(pc.calls())
    assert (pc.base / "config" / "agent.toml").exists()
    assert (pc.base / "launcher.ps1").exists()
    assert (pc.startup / "uniover.lnk").exists()
    assert "AVISO: O UniOver foi removido" not in done.stdout


def test_a_missing_install_folder_still_cleans_the_registrations(pc: Pc) -> None:
    pc.base.rename(pc.root / "moved-base")
    done = pc.run(force=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not pc.base.exists()
    assert {"unregister:uniover", "approval-left:False", "entry-left:False"} <= set(pc.calls())
    assert not (pc.startup / "uniover.lnk").exists()


def test_a_missing_folder_chosen_by_install_dir_exits_cleanly(pc: Pc) -> None:
    ghost = pc.base / "nao-existe"
    done = pc.run(install_dir=ghost)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not ghost.exists()
    assert (pc.base / "config" / "agent.toml").exists()
    forced = pc.run(install_dir=ghost, force=True)
    assert forced.returncode == 0, forced.stdout + forced.stderr
    assert not ghost.exists()
    assert (pc.outside / "keep.txt").exists()


@pytest.mark.parametrize("force", [False, True])
def test_a_missing_uninstall_entry_and_approval_value_are_not_an_error(pc: Pc, force: bool) -> None:
    done = pc.run(force=force, no_registry=True)
    assert done.returncode == 0, done.stdout + done.stderr
    assert {"entry-left:False", "approval-left:False", "unregister:uniover"} <= set(pc.calls())


@pytest.mark.parametrize("force", [False, True])
def test_a_second_run_is_idempotent(pc: Pc, force: bool) -> None:
    (pc.base / "minhas-notas.txt").write_text("minhas", encoding="ascii")
    first = pc.run(force=force)
    assert first.returncode == 0, first.stdout + first.stderr
    pc.log.write_text("", encoding="ascii")
    second = pc.run(force=force)
    assert second.returncode == 0, second.stdout + second.stderr
    assert (pc.base / "minhas-notas.txt").read_text(encoding="ascii") == "minhas"
    assert {"entry-left:False", "approval-left:False"} <= set(pc.calls())
    assert not (pc.startup / "uniover.lnk").exists()
    assert (pc.startup / "UniOver Agente.lnk").exists()


def test_a_second_force_run_after_the_folder_is_gone_exits_cleanly(pc: Pc) -> None:
    assert pc.run(force=True).returncode == 0
    assert not pc.base.exists()
    pc.log.write_text("", encoding="ascii")
    again = pc.run(force=True)
    assert again.returncode == 0, again.stdout + again.stderr
    assert (pc.outside / "keep.txt").exists()
