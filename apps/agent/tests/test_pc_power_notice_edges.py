"""Casos de borda do aviso da contagem na tela, sem janela de verdade e sem espera real."""

import re
import sys
import threading
from collections.abc import Callable
from datetime import datetime

import pytest

from uniover_agent.adapters import pc_dialog, pc_power_notice
from uniover_agent.adapters.pc_power_notice import WindowsPowerNotice, notice_text, power_dialog

_NOW = datetime(2026, 11, 21, 21, 42, 40)
_DEADLINE = datetime(2026, 11, 21, 21, 43, 10)


def _recorder(sink: list[str], result: bool) -> Callable[[str], bool]:
    def close(title: str) -> bool:
        sink.append(title)
        return result

    return close


class ScriptedBox:
    """Uma caixa por título: cada janela espera a sua resposta, dada pelo teste ou pelo fechador."""

    def __init__(self) -> None:
        self.shown: list[tuple[str, str, int]] = []
        self._events: dict[str, threading.Event] = {}
        self._answers: dict[str, int] = {}
        self._lock = threading.Lock()
        self.opened = threading.Event()

    def _event(self, title: str) -> threading.Event:
        with self._lock:
            return self._events.setdefault(title, threading.Event())

    def __call__(self, text: str, title: str, flags: int) -> int:
        event = self._event(title)
        self.shown.append((text, title, flags))
        self.opened.set()
        assert event.wait(5), "ninguém respondeu à caixa"
        return self._answers[title]

    def respond(self, title: str, answer: int) -> None:
        self._answers[title] = answer
        self._event(title).set()


def _wait_threads(name: str) -> None:
    for thread in threading.enumerate():
        if thread.name == name:
            thread.join(5)


def _wait_all() -> None:
    _wait_threads("uniover-power-notice-close")
    _wait_threads("uniover-power-notice")


# ---- notice_text -------------------------------------------------------------------------------


@pytest.mark.parametrize("action", ["", "reboot", "shutdown", "restart", "SHUTDOWN ", "HIBERNATE"])
def test_unknown_or_miscased_action_falls_back_to_shutdown_wording(action: str) -> None:
    text = notice_text(action, 30, _DEADLINE)
    assert "vai desligar às" in text
    assert '"Cancelar Desligamento"' in text
    assert "reiniciar" not in text


@pytest.mark.parametrize("action", ["", "reboot", "HIBERNATE"])
def test_the_portuguese_dialog_falls_back_to_shutdown_wording(
    action: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pc_power_notice, "uses_portuguese", lambda: True)
    dialog = power_dialog(action, 30, _DEADLINE)
    assert "desligar" in dialog.text
    assert '"Cancelar Desligamento"' in dialog.text
    assert "reiniciar" not in dialog.text


@pytest.mark.parametrize("seconds", [0, -5, 1, 86_400, 10**9])
def test_the_text_prints_the_seconds_as_given(seconds: int) -> None:
    assert f"(em {seconds} s)" in notice_text("SHUTDOWN", seconds, _DEADLINE)


def test_the_deadline_hour_is_zero_padded_and_ignores_microseconds() -> None:
    midnight = datetime(2026, 12, 1, 0, 0, 0, 999_999)
    assert "vai desligar às 00:00:00 (em" in notice_text("SHUTDOWN", 5, midnight)
    late = datetime(2026, 12, 1, 23, 59, 59)
    assert "às 23:59:59 (em" in notice_text("RESTART", 5, late)


def test_the_text_has_two_paragraphs_and_no_trailing_newline() -> None:
    text = notice_text("SHUTDOWN", 30, _DEADLINE)
    assert text.count("\n\n") == 1
    assert not text.endswith(("\n", " "))
    assert text.endswith("OK só fecha este aviso.")
    first, second = text.split("\n\n")
    assert "\n" not in first
    assert "\n" not in second


def test_the_text_never_leaves_a_format_placeholder() -> None:
    text = notice_text("RESTART", 0, _DEADLINE)
    assert not re.search(r"[{}]", text)


def test_the_box_constants_keep_ok_and_cancel_topmost_without_foreground() -> None:
    assert pc_power_notice.TITLE == "UniOver"
    assert pc_power_notice._FLAGS & 0xF == 0x1  # MB_OKCANCEL
    assert pc_power_notice._FLAGS & 0x30 == 0x30  # MB_ICONWARNING
    assert pc_power_notice._FLAGS & 0x40000  # MB_TOPMOST
    assert not pc_power_notice._FLAGS & 0x10000  # sem MB_SETFOREGROUND
    assert pc_power_notice._IDOK == 1
    assert pc_power_notice._IDCANCEL == 2


