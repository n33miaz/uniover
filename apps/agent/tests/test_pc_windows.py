"""Adaptador do Windows com `SendInput` trocado por um registro: nada mexe no mouse real."""

import subprocess
import sys
from collections.abc import Callable, Sequence
from typing import NoReturn

import pytest

from uniover_agent.adapters import pc_windows
from uniover_agent.adapters.pc_inputs import (
    KEY_UNICODE,
    KEY_UP,
    MOUSE_LEFTDOWN,
    MOUSE_LEFTUP,
    MOUSE_MOVE,
    MOUSE_RIGHTDOWN,
    MOUSE_RIGHTUP,
    RawInput,
    UnknownKey,
)
from uniover_agent.adapters.pc_windows import (
    PartialSendError,
    WindowsPcInput,
    WindowsPcLauncher,
    WindowsPcPower,
)
from uniover_agent.ports.pc import PcUnsupported


class Recorder:
    def __init__(self) -> None:
        self.batches: list[list[RawInput]] = []

    def __call__(self, inputs: Sequence[RawInput]) -> None:
        self.batches.append(list(inputs))


def test_each_command_is_a_single_batch_to_the_system() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.move(5, 6)
    pc.scroll(0, 120)
    pc.click("LEFT", "DOUBLE")
    pc.key("C", ["CTRL"])
    pc.type_text("oi")
    pc.media("VOLUME_UP", 2)
    assert [len(batch) for batch in sent.batches] == [1, 1, 4, 4, 4, 4]
    assert sent.batches[0] == [RawInput("mouse", MOUSE_MOVE, 5, 6)]


def exits_with(code: int, calls: list[list[str]] | None = None) -> Callable[[list[str]], int]:
    def run(arguments: list[str]) -> int:
        if calls is not None:
            calls.append(arguments)
        return code

    return run


class FakeTimer:
    def __init__(self, interval: float, callback: Callable[[], None]) -> None:
        self.interval = interval
        self.callback = callback
        self.started = False
        self.cancelled = False

    def start(self) -> None:
        self.started = True

    def cancel(self) -> None:
        self.cancelled = True


@pytest.fixture
def power_timers(monkeypatch: pytest.MonkeyPatch) -> list[FakeTimer]:
    timers: list[FakeTimer] = []

    def timer(interval: float, callback: Callable[[], None]) -> FakeTimer:
        pending = FakeTimer(interval, callback)
        pending.start()
        timers.append(pending)
        return pending

    monkeypatch.setattr(pc_windows, "_start_power_timer", timer)
    return timers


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


class FakeNotice:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.cancels: dict[str, Callable[[], None]] = {}

    def show(
        self, countdown_id: str, action: str, seconds: int, cancel: Callable[[], None]
    ) -> None:
        self.calls.append(("show", countdown_id, action, seconds))
        self.cancels[countdown_id] = cancel

    def close(self, countdown_id: str) -> None:
        self.calls.append(("close", countdown_id))


Outcome = tuple[str, str, str, int | None]


def outcome_list() -> tuple[list[Outcome], Callable[[str, str, str, int | None], None]]:
    seen: list[Outcome] = []

    def report(countdown_id: str, action: str, outcome: str, code: int | None) -> None:
        seen.append((countdown_id, action, outcome, code))

    return seen, report


@pytest.mark.parametrize(("method", "action"), [("shutdown", "SHUTDOWN"), ("restart", "RESTART")])
def test_the_countdown_shows_on_the_pc_and_closes_when_windows_is_asked(
    power_timers: list[FakeTimer], method: str, action: str
) -> None:
    notice = FakeNotice()
    power = WindowsPcPower(run=exits_with(0), notice=notice)
    getattr(power, method)(30, countdown_id="c1")
    assert notice.calls == [("show", "c1", action, 30)]
    power_timers[0].callback()
    assert notice.calls == [("show", "c1", action, 30), ("close", "c1")]


def test_the_notice_shows_the_real_countdown_never_less_than_ten_seconds(
    power_timers: list[FakeTimer],
) -> None:
    notice = FakeNotice()
    WindowsPcPower(run=exits_with(0), notice=notice).shutdown(0, countdown_id="c1")
    assert notice.calls == [("show", "c1", "SHUTDOWN", 10)]


def test_a_countdown_without_an_id_gets_one(power_timers: list[FakeTimer]) -> None:
    notice = FakeNotice()
    WindowsPcPower(run=exits_with(0), notice=notice).shutdown(30)
    (_, countdown_id, _, _) = notice.calls[0]
    assert isinstance(countdown_id, str) and len(countdown_id) == 36


def test_cancelling_from_the_app_closes_only_the_notice_of_that_countdown(
    power_timers: list[FakeTimer],
) -> None:
    notice = FakeNotice()
    power = WindowsPcPower(run=exits_with(0), notice=notice)
    power.restart(30, countdown_id="c1")
    power.cancel_shutdown()
    assert notice.calls == [("show", "c1", "RESTART", 30), ("close", "c1")]
    # Uma contagem nova: cancelar de novo (nada correndo) não fecha o aviso dela.
    power.shutdown(30, countdown_id="c2")
    power.cancel_shutdown()
    power.shutdown(30, countdown_id="c3")
    assert notice.calls[-1] == ("show", "c3", "SHUTDOWN", 30)
    assert ("close", "c3") not in notice.calls


