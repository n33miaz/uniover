"""O aviso da contagem na tela do PC, com a caixa do Windows trocada: nenhuma janela de verdade."""

import ctypes
import sys
import threading
from datetime import datetime

import pytest

from uniover_agent.adapters import pc_dialog, pc_power_notice
from uniover_agent.adapters.pc_power_notice import WindowsPowerNotice, notice_text

_NOW = datetime(2026, 11, 21, 21, 42, 40)


class FakeBox:
    """A caixa do Windows: guarda o que mostrou e espera a "pessoa" (o teste) responder."""

    def __init__(self) -> None:
        self.shown: list[tuple[str, str, int]] = []
        self.opened = threading.Event()
        self.answer: int | None = None
        self.answered = threading.Event()
        self.closed_titles: list[str] = []
        self.thread: threading.Thread | None = None

    def __call__(self, text: str, title: str, flags: int) -> int:
        self.thread = threading.current_thread()
        self.shown.append((text, title, flags))
        self.opened.set()
        assert self.answered.wait(5), "ninguém respondeu à caixa"
        assert self.answer is not None
        return self.answer

    def respond(self, answer: int) -> None:
        self.answer = answer
        self.answered.set()

    def close(self, title: str) -> bool:
        self.closed_titles.append(title)
        self.respond(1)  # o agente clica em "OK" por ela
        # Só volta com a janela terminada: o adaptador não tem por que chamar de novo.
        if self.thread is not None:
            self.thread.join(5)
            assert not self.thread.is_alive(), "a janela não terminou"
        return True


def _wait_thread(name: str) -> None:
    for thread in threading.enumerate():
        if thread.name == name:
            thread.join(5)


def test_the_text_says_when_and_how_to_cancel() -> None:
    text = notice_text("SHUTDOWN", 30, datetime(2026, 11, 21, 21, 43, 10))
    assert "vai desligar às 21:43:10 (em 30 s)" in text
    assert "Cancelar aqui" in text
    assert '"Cancelar Desligamento" no app' in text
    restart = notice_text("RESTART", 10, datetime(2026, 11, 21, 8, 0, 5))
    assert "vai reiniciar às 08:00:05 (em 10 s)" in restart
    assert '"Cancelar Reinício"' in restart


def test_cancel_on_the_notice_cancels_the_countdown() -> None:
    box = FakeBox()
    cancelled: list[bool] = []
    notice = WindowsPowerNotice(box, box.close, now=lambda: _NOW)
    notice.show("cid", "RESTART", 30, lambda: cancelled.append(True))
    assert box.opened.wait(5)
    text, title, flags = box.shown[0]
    assert "vai reiniciar às 21:43:10 (em 30 s)" in text
    assert title.startswith("UniOver (")
    # OK e Cancelar, por cima de tudo, sem roubar o foco de quem digita.
    assert flags & 0xF == 0x1
    assert flags & 0x40000
    assert not flags & 0x10000
    box.respond(2)
    _wait_thread("uniover-power-notice")
    assert cancelled == [True]


def test_ok_only_closes_the_notice() -> None:
    box = FakeBox()
    cancelled: list[bool] = []
    notice = WindowsPowerNotice(box, box.close, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: cancelled.append(True))
    assert box.opened.wait(5)
    box.respond(1)
    _wait_thread("uniover-power-notice")
    assert cancelled == []


def test_closing_from_the_agent_never_counts_as_a_cancel() -> None:
    box = FakeBox()
    cancelled: list[bool] = []

    def close_with_cancel(title: str) -> bool:
        box.closed_titles.append(title)
        box.respond(2)  # mesmo que a caixa devolva "Cancelar", quem fechou foi o agente
        return True

    notice = WindowsPowerNotice(box, close_with_cancel, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: cancelled.append(True))
    assert box.opened.wait(5)
    notice.close("cid")
    _wait_thread("uniover-power-notice-close")
    _wait_thread("uniover-power-notice")
    assert box.closed_titles == [box.shown[0][1]]
    assert cancelled == []


def test_close_without_a_notice_does_nothing() -> None:
    WindowsPowerNotice(lambda *args: 1, lambda title: False).close("cid")


def test_a_broken_box_never_raises_to_the_countdown(caplog: pytest.LogCaptureFixture) -> None:
    def broken(text: str, title: str, flags: int) -> int:
        raise OSError("sem desktop")

    notice = WindowsPowerNotice(broken, lambda title: False, now=lambda: _NOW)
    notice.show("cid", "SHUTDOWN", 30, lambda: None)
    _wait_thread("uniover-power-notice")
    assert "não consegui mostrar o aviso da contagem" in caplog.text


def test_the_test_suite_never_opens_a_real_notice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    with pytest.raises(AssertionError, match="aviso de energia"):
        pc_power_notice.show_dialog(pc_power_notice.power_dialog("RESTART", 30, _NOW), "UniOver")
    with pytest.raises(AssertionError, match="aviso de energia"):
        pc_power_notice._windows_close("UniOver")


def test_language_lookup_without_windll_falls_back_to_portuguese(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.delattr(ctypes, "windll", raising=False)
    assert pc_dialog.uses_portuguese() is True


def test_outside_windows_there_is_no_notice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    cancelled: list[bool] = []
    WindowsPowerNotice().show("cid", "SHUTDOWN", 30, lambda: cancelled.append(True))
    assert cancelled == []


@pytest.mark.parametrize(("open_id", "other_id"), [("nova", "antiga"), ("", "x"), ("x", "")])
def test_closing_another_countdown_leaves_this_notice_open(open_id: str, other_id: str) -> None:
    box = FakeBox()
    notice = WindowsPowerNotice(box, box.close, now=lambda: _NOW)
    notice.show(open_id, "SHUTDOWN", 30, lambda: None)
    assert box.opened.wait(5)
    window = notice._current
    assert window is not None
    notice.close(other_id)
    # Logo após a chamada, antes de qualquer thread de fechamento: a mesma janela segue no lugar.
    assert notice._current is window
    assert window.dismissed is False
    _wait_thread("uniover-power-notice-close")
    assert box.closed_titles == []
    notice.close(open_id)
    _wait_thread("uniover-power-notice-close")
    _wait_thread("uniover-power-notice")
    assert box.closed_titles == [box.shown[0][1]]


def test_the_notice_counts_down_from_when_the_countdown_started(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import time  # noqa: PLC0415

    monkeypatch.setattr(sys, "platform", "win32")
    shown: list[pc_dialog.Dialog] = []

    def slow_language() -> bool:
        time.sleep(0.3)  # a thread do aviso demora a rodar (PC ocupado)
        return True

    def show(dialog: pc_dialog.Dialog, key: str) -> int:
        shown.append(dialog)
        return 1

    monkeypatch.setattr(pc_power_notice, "uses_portuguese", slow_language)
    monkeypatch.setattr(pc_power_notice, "show_dialog", show)
    started = time.monotonic()
    WindowsPowerNotice().show("c1", "SHUTDOWN", 30, lambda: None)
    _wait_thread("uniover-power-notice")
    assert len(shown) == 1
    assert shown[0].deadline <= started + 30 + 0.1