# ---- show --------------------------------------------------------------------------------------


@pytest.mark.parametrize("answer", [0, 3, -1, 6, 2**31 - 1])
def test_an_answer_other_than_cancel_never_cancels(answer: int) -> None:
    box = ScriptedBox()
    cancelled: list[bool] = []
    notice = WindowsPowerNotice(box, lambda title: False, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: cancelled.append(True))
    assert box.opened.wait(5)
    box.respond(box.shown[0][1], answer)
    _wait_all()
    assert cancelled == []


def test_a_failing_cancel_is_logged_and_does_not_raise(caplog: pytest.LogCaptureFixture) -> None:
    box = ScriptedBox()

    def cancel() -> None:
        raise RuntimeError("sem rede")

    notice = WindowsPowerNotice(box, lambda title: False, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, cancel)
    assert box.opened.wait(5)
    box.respond(box.shown[0][1], 2)
    _wait_all()
    assert "o cancelamento pedido no aviso da tela falhou" in caplog.text


def test_after_the_box_ends_the_notice_is_forgotten() -> None:
    box = ScriptedBox()
    closed: list[str] = []
    notice = WindowsPowerNotice(box, _recorder(closed, True), now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    box.respond(box.shown[0][1], 1)
    _wait_all()
    notice.close("cid")
    _wait_all()
    assert closed == []


def test_a_box_that_raised_leaves_nothing_to_close() -> None:
    closed: list[str] = []

    def broken(text: str, title: str, flags: int) -> int:
        raise OSError("sem desktop")

    notice = WindowsPowerNotice(broken, _recorder(closed, True))
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    _wait_all()
    notice.close("cid")
    _wait_all()
    assert closed == []


def test_each_notice_gets_a_title_with_a_random_hex_suffix() -> None:
    box = ScriptedBox()
    notice = WindowsPowerNotice(box, lambda title: False, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    title = box.shown[0][1]
    assert re.fullmatch(r"UniOver \([0-9a-f]{64}\)", title)
    box.respond(title, 1)
    _wait_all()


def test_the_deadline_comes_from_the_injected_clock_plus_the_seconds() -> None:
    box = ScriptedBox()
    near_midnight = datetime(2026, 12, 31, 23, 59, 50)
    notice = WindowsPowerNotice(box, lambda title: False, now=lambda: near_midnight)
    notice.show("cid", "SHUTDOWN", 20, lambda: None)
    assert box.opened.wait(5)
    text, title, _ = box.shown[0]
    assert "às 00:00:10 (em 20 s)" in text
    box.respond(title, 1)
    _wait_all()


def test_zero_seconds_still_shows_a_notice() -> None:
    box = ScriptedBox()
    notice = WindowsPowerNotice(box, lambda title: False, now=lambda: _NOW)
    notice.show("cid", "RESTART", 0, lambda: None)
    assert box.opened.wait(5)
    text, title, _ = box.shown[0]
    assert "às 21:42:40 (em 0 s)" in text
    box.respond(title, 1)
    _wait_all()


def test_a_second_show_dismisses_the_first_and_its_cancel_never_fires() -> None:
    box = ScriptedBox()
    first_cancelled: list[bool] = []
    second_cancelled: list[bool] = []

    def closer(title: str) -> bool:
        box.respond(title, 2)  # a caixa devolve "Cancelar", mas quem fechou foi o agente
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("um", "SHUTDOWN", 30, lambda: first_cancelled.append(True))
    assert box.opened.wait(5)
    first_title = box.shown[0][1]
    notice.show("dois", "RESTART", 30, lambda: second_cancelled.append(True))
    # A thread da segunda janela já foi iniciada; o fechamento da primeira corre em paralelo.
    _wait_threads("uniover-power-notice-close")
    ticks = threading.Event()
    for _ in range(500):  # no máximo 5 s à espera da thread da segunda janela abrir a caixa
        if len(box.shown) == 2:
            break
        ticks.wait(0.01)
    assert len(box.shown) == 2
    assert box.shown[0][1] == first_title
    second_title = box.shown[1][1]
    assert second_title != first_title
    box.respond(second_title, 1)
    _wait_all()
    assert first_cancelled == []
    assert second_cancelled == []


def test_closing_twice_only_closes_once() -> None:
    box = ScriptedBox()
    closed: list[str] = []

    def closer(title: str) -> bool:
        closed.append(title)
        box.respond(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    notice.close("cid")
    _wait_all()
    assert closed == [box.shown[0][1]]


def test_an_empty_countdown_id_is_matched_like_any_other() -> None:
    box = ScriptedBox()
    closed: list[str] = []

    def closer(title: str) -> bool:
        closed.append(title)
        box.respond(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("x")
    assert closed == []
    notice.close("")
    _wait_all()
    assert closed == [box.shown[0][1]]


# ---- dismiss -----------------------------------------------------------------------------------


def test_a_closer_that_raises_never_propagates_and_is_retried() -> None:
    box = ScriptedBox()
    calls: list[str] = []

    def closer(title: str) -> bool:
        calls.append(title)
        if len(calls) < 3:
            raise OSError("janela ainda não existe")
        box.respond(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_all()
    assert len(calls) == 3
    assert set(calls) == {box.shown[0][1]}


def test_a_closer_that_does_not_find_the_window_yet_is_retried_until_it_does() -> None:
    box = ScriptedBox()
    calls: list[str] = []

    def closer(title: str) -> bool:
        calls.append(title)
        if len(calls) < 4:
            return False
        box.respond(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_all()
    assert len(calls) == 4


def test_a_zero_wait_never_calls_the_closer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pc_power_notice, "CLOSE_WAIT_SECONDS", 0.0)
    box = ScriptedBox()
    calls: list[str] = []
    notice = WindowsPowerNotice(box, _recorder(calls, True), now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_threads("uniover-power-notice-close")
    assert calls == []
    box.respond(box.shown[0][1], 1)
    _wait_all()


def test_the_wait_is_bounded_when_the_window_is_never_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_power_notice, "CLOSE_WAIT_SECONDS", 0.2)
    monkeypatch.setattr(pc_power_notice, "CLOSE_POLL_SECONDS", 0.05)
    box = ScriptedBox()
    calls: list[str] = []
    notice = WindowsPowerNotice(box, _recorder(calls, False), now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_threads("uniover-power-notice-close")
    # A janela segue aberta (ninguém a achou), mas a tentativa de fechar terminou.
    assert 1 <= len(calls) <= 5
    box.respond(box.shown[0][1], 1)
    _wait_all()


def test_dismiss_without_a_thread_returns_at_once() -> None:
    calls: list[str] = []
    notice = WindowsPowerNotice(lambda *args: 1, _recorder(calls, True))
    window = pc_power_notice._Window("UniOver (abcd)", "cid")
    notice._dismiss(window)
    assert calls == []
    assert window.thread is None


def test_dismiss_of_a_finished_thread_returns_at_once() -> None:
    calls: list[str] = []
    notice = WindowsPowerNotice(lambda *args: 1, _recorder(calls, True))
    window = pc_power_notice._Window("UniOver (abcd)", "cid")
    window.thread = threading.Thread(target=lambda: None)
    window.thread.start()
    window.thread.join(5)
    notice._dismiss(window)
    assert calls == []


# ---- plataforma --------------------------------------------------------------------------------


def test_the_default_closer_outside_windows_finds_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    assert WindowsPowerNotice()._closer()("UniOver") is False


def test_the_default_box_outside_windows_shows_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "darwin")
    notice = WindowsPowerNotice()
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert notice._current is None


def test_the_default_closer_on_windows_is_the_module_function(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    assert WindowsPowerNotice()._closer() is pc_power_notice._windows_close


def test_the_default_box_on_windows_goes_through_show_dialog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    shown: list[pc_dialog.Dialog] = []

    def fake_show(dialog: pc_dialog.Dialog, key: str) -> int:
        shown.append(dialog)
        return 1

    monkeypatch.setattr(pc_power_notice, "show_dialog", fake_show)
    notice = WindowsPowerNotice()
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    _wait_all()
    assert len(shown) == 1


def test_an_injected_box_wins_over_the_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    box = ScriptedBox()
    notice = WindowsPowerNotice(box, lambda title: False, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    box.respond(box.shown[0][1], 1)
    _wait_all()


def test_show_without_a_box_does_not_touch_the_current_notice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    notice = WindowsPowerNotice()
    release = threading.Event()
    thread = threading.Thread(target=release.wait, args=(5,), daemon=True)
    thread.start()
    active = pc_power_notice._Window("titulo", "cid")
    active.thread = thread
    notice._current = active
    try:
        notice.show("cid", "SHUTDOWN", 30, lambda: None)
        assert notice._current is active
        assert active.dismissed is False
    finally:
        release.set()
        thread.join(5)
        notice.close("cid")
