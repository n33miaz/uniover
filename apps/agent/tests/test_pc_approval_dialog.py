"""A pergunta de aprovação no PC: escopo, entrada remota bloqueada enquanto a
janela está aberta, o texto do diálogo, a janela que aparece tarde e as
configurações que decidem se o PC pergunta."""

import asyncio
import threading
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import pc_approval_prompt
from uniover_agent.adapters.pc_approval_prompt import (
    WindowsApprovalPrompt,
    approval_dialog,
    question,
)
from uniover_agent.adapters.pc_windows import WindowsPcInput
from uniover_agent.composition.connection import build_device_approvals
from uniover_agent.config import Settings
from uniover_agent.ports.pc import PcInputRefused
from uniover_agent.ports.pc_devices import ApprovalScope


@pytest.mark.parametrize("scope", list(ApprovalScope))
async def test_remote_input_cannot_reach_the_screen_while_a_question_is_open(
    scope: ApprovalScope,
) -> None:
    sent: list[object] = []
    pc_input = WindowsPcInput(sent.append)
    during: list[str] = []

    def box(text: str, title: str, flags: int) -> int:
        try:
            pc_input.click("LEFT", "CLICK")  # quem já controla tenta clicar em "Permitir"
        except PcInputRefused:
            during.append("refused")
        else:
            during.append("sent")
        return 6

    assert await WindowsApprovalPrompt(box).ask("Test phone", scope) is True
    assert during == ["refused"]
    assert not sent
    pc_input.click("LEFT", "CLICK")  # janela fechada: a entrada volta
    assert len(sent) == 1


@pytest.mark.parametrize("scope", list(ApprovalScope))
async def test_an_answer_given_while_remote_input_reached_the_screen_is_not_taken(
    scope: ApprovalScope,
) -> None:
    sent: list[object] = []
    pc_input = WindowsPcInput(sent.append)
    pc_input.key("ALT", [], action="DOWN")

    def box(text: str, title: str, flags: int) -> int:
        pc_input.release_all()  # a soltura passa (nada fica preso no PC), mas conta como entrada
        return 6

    assert await WindowsApprovalPrompt(box).ask("Test phone", scope) is None
    assert len(sent) == 2


@pytest.mark.parametrize(
    ("portuguese", "word"), [(True, "área de transferência"), (False, "clipboard")]
)
def test_the_control_question_says_it_includes_the_clipboard(
    monkeypatch: pytest.MonkeyPatch, portuguese: bool, word: str
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "uses_portuguese", lambda: portuguese)
    assert word in approval_dialog("Test phone", ApprovalScope.CONTROL, 0.0).text
    assert "área de transferência" in question("Test phone")


async def test_a_window_that_appears_late_is_still_closed_and_frees_the_next_question(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_WAIT_SECONDS", 0.2)
    release = threading.Event()
    opened = time.monotonic()
    shown: list[str] = []

    def box(text: str, title: str, flags: int) -> int:
        shown.append(title)
        if len(shown) > 1:
            return 6
        release.wait(10)  # sem o fechamento, fica aberta além do que o teste espera
        return 7

    def late_window(title: str) -> bool:
        # O Windows só cria a janela depois do tempo que o fechamento esperava.
        if time.monotonic() - opened < 0.6:
            return False
        release.set()
        return True

    prompt = WindowsApprovalPrompt(box, late_window, ask_timeout_seconds=0.1)
    try:
        assert await prompt.ask("Phone A") is None
        for _ in range(60):
            if not prompt._open:
                break
            await asyncio.sleep(0.05)
        assert await prompt.ask("Phone B") is True
        assert len(shown) == 2
    finally:
        release.set()
        await prompt.aclose()


@pytest.mark.parametrize(
    ("approval", "prompt", "asks"),
    [(True, False, False), (True, True, True), (False, True, None)],
)
def test_the_agent_settings_choose_whether_the_pc_asks(
    tmp_path: Path, approval: bool, prompt: bool, asks: bool | None
) -> None:
    settings = Settings(pc_control=True, pc_device_approval=approval, pc_device_prompt=prompt)
    approvals = build_device_approvals(settings, tmp_path)

    assert (None if approvals is None else approvals.asks_on_pc) is asks
    assert Settings(pc_control=True).pc_device_prompt is False
