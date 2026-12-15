"""Casos de borda do aviso da contagem na tela, sem janela de verdade e sem espera real."""

import re
import sys
import threading
import time
import types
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


def _fixed_suffixes(monkeypatch: pytest.MonkeyPatch, *suffixes: str) -> None:
    """Troca o sorteio do sufixo por valores conhecidos: os títulos deixam de depender da sorte."""
    draws = iter(suffixes)
    stub = types.SimpleNamespace(token_hex=lambda *args: next(draws))
    monkeypatch.setattr(pc_power_notice, "secrets", stub)


class ScriptedBox:
    """Uma caixa por janela: cada uma espera a resposta que o teste ou o fechador lhe der.

    `hold` segura a caixa depois da resposta, para o teste decidir quando a janela termina (uma
    janela de verdade demora a voltar depois do clique)."""

    def __init__(self, hold: threading.Event | None = None) -> None:
        self.shown: list[tuple[str, str, int]] = []
        self.returned: list[str] = []
        self._events: list[threading.Event] = []
        self._answers: list[int | None] = []
        self._threads: list[threading.Thread] = []
        self._cond = threading.Condition()
        self._hold = hold
        self.opened = threading.Event()

    def __call__(self, text: str, title: str, flags: int) -> int:
        with self._cond:
            index = len(self.shown)
            self.shown.append((text, title, flags))
            self._events.append(threading.Event())
            self._answers.append(None)
            self._threads.append(threading.current_thread())
            self._cond.notify_all()
        self.opened.set()
        assert self._events[index].wait(5), "ninguém respondeu à caixa"
        if self._hold is not None:
            assert self._hold.wait(5), "o teste não liberou a caixa"
        with self._cond:
            self.returned.append(title)
        answer = self._answers[index]
        assert answer is not None, "a caixa voltou sem resposta"
        return answer

    def wait_shown(self, count: int) -> None:
        with self._cond:
            assert self._cond.wait_for(lambda: len(self.shown) >= count, 5), (
                f"esperava {count} caixas, vi {len(self.shown)}"
            )

    def _indexes(self, title: str) -> list[int]:
        with self._cond:
            return [i for i, (_, shown, _) in enumerate(self.shown) if shown == title]

    def respond_at(self, index: int, answer: int) -> None:
        with self._cond:
            self._answers[index] = answer
            self._events[index].set()

    def respond(self, title: str, answer: int) -> None:
        indexes = self._indexes(title)
        assert indexes, f"nenhuma caixa com o título {title!r}"
        for index in indexes:
            self.respond_at(index, answer)

    def join_window(self, index: int) -> None:
        with self._cond:
            thread = self._threads[index]
        assert thread is not threading.current_thread(), "a caixa não pode esperar por si mesma"
        thread.join(5)
        assert not thread.is_alive(), "a janela não terminou"

    def answer_and_finish(self, title: str, answer: int) -> None:
        """Responde a caixa e só volta depois que a janela terminou de verdade."""
        indexes = self._indexes(title)
        assert indexes, f"nenhuma caixa com o título {title!r}"
        self.respond_at(indexes[0], answer)
        self.join_window(indexes[0])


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