def test_cancel_on_the_notice_stops_its_countdown_and_tells_the_app(
    power_timers: list[FakeTimer], caplog: pytest.LogCaptureFixture
) -> None:
    calls: list[list[str]] = []
    seen, report = outcome_list()
    notice = FakeNotice()
    power = WindowsPcPower(run=exits_with(0, calls), notice=notice, on_outcome=report)
    power.shutdown(30, countdown_id="c1")
    notice.cancels["c1"]()
    assert power_timers[0].cancelled
    power_timers[0].callback()
    assert calls == [["/a"]]
    assert seen == [("c1", "SHUTDOWN", "cancelled", None)]
    # Tarde demais (o Windows já recebeu o pedido): o clique só vai ao registro, nunca derruba.
    power.restart(30, countdown_id="c2")
    power_timers[1].callback()
    notice.cancels["c2"]()
    assert "o cancelamento pedido na tela do PC não valeu" in caplog.text
    assert seen == [("c1", "SHUTDOWN", "cancelled", None)]


def test_the_cancel_of_an_old_notice_never_stops_a_newer_countdown(
    power_timers: list[FakeTimer],
) -> None:
    notice = FakeNotice()
    seen, report = outcome_list()
    power = WindowsPcPower(run=exits_with(0), notice=notice, on_outcome=report)
    power.shutdown(30, countdown_id="c1")
    power.cancel_shutdown()
    power.shutdown(30, countdown_id="c2")
    notice.cancels["c1"]()  # o clique atrasado no aviso da contagem que já acabou
    assert not power_timers[1].cancelled
    assert seen == []


def test_a_broken_notice_never_stops_the_countdown(power_timers: list[FakeTimer]) -> None:
    class Broken:
        def show(
            self, countdown_id: str, action: str, seconds: int, cancel: Callable[[], None]
        ) -> None:
            raise OSError("sem desktop")

        def close(self, countdown_id: str) -> None:
            raise OSError("sem desktop")

    calls: list[list[str]] = []
    power = WindowsPcPower(run=exits_with(0, calls), notice=Broken())
    power.shutdown(30)
    power_timers[0].callback()
    assert calls == [["/s", "/t", "0"]]


def test_a_refusal_after_the_countdown_is_reported_with_its_id(
    power_timers: list[FakeTimer],
) -> None:
    seen, report = outcome_list()
    power = WindowsPcPower(run=exits_with(5), on_outcome=report)
    power.restart(30, countdown_id="c1")
    power_timers[0].callback()
    assert seen == [("c1", "RESTART", "refused", 5)]


def test_a_runner_that_fails_is_reported_without_a_code(power_timers: list[FakeTimer]) -> None:
    def broken(arguments: list[str]) -> int:
        raise subprocess.TimeoutExpired("shutdown", 10)

    seen, report = outcome_list()
    power = WindowsPcPower(run=broken, on_outcome=report)
    power.shutdown(30, countdown_id="c1")
    power_timers[0].callback()
    assert seen == [("c1", "SHUTDOWN", "refused", None)]


def test_an_accepted_request_or_a_cancel_from_the_app_reports_nothing(
    power_timers: list[FakeTimer],
) -> None:
    seen, report = outcome_list()
    power = WindowsPcPower(run=exits_with(0), on_outcome=report)
    power.shutdown(30)
    power_timers[0].callback()
    power.restart(30)
    power.cancel_shutdown()
    assert seen == []


def test_a_broken_report_never_breaks_the_countdown(power_timers: list[FakeTimer]) -> None:
    def broken(countdown_id: str, action: str, outcome: str, code: int | None) -> None:
        raise RuntimeError("sem laço")

    power = WindowsPcPower(run=exits_with(5), on_outcome=broken)
    power.shutdown(30)
    power_timers[0].callback()
    power.cancel_shutdown()  # a recusa liberou: cancelar volta a valer


def test_a_new_assembly_in_the_same_process_takes_over_the_live_countdown(
    power_timers: list[FakeTimer],
) -> None:
    # O agente recomeça `run` no mesmo processo (a TV mudou de endereço) no meio da contagem.
    old_calls: list[list[str]] = []
    new_calls: list[list[str]] = []
    old_notice, new_notice = FakeNotice(), FakeNotice()
    old = WindowsPcPower(run=exits_with(0, old_calls), notice=old_notice)
    old.shutdown(30, countdown_id="c1")
    _, report = outcome_list()
    new = WindowsPcPower(run=exits_with(0, new_calls), notice=new_notice, on_outcome=report)
    with pytest.raises(OSError, match="já há uma ação de energia agendada"):
        new.restart(30, countdown_id="c2")
    # O cancelamento do app chega à montagem nova e derruba a contagem viva da anterior.
    new.cancel_shutdown()
    assert power_timers[0].cancelled
    power_timers[0].callback()
    assert old_calls == []
    assert new_calls == [["/a"]]
    # O aviso aberto pela montagem anterior fecha por quem o abriu.
    assert old_notice.calls[-1] == ("close", "c1")


def test_after_a_new_assembly_the_end_of_the_countdown_is_handled_by_the_new_one(
    power_timers: list[FakeTimer],
) -> None:
    old = WindowsPcPower(run=exits_with(0))
    old.shutdown(30, countdown_id="c1")
    seen, report = outcome_list()
    WindowsPcPower(run=exits_with(5), on_outcome=report)
    power_timers[0].callback()
    # Quem pede ao Windows e avisa a API é a montagem viva (a anterior tinha o laço já fechado).
    assert seen == [("c1", "SHUTDOWN", "refused", 5)]


