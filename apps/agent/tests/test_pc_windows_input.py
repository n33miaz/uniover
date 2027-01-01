"""Testes básicos de envio de entrada do Windows (WindowsPcInput)."""

from uniover_agent.adapters.pc_windows import WindowsPcInput

from .test_pc_windows_shared import MOUSE_MOVE, RawInput, Recorder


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
