"""PC control composition: power outcome notices."""

import pytest

from uniover_agent.composition.pc import build_pc
from uniover_agent.config import Settings

from .support import FakeAudio
from .support_pc_composition import FakeInput, FakeLauncher, FakePower, parts


async def test_a_power_outcome_goes_out_after_the_hello_once_the_api_lists_it() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None and pc.power_outcomes is not None
    pc.power_outcomes.report("0192f1e4-0000-7000-8000-0000000000c1", "SHUTDOWN", "refused", 5)
    for step in pc.after_hello:
        await step()
    assert [m for m in transport.sent if m["type"] == "pc.power.outcome.v1"] == []
    pc.power_outcomes.bind_enabled(lambda: True)
    for step in pc.after_hello:
        await step()
    (sent,) = [m for m in transport.sent if m["type"] == "pc.power.outcome.v1"]
    assert sent["body"]["outcome"] == "refused"


async def test_a_countdown_lost_in_a_restart_is_logged_and_told_to_the_app(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class LostMarker:
        def __init__(self) -> None:
            self.confirmed: list[str] = []

        def save(self, action: str, countdown_id: str, due: float | None = None) -> None: ...

        def take_schedule(self) -> tuple[str, float] | None:
            return None

        def clear(self) -> None: ...

        def take_lost(self) -> list[tuple[str, str]]:
            return [("RESTART", "0192f1e4-0000-7000-8000-0000000000c2")]

        def confirm_lost(self, countdown_id: str) -> None:
            self.confirmed.append(countdown_id)

    marker = LostMarker()

    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        power_marker=marker,
    )
    assert pc is not None and pc.power_outcomes is not None
    assert "reiniciou no meio da contagem para reiniciar" in caplog.text
    pc.power_outcomes.bind_enabled(lambda: True)
    pc.power_outcomes.bind_acks(lambda: True)
    for step in pc.after_hello:
        await step()
    (sent,) = [m for m in transport.sent if m["type"] == "pc.power.outcome.v1"]
    assert (sent["body"]["action"], sent["body"]["outcome"]) == ("RESTART", "lost")
    assert sent["body"]["countdownId"] == "0192f1e4-0000-7000-8000-0000000000c2"
    # A marca em disco só sai quando a API confirma o aviso.
    assert marker.confirmed == []
    pc.power_outcomes.acked("0192f1e4-0000-7000-8000-0000000000c2", "lost")
    assert marker.confirmed == ["0192f1e4-0000-7000-8000-0000000000c2"]


async def test_a_remount_in_the_same_process_keeps_the_unconfirmed_outcomes() -> None:
    settings, transport, envelopes = parts(Settings(pc_control=True))
    first = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert first is not None and first.power_outcomes is not None
    first.power_outcomes.report("0192f1e4-0000-7000-8000-0000000000c3", "SHUTDOWN", "refused", 5)
    # A conexão é remontada (a TV mudou de endereço) antes de o desfecho sair.
    second = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert second is not None and second.power_outcomes is not None
    second.power_outcomes.bind_enabled(lambda: True)
    for step in second.after_hello:
        await step()
    assert [m["body"]["outcome"] for m in transport.sent if m["type"] == "pc.power.outcome.v1"] == [
        "refused"
    ]


async def test_the_api_confirmation_reaches_the_outcomes_waiting_for_it() -> None:
    from uniover_agent.composition.connection import _power_outcome_notices  # noqa: PLC0415
    from uniover_agent.core import Command  # noqa: PLC0415

    settings, transport, envelopes = parts(Settings(pc_control=True))
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert pc is not None and pc.power_outcomes is not None
    pc.power_outcomes.bind_enabled(lambda: True)
    pc.power_outcomes.bind_acks(lambda: True)
    countdown = "0192f1e4-0000-7000-8000-0000000000c4"
    pc.power_outcomes.report(countdown, "SHUTDOWN", "cancelled")
    await pc.power_outcomes.flush()
    (acked,) = _power_outcome_notices(pc).values()
    acked(
        Command("a1", "pc.power.outcome.ack.v1", {"countdownId": countdown, "outcome": "cancelled"})
    )
    await pc.power_outcomes.after_hello()
    assert len([m for m in transport.sent if m["type"] == "pc.power.outcome.v1"]) == 1
    assert _power_outcome_notices(None) == {}