class FakeMarker:
    def __init__(self, lost: tuple[str, str] | None = None) -> None:
        self.marked: tuple[str, str] | None = None
        self.lost = lost

    def save(self, action: str, countdown_id: str, due: float | None = None) -> None:
        self.marked = (action, countdown_id)

    def take_schedule(self) -> tuple[str, float] | None:
        return None

    def clear(self) -> None:
        self.marked = None

    def take_lost(self) -> list[tuple[str, str]]:
        return [self.lost] if self.lost is not None else []

    def confirm_lost(self, countdown_id: str) -> None:
        if self.lost is not None and self.lost[1] == countdown_id:
            self.lost = None


def test_the_countdown_is_marked_and_unmarked_before_windows_is_asked(
    power_timers: list[FakeTimer],
) -> None:
    marker = FakeMarker()
    seen: list[tuple[str, str] | None] = []

    def run(arguments: list[str]) -> int:
        seen.append(marker.marked)
        return 0

    power = WindowsPcPower(run=run, marker=marker)
    power.restart(30, countdown_id="c1")
    assert marker.marked == ("RESTART", "c1")
    power_timers[0].callback()
    # A marca saiu antes do pedido: um reinício que deu certo nunca parece perdido depois.
    assert seen == [None]


def test_a_cancelled_or_refused_countdown_leaves_no_mark(power_timers: list[FakeTimer]) -> None:
    marker = FakeMarker()
    power = WindowsPcPower(run=exits_with(0), marker=marker)
    power.shutdown(30)
    power.cancel_shutdown()
    assert marker.marked is None
    power = WindowsPcPower(run=exits_with(5), marker=marker)
    power.shutdown(30)
    power_timers[1].callback()
    assert marker.marked is None


def test_the_lost_countdown_of_the_previous_agent_is_read_until_confirmed() -> None:
    marker = FakeMarker(lost=("SHUTDOWN", "c1"))
    power = WindowsPcPower(run=exits_with(0), marker=marker)
    assert power.take_lost_countdowns() == [("SHUTDOWN", "c1")]
    assert power.take_lost_countdowns() == [("SHUTDOWN", "c1")]
    marker.confirm_lost("c1")
    assert power.take_lost_countdowns() == []
    assert WindowsPcPower(run=exits_with(0)).take_lost_countdowns() == []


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


LEFT_DOWN = RawInput("mouse", MOUSE_LEFTDOWN)
LEFT_UP = RawInput("mouse", MOUSE_LEFTUP)
RIGHT_DOWN = RawInput("mouse", MOUSE_RIGHTDOWN)
RIGHT_UP = RawInput("mouse", MOUSE_RIGHTUP)


class Handle:
    def __init__(self) -> None:
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True


class Timers:
    """Temporizador falso: guarda o que foi armado e só dispara quando o teste manda."""

    def __init__(self) -> None:
        self.armed: list[tuple[float, Callable[[], None], Handle]] = []

    def __call__(self, delay: float, callback: Callable[[], None]) -> Handle:
        handle = Handle()
        self.armed.append((delay, callback, handle))
        return handle

    def live(self) -> list[tuple[float, Callable[[], None]]]:
        return [(delay, call) for delay, call, handle in self.armed if not handle.cancelled]

    def fire_last(self) -> None:
        *_, (_, callback, handle) = (a for a in self.armed if not a[2].cancelled)
        handle.cancelled = True  # um temporizador que disparou não fica mais pendente
        callback()


class Flaky:
    """`SendInput` falso que aceita só parte de certos lotes e pode recusar tudo."""

    def __init__(self) -> None:
        self.batches: list[list[RawInput]] = []
        self.accept: list[int | None] = []  # por lote: quantos aceita (None = todos)
        self.refuse_all = False

    def __call__(self, inputs: Sequence[RawInput]) -> None:
        batch = list(inputs)
        if self.refuse_all:
            raise OSError("recusou tudo")
        limit = self.accept.pop(0) if self.accept else None
        if limit is not None and limit < len(batch):
            if limit:
                self.batches.append(batch[:limit])
            raise PartialSendError(limit, len(batch))
        self.batches.append(batch)


def test_release_all_lifts_the_button_that_was_put_down() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.click("LEFT", "DOWN")
    pc.release_all()
    assert sent.batches[-1] == [LEFT_UP]
    # Já solto: chamar de novo não envia mais nada.
    pc.release_all()
    assert len(sent.batches) == 2


def test_release_all_with_nothing_held_sends_nothing() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.release_all()
    pc.click("LEFT", "CLICK")
    pc.move(1, 1)
    batches = len(sent.batches)
    pc.release_all()
    assert len(sent.batches) == batches


def test_a_button_put_down_and_then_up_is_not_held() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.click("LEFT", "DOWN")
    pc.click("LEFT", "UP")
    pc.release_all()
    assert len(sent.batches) == 2


def test_release_all_lifts_every_held_button() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.click("RIGHT", "DOWN")
    pc.click("LEFT", "DOWN")
    pc.release_all()
    assert sent.batches[-1] == [LEFT_UP, RIGHT_UP]


