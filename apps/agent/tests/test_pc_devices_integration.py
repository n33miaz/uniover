import asyncio
from dataclasses import replace
from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_approval_prompt import (
    approval_dialog,
)
from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.core import (
    EnvelopeFactory,
    EnvelopeGate,
)
from uniover_agent.core.pc.devices import (
    APPROVED,
    DeviceApprovals,
    DeviceDecision,
    device_key,
)
from uniover_agent.ports.pc_devices import ApprovalScope, DeviceRecord

from .support import AGENT_ID
from .support_pc_devices import (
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

# ---- o envelope e a montagem ---------------------------------------------------------------------


def test_the_gate_hands_the_operation_and_the_device_of_the_envelope_to_the_command() -> None:
    from .support import dump, envelope  # noqa: PLC0415

    gate = EnvelopeGate(AGENT_ID)
    raw = dump(
        envelope(
            "pc.click.v2",
            {"button": "LEFT", "action": "CLICK"},
            operationId="0192f1e47b3a7c2e",
            deviceId=DEVICE,
            deviceName="iPhone (Safari)",
        )
    )

    outcome = gate.check_inbound(raw)

    command = outcome.command  # type: ignore[union-attr]
    assert command.operation_id == "0192f1e47b3a7c2e"
    assert (command.device_id, command.device_name) == (DEVICE, "iPhone (Safari)")
    plain = gate.check_inbound(dump(envelope("pc.click.v2", {"button": "LEFT"})))
    assert plain.command.operation_id is None and plain.command.device_id is None  # type: ignore[union-attr]


@pytest.mark.parametrize("extra", [{"operationId": "abc"}, {"deviceId": "com espaço"}])
def test_the_gate_still_refuses_a_malformed_operation_or_device(extra: dict[str, str]) -> None:
    from .support import dump, envelope  # noqa: PLC0415

    outcome = EnvelopeGate(AGENT_ID).check_inbound(
        dump(envelope("pc.click.v2", {"button": "LEFT"}, **extra))
    )

    assert outcome.reason == "fora_do_contrato"  # type: ignore[union-attr]


def test_the_agent_declares_the_new_capabilities_only_as_it_can_honor_them() -> None:
    from uniover_agent.composition.pc import build_pc  # noqa: PLC0415
    from uniover_agent.config import Settings  # noqa: PLC0415

    from .support import FakeAudio  # noqa: PLC0415
    from .support_pc_composition import FakeInput, FakeLauncher, FakePower  # noqa: PLC0415

    def build(devices: DeviceApprovals | None) -> list[str]:
        gate = EnvelopeGate(AGENT_ID)
        pc = build_pc(
            Settings(pc_control=True, pc_direct=False),
            FakeTransport(),
            EnvelopeFactory(AGENT_ID, gate, FakeClock()),
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
            gate=gate,
            agent_id=AGENT_ID,
            devices=devices,
        )
        assert pc is not None
        return pc.capabilities

    without = build(None)
    with_approvals = build(DeviceApprovals(Memory(), Prompt(), ask_on_pc=True))

    assert "pc.op.v1" in without and "pc.device.v1" not in without
    assert "pc.op.v1" in with_approvals and "pc.device.v1" in with_approvals


@pytest.mark.parametrize("isolate", [False, True])
@pytest.mark.parametrize(("ask_on_pc", "state"), [(False, "approved"), (True, "pending")])
async def test_the_device_state_reaches_the_api_through_either_loop_layout(
    isolate: bool, ask_on_pc: bool, state: str
) -> None:
    import threading  # noqa: PLC0415

    from uniover_agent.composition.pc import build_pc  # noqa: PLC0415
    from uniover_agent.config import Settings  # noqa: PLC0415

    from .support import FakeAudio  # noqa: PLC0415
    from .support_pc_composition import FakeInput, FakeLauncher, FakePower  # noqa: PLC0415

    gate = EnvelopeGate(AGENT_ID)
    transport = FakeTransport()
    prompt = Prompt()
    approvals = DeviceApprovals(Memory(), prompt, ask_on_pc=ask_on_pc)
    pc = build_pc(
        Settings(pc_control=True, pc_direct=False),
        transport,
        EnvelopeFactory(AGENT_ID, gate, FakeClock()),
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        gate=gate,
        agent_id=AGENT_ID,
        devices=approvals,
        isolate_input=isolate,
    )
    assert pc is not None
    pc.bind_device_api(answered=lambda: True, supports=lambda: True)
    pc.start()
    try:
        done = threading.Event()

        def ask() -> None:
            approvals.check(DEVICE, "iPhone")
            done.set()

        pc.on_lane(ask)
        for _ in range(100):
            if transport.sent:
                break
            await asyncio.sleep(0.02)

        assert [m["type"] for m in transport.sent] == ["pc.device.state.v1"]
        assert transport.sent[0]["body"]["deviceId"] == DEVICE
        assert transport.sent[0]["body"]["state"] == state
        if not ask_on_pc:
            assert prompt.asked == []
    finally:
        await pc.close_direct()
        await pc.stop_input()


async def test_an_approved_device_does_not_wait_for_the_slow_features_cycle() -> None:
    # Rollout: a API listava `pc.device.v1`, uma instância antiga responde sem ela, e a seguinte
    # volta a listar. O agente pede nova consulta (no máximo a cada 15 s) e o hello volta.
    from uniover_agent.core.api_features import ApiFeatures  # noqa: PLC0415

    answers: list[frozenset[str] | None] = [
        frozenset({"pc.device.v1"}),
        frozenset(),
        frozenset({"pc.device.v1"}),
        frozenset(),
        frozenset({"pc.device.v1"}),
    ]
    hellos: list[int] = []

    async def fetch() -> frozenset[str] | None:
        return answers.pop(0)

    features = ApiFeatures(fetch, FakeClock())

    async def hello_now() -> None:
        hellos.append(1)

    features.on_added = hello_now
    clock = Clockwork()
    approvals = DeviceApprovals(Memory(), Prompt(), now=clock, ask_on_pc=True)
    tasks: list[asyncio.Future[bool]] = []

    def ask_again() -> None:
        tasks.append(asyncio.ensure_future(features.refresh()))

    approvals.bind_api(
        answered=lambda: features.answered,
        supports=lambda: features.supports("pc.device.v1"),
        announce=lambda device, state: None,
        refresh=ask_again,
    )

    await features.refresh()  # lista
    assert approvals.check(None, None) is DeviceDecision.UNKNOWN  # sem aparelho: falha fechado
    assert tasks == []  # lista agora: nada a pedir
    await features.refresh()  # a instância antiga: não lista
    hellos.clear()

    assert approvals.check(None, None) is DeviceDecision.UNKNOWN  # nunca vira "API sem aprovação"
    assert len(tasks) == 1
    await asyncio.gather(*tasks)
    assert features.supports("pc.device.v1") and hellos == [1]  # a capacidade volta em segundos

    await features.refresh()  # outra resposta antiga
    assert approvals.check(None, None) is DeviceDecision.UNKNOWN
    assert len(tasks) == 1  # dentro de 15 s: não pede de novo
    clock.now += 16
    assert approvals.check(None, None) is DeviceDecision.UNKNOWN
    assert len(tasks) == 2
    await asyncio.gather(*tasks)
    assert features.supports("pc.device.v1")


async def test_the_seen_flag_is_retried_until_it_is_written(tmp_path: Path) -> None:
    class Flaky(Memory):
        def __init__(self) -> None:
            super().__init__()
            self.attempts = 0

        def mark_api_seen(self) -> None:
            self.attempts += 1
            if self.attempts == 1:
                raise OSError("disco")
            self.seen = True

    memory = Flaky()
    approvals = DeviceApprovals(memory, Prompt(), now=Clockwork(), ask_on_pc=True)
    approvals.bind_api(answered=lambda: True, supports=lambda: True, announce=lambda d, n: None)

    approvals.note_api()  # a gravação falha: a segurança vale na hora, o arquivo fica para depois
    assert memory.attempts == 1 and not memory.seen
    state = {"supports": False}
    approvals.bind_api(
        answered=lambda: True, supports=lambda: state["supports"], announce=lambda d, n: None
    )
    assert approvals.check(None, None) is DeviceDecision.UNKNOWN  # já visto: nunca "sem aprovação"
    state["supports"] = True
    approvals.note_api()  # tenta de novo e agora grava
    assert memory.attempts == 2 and memory.seen
    approvals.note_api()
    assert memory.attempts == 2  # gravado: não repete

    # No arquivo de verdade: a gravação que falha NÃO vira "visto" (a pasta é um arquivo).
    blocked = tmp_path / "ocupado"
    blocked.write_text("x", encoding="utf-8")
    store = JsonDeviceStore(blocked / "pc-devices.json")
    with pytest.raises(OSError):
        store.mark_api_seen()
    assert not store.api_seen()


async def test_a_power_command_without_a_device_never_skips_the_local_approval() -> None:
    approvals, prompt, _, _ = make(answered=True, supports=False)
    probe, closed = Probe(), list[str]()
    lane, transport = lane_with(approvals, probe, closed)
    shutdown = replace(
        click("11111111-1111-4111-8111-111111111111", device=None),
        type="pc.power.v1",
        body={"action": "SHUTDOWN"},
    )
    cancel = replace(
        click("22222222-2222-4222-8222-222222222222", device=None),
        type="pc.power.v1",
        body={"action": "CANCEL_SHUTDOWN"},
    )
    try:
        lane.accept(shutdown)
        lane.accept(cancel)  # cancelar continua possível com a API anterior
        await settle()
        assert results(transport)[shutdown.id] == "device_unknown"
        assert probe.log == ["click:CANCEL_SHUTDOWN"] and prompt.asked == []
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_a_device_allowed_only_power_can_cancel_its_own_countdown() -> None:
    memory = Memory({f"{device_key(DEVICE)}:power": DeviceRecord(APPROVED, "Test phone", 1.0)})
    approvals, prompt, _, _ = make(memory=memory)
    probe, closed = Probe(), list[str]()
    lane, _ = lane_with(approvals, probe, closed)
    command = replace(
        click("11111111-1111-4111-8111-111111111111"),
        type="pc.power.v1",
        body={"action": "CANCEL_SHUTDOWN"},
    )
    try:
        lane.accept(command)
        await settle()
        assert probe.log == ["click:CANCEL_SHUTDOWN"] and prompt.asked == []
    finally:
        await lane.aclose()
        await approvals.aclose()


async def test_the_question_shows_a_short_code_that_tells_two_sessions_apart() -> None:
    approvals, prompt, _, _ = make()
    other = "0123456789abcdef0123456789abcdef"
    approvals.check(DEVICE, "iPhone (Safari)")
    prompt.gate.set()
    await settle()
    approvals.check(other, "iPhone (Safari)")
    await settle()
    try:
        codes = prompt.codes
        assert codes == [device_key(DEVICE)[:6].upper(), device_key(other)[:6].upper()]
        assert codes[0] != codes[1]
        assert not any(code.lower() in DEVICE + other for code in codes)  # nunca o id cru
        text = approval_dialog("iPhone (Safari)", ApprovalScope.CONTROL, 0.0, codes[0]).text
        assert codes[0] in text
    finally:
        await approvals.aclose()
