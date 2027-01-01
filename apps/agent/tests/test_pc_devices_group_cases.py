"""O arquivo das decisões e a janela de aprovação no PC."""

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.pc_approval_prompt import WindowsApprovalPrompt, question
from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.core.pc.devices import DeviceApprovals, DeviceDecision
from uniover_agent.ports.pc_devices import DeviceRecord

from .test_pc_devices import DEVICE, Memory, settle

# ---- o arquivo e a janela ----------------------------------------------------------------------


def test_the_store_round_trips_and_survives_a_broken_file(tmp_path: Path) -> None:
    path = tmp_path / "runtime" / "pc-devices.json"
    store = JsonDeviceStore(path)
    assert store.load() == {}

    store.save({"abc": DeviceRecord("approved", "iPhone", 12.5)})
    assert store.load() == {"abc": DeviceRecord("approved", "iPhone", 12.5)}
    assert DEVICE not in path.read_text(encoding="utf-8")

    path.write_text("{ isso não é json", encoding="utf-8")
    assert store.load() == {}
    path.write_text(json.dumps({"devices": {"x": {"state": "talvez"}, "y": 3}}), encoding="utf-8")
    assert store.load() == {}  # entrada fora do formato é ignorada


async def test_the_open_window_is_closed_when_the_agent_stops_and_never_blocks_the_exit() -> None:
    import threading  # noqa: PLC0415

    release = threading.Event()
    shown: list[str] = []
    closed: list[str] = []

    def blocking_box(text: str, title: str, flags: int) -> int:
        shown.append(title)
        release.wait(10)  # o MessageBoxW de verdade: bloqueia até alguém clicar
        return 7  # o "Não" que o fechamento clica

    def close_window(title: str) -> bool:
        if title not in shown:
            return False  # a thread ainda não abriu a janela: tenta de novo
        closed.append(title)
        release.set()
        return True

    prompt = WindowsApprovalPrompt(blocking_box, close_window)
    asking = asyncio.ensure_future(prompt.ask("iPhone"))
    await asyncio.sleep(0.05)
    assert shown and not asking.done()
    thread = next(t for t in threading.enumerate() if t.name == "uniover-approval")
    assert thread.daemon  # nunca segura o encerramento do processo

    await asyncio.wait_for(prompt.aclose(), 5)

    assert closed == shown
    assert (
        await asyncio.wait_for(asking, 2) is None
    )  # fechada pelo agente: sem resposta, sem decisão
    assert not thread.is_alive()


async def test_cancelling_the_question_closes_its_window_too() -> None:
    import threading  # noqa: PLC0415

    release = threading.Event()
    shown: list[str] = []

    def blocking_box(text: str, title: str, flags: int) -> int:
        shown.append(title)
        release.wait(10)
        return 7

    def close_window(title: str) -> bool:
        if title not in shown:
            return False
        release.set()
        return True

    prompt = WindowsApprovalPrompt(blocking_box, close_window)
    asking = asyncio.ensure_future(prompt.ask("iPhone"))
    await asyncio.sleep(0.05)
    asking.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asking

    assert await asyncio.to_thread(release.wait, 5)  # the close runs in the background