def test_a_partial_batch_releases_what_went_in() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    # Um duplo clique em que só 3 dos 4 eventos entraram: o terceiro é um DOWN sem UP.
    flaky.accept = [3]
    with pytest.raises(PartialSendError):
        pc.click("LEFT", "DOUBLE")
    assert flaky.batches[-1] == [LEFT_UP]
    pc.release_all()
    assert len(flaky.batches) == 2  # nada mais a soltar


def test_a_batch_the_system_took_none_of_leaves_nothing_to_release() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.refuse_all = True
    with pytest.raises(OSError, match="recusou"):
        pc.click("LEFT", "DOWN")
    flaky.refuse_all = False
    pc.release_all()
    assert flaky.batches == []


def test_a_partial_batch_does_not_drop_a_drag_already_in_progress() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    pc.click("LEFT", "DOWN")
    flaky.accept = [0]
    with pytest.raises(PartialSendError):
        pc.move(5, 5)
    # O arrasto continua: o botão segue apertado até o app soltar ou o agente soltar tudo.
    assert flaky.batches == [[LEFT_DOWN]]
    pc.release_all()
    assert flaky.batches[-1] == [LEFT_UP]


def test_a_refused_release_keeps_the_button_held_for_a_new_attempt() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    pc.click("LEFT", "DOWN")
    flaky.refuse_all = True
    pc.release_all()  # não levanta erro
    flaky.refuse_all = False
    pc.release_all()
    assert flaky.batches[-1] == [LEFT_UP]


