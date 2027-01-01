"""Windows uninstaller: the questions it asks and the final notice it shows."""

import sys

import pytest

from .support_uninstall_windows import DESKTOP, OTHER, UNINSTALL, Pc, pc

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

__all__ = ["pc"]


@pytest.mark.parametrize("shared", [False, True], ids=["left", "in-use"])
def test_the_final_notice_never_says_that_all_is_gone_with_a_service_left(
    pc: Pc, shared: bool
) -> None:
    pc.extra = {"UNIOVER_TEST_SERVICE": DESKTOP, "UNIOVER_TEST_RULE": OTHER if shared else ""}
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "AVISO: O UniOver foi removido desta conta do Windows." in done.stdout
    assert "foi removido deste computador" not in done.stdout
    assert f"{DESKTOP} ficou no Windows" in done.stdout
    assert ("outra conta deste computador ainda usa" in done.stdout) is shared
    assert ("-Action uninstall" in done.stdout or "sc.exe delete" in done.stdout) is not shared


def test_the_firewall_is_not_touched_without_dialogs(pc: Pc) -> None:
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "Regras do UniOver no Firewall, se houver, mantidas" in done.stdout


def test_the_final_notice_says_how_to_leave_the_device_list_after_success(pc: Pc) -> None:
    done = pc.run()
    assert done.returncode == 0, done.stdout + done.stderr
    assert "AVISO: O UniOver foi removido deste computador." in done.stdout
    assert "Ajustes > Dispositivos" in done.stdout


def test_the_final_notice_says_nothing_was_deleted_after_a_refusal(pc: Pc) -> None:
    done = pc.run(install_dir=pc.outside, force=True)
    assert done.returncode == 2, done.stdout + done.stderr
    assert "AVISO: Nada foi apagado." in done.stdout
    assert f"Detalhes em: {pc.temp}" in done.stdout
    assert "recusada" in pc.detail()


def test_the_windows_questions_are_native_yes_no_boxes_with_no_as_default() -> None:
    text = UNINSTALL.read_text(encoding="ascii")
    assert "MessageBoxW" in text
    assert "0x100" in text  # botao padrao: o segundo (Nao)
    assert "[switch]$NoDialogs" in text
