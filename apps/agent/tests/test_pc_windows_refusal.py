"""Testes de tratamento de recusa do Windows (SendInput, classify_refusal, release_orphans)."""

import sys
from collections.abc import Sequence

import pytest

from uniover_agent.adapters import pc_windows
from uniover_agent.adapters.pc_windows import PartialSendError

from .test_pc_windows_shared import (
    KEY_UP,
    LEFT_UP,
    MOUSE_RIGHTUP,
    Flaky,
    RawInput,
    Recorder,
    Timers,
    WindowsPcInput,
)


@pytest.mark.parametrize(
    ("desktop", "foreground", "own", "expected"),
    [
        (None, None, None, "session_locked"),  # nem dá para abrir o desktop de entrada
        ("Winlogon", pc_windows.INTEGRITY_MEDIUM, pc_windows.INTEGRITY_MEDIUM, "session_locked"),
        ("Screen-saver", None, pc_windows.INTEGRITY_MEDIUM, "session_locked"),
        ("Default", pc_windows.INTEGRITY_HIGH, pc_windows.INTEGRITY_MEDIUM, "elevated_window"),
        ("default", pc_windows.INTEGRITY_SYSTEM, pc_windows.INTEGRITY_MEDIUM, "elevated_window"),
        ("Default", pc_windows.INTEGRITY_MEDIUM, pc_windows.INTEGRITY_MEDIUM, "failed"),
        ("Default", pc_windows.INTEGRITY_LOW, pc_windows.INTEGRITY_MEDIUM, "failed"),
        ("Default", None, pc_windows.INTEGRITY_MEDIUM, "failed"),  # não deu para medir
        ("Default", pc_windows.INTEGRITY_HIGH, None, "failed"),
    ],
)
def test_the_refusal_cause_comes_from_the_desktop_and_the_foreground_integrity(
    desktop: str | None, foreground: int | None, own: int | None, expected: str
) -> None:
    assert pc_windows.classify_refusal(desktop, foreground, own) == expected


def test_integrity_levels_have_fixed_names_for_the_log() -> None:
    assert [
        pc_windows.integrity_name(level) for level in (None, 0x1000, 0x2000, 0x3000, 0x4000)
    ] == [
        "desconhecido",
        "baixo",
        "médio",
        "alto",
        "sistema",
    ]


def test_a_partial_send_carries_the_cause_and_the_facts_up_to_the_handler() -> None:
    error = PartialSendError(
        0, 2, "session_locked", "erro do Windows 5; desktop de entrada Winlogon"
    )

    assert (error.sent, error.cause) == (0, "session_locked")
    assert "0 de 2" in str(error) and "Winlogon" in error.detail


def test_a_refused_batch_leaves_the_adapter_with_the_cause_intact() -> None:
    def refuse(inputs: Sequence[RawInput]) -> None:
        raise PartialSendError(0, len(inputs), "elevated_window", "primeiro plano alto")

    pc = WindowsPcInput(refuse, start_timer=Timers())

    with pytest.raises(PartialSendError) as caught:
        pc.key("A", [])

    assert caught.value.cause == "elevated_window"


@pytest.mark.skipif(sys.platform != "win32", reason="só o Windows mede o desktop de entrada")
def test_measuring_a_refusal_only_reads_the_real_desktop_and_never_sends_input() -> None:
    # Só lê: abre o desktop de entrada, olha a integridade do primeiro plano e fecha (sem enviar).
    cause, detail = pc_windows.diagnose_refusal(5)

    assert cause in {"session_locked", "elevated_window", "failed"}
    assert "erro do Windows 5" in detail and "desktop de entrada" in detail
    assert "primeiro plano" in detail and "este processo" in detail


def test_release_orphans_lets_go_of_the_modifiers_and_buttons_the_system_holds() -> None:
    sent = Recorder()
    down = {0xA2, 0x5B, 0x02}  # Ctrl esquerdo, Win esquerda e botão direito apertados por outro
    pc = WindowsPcInput(sent, start_timer=Timers(), key_probe=lambda vk: vk in down)
    pc.release_orphans()
    assert len(sent.batches) == 1
    (batch,) = sent.batches
    assert [(e.kind, e.vk, bool(e.flags & KEY_UP)) for e in batch if e.kind == "keyboard"] == [
        ("keyboard", 0x5B, True),
        ("keyboard", 0xA2, True),
    ]
    assert batch[-1] == RawInput("mouse", MOUSE_RIGHTUP)


def test_release_orphans_sends_nothing_when_nothing_is_down() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers(), key_probe=lambda vk: False)
    pc.release_orphans()
    assert sent.batches == []


def test_release_orphans_never_raises_when_the_system_refuses_or_the_probe_fails() -> None:
    flaky = Flaky()
    flaky.refuse_all = True
    pc = WindowsPcInput(flaky, start_timer=Timers(), key_probe=lambda vk: vk == 0xA0)
    pc.release_orphans()

    def broken(vk: int) -> bool:
        raise OSError("sem acesso ao estado do teclado")

    WindowsPcInput(Recorder(), start_timer=Timers(), key_probe=broken).release_orphans()


def test_release_orphans_forgets_a_button_this_process_held_and_the_system_let_go() -> None:
    sent = Recorder()
    down = {0x01}
    pc = WindowsPcInput(sent, start_timer=Timers(), key_probe=lambda vk: vk in down)
    pc.click("LEFT", "DOWN")
    pc.release_orphans()
    assert sent.batches[-1] == [LEFT_UP]
    # Já solto: o `release_all` não manda a mesma soltura de novo.
    pc.release_all()
    assert len(sent.batches) == 2