def test_the_dead_man_timer_releases_a_button_left_down_without_traffic() -> None:
    now = [100.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.click("LEFT", "DOWN")
    ((delay, _),) = timers.live()
    assert delay == 30
    now[0] += 30
    timers.fire_last()
    assert sent.batches[-1] == [LEFT_UP]
    assert timers.live() == []  # nada mais apertado: o temporizador não fica armado


def test_traffic_postpones_the_dead_man_timer() -> None:
    now = [0.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.click("LEFT", "DOWN")
    now[0] = 20
    pc.move(2, 2)  # o arrasto segue vivo
    now[0] = 30
    timers.fire_last()
    # Passaram só 10 s desde o último comando: não solta, rearma para os 20 s que faltam.
    assert len(sent.batches) == 2
    ((delay, _),) = timers.live()
    assert delay == 20
    now[0] = 50
    timers.fire_last()
    assert sent.batches[-1] == [LEFT_UP]


def test_the_dead_man_timer_is_cancelled_when_the_button_is_let_go() -> None:
    timers = Timers()
    pc = WindowsPcInput(Recorder(), start_timer=timers)
    pc.click("LEFT", "DOWN")
    pc.click("LEFT", "UP")
    assert timers.live() == []


def test_a_late_firing_of_a_replaced_timer_does_nothing() -> None:
    now = [0.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.click("LEFT", "DOWN")
    stale = timers.armed[0][1]
    pc.click("LEFT", "UP")
    pc.click("RIGHT", "DOWN")
    now[0] = 100
    stale()  # o disparo do primeiro temporizador, que já tinha sido cancelado
    assert sent.batches[-1] == [RIGHT_DOWN]
    assert len(timers.live()) == 1


def test_the_dead_man_timer_tries_again_when_the_release_was_refused() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.click("LEFT", "DOWN")
    flaky.refuse_all = True
    now[0] = 30
    timers.fire_last()
    ((delay, _),) = timers.live()
    assert delay == 30
    flaky.refuse_all = False
    now[0] = 60
    timers.fire_last()
    assert flaky.batches[-1] == [LEFT_UP]


ALT_DOWN = RawInput("keyboard", vk=0x12)
ALT_UP = RawInput("keyboard", flags=KEY_UP, vk=0x12)
SHIFT_DOWN = RawInput("keyboard", vk=0x10)
SHIFT_UP = RawInput("keyboard", flags=KEY_UP, vk=0x10)


def test_a_repeated_key_goes_out_as_one_batch() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.key("BACKSPACE", [], repeat=12)
    assert len(sent.batches) == 1
    assert len(sent.batches[0]) == 24
    pc.release_all()
    assert len(sent.batches) == 1, "uma batida completa não deixa nada apertado"


def test_a_held_modifier_stays_down_across_other_keys_and_is_let_go_by_up() -> None:
    sent = Recorder()
    timers = Timers()
    pc = WindowsPcInput(sent, start_timer=timers)
    pc.key("ALT", [], action="DOWN")
    pc.key("TAB", [])  # Alt+Tab de verdade: o Alt segue apertado entre os toques
    pc.key("TAB", ["SHIFT"])
    assert sent.batches[0] == [ALT_DOWN]
    assert ALT_UP not in [event for batch in sent.batches for event in batch]
    assert len(timers.live()) == 1, (
        "enquanto o Alt está apertado o temporizador de segurança está armado"
    )
    pc.key("ALT", [], action="UP")
    assert sent.batches[-1] == [ALT_UP]
    assert timers.live() == []
    pc.release_all()
    assert len(sent.batches) == 4, "nada ficou para soltar"


def test_release_all_lets_go_of_a_held_modifier() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.key("ALT", [], action="DOWN")
    pc.release_all()
    assert sent.batches == [[ALT_DOWN], [ALT_UP]]
    pc.release_all()
    assert len(sent.batches) == 2


def test_release_all_lets_go_of_the_held_keys_in_the_reverse_order_and_the_mouse_too() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.key("ALT", [], action="DOWN")
    pc.key("SHIFT", [], action="DOWN")
    pc.click("LEFT", "DOWN")
    pc.release_all()
    assert sent.batches[-1] == [LEFT_UP, SHIFT_UP, ALT_UP]


def test_the_dead_man_timer_lets_go_of_a_modifier_held_without_traffic() -> None:
    now = [10.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.key("ALT", [], action="DOWN")
    ((delay, _),) = timers.live()
    assert delay == 30
    now[0] += 30
    timers.fire_last()
    assert sent.batches[-1] == [ALT_UP]
    assert timers.live() == []


def test_traffic_keeps_a_held_modifier_alive_past_the_dead_man_time() -> None:
    now = [0.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.key("ALT", [], action="DOWN")
    now[0] = 20
    pc.move(0, 0)  # o sinal de vida do app
    now[0] = 30
    timers.fire_last()
    assert len(sent.batches) == 1, "passaram só 10 s sem tráfego: não solta"
    now[0] = 50
    timers.fire_last()
    assert sent.batches[-1] == [ALT_UP]


def test_a_refused_release_of_a_held_modifier_is_retried_by_the_dead_man_timer() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.key("ALT", [], action="DOWN")
    flaky.refuse_all = True
    pc.release_all()  # não levanta erro
    ((delay, _),) = timers.live()
    assert delay == pytest.approx(0.1)
    flaky.refuse_all = False
    now[0] = 60
    timers.fire_last()
    assert flaky.batches[-1] == [ALT_UP]
    pc.release_all()
    assert flaky.batches[-1] == [ALT_UP] and len(flaky.batches) == 2


def test_pointer_traffic_does_not_extend_the_deadline_for_a_cut_unicode_pair() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    flaky.accept = [1, 0]
    with pytest.raises(PartialSendError):
        pc.type_text("o")
    down = flaky.batches[-1][0]
    now[0] = 29
    flaky.accept = [0, None]
    pc.move(1, 0)
    now[0] = 30
    timers.fire_last()
    assert flaky.batches[-1] == [RawInput("keyboard", down.flags | KEY_UP, scan=down.scan)]
    assert timers.live() == []


def test_a_partial_batch_keeps_a_modifier_already_held_and_lets_go_of_what_it_pressed() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky)
    pc.key("ALT", [], action="DOWN")
    flaky.accept = [1]  # só o SHIFT apertado entra
    with pytest.raises(PartialSendError):
        pc.key("TAB", ["SHIFT"])
    assert flaky.batches[-2:] == [[SHIFT_DOWN], [SHIFT_UP]], "o que o lote parcial apertou é solto"
    pc.release_all()
    assert flaky.batches[-1] == [ALT_UP], "o Alt segurado de antes segue até a soltura"


def test_a_batch_refused_whole_leaves_the_held_modifier_untouched() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky)
    pc.key("ALT", [], action="DOWN")
    flaky.refuse_all = True
    with pytest.raises(OSError):
        pc.key("TAB", [])
    flaky.refuse_all = False
    pc.release_all()
    assert flaky.batches[-1] == [ALT_UP]


def test_pressing_the_held_modifier_again_does_not_double_track_it() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.key("ALT", [], action="DOWN")
    pc.key("ALT", [], action="DOWN")
    pc.release_all()
    assert sent.batches[-1] == [ALT_UP]
    pc.release_all()
    assert len(sent.batches) == 3


def test_a_refused_hold_is_not_remembered_as_held() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky)
    flaky.refuse_all = True
    with pytest.raises(OSError):
        pc.key("ALT", [], action="DOWN")
    flaky.refuse_all = False
    pc.release_all()
    assert flaky.batches == []


def test_a_refused_up_of_a_held_modifier_is_retried_at_the_start_of_the_next_dispatch() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky)
    pc.key("ALT", [], action="DOWN")
    flaky.refuse_all = True  # o Windows recusa (janela elevada)
    with pytest.raises(OSError):
        pc.key("ALT", [], action="UP")
    flaky.refuse_all = False
    pc.move(5, 6)  # qualquer tráfego seguinte
    assert flaky.batches[-2:] == [[ALT_UP], [RawInput("mouse", MOUSE_MOVE, 5, 6)]]
    pc.release_all()
    assert len(flaky.batches) == 3, "nada ficou para soltar"


def test_a_refused_up_stays_pending_while_refused_and_the_dead_man_timer_keeps_trying() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.key("ALT", [], action="DOWN")
    flaky.refuse_all = True
    with pytest.raises(OSError):
        pc.key("ALT", [], action="UP")
    assert len(timers.live()) == 1, "a soltura pendente mantém o temporizador armado"
    now[0] = 40
    timers.fire_last()
    flaky.refuse_all = False
    now[0] = 80
    timers.fire_last()
    assert flaky.batches[-1] == [ALT_UP]
    assert timers.live() == []


def test_a_send_the_system_refused_does_not_count_as_traffic_for_the_dead_man_timer() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.key("ALT", [], action="DOWN")
    now[0] = 20
    flaky.refuse_all = True
    with pytest.raises(OSError):
        pc.key("TAB", [])  # recusado: não adia a soltura
    flaky.refuse_all = False
    now[0] = 30
    timers.fire_last()
    assert flaky.batches[-1] == [ALT_UP], "30 s desde o último envio aceito: solta"


def test_a_key_with_a_modifier_already_held_neither_presses_nor_releases_it() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.key("ALT", [], action="DOWN")
    pc.key("TAB", ["ALT"])  # o Alt segue apertado: só a tecla sai
    assert sent.batches[-1] == [
        RawInput("keyboard", vk=0x09),
        RawInput("keyboard", flags=KEY_UP, vk=0x09),
    ]
    pc.key("TAB", ["ALT", "SHIFT"])  # o que não estava apertado é apertado e solto
    assert sent.batches[-1] == [
        SHIFT_DOWN,
        RawInput("keyboard", vk=0x09),
        RawInput("keyboard", flags=KEY_UP, vk=0x09),
        SHIFT_UP,
    ]
    pc.release_all()
    assert sent.batches[-1] == [ALT_UP], "o Alt segurado de antes só sai na soltura"


def test_a_key_that_cannot_be_held_is_refused_before_anything_is_sent() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    with pytest.raises(UnknownKey):
        pc.key("A", [], action="DOWN")
    assert sent.batches == []


def test_typed_text_with_an_emoji_goes_out_as_a_single_batch() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.type_text("oi \U0001f600")
    (batch,) = sent.batches
    assert [event.scan for event in batch[::2]] == [ord("o"), ord("i"), ord(" "), 0xD83D, 0xDE00]


def test_a_lone_surrogate_is_refused_and_nothing_is_sent() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    with pytest.raises(ValueError, match="par substituto"):
        pc.type_text("senha\ud800")
    assert sent.batches == []


def test_long_text_uses_ordered_bounded_unicode_batches() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    text = ("a" * 127 + "😀\nção") * 30
    pc.type_text(text)

    assert 1 < len(sent.batches)
    units = bytearray()
    for batch in sent.batches:
        assert len(batch) <= 256
        assert not 0xDC00 <= batch[0].scan <= 0xDFFF
        for down, up in zip(batch[::2], batch[1::2], strict=True):
            if down.vk == 0x0D:
                # A quebra de linha (só a `pc.text.v3` a traz) é a tecla Enter, solta logo depois.
                assert (down.flags, up.vk, up.flags) == (0, 0x0D, KEY_UP)
                units.extend("\n".encode("utf-16-le"))
                continue
            assert (down.vk, down.flags) == (0, KEY_UNICODE)
            assert (up.scan, up.flags) == (down.scan, KEY_UNICODE | KEY_UP)
            units.extend(down.scan.to_bytes(2, "little"))
    assert units.decode("utf-16-le") == text


def test_a_partial_key_batch_releases_every_key_that_went_down() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    # CTRL+SHIFT+T: só os três apertos entraram, as três soluturas ficaram de fora.
    flaky.accept = [3]
    with pytest.raises(PartialSendError):
        pc.key("T", ["CTRL", "SHIFT"])
    assert [(e.vk, e.flags) for e in flaky.batches[-1]] == [
        (ord("T"), KEY_UP),
        (0x10, KEY_UP),
        (0x11, KEY_UP),
    ]
    pc.release_all()
    assert len(flaky.batches) == 2  # nada mais preso


def test_a_partial_batch_of_typed_text_releases_the_unicode_key_that_went_down() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [3]  # "a" inteiro e o aperto de "b"
    with pytest.raises(PartialSendError):
        pc.type_text("ab")
    (up,) = flaky.batches[-1]
    assert (up.scan, up.flags) == (ord("b"), KEY_UNICODE | KEY_UP)


def test_a_key_release_the_system_refused_is_retried_by_the_dead_man_timer() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    flaky.accept = [2, 0]  # o lote entra em parte e a soltura que segue também é recusada
    with pytest.raises(PartialSendError):
        pc.key("T", ["CTRL"])
    ((delay, _),) = timers.live()
    assert delay == pytest.approx(0.1)
    now[0] = 30
    timers.fire_last()
    assert [e.vk for e in flaky.batches[-1]] == [ord("T"), 0x11]
    assert timers.live() == []


def test_an_empty_move_sends_nothing_but_keeps_a_drag_alive() -> None:
    now = [0.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.click("LEFT", "DOWN")
    now[0] = 20
    pc.move(0, 0)  # o app manda uma mensagem vazia para dizer que segue vivo
    assert len(sent.batches) == 1  # nenhum evento a mais no sistema
    now[0] = 30
    timers.fire_last()
    # Só 10 s desde a última mensagem: não solta, rearma para os 20 s que faltam.
    assert len(sent.batches) == 1
    ((delay, _),) = timers.live()
    assert delay == 20
    now[0] = 50
    timers.fire_last()
    assert sent.batches[-1] == [LEFT_UP]


def test_a_drag_held_still_for_the_whole_dead_man_time_is_released() -> None:
    now = [0.0]
    timers = Timers()
    sent = Recorder()
    pc = WindowsPcInput(sent, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    pc.click("LEFT", "DOWN")
    now[0] = 30  # nenhuma mensagem do PC em 30 s
    timers.fire_last()
    assert sent.batches[-1] == [LEFT_UP]


def test_a_stuck_key_is_released_at_the_start_of_the_next_dispatch_not_after_the_idle_wait() -> (
    None
):
    flaky = Flaky()
    timers = Timers()
    pc = WindowsPcInput(flaky, start_timer=timers)
    flaky.accept = [2, 0]  # CTRL e T entram apertados e a soltura que segue é recusada
    with pytest.raises(PartialSendError):
        pc.key("T", ["CTRL"])
    assert [(e.vk, e.flags) for e in flaky.batches[-1]] == [(0x11, 0), (ord("T"), 0)]
    pc.move(3, 3)  # o próximo comando, bem antes dos 30 s
    release, move = flaky.batches[-2:]
    assert [(e.vk, e.flags) for e in release] == [(ord("T"), KEY_UP), (0x11, KEY_UP)]
    assert [(e.dx, e.dy) for e in move] == [(3, 3)]
    # Soltou: nada fica pendente nem armado.
    assert timers.live() == []
    pc.release_all()
    assert len(flaky.batches) == 3


def test_a_stuck_key_that_is_still_refused_does_not_stop_the_next_dispatch() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [2, 0]
    with pytest.raises(PartialSendError):
        pc.key("T", ["CTRL"])
    flaky.accept = [0]  # a soltura de novo recusada...
    pc.move(1, 1)  # ...mas o comando novo segue o seu caminho
    assert [(e.dx, e.dy) for e in flaky.batches[-1]] == [(1, 1)]


def test_an_empty_move_also_retries_a_stuck_key() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [2, 0]  # CTRL e T entram apertados e a soltura que segue é recusada
    with pytest.raises(PartialSendError):
        pc.key("T", ["CTRL"])
    pc.move(0, 0)  # o movimento vazio do app, bem antes dos 30 s
    assert [(e.vk, e.flags) for e in flaky.batches[-1]] == [(ord("T"), KEY_UP), (0x11, KEY_UP)]
    pc.release_all()
    assert len(flaky.batches) == 2  # nada mais preso


CTRL_DOWN = RawInput("keyboard", vk=0x11)
CTRL_UP = RawInput("keyboard", flags=KEY_UP, vk=0x11)
LEFT_DOWN = RawInput("mouse", MOUSE_LEFTDOWN)
LEFT_UP = RawInput("mouse", MOUSE_LEFTUP)


def test_a_click_with_a_modifier_is_a_single_batch_with_the_modifier_around_it() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.click("LEFT", "CLICK", ["CTRL"])
    assert sent.batches == [[CTRL_DOWN, LEFT_DOWN, LEFT_UP, CTRL_UP]]
    pc.release_all()
    assert len(sent.batches) == 1, "nada ficou apertado"


def test_a_click_with_a_modifier_already_held_neither_presses_nor_releases_it() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.key("ALT", [], action="DOWN")
    pc.click("LEFT", "CLICK", ["ALT"])
    assert sent.batches[-1] == [LEFT_DOWN, LEFT_UP]
    pc.release_all()
    assert sent.batches[-1] == [ALT_UP], "o Alt segurado de antes só sai na soltura"


def test_a_partial_click_batch_lets_go_of_the_modifier_that_went_down() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [1]  # só o aperto do Ctrl entrou
    with pytest.raises(PartialSendError):
        pc.click("LEFT", "CLICK", ["CTRL"])
    assert flaky.batches[-1] == [CTRL_UP]
    pc.release_all()
    assert len(flaky.batches) == 2, "nada mais preso"


def test_a_click_cut_after_the_button_went_down_lets_go_of_both_the_button_and_the_modifier() -> (
    None
):
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [2]  # o Ctrl e o aperto do botão entraram
    with pytest.raises(PartialSendError):
        pc.click("LEFT", "CLICK", ["CTRL"])
    assert flaky.batches[-1] == [LEFT_UP, CTRL_UP]


def test_a_click_the_system_refused_whole_leaves_nothing_held() -> None:
    flaky = Flaky()
    flaky.refuse_all = True
    pc = WindowsPcInput(flaky, start_timer=Timers())
    with pytest.raises(OSError, match="recusou"):
        pc.click("LEFT", "CLICK", ["CTRL", "SHIFT"])
    assert flaky.batches == []


def test_a_click_with_a_modifier_on_the_drag_is_refused_before_anything_is_sent() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    with pytest.raises(UnknownKey):
        pc.click("LEFT", "DOWN", ["CTRL"])
    assert sent.batches == []


def test_an_edit_is_a_single_batch_to_the_system() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.edit_text(3, "oi \U0001f600", "TAB")
    (batch,) = sent.batches
    assert len(batch) == 3 * 2 + 5 * 2 + 2
    assert [e.vk for e in batch[:6:2]] == [0x08, 0x08, 0x08]
    assert [e.scan for e in batch[6:16:2]] == [ord("o"), ord("i"), ord(" "), 0xD83D, 0xDE00]
    assert batch[-2:] == [
        RawInput("keyboard", vk=0x09),
        RawInput("keyboard", flags=KEY_UP, vk=0x09),
    ]


def test_an_edit_with_half_a_character_is_refused_and_nothing_is_sent_not_even_the_erase() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    with pytest.raises(ValueError, match="par substituto"):
        pc.edit_text(5, "senha\ud800", "ENTER")
    assert sent.batches == []


def test_a_partial_edit_batch_releases_the_key_that_went_down() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [3]  # um Backspace inteiro e o aperto do segundo
    with pytest.raises(PartialSendError):
        pc.edit_text(2, "ab", None)
    assert flaky.batches[-1] == [RawInput("keyboard", flags=KEY_UP, vk=0x08)]


def test_a_cut_long_text_retries_a_refused_unicode_release_before_idle_timeout() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    pc = WindowsPcInput(flaky, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    flaky.accept = [None, 1, 0]  # segundo lote cortado após o aperto, soltura recusada
    text = "linha\tcom texto\n" * 50
    with pytest.raises(PartialSendError):
        pc.type_text(text)
    assert len(flaky.batches) == 2
    [down] = flaky.batches[-1]
    assert down.flags == KEY_UNICODE
    assert down.scan == ord(text[len(flaky.batches[0]) // 2])

    ((delay, _),) = timers.live()
    assert 0 < delay <= 0.1
    now[0] += delay
    timers.fire_last()
    assert flaky.batches[-1] == [RawInput("keyboard", flags=KEY_UNICODE | KEY_UP, scan=down.scan)]
    assert timers.live() == []


WHEEL_UP = RawInput("mouse", 0x0800, data=120)
WHEEL_DOWN = RawInput("mouse", 0x0800, data=-120)


def test_a_zoom_is_a_single_batch_with_the_ctrl_pressed_and_released_around_the_wheel() -> None:
    sent = Recorder()
    timers = Timers()
    pc = WindowsPcInput(sent, start_timer=timers)
    pc.zoom(2)
    assert sent.batches == [[CTRL_DOWN, WHEEL_UP, WHEEL_UP, CTRL_UP]]
    assert timers.live() == [], "nada ficou apertado: nenhum temporizador de segurança"
    pc.release_all()
    assert len(sent.batches) == 1, "o Ctrl não ficou preso"


def test_a_zoom_with_the_ctrl_held_by_the_app_leaves_the_ctrl_to_the_app() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent, start_timer=Timers())
    pc.key("CTRL", [], action="DOWN")
    pc.zoom(-1)
    assert sent.batches[-1] == [WHEEL_DOWN], "nem aperta o Ctrl de novo nem o solta no fim"
    pc.release_all()
    assert sent.batches[-1] == [CTRL_UP], "só a soltura do app solta o Ctrl segurado"


def test_a_zoom_cut_right_after_the_ctrl_went_down_lets_go_of_the_ctrl_at_once() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [1]  # só o aperto do Ctrl entrou
    with pytest.raises(PartialSendError):
        pc.zoom(3)
    assert flaky.batches[-1] == [CTRL_UP]
    pc.release_all()
    assert len(flaky.batches) == 2, "nada mais preso"


def test_a_zoom_cut_in_the_middle_of_the_wheel_lets_go_of_the_ctrl() -> None:
    flaky = Flaky()
    pc = WindowsPcInput(flaky, start_timer=Timers())
    flaky.accept = [3]  # o Ctrl e duas voltas da roda
    with pytest.raises(PartialSendError):
        pc.zoom(4)
    assert flaky.batches[-1] == [CTRL_UP]


def test_a_zoom_the_system_refused_whole_leaves_nothing_held() -> None:
    flaky = Flaky()
    flaky.refuse_all = True
    timers = Timers()
    pc = WindowsPcInput(flaky, start_timer=timers)
    with pytest.raises(OSError, match="recusou"):
        pc.zoom(2)
    assert flaky.batches == []
    assert timers.live() == []


def test_a_cut_zoom_whose_release_is_refused_is_released_when_the_connection_drops() -> None:
    # O Windows aceitou o Ctrl, cortou o lote e recusou também a soltura (janela elevada): o Ctrl é
    # uma pendência, tentada de novo ao perder a conexão com a API (ou o canal direto), que chamam
    # `release_all`.
    flaky = Flaky()
    state = {"refuse": False}

    def send(inputs: Sequence[RawInput]) -> None:
        if state["refuse"] and list(inputs) == [CTRL_UP]:
            raise OSError("recusou a soltura")
        flaky(inputs)

    pc = WindowsPcInput(send, start_timer=Timers())
    flaky.accept = [1]
    state["refuse"] = True
    with pytest.raises(PartialSendError):
        pc.zoom(3)
    state["refuse"] = False  # a janela elevada saiu do foco: a soltura passa
    pc.release_all()  # a conexão caiu
    assert flaky.batches[-1] == [CTRL_UP]
    pc.release_all()
    assert len(flaky.batches) == 2, "uma soltura só, e nada mais preso depois dela"


def test_a_cut_zoom_whose_release_is_refused_is_retried_by_the_dead_man_timer() -> None:
    now = [0.0]
    timers = Timers()
    flaky = Flaky()
    state = {"refuse": False}

    def send(inputs: Sequence[RawInput]) -> None:
        if state["refuse"] and list(inputs) == [CTRL_UP]:
            raise OSError("recusou a soltura")
        flaky(inputs)

    pc = WindowsPcInput(send, monotonic=lambda: now[0], dead_man_seconds=30, start_timer=timers)
    flaky.accept = [1]
    state["refuse"] = True
    with pytest.raises(PartialSendError):
        pc.zoom(3)
    assert len(timers.live()) == 1, "o Ctrl pendente mantém o temporizador armado"
    state["refuse"] = False
    now[0] = 31
    timers.fire_last()
    assert flaky.batches[-1] == [CTRL_UP]
    assert timers.live() == []


# ---- a causa de uma recusa do SendInput ----------------------------------------------------------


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
    assert batch[-1] == RIGHT_UP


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
