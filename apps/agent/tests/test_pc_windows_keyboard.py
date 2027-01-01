"""Testes de teclado do Windows (WindowsPcInput)."""

import pytest

from .test_pc_windows_shared import (
    KEY_UNICODE,
    KEY_UP,
    Flaky,
    PartialSendError,
    Recorder,
    Timers,
    UnknownKey,
    WindowsPcInput,
)


def test_a_repeated_key_goes_out_as_one_batch() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    pc.key("BACKSPACE", [], repeat=12)
    assert len(sent.batches) == 1
    assert len(sent.batches[0]) == 24
    pc.release_all()
    assert len(sent.batches) == 1, "uma batida completa não deixa nada apertado"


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


def test_a_key_that_cannot_be_held_is_refused_before_anything_is_sent() -> None:
    sent = Recorder()
    pc = WindowsPcInput(sent)
    with pytest.raises(UnknownKey):
        pc.key("A", [], action="DOWN")
    assert sent.batches == []