def test_a_second_show_dismisses_the_first_and_its_cancel_never_fires(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fixed_suffixes(monkeypatch, "aa" * 32, "bb" * 32)
    box = ScriptedBox()
    first_cancelled: list[bool] = []
    second_cancelled: list[bool] = []
    closed: list[str] = []

    def closer(title: str) -> bool:
        closed.append(title)
        box.answer_and_finish(title, 2)  # a caixa devolve "Cancelar", mas quem fechou foi o agente
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("um", "SHUTDOWN", 30, lambda: first_cancelled.append(True))
    assert box.opened.wait(5)
    first_title = box.shown[0][1]
    assert first_title == f"UniOver ({'aa' * 32})"
    notice.show("dois", "RESTART", 30, lambda: second_cancelled.append(True))
    # Sincroniza com a thread que fecha a primeira janela; sem ela, o fechamento não aconteceu.
    _wait_threads("uniover-power-notice-close")
    assert closed == [first_title]
    assert box.returned == [first_title]  # a primeira caixa recebeu a resposta e voltou
    box.wait_shown(2)
    second_title = box.shown[1][1]
    assert second_title == f"UniOver ({'bb' * 32})"
    assert second_title != first_title
    box.respond(second_title, 1)
    _wait_all()
    assert first_cancelled == []
    assert second_cancelled == []


def test_two_notices_with_the_same_title_are_still_told_apart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """O sufixo é sorteado, não garantido único: se dois avisos saírem com o mesmo título, o
    fechamento continua sendo por janela, e o "Cancelar" da primeira não passa."""
    _fixed_suffixes(monkeypatch, "ab" * 32, "ab" * 32)
    box = ScriptedBox()
    first_cancelled: list[bool] = []
    second_cancelled: list[bool] = []
    closed: list[str] = []

    def closer(title: str) -> bool:
        closed.append(title)
        box.respond_at(0, 2)  # a primeira caixa devolve "Cancelar", mas quem fechou foi o agente
        box.join_window(0)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("um", "SHUTDOWN", 30, lambda: first_cancelled.append(True))
    assert box.opened.wait(5)
    notice.show("dois", "RESTART", 30, lambda: second_cancelled.append(True))
    box.wait_shown(2)
    assert box.shown[1][1] == box.shown[0][1]  # a colisão forçada
    _wait_threads("uniover-power-notice-close")
    assert closed == [box.shown[0][1]]
    assert box.returned == [box.shown[0][1]]
    box.respond_at(1, 1)
    _wait_all()
    assert first_cancelled == []
    assert second_cancelled == []
    assert notice._current is None


def test_closing_twice_only_closes_once(monkeypatch: pytest.MonkeyPatch) -> None:
    hold = threading.Event()
    box = ScriptedBox(hold=hold)
    closed: list[str] = []
    dismissals: list[str] = []

    def closer(title: str) -> bool:
        closed.append(title)
        box.respond(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    started = notice._dismiss_in_background

    def counting(window: pc_power_notice._Window) -> None:
        dismissals.append(window.title)
        started(window)

    monkeypatch.setattr(notice, "_dismiss_in_background", counting)
    notice.close("cid")
    notice.close("cid")
    # Conta os fechamentos iniciados, não as chamadas ao fechador: o adaptador pode repetir a
    # chamada enquanto a janela demora a terminar, e isso não é um segundo fechamento.
    assert dismissals == [box.shown[0][1]]
    hold.set()
    _wait_all()
    assert set(closed) == {box.shown[0][1]}
    assert box.returned == [box.shown[0][1]]
    assert len(box.shown) == 1
    assert notice._current is None


@pytest.mark.parametrize(("open_id", "other_id"), [("", "x"), ("x", ""), ("x", "y")])
def test_an_empty_countdown_id_is_matched_like_any_other(open_id: str, other_id: str) -> None:
    box = ScriptedBox()
    closed: list[str] = []

    def closer(title: str) -> bool:
        closed.append(title)
        box.answer_and_finish(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show(open_id, "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    window = notice._current
    assert window is not None
    notice.close(other_id)
    # Logo após a chamada, antes de qualquer thread de fechamento: a mesma janela segue no lugar.
    assert notice._current is window
    assert window.dismissed is False
    _wait_threads("uniover-power-notice-close")
    assert notice._current is window
    assert closed == []
    notice.close(open_id)
    _wait_all()
    assert closed == [box.shown[0][1]]
    assert box.returned == [box.shown[0][1]]
    assert notice._current is None


# ---- dismiss -----------------------------------------------------------------------------------


def test_a_closer_that_raises_never_propagates_and_is_retried() -> None:
    box = ScriptedBox()
    calls: list[str] = []

    def closer(title: str) -> bool:
        calls.append(title)
        if len(calls) < 3:
            raise OSError("janela ainda não existe")
        box.answer_and_finish(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_all()
    assert len(calls) == 3
    assert set(calls) == {box.shown[0][1]}
    assert box.returned == [box.shown[0][1]]


def test_a_closer_that_does_not_find_the_window_yet_is_retried_until_it_does() -> None:
    box = ScriptedBox()
    calls: list[str] = []

    def closer(title: str) -> bool:
        calls.append(title)
        if len(calls) < 4:
            return False
        box.answer_and_finish(title, 1)
        return True

    notice = WindowsPowerNotice(box, closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_all()
    assert len(calls) == 4
    assert box.returned == [box.shown[0][1]]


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


def test_the_wait_is_bounded_in_real_time_when_the_closer_is_slow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_power_notice, "CLOSE_WAIT_SECONDS", 0.3)
    monkeypatch.setattr(pc_power_notice, "CLOSE_POLL_SECONDS", 0.05)
    box = ScriptedBox()
    calls: list[str] = []

    def slow_closer(title: str) -> bool:
        calls.append(title)
        time.sleep(0.4)
        return False

    notice = WindowsPowerNotice(box, slow_closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_threads("uniover-power-notice-close")
    # Uma chamada lenta já gastou o prazo inteiro: não há segunda tentativa.
    assert len(calls) == 1
    box.respond(box.shown[0][1], 1)
    _wait_all()


def test_a_closer_that_blocks_forever_cannot_hang_the_dismiss(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_power_notice, "CLOSE_WAIT_SECONDS", 0.3)
    monkeypatch.setattr(pc_power_notice, "CLOSE_POLL_SECONDS", 0.05)
    box = ScriptedBox()
    forever = threading.Event()
    calls: list[str] = []

    def blocked_closer(title: str) -> bool:
        calls.append(title)
        forever.wait()
        return False

    notice = WindowsPowerNotice(box, blocked_closer, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    started = time.monotonic()
    notice.close("cid")
    dismissers = [t for t in threading.enumerate() if t.name == "uniover-power-notice-close"]
    for dismisser in dismissers:
        dismisser.join(3)
    try:
        assert not any(t.is_alive() for t in dismissers)
        assert time.monotonic() - started < 2
        # Um fechador ainda preso não ganha uma segunda thread.
        assert len(calls) == 1
    finally:
        forever.set()
        box.respond(box.shown[0][1], 1)
        _wait_all()
