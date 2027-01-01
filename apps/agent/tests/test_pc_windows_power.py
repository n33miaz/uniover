"""Testes de gerenciamento de energia do Windows (WindowsPcPower)."""

import subprocess
import sys
from collections.abc import Callable, Sequence
from typing import NoReturn

import pytest

from uniover_agent.adapters import pc_windows
from uniover_agent.adapters.pc_inputs import (
    MOUSE_MOVE,
    RawInput,
)
from uniover_agent.adapters.pc_windows import (
    WindowsPcInput,
    WindowsPcLauncher,
    WindowsPcPower,
)
from uniover_agent.ports.pc import PcUnsupported

from .test_pc_windows_shared import (
    FakeTimer,
    exits_with,
)


@pytest.mark.parametrize(
    ("method", "flag", "delay", "interval"),
    [
        ("shutdown", "/s", 0, 10),
        ("restart", "/r", 30, 30),
    ],
)
def test_power_waits_before_asking_windows_without_force(
    power_timers: list[FakeTimer], method: str, flag: str, delay: int, interval: int
) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    schedule = power.shutdown if method == "shutdown" else power.restart
    schedule(delay)
    (timer,) = power_timers
    assert timer.started and timer.interval == interval
    assert calls == []
    timer.callback()
    assert calls == [[flag, "/t", "0"]]


def test_cancel_prevents_even_a_stale_timer_from_asking_windows(
    power_timers: list[FakeTimer],
) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    power.cancel_shutdown()
    power.restart(30)
    power.cancel_shutdown()
    power.shutdown(30)
    assert power_timers[0].cancelled
    power_timers[0].callback()
    # Cada cancelamento também derruba, por garantia, uma contagem do próprio Windows.
    assert calls == [["/a"], ["/a"]]
    power_timers[1].callback()
    assert calls == [["/a"], ["/a"], ["/s", "/t", "0"]]


def test_the_app_cancels_only_the_countdown_it_shows(power_timers: list[FakeTimer]) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    power.restart(30, countdown_id="cmd-2")
    # O botão ainda aberto de uma contagem que já acabou nunca cancela a de outro pedido.
    assert power.cancel_shutdown("cmd-1") is False
    assert not power_timers[0].cancelled
    assert calls == [], "nem a garantia do Windows sai: a contagem viva é de outro pedido"
    assert power.cancel_shutdown("cmd-2") is True
    assert power_timers[0].cancelled
    assert calls == [["/a"]]


def test_a_countdown_cancelled_on_the_pc_is_not_cancelled_again_by_the_app(
    power_timers: list[FakeTimer],
) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    power.shutdown(30, countdown_id="cmd-1")
    assert power.cancel_shutdown("cmd-1") is True
    assert power.cancel_shutdown("cmd-1") is False


def test_a_cancel_with_an_id_and_no_countdown_does_nothing(power_timers: list[FakeTimer]) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    assert power.cancel_shutdown("cmd-1") is False
    assert calls == []


def test_a_cancel_without_an_id_still_stops_whatever_is_counting(
    power_timers: list[FakeTimer],
) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    power.shutdown(30, countdown_id="cmd-1")
    power.cancel_shutdown()
    assert power_timers[0].cancelled
    assert calls == [["/a"]]


def test_cancelling_after_the_countdown_ended_says_it_is_too_late(
    power_timers: list[FakeTimer],
) -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    power.restart(30)
    power_timers[0].callback()
    with pytest.raises(OSError, match="já recebeu o pedido"):
        power.cancel_shutdown()
    assert calls == [["/r", "/t", "0"]]


def test_after_windows_refused_cancelling_is_fine_again(power_timers: list[FakeTimer]) -> None:
    power = WindowsPcPower(run=exits_with(5))
    power.shutdown(30)
    power_timers[0].callback()
    power.cancel_shutdown()


