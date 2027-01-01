"""Clique com modificador, edição de texto e zoom: o que vai e o que fica preso no Windows."""

from collections.abc import Sequence

import pytest

from uniover_agent.adapters.pc_inputs import (
    KEY_UNICODE,
    KEY_UP,
    MOUSE_LEFTDOWN,
    MOUSE_LEFTUP,
    RawInput,
    UnknownKey,
)
from uniover_agent.adapters.pc_windows import PartialSendError, WindowsPcInput

from .test_pc_windows_shared import ALT_UP, Flaky, Recorder, Timers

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
