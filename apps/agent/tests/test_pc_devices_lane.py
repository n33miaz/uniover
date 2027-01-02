import logging
from dataclasses import replace

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core import (
    Command,
)
from uniover_agent.core.pc.devices import (
    DEVICE_DENIED,
    DEVICE_PENDING,
    DeviceApprovals,
    DeviceDecision,
)

from .support_pc_devices import (
    ANNOUNCED,
    DEVICE,
    Clockwork,
    Memory,
    Probe,
    Prompt,
    click,
    lane_with,
    make,
    results,
    settle,
)

# ---- a faixa: quem ainda não foi aprovado não executa nada --------------------------------------


async def test_an_unknown_device_gets_pending_and_nothing_runs_or_closes_the_direct_channel() -> (
    None
):
    approvals, _prompt, _, _ = make()
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    try:
        lane.accept(click("11111111-1111-4111-8111-111111111111"))
        lane.accept(Command("m1", "pc.pointer.v1", {"dx": 5, "dy": 5}, device_id=DEVICE))
        await settle()

        assert probe.log == [] and closed == []  # nada executou, e o canal direto de outro segue
        assert results(transport) == {"11111111-1111-4111-8111-111111111111": DEVICE_PENDING}
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_after_the_owner_allows_the_same_device_runs_normally() -> None:
    approvals, prompt, _, _ = make()
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    try:
        lane.accept(click("11111111-1111-4111-8111-111111111111"))
        prompt.gate.set()
        await settle()
        lane.accept(click("22222222-2222-4222-8222-222222222222"))
        lane.accept(Command("m2", "pc.pointer.v1", {"dx": 5, "dy": 5}, device_id=DEVICE))
        await settle()

        assert probe.log == ["click:CLICK", "move"]
        assert closed == ["direct-closed"] * 2
        assert results(transport)["22222222-2222-4222-8222-222222222222"] == ""
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_a_refused_device_gets_a_clear_denied_result() -> None:
    approvals, prompt, _, _ = make()
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    try:
        lane.accept(click("11111111-1111-4111-8111-111111111111"))
        prompt.answers = [False]
        prompt.gate.set()
        await settle()
        lane.accept(click("22222222-2222-4222-8222-222222222222"))
        await settle()

        assert results(transport)["22222222-2222-4222-8222-222222222222"] == DEVICE_DENIED
        assert probe.log == []
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_control_approval_does_not_authorize_power_commands() -> None:
    approvals, prompt, _, _ = make()
    approvals.check(DEVICE, "Test phone")
    prompt.gate.set()
    await settle()
    prompt.gate.clear()
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    command = click("11111111-1111-4111-8111-111111111111")
    try:
        lane.accept(replace(command, type="pc.power.v1", body={"action": "SHUTDOWN"}))
        await settle()
        assert results(transport)[command.id] == "device_pending"
        assert probe.log == []
        assert approvals.check(DEVICE, "Test phone") is DeviceDecision.APPROVED
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_control_approval_does_not_authorize_the_lid_setting() -> None:
    approvals, prompt, _, _ = make()
    approvals.check(DEVICE, "Test phone")
    prompt.gate.set()
    await settle()
    prompt.gate.clear()
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    command = replace(
        click("11111111-1111-4111-8111-111111111111"),
        type="pc.power.lid.v1",
        body={"action": "NOTHING"},
    )
    try:
        lane.accept(command)
        await settle()
        assert results(transport)[command.id] == "device_pending"
        assert closed == []
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_a_command_without_a_device_passes_only_with_an_api_that_has_no_approval() -> None:
    # API anterior à aprovação (ela RESPONDEU e não lista `pc.device.v1`): decisão explícita, nada é
    # perguntado nem recusado.
    approvals, prompt, _, _ = make(answered=True, supports=False)
    probe, closed = Probe(), list[str]()
    lane, _ = lane_with(approvals, probe, closed)
    try:
        lane.accept(click("11111111-1111-4111-8111-111111111111", device=None))
        await settle()

        assert probe.log == ["click:CLICK"] and prompt.asked == []
    finally:
        await lane.aclose()
        await approvals.aclose()


@pytest.mark.parametrize(
    ("answered", "supports"),
    [
        (False, False),  # partida: a API ainda não disse o que aceita
        (
            True,
            True,
        ),  # a API oferece a aprovação, mas este comando veio sem aparelho (hello em curso)
    ],
)
async def test_a_command_without_a_device_fails_closed_while_the_api_is_unknown(
    answered: bool, supports: bool
) -> None:
    approvals, prompt, _, _ = make(answered=answered, supports=supports)
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    try:
        lane.accept(click("11111111-1111-4111-8111-111111111111", device=None))
        lane.accept(Command("m1", "pc.pointer.v1", {"dx": 5, "dy": 5}))
        await settle()

        assert probe.log == [] and closed == [] and prompt.asked == []
        assert results(transport) == {"11111111-1111-4111-8111-111111111111": "device_unknown"}
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_once_the_api_has_listed_the_approval_it_never_goes_back_to_no_approval() -> None:
    # Instância antiga de uma API que já oferecia a aprovação (deploy sem downtime): "não lista"
    # depois de "lista" é suspeito, nunca o modo sem aprovação.
    state = {"answered": True, "supports": True}
    memory = Memory()
    approvals = DeviceApprovals(memory, Prompt(), now=Clockwork(), ask_on_pc=True)
    approvals.bind_api(
        answered=lambda: state["answered"],
        supports=lambda: state["supports"],
        announce=lambda device, name: None,
    )

    assert (
        approvals.check(None, None) is DeviceDecision.UNKNOWN
    )  # lista, mas o comando veio sem aparelho
    assert memory.seen  # gravado: sobrevive a um reinício

    state["supports"] = False  # a resposta seguinte da API não a lista
    assert approvals.check(None, None) is DeviceDecision.UNKNOWN
    assert not approvals.api_without_approval()

    # E depois de reiniciar o agente (o disco lembra), mesmo com a API só dizendo "não lista".
    reborn = DeviceApprovals(memory, Prompt(), now=Clockwork(), ask_on_pc=True)
    reborn.bind_api(answered=lambda: True, supports=lambda: False, announce=lambda d, n: None)
    assert reborn.check(None, None) is DeviceDecision.UNKNOWN


