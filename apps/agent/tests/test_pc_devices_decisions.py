import pytest

from uniover_agent.core.pc.devices import (
    APPROVED,
    DeviceApprovals,
    DeviceDecision,
    clean_name,
    device_key,
)
from uniover_agent.ports.pc_devices import ApprovalScope, DeviceRecord

from .support_pc_devices import (
    ANNOUNCED,
    DEVICE,
    Clockwork,
    Memory,
    Prompt,
    make,
    settle,
)

# ---- permissão dada na instalação (padrão: nenhuma janela no PC) -------------------------------


@pytest.mark.parametrize("scope", list(ApprovalScope))
async def test_by_default_a_new_device_is_approved_at_once_without_any_window(
    scope: ApprovalScope,
) -> None:
    prompt, memory = Prompt(), Memory()
    approvals = DeviceApprovals(memory, prompt, now=Clockwork())
    ANNOUNCED.clear()
    approvals.bind_api(
        answered=lambda: True,
        supports=lambda: True,
        announce=lambda device, state: ANNOUNCED.append((device, state)),
    )

    assert approvals.check(DEVICE, "iPhone", scope) is DeviceDecision.APPROVED
    await settle()

    assert prompt.asked == []
    key = device_key(DEVICE) if scope is ApprovalScope.CONTROL else f"{device_key(DEVICE)}:{scope}"
    assert memory.records[key].state == APPROVED
    assert memory.saves == 1
    assert ANNOUNCED == ([(DEVICE, APPROVED)] if scope is ApprovalScope.CONTROL else [])
    # O segundo pedido é lido do registro: nada é gravado de novo.
    assert approvals.check(DEVICE, "iPhone", scope) is DeviceDecision.APPROVED
    assert memory.saves == 1


async def test_by_default_the_three_screen_steps_open_no_window() -> None:
    prompt = Prompt()
    approvals = DeviceApprovals(Memory(), prompt)
    approvals.bind_api(answered=lambda: True, supports=lambda: True, announce=lambda d, s: None)

    decisions = [approvals.check(DEVICE, "iPhone", scope) for scope in ApprovalScope]
    await settle()

    assert decisions == [DeviceDecision.APPROVED] * len(ApprovalScope)
    assert prompt.asked == []
    assert approvals.approved_name(DEVICE) == "iPhone"


async def test_by_default_a_recent_denial_still_holds_until_it_expires() -> None:
    clock = Clockwork()
    memory = Memory({device_key(DEVICE): DeviceRecord("denied", "iPhone", clock.now)})
    approvals = DeviceApprovals(memory, Prompt(), now=clock)

    assert approvals.check(DEVICE, "iPhone") is DeviceDecision.DENIED
    clock.now += 3601
    assert approvals.check(DEVICE, "iPhone") is DeviceDecision.APPROVED


async def test_by_default_a_command_without_device_still_fails_closed() -> None:
    approvals = DeviceApprovals(Memory(), Prompt())
    approvals.bind_api(answered=lambda: False, supports=lambda: False, announce=lambda d, s: None)

    assert approvals.check(None, None) is DeviceDecision.UNKNOWN
    assert approvals.check(None, None, ApprovalScope.POWER) is DeviceDecision.UNKNOWN


# ---- decisões (com a pergunta no PC ligada) ----------------------------------------------------


async def test_the_first_time_asks_the_owner_and_stays_pending_until_answered() -> None:
    approvals, prompt, _, _ = make()

    assert approvals.check(DEVICE, "iPhone (Safari)") is DeviceDecision.PENDING
    assert approvals.check(DEVICE, "iPhone (Safari)") is DeviceDecision.PENDING
    await settle()

    assert prompt.asked == ["iPhone (Safari)"]  # uma pergunta só, por mais comandos que cheguem
    assert approvals.check(DEVICE, "iPhone (Safari)") is DeviceDecision.PENDING


async def test_one_window_per_device_whatever_the_scope(caplog: pytest.LogCaptureFixture) -> None:
    approvals, prompt, _, _ = make()
    with caplog.at_level("INFO"):
        assert approvals.check(DEVICE, "iPhone", ApprovalScope.POWER) is DeviceDecision.PENDING
        assert approvals.check(DEVICE, "iPhone", ApprovalScope.CONTROL) is DeviceDecision.PENDING
        assert approvals.check(DEVICE, "iPhone", ApprovalScope.SCREEN) is DeviceDecision.PENDING
        await settle()

    assert prompt.asked == ["iPhone"]
    asked = [r.getMessage() for r in caplog.records if "pede" in r.getMessage()]
    assert len(asked) == 1 and "pede power do PC" in asked[0]


async def test_allowing_remembers_the_device_and_never_asks_again() -> None:
    approvals, prompt, memory, _ = make()
    approvals.check(DEVICE, "iPhone (Safari)")
    prompt.answers = [True]
    prompt.gate.set()
    await settle()

    assert approvals.check(DEVICE, "iPhone (Safari)") is DeviceDecision.APPROVED
    assert approvals.check(DEVICE, "outro nome qualquer") is DeviceDecision.APPROVED
    assert len(prompt.asked) == 1
    # No arquivo vai só o resumo do identificador, nunca o identificador.
    saved = next(iter(memory.records))
    assert saved == device_key(DEVICE) and DEVICE not in saved
    assert memory.records[saved].state == "approved"


