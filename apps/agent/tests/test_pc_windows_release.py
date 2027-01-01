"""Testes de liberação e temporizador dead-man do Windows (WindowsPcInput)."""

import pytest

from .test_pc_windows_shared import (
    ALT_DOWN,
    ALT_UP,
    KEY_UP,
    LEFT_DOWN,
    LEFT_UP,
    MOUSE_MOVE,
    RIGHT_DOWN,
    RIGHT_UP,
    SHIFT_DOWN,
    SHIFT_UP,
    Flaky,
    PartialSendError,
    RawInput,
    Recorder,
    Timers,
    WindowsPcInput,
)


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