def test_the_extra_windows_abort_never_fails_the_cancel(
    power_timers: list[FakeTimer], caplog: pytest.LogCaptureFixture
) -> None:
    WindowsPcPower(run=exits_with(1116)).cancel_shutdown()
    WindowsPcPower(run=exits_with(5)).cancel_shutdown()
    assert "recusou cancelar a contagem dele (código 5)" in caplog.text


def test_a_refusal_after_the_countdown_is_logged(
    power_timers: list[FakeTimer], caplog: pytest.LogCaptureFixture
) -> None:
    power = WindowsPcPower(run=exits_with(5))
    power.shutdown(30)
    power_timers[0].callback()
    assert "O Windows recusou a ação de energia /s (código 5)." in caplog.text


def test_hibernate_and_log_off_use_the_system_tool_and_report_a_refusal() -> None:
    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls))
    power.hibernate()
    power.log_off()
    # Sem `/f`: os programas são chamados a fechar, nada é forçado.
    assert calls == [["/h"], ["/l"]]
    with pytest.raises(OSError, match=r"hibernar.*50"):
        WindowsPcPower(run=exits_with(50)).hibernate()
    with pytest.raises(OSError, match=r"encerrar a sessão.*5"):
        WindowsPcPower(run=exits_with(5)).log_off()


def test_hibernation_availability_and_monitor_off_come_from_the_system_calls() -> None:
    assert WindowsPcPower(hibernation=lambda: True).hibernation_available() is True
    assert WindowsPcPower(hibernation=lambda: False).hibernation_available() is False
    called: list[str] = []

    def off() -> bool:
        called.append("off")
        return True

    WindowsPcPower(monitor_off=off).monitor_off()
    assert called == ["off"]
    with pytest.raises(OSError, match="apagar o monitor"):
        WindowsPcPower(monitor_off=lambda: False).monitor_off()


def test_asking_about_hibernation_never_runs_a_power_action() -> None:
    actions: list[str] = []

    def refused(name: str) -> Callable[..., NoReturn]:
        def call(*args: object) -> NoReturn:
            actions.append(name)
            raise AssertionError(name)

        return call

    power = WindowsPcPower(
        run=refused("run"),
        lock=refused("lock"),
        suspend=refused("suspend"),
        monitor_off=refused("monitor_off"),
        hibernation=lambda: True,
    )
    assert power.hibernation_available() is True
    assert power.hibernation_available() is True
    assert actions == []


@pytest.mark.parametrize(
    ("capabilities", "present"),
    [
        (bytes([1] * 8 + [1] + [0] * 20), True),
        (bytes([1] * 8 + [0] + [1] * 20), False),
        (bytes([1] * 8), False),
        (b"", False),
    ],
)
def test_hibernation_is_on_when_the_hibernation_file_exists(
    capabilities: bytes, present: bool
) -> None:
    # `HiberFilePresent` é o nono byte; os oito antes dele (botões, tampa, estados S1 a S5) não
    # contam, e uma estrutura curta demais não liga nada.
    assert pc_windows.hiber_file_present(capabilities) is present


@pytest.mark.parametrize(
    ("parameters", "expected"),
    [
        ((1, 10), {"acceleration": True, "speed": 10}),
        ((0, 20), {"acceleration": False, "speed": 20}),
        ((2, 1), {"acceleration": True, "speed": 1}),
        ((1, 0), None),
        ((1, 21), None),
    ],
)
def test_the_windows_mouse_settings_are_only_read_and_checked(
    parameters: tuple[int, int], expected: dict[str, object] | None
) -> None:
    assert pc_windows.read_mouse_settings(lambda: parameters) == expected


def test_a_failed_read_of_the_mouse_settings_leaves_them_out() -> None:
    def broken() -> tuple[int, int]:
        raise OSError("sem resposta")

    assert pc_windows.read_mouse_settings(broken) is None