async def test_note_api_records_the_listing_even_before_any_command_arrives() -> None:
    memory = Memory()
    approvals = DeviceApprovals(memory, Prompt(), now=Clockwork(), ask_on_pc=True)
    listed = {"value": False}
    approvals.bind_api(
        answered=lambda: True, supports=lambda: listed["value"], announce=lambda d, n: None
    )
    approvals.note_api()
    assert not memory.seen
    listed["value"] = True
    approvals.note_api()  # a consulta de features mudou: o agente grava na hora
    assert memory.seen


async def test_the_api_feature_check_tells_not_listed_from_not_known_yet() -> None:
    from uniover_agent.core.api_features import ApiFeatures  # noqa: PLC0415

    answers: list[frozenset[str] | None] = [None, frozenset(), frozenset({"pc.device.v1"})]

    async def fetch() -> frozenset[str] | None:
        return answers.pop(0)

    features = ApiFeatures(fetch, FakeClock())
    assert not features.answered
    await features.refresh()  # a consulta falhou: continua sem saber
    assert not features.answered
    await features.refresh()  # uma API anterior responde com a lista vazia: é uma resposta
    assert features.answered and not features.supports("pc.device.v1")
    await features.refresh()
    assert features.answered and features.supports("pc.device.v1")


async def test_the_api_is_told_when_the_owner_decides_and_while_the_device_keeps_insisting() -> (
    None
):
    approvals, prompt, _, clock = make()
    probe, closed = Probe(), list[str]()
    lane, _ = lane_with(approvals, probe, closed)
    try:
        for step in range(200):  # o toque no touchpad: 200 movimentos descartados em ~3 s
            lane.accept(Command(f"m{step}", "pc.pointer.v1", {"dx": 1, "dy": 1}, device_id=DEVICE))
            clock.now += 0.016
        await settle()
        # Um aviso por 10 s (e o primeiro, ao abrir a pergunta), nunca um por movimento.
        assert ANNOUNCED == [(DEVICE, "pending")]
        clock.now += 10
        lane.accept(Command("m-late", "pc.pointer.v1", {"dx": 1, "dy": 1}, device_id=DEVICE))
        assert ANNOUNCED == [(DEVICE, "pending"), (DEVICE, "pending")]

        prompt.answers = [True]
        prompt.gate.set()
        await settle()
        assert ANNOUNCED[-1] == (DEVICE, "approved")  # a API limpa o aviso
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_a_refusal_is_announced_and_renewed_but_an_old_api_hears_nothing() -> None:
    approvals, prompt, _, clock = make()
    approvals.check(DEVICE, "Android")
    prompt.answers = [False]
    prompt.gate.set()
    await settle()
    assert ANNOUNCED[-1] == (DEVICE, "denied")
    count = len(ANNOUNCED)
    approvals.check(DEVICE, "Android")  # logo depois: já foi dito
    assert len(ANNOUNCED) == count
    clock.now += 11
    approvals.check(DEVICE, "Android")
    assert ANNOUNCED[-1] == (DEVICE, "denied") and len(ANNOUNCED) == count + 1

    legacy, _, _, _ = make(supports=False)
    legacy.check(DEVICE, "Android")
    assert ANNOUNCED == []  # uma API anterior recusaria o tipo de mensagem


async def test_closing_the_agent_closes_the_window_and_the_prompt_without_deciding() -> None:
    approvals, prompt, memory, _ = make()
    approvals.check(DEVICE, "iPhone")
    await settle()
    assert prompt.asked == ["iPhone"]

    await approvals.aclose()

    assert prompt.closed
    assert memory.records == {}  # nada vira decisão por o agente ter fechado


async def test_the_operation_goes_to_the_log_with_type_path_and_times_but_never_the_content(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    probe, closed = Probe(), list[str]()
    approvals, _, _, _ = make(supports=False)
    lane, _ = lane_with(approvals, probe, closed)
    try:
        command = Command(
            "11111111-1111-4111-8111-111111111111",
            "pc.click.v1",
            {"button": "LEFT", "action": "CLICK"},
            operation_id="0192f1e47b3a7c2e",
        )
        lane.accept(command)
        lane.accept(Command("m3", "pc.pointer.v1", {"dx": 123, "dy": 456}))
        await settle()

        lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("operação")]
        assert len(lines) == 1  # o movimento do mouse não entra
        assert "0192f1e47b3a7c2e" in lines[0] and "pc.click.v1" in lines[0]
        assert "via nuvem" in lines[0] and "fila" in lines[0] and "execução" in lines[0]
        assert "resultado ok" in lines[0]
        assert "LEFT" not in caplog.text and "123" not in caplog.text and "456" not in caplog.text
    finally:
        await lane.aclose()
        await approvals.aclose()