async def test_a_window_that_cannot_be_found_does_not_hold_the_exit_forever(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading  # noqa: PLC0415

    from uniover_agent.adapters import pc_approval_prompt  # noqa: PLC0415

    # Sem relógio real: a thread pool presa (carga) segura o `aclose` o tempo que for; o teste só
    # a solta depois de ver o `aclose` pendente. Antes, um `wait_for` de 3 s estourava.
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_WAIT_SECONDS", 0.2)
    real_to_thread = asyncio.to_thread
    pool_free = asyncio.Event()

    async def starved_to_thread(func: Any, /, *args: Any, **kwargs: Any) -> Any:
        await pool_free.wait()
        return await real_to_thread(func, *args, **kwargs)

    release = threading.Event()
    shown = threading.Event()

    def blocking_box(text: str, title: str, flags: int) -> int:
        shown.set()
        release.wait(30)
        return 7

    import time  # noqa: PLC0415

    worker_started: list[float] = []

    def never_finds(title: str) -> bool:
        if not worker_started:
            worker_started.append(time.monotonic())  # o worker de fechamento começou a rodar
        return False

    prompt = WindowsApprovalPrompt(blocking_box, never_finds)
    asking = asyncio.ensure_future(prompt.ask("iPhone"))
    try:
        assert await real_to_thread(shown.wait, 30)
        monkeypatch.setattr(asyncio, "to_thread", starved_to_thread)
        closing = asyncio.ensure_future(prompt.aclose())
        for _ in range(20):
            await asyncio.sleep(0)
        assert not closing.done()  # a pool presa não faz o encerramento falhar nem passar
        assert not worker_started
        pool_free.set()
        # O prazo corre só depois do worker começar; o teto do teste (5 s) é bem maior que o
        # limite (0.2 s) e muito menor que o bloqueio ilimitado (a janela só cai em 30 s).
        await asyncio.wait_for(closing, 5)
        assert worker_started
        assert not release.is_set()  # a janela nunca foi achada e o encerramento seguiu
    finally:
        release.set()
        await asking


async def test_cancelling_the_question_does_not_block_the_loop_and_close_waits_for_the_closer() -> (
    None
):
    import threading  # noqa: PLC0415
    import time  # noqa: PLC0415

    release = threading.Event()
    shown: list[str] = []
    attempts: list[str] = []

    def blocking_box(text: str, title: str, flags: int) -> int:
        shown.append(title)
        release.wait(10)
        return 7

    def slow_close(title: str) -> bool:
        attempts.append(title)
        time.sleep(0.3)  # o Windows demorando a achar a janela
        release.set()
        return True

    prompt = WindowsApprovalPrompt(blocking_box, slow_close)
    asking = asyncio.ensure_future(prompt.ask("iPhone"))
    await asyncio.sleep(0.05)
    began = time.monotonic()
    asking.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asking
    assert time.monotonic() - began < 0.15  # o laço de quem cancelou não esperou o fechamento

    await asyncio.wait_for(prompt.aclose(), 5)  # quem encerra espera o fechamento terminar
    assert attempts and release.is_set()


async def test_a_question_nobody_answers_closes_as_no_answer_and_frees_the_turn() -> None:
    import threading  # noqa: PLC0415

    release = threading.Event()
    shown: list[str] = []

    def blocking_box(text: str, title: str, flags: int) -> int:
        shown.append(title)
        release.wait(10)
        return 7  # o "Não" que o fechamento clica

    def close_window(title: str) -> bool:
        if title not in shown:
            return False
        release.set()
        return True

    prompt = WindowsApprovalPrompt(blocking_box, close_window, ask_timeout_seconds=0.15)

    answer = await asyncio.wait_for(prompt.ask("iPhone"), 5)

    assert answer is None  # sem resposta: nunca vira recusa nem permissão
    assert await asyncio.to_thread(release.wait, 5)  # the close runs in the background
    await prompt.aclose()


async def test_a_timed_out_window_blocks_another_prompt_until_it_closes() -> None:
    import threading  # noqa: PLC0415

    release = threading.Event()
    shown: list[str] = []

    def box(text: str, title: str, flags: int) -> int:
        shown.append(text)
        release.wait(5)
        return 7

    prompt = WindowsApprovalPrompt(box, lambda title: False, ask_timeout_seconds=0.1)
    try:
        assert await prompt.ask("Phone A") is None
        assert await prompt.ask("Phone B") is None
        assert len(shown) == 1
    finally:
        release.set()
        await prompt.aclose()


async def test_a_queued_device_is_prompted_after_the_timed_out_window_closes() -> None:
    import threading  # noqa: PLC0415

    loop = asyncio.get_running_loop()
    closing = asyncio.Event()
    release = threading.Event()
    next_shown = threading.Event()
    shown: list[str] = []

    def box(text: str, title: str, flags: int) -> int:
        shown.append(text)
        if text == question("Phone A"):
            release.wait(5)
            return 7
        next_shown.set()
        return 6

    def close_window(title: str) -> bool:
        loop.call_soon_threadsafe(closing.set)
        return True

    prompt = WindowsApprovalPrompt(box, close_window, ask_timeout_seconds=0.1)
    approvals = DeviceApprovals(Memory(), prompt, ask_on_pc=True)
    try:
        assert approvals.check(DEVICE, "Phone A") is DeviceDecision.PENDING
        assert approvals.check("phone-b", "Phone B") is DeviceDecision.PENDING
        await asyncio.wait_for(closing.wait(), 5)
        await settle()
        assert shown == [question("Phone A")]

        release.set()
        assert await asyncio.to_thread(next_shown.wait, 2)
        assert shown == [question("Phone A"), question("Phone B")]
    finally:
        release.set()
        await approvals.aclose()


async def test_the_window_asks_with_no_as_the_default_and_maps_the_answer() -> None:
    shown: list[tuple[str, str, int]] = []

    def box(answer: int) -> Any:
        def show(text: str, title: str, flags: int) -> int:
            shown.append((text, title, flags))
            return answer

        return show

    assert await WindowsApprovalPrompt(box(6)).ask("iPhone (Safari)") is True
    assert await WindowsApprovalPrompt(box(7)).ask("iPhone (Safari)") is False
    assert await WindowsApprovalPrompt(box(0)).ask("iPhone (Safari)") is None

    text, title, flags = shown[0]
    assert text == question("iPhone (Safari)")
    assert "Permitir que iPhone (Safari) controle este PC?" in text
    assert title.startswith("UniOver (")  # título único: o encerramento acha a janela por ele
    assert flags & 0x4 and flags & 0x100 and flags & 0x40000  # Sim/Não, "Não" padrão, por cima


def test_the_store_remembers_that_the_api_listed_the_approval(tmp_path: Path) -> None:
    path = tmp_path / "runtime" / "pc-devices.json"
    store = JsonDeviceStore(path)
    store.save({"abc": DeviceRecord("approved", "iPhone", 1.0)})
    assert not store.api_seen()

    store.mark_api_seen()

    again = JsonDeviceStore(path)
    assert again.api_seen()
    assert again.load() == {"abc": DeviceRecord("approved", "iPhone", 1.0)}  # as decisões ficam
    again.save({})  # salvar decisões não apaga o que já se viu
    assert JsonDeviceStore(path).api_seen()


async def test_the_dead_closer_threads_are_pruned() -> None:
    import threading  # noqa: PLC0415

    def make_prompt() -> WindowsApprovalPrompt:
        releases: dict[str, threading.Event] = {}

        def box(text: str, title: str, flags: int) -> int:
            event = releases.setdefault(title, threading.Event())
            event.wait(10)
            return 7

        def close(title: str) -> bool:
            if title not in releases:
                return False
            releases[title].set()
            return True

        return WindowsApprovalPrompt(box, close)

    prompt = make_prompt()
    for _ in range(3):
        asking = asyncio.ensure_future(prompt.ask("iPhone"))
        await asyncio.sleep(0.05)
        asking.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asking
        await asyncio.sleep(0.2)  # o fechamento termina

    assert len(prompt._closers) <= 1  # as threads mortas saem da lista a cada novo fechamento
    await prompt.aclose()
    assert not prompt._closers