def test_the_test_suite_can_never_reach_a_real_power_action(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    # A guarda do `conftest` troca as primitivas reais: chamá-las sem injetar reprova o teste.
    with pytest.raises(AssertionError, match="energia"):
        WindowsPcPower().lock()
    with pytest.raises(AssertionError, match="energia"):
        WindowsPcPower().hibernation_available()
    with pytest.raises(AssertionError, match="energia"):
        WindowsPcPower().monitor_off()
    with pytest.raises(AssertionError, match="contagem de energia"):
        WindowsPcPower().shutdown(30)
    with pytest.raises(AssertionError, match="contagem de energia"):
        WindowsPcPower().restart(30)


def test_the_real_runner_reports_the_exit_code_of_the_process(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[list[str]] = []

    def fake(args: list[str], **kwargs: object) -> subprocess.CompletedProcess[bytes]:
        seen.append(args)
        return subprocess.CompletedProcess(args, 1116)

    monkeypatch.setattr(pc_windows, "run_hidden", fake)
    monkeypatch.setattr(sys, "platform", "win32")
    assert pc_windows._run_shutdown(["/a"]) == 1116
    assert seen == [["shutdown", "/a"]]


def test_lock_and_sleep_report_a_refusal_from_the_system() -> None:
    power = WindowsPcPower(lock=lambda: False, suspend=lambda: False)
    with pytest.raises(OSError, match="bloquear"):
        power.lock()
    with pytest.raises(OSError, match="suspender"):
        power.sleep()


def test_lock_and_sleep_call_the_system_once() -> None:
    calls: list[str] = []

    def lock() -> bool:
        calls.append("lock")
        return True

    def suspend() -> bool:
        calls.append("sleep")
        return True

    power = WindowsPcPower(lock=lock, suspend=suspend)
    power.lock()
    power.sleep()
    assert calls == ["lock", "sleep"]


def test_launcher_hands_the_target_over() -> None:
    opened: list[str] = []
    WindowsPcLauncher(opened.append).launch("C:/Programas/app.exe")
    assert opened == ["C:/Programas/app.exe"]


def test_outside_windows_everything_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse_input(inputs: Sequence[RawInput]) -> NoReturn:
        raise AssertionError("um teste tentou enviar entrada de verdade")

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(pc_windows, "_send_input", refuse_input)
    with pytest.raises(PcUnsupported):
        WindowsPcInput().move(1, 1)

    power = WindowsPcPower()
    with pytest.raises(PcUnsupported):
        power.shutdown(30)
    with pytest.raises(PcUnsupported):
        power.restart(30)
    for action in (
        power.lock,
        power.sleep,
        power.hibernation_available,
        power.hibernate,
        power.log_off,
        power.monitor_off,
        power.cancel_shutdown,
    ):
        with pytest.raises(PcUnsupported):
            action()

    with pytest.raises(PcUnsupported):
        WindowsPcLauncher().launch("x")


@pytest.mark.skipif(sys.platform != "win32", reason="a estrutura nativa só existe no Windows")
def test_native_structures_match_the_windows_layout_without_sending_anything() -> None:
    # Só monta as estruturas, sem enviar evento algum. O `if` (e não só o `skipif`) é o que o mypy
    # entende: fora do Windows estas funções não existem no módulo.
    if sys.platform == "win32":
        assert pc_windows.native_size() == (40 if sys.maxsize > 2**32 else 28)
        mouse = pc_windows.to_native(RawInput("mouse", MOUSE_MOVE, 3, -4))
        assert (mouse.type, mouse.union.mi.dx, mouse.union.mi.dy) == (0, 3, -4)
        wheel = pc_windows.to_native(RawInput("mouse", 0x0800, data=-120))
        assert wheel.union.mi.mouseData == 0xFFFFFF88
        key = pc_windows.to_native(RawInput("keyboard", 0x0004, scan=0x00E7))
        assert (key.type, key.union.ki.wScan, key.union.ki.dwFlags) == (1, 0xE7, 4)