async def test_the_approved_name_is_the_one_the_owner_saw() -> None:
    approvals, prompt, _, _ = make()
    assert approvals.approved_name(DEVICE) is None
    approvals.check(DEVICE, "iPhone (Safari)")
    assert approvals.approved_name(DEVICE) is None
    prompt.gate.set()
    await settle()

    approvals.check(DEVICE, "outro nome qualquer")
    assert approvals.approved_name(DEVICE) == "iPhone (Safari)"
    assert approvals.approved_name(None) is None


async def test_a_new_agent_process_still_knows_the_approved_device() -> None:
    approvals, prompt, memory, _ = make()
    approvals.check(DEVICE, "iPhone")
    prompt.gate.set()
    await settle()

    again = DeviceApprovals(memory, Prompt(), ask_on_pc=True)
    assert again.check(DEVICE, "iPhone") is DeviceDecision.APPROVED


async def test_refusing_denies_for_an_hour_and_then_asks_again() -> None:
    approvals, prompt, _, clock = make()
    approvals.check(DEVICE, "Android (Chrome)")
    prompt.answers = [False]
    prompt.gate.set()
    await settle()

    assert approvals.check(DEVICE, "Android (Chrome)") is DeviceDecision.DENIED
    clock.now += 3_599
    assert approvals.check(DEVICE, "Android (Chrome)") is DeviceDecision.DENIED
    assert len(prompt.asked) == 1

    clock.now += 2  # a recusa venceu
    assert approvals.check(DEVICE, "Android (Chrome)") is DeviceDecision.PENDING
    await settle()
    assert len(prompt.asked) == 2


async def test_a_question_that_could_not_be_asked_is_retried_later_not_in_a_loop() -> None:
    approvals, prompt, _, clock = make()
    prompt.answers = [None, True]
    prompt.gate.set()

    assert approvals.check(DEVICE, "iPad") is DeviceDecision.PENDING
    await settle()
    assert approvals.check(DEVICE, "iPad") is DeviceDecision.PENDING  # ainda dentro da espera
    await settle()
    assert len(prompt.asked) == 1

    clock.now += 31
    assert approvals.check(DEVICE, "iPad") is DeviceDecision.PENDING
    await settle()
    assert len(prompt.asked) == 2
    assert approvals.check(DEVICE, "iPad") is DeviceDecision.APPROVED


async def test_only_one_window_is_open_at_a_time() -> None:
    approvals, prompt, _, _ = make()
    approvals.check("aaaaaaaaaaaaaaaa", "A")
    approvals.check("bbbbbbbbbbbbbbbb", "B")
    await settle()

    assert prompt.asked == ["A"] and prompt.peak == 1
    prompt.gate.set()
    await settle()
    assert prompt.asked == ["A", "B"] and prompt.peak == 1


async def test_a_failing_prompt_leaves_the_device_pending_without_crashing() -> None:
    class Broken:
        async def ask(
            self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
        ) -> bool | None:
            raise RuntimeError("sem janela")

        async def aclose(self) -> None: ...

    approvals = DeviceApprovals(Memory(), Broken(), ask_on_pc=True)
    assert approvals.check(DEVICE, "iPhone") is DeviceDecision.PENDING
    await settle()
    assert approvals.check(DEVICE, "iPhone") is DeviceDecision.PENDING


async def test_a_store_that_cannot_load_or_save_does_not_break_the_decision() -> None:
    class Bad:
        def load(self) -> dict[str, DeviceRecord]:
            raise OSError("disco")

        def save(self, records: dict[str, DeviceRecord]) -> None:
            raise OSError("disco")

        def api_seen(self) -> bool:
            raise OSError("disco")

        def mark_api_seen(self) -> None:
            raise OSError("disco")

    prompt = Prompt()
    approvals = DeviceApprovals(Bad(), prompt, ask_on_pc=True)
    approvals.check(DEVICE, "iPhone")
    prompt.gate.set()
    await settle()

    assert approvals.check(DEVICE, "iPhone") is DeviceDecision.APPROVED  # vale ao menos na memória


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("iPhone (Safari)", "iPhone (Safari)"),
        ("  iPhone \n\t (Safari) ", "iPhone (Safari)"),
        ("Pwn" + chr(0x202E) + "ed" + chr(0) + chr(0x200B), "Pwned"),  # bidi, nulo, largura zero
        ("", "um aparelho"),
        (None, "um aparelho"),
        ("x" * 200, "x" * 60),
        ("\u200d\u200c", "um aparelho"),  # only ZWJ/ZWNJ -> fallback (invisible)
        ("\u200d \u200c", "um aparelho"),  # ZWJ/ZWNJ separated by a space
        (" \u200d\t\u200c ", "um aparelho"),  # ZWJ/ZWNJ around whitespace
        ("\u200d" * 70, "um aparelho"),
        ("\U0001f468\u200d\U0001f469", "\U0001f468\u200d\U0001f469"),  # emoji joiners preserved
        (chr(0x301), "um aparelho"),  # a combining mark with no base letter
        (chr(0xFE0F), "um aparelho"),  # a variation selector alone
        (chr(0x301) + " " + chr(0xFE0F) + chr(0x20E3), "um aparelho"),
        ("e" + chr(0x301), "e" + chr(0x301)),
        (chr(0x915) + chr(0x93F), chr(0x915) + chr(0x93F)),  # Devanagari letter and vowel sign
        (chr(0x2764) + chr(0xFE0F), chr(0x2764) + chr(0xFE0F)),
    ],
)
def test_the_name_the_owner_sees_is_cleaned(raw: str | None, expected: str) -> None:
    assert clean_name(raw) == expected
