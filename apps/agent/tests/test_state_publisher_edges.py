"""Bordas do publicador de `tv.state.v1`: ganchos por API, repetição, falha do canal e limites."""

import asyncio
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import EnvelopeFactory, EnvelopeGate, TvState, TvStatePublisher
from uniover_agent.ports import TransportError

AGENT_ID = "pc-casa"


def make(
    transport: FakeTransport | None = None, **hooks: Any
) -> tuple[TvStatePublisher, FakeTransport]:
    transport = transport or FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
    return TvStatePublisher(transport, envelopes, **hooks), transport


async def settle() -> None:
    for _ in range(10):
        await asyncio.sleep(0)


def state(**fields: Any) -> TvState:
    base: dict[str, Any] = {"power": "unknown", "volume": None, "app": None}
    base.setdefault("connection", "hot")
    return TvState(**{**base, **fields})


async def wait_for_send(entered: asyncio.Event, seconds: float = 2.0) -> None:
    """Espera o envio começar, falhando logo se ele nunca chegar."""
    await asyncio.wait_for(entered.wait(), timeout=seconds)


async def test_wait_for_send_fails_fast_when_the_send_never_starts() -> None:
    with pytest.raises(TimeoutError):
        await wait_for_send(asyncio.Event(), seconds=0.05)


async def test_wait_for_send_returns_once_the_send_has_started() -> None:
    entered = asyncio.Event()
    entered.set()
    await wait_for_send(entered, seconds=0.05)


class Gate:
    """Um envio que só termina quando o teste manda, para publicar no meio dele."""

    def __init__(self, transport: FakeTransport) -> None:
        self.release = asyncio.Event()
        self.entered = asyncio.Event()
        self._real = transport.send

        async def send(message: dict[str, Any]) -> None:
            self.entered.set()
            await self.release.wait()
            await self._real(message)

        transport.send = send  # type: ignore[method-assign]


# --- ganchos por API ----------


async def test_device_labels_are_optional_and_never_block_state() -> None:
    publisher, transport = make(hardware=lambda: ("TCL", "S65A"))
    await publisher.announce(state())
    assert transport.sent[0]["body"]["brand"] == "TCL"
    assert transport.sent[0]["body"]["model"] == "S65A"
    publisher, transport = make(hardware=lambda: ("bad\nbrand", "x" * 200))
    await publisher.announce(state())
    assert "brand" not in transport.sent[0]["body"]
    assert "model" not in transport.sent[0]["body"]


async def test_adb_permission_is_left_out_while_the_api_does_not_accept_it() -> None:
    publisher, transport = make(adb_permission=lambda: "missing", adb_permission_reason=lambda: "x")
    await publisher.announce(state())
    assert "adbPermission" not in transport.sent[0]["body"]
    assert "adbPermissionReason" not in transport.sent[0]["body"]


@pytest.mark.parametrize("permission", ["granted", "pending"])
async def test_the_reason_is_dropped_unless_the_permission_is_missing(permission: str) -> None:
    publisher, transport = make(
        reports_adb_permission=lambda: True,
        adb_permission=lambda: permission,
        adb_permission_reason=lambda: "motivo",
    )
    await publisher.announce(state())
    body = transport.sent[0]["body"]
    assert body["adbPermission"] == permission
    assert "adbPermissionReason" not in body


async def test_a_missing_permission_carries_its_reason_when_there_is_one() -> None:
    publisher, transport = make(
        reports_adb_permission=lambda: True,
        adb_permission=lambda: "missing",
        adb_permission_reason=lambda: "motivo",
    )
    await publisher.announce(state())
    assert transport.sent[0]["body"]["adbPermissionReason"] == "motivo"


async def test_a_missing_permission_without_a_reason_sends_only_the_permission() -> None:
    publisher, transport = make(
        reports_adb_permission=lambda: True, adb_permission=lambda: "missing"
    )
    await publisher.announce(state())
    body = transport.sent[0]["body"]
    assert body["adbPermission"] == "missing"
    assert "adbPermissionReason" not in body


async def test_an_accepted_but_unknown_permission_is_omitted() -> None:
    publisher, transport = make(reports_adb_permission=lambda: True)
    await publisher.announce(state())
    assert "adbPermission" not in transport.sent[0]["body"]


async def test_the_reason_is_not_even_asked_for_when_the_permission_is_not_missing() -> None:
    asked: list[str] = []

    def reason() -> str | None:
        asked.append("reason")
        return "x"

    publisher, _ = make(
        reports_adb_permission=lambda: True,
        adb_permission=lambda: "granted",
        adb_permission_reason=reason,
    )
    await publisher.announce(state())
    assert asked == []


async def test_wake_hints_go_only_to_an_api_that_knows_them_and_only_when_present() -> None:
    publisher, transport = make(wake_hints=lambda: ("screenless_off", "replug"))
    await publisher.announce(state())
    assert "wakeHints" not in transport.sent[0]["body"]

    publisher, transport = make(
        reports_wake_hints=lambda: True, wake_hints=lambda: ("screenless_off", "replug")
    )
    await publisher.announce(state())
    assert transport.sent[0]["body"]["wakeHints"] == ["screenless_off", "replug"]

    publisher, transport = make(reports_wake_hints=lambda: True)
    await publisher.announce(state())
    assert "wakeHints" not in transport.sent[0]["body"]


async def test_hooks_are_read_again_on_every_message() -> None:
    accepted = {"mode": False}
    publisher, transport = make(reports_mode=lambda: accepted["mode"])
    await publisher.announce(state(mode="sleep"))
    accepted["mode"] = True
    await publisher.announce(state(mode="sleep"))
    assert "mode" not in transport.sent[0]["body"]
    assert transport.sent[1]["body"]["mode"] == "sleep"


async def test_announcing_does_not_mutate_the_state_it_was_given() -> None:
    publisher, _ = make()
    original = state(mode="standby", connection="hibernating")
    await publisher.announce(original)
    assert original.mode == "standby"


# --- conexão no fio ----------


@pytest.mark.parametrize("mode", ["off", "standby"])
@pytest.mark.parametrize("connection", ["disconnected", "hibernating"])
async def test_an_off_tv_is_shown_hibernating_only_when_the_api_takes_the_mode(
    connection: str, mode: str
) -> None:
    publisher, transport = make(reports_mode=lambda: True)
    await publisher.announce(state(connection=connection, mode=mode))
    old, transport_old = make()
    await old.announce(state(connection=connection, mode=mode))
    assert transport.sent[0]["body"]["connection"] == "hibernating"
    assert transport_old.sent[0]["body"]["connection"] == "disconnected"


@pytest.mark.parametrize("connection", ["disconnected", "hibernating", "hot", "not_paired"])
async def test_the_sleep_mode_never_changes_the_connection(connection: str) -> None:
    publisher, transport = make(reports_mode=lambda: True)
    await publisher.announce(state(connection=connection, mode="sleep"))
    assert transport.sent[0]["body"]["connection"] == connection


@pytest.mark.parametrize("mode", ["off", "standby"])
async def test_a_hot_session_keeps_hot_even_with_an_off_mode(mode: str) -> None:
    publisher, transport = make(reports_mode=lambda: True)
    await publisher.announce(state(connection="hot", mode=mode))
    assert transport.sent[0]["body"]["connection"] == "hot"


async def test_waking_wins_over_every_other_connection_rule() -> None:
    publisher, transport = make(reports_mode=lambda: True)
    await publisher.announce(state(connection="not_paired", mode="off", waking=True))
    assert transport.sent[0]["body"]["connection"] == "waking"


async def test_not_paired_with_an_off_mode_reaches_an_api_that_accepts_both() -> None:
    publisher, transport = make(reports_mode=lambda: True)
    await publisher.announce(state(connection="not_paired", mode="off"))
    assert transport.sent[0]["body"]["connection"] == "not_paired"


async def test_waking_for_an_older_api_falls_back_to_the_session_connection() -> None:
    publisher, transport = make(reports_waking=lambda: False, reports_not_paired=lambda: False)
    await publisher.announce(state(connection="not_paired", waking=True))
    assert transport.sent[0]["body"]["connection"] == "disconnected"


# --- publicar, repetir e coalescer ----------


async def test_publishing_the_same_state_twice_sends_it_twice() -> None:
    publisher, transport = make()
    same = state(volume=3)
    publisher.publish(same)
    await settle()
    publisher.publish(same)
    await settle()
    await publisher.aclose()
    assert [m["body"]["volume"] for m in transport.sent] == [3, 3]


async def test_a_single_publish_is_sent_exactly_once() -> None:
    publisher, transport = make()
    publisher.publish(state(volume=1))
    await settle()
    await publisher.aclose()
    assert len(transport.sent) == 1


async def test_states_published_during_a_send_collapse_into_the_last_one() -> None:
    publisher, transport = make()
    gate = Gate(transport)
    publisher.publish(state(volume=1))
    await wait_for_send(gate.entered)
    for volume in range(2, 8):
        publisher.publish(state(volume=volume))
    gate.release.set()
    await settle()
    await publisher.aclose()
    assert [m["body"]["volume"] for m in transport.sent] == [1, 7]


async def test_publishing_after_the_queue_drained_starts_a_new_send() -> None:
    publisher, transport = make()
    publisher.publish(state(volume=1))
    await settle()
    first = publisher._task
    publisher.publish(state(volume=2))
    await settle()
    await publisher.aclose()
    assert first is not publisher._task or publisher._task is None
    assert [m["body"]["volume"] for m in transport.sent] == [1, 2]


async def test_publish_without_a_running_loop_raises() -> None:
    publisher, _ = make()

    def call() -> None:
        publisher.publish(state())

    with pytest.raises(RuntimeError):
        await asyncio.get_running_loop().run_in_executor(None, call)


async def test_the_message_is_built_when_it_is_sent_not_when_it_is_published() -> None:
    accepted = {"mode": False}
    publisher, transport = make(reports_mode=lambda: accepted["mode"])
    gate = Gate(transport)
    publisher.publish(state(volume=1))
    await wait_for_send(gate.entered)
    publisher.publish(state(volume=2, mode="sleep"))
    accepted["mode"] = True
    gate.release.set()
    await settle()
    await publisher.aclose()
    assert transport.sent[-1]["body"]["mode"] == "sleep"


# --- falha do canal ----------


async def test_a_failed_send_does_not_stop_later_publishes() -> None:
    publisher, transport = make()
    real = transport.send
    failures = [TransportError("fora")]

    async def flaky(message: dict[str, Any]) -> None:
        if failures:
            raise failures.pop()
        await real(message)

    transport.send = flaky  # type: ignore[method-assign]
    publisher.publish(state(volume=1))
    await settle()
    publisher.publish(state(volume=2))
    await settle()
    await publisher.aclose()
    assert [m["body"]["volume"] for m in transport.sent] == [2]


async def test_a_failure_while_draining_does_not_lose_the_state_published_meanwhile() -> None:
    publisher, transport = make()
    real = transport.send
    entered = asyncio.Event()
    release = asyncio.Event()
    calls: list[int] = []

    async def flaky(message: dict[str, Any]) -> None:
        calls.append(message["body"]["volume"])
        if len(calls) == 1:
            entered.set()
            await release.wait()
            raise TransportError("caiu")
        await real(message)

    transport.send = flaky  # type: ignore[method-assign]
    publisher.publish(state(volume=1))
    await wait_for_send(entered)
    publisher.publish(state(volume=2))
    release.set()
    await settle()
    await publisher.aclose()
    assert calls == [1, 2]
    assert [m["body"]["volume"] for m in transport.sent] == [2]


async def test_a_failed_send_is_logged_at_debug_without_raising(
    caplog: pytest.LogCaptureFixture,
) -> None:
    publisher, transport = make()

    async def failing(message: dict[str, Any]) -> None:
        raise TransportError("sem canal")

    transport.send = failing  # type: ignore[method-assign]
    with caplog.at_level("DEBUG", logger="uniover_agent.core.tv.state_publisher"):
        publisher.publish(state())
        await settle()
    await publisher.aclose()
    assert any("sem canal" in message for message in caplog.messages)


async def test_announce_lets_a_channel_failure_reach_the_caller() -> None:
    publisher, transport = make()

    async def failing(message: dict[str, Any]) -> None:
        raise TransportError("sem canal")

    transport.send = failing  # type: ignore[method-assign]
    with pytest.raises(TransportError):
        await publisher.announce(state())


async def test_an_unexpected_error_in_the_drain_does_not_silence_the_publisher() -> None:
    publisher, transport = make()
    real = transport.send
    blow_up = [True]

    async def broken(message: dict[str, Any]) -> None:
        if blow_up:
            blow_up.pop()
            raise ValueError("inesperado")
        await real(message)

    transport.send = broken  # type: ignore[method-assign]
    publisher.publish(state(volume=1))
    await settle()
    # A tarefa terminou com erro: um novo `publish` abre outra, o publicador não fica mudo.
    publisher.publish(state(volume=2))
    await settle()
    await publisher.aclose()
    assert [m["body"]["volume"] for m in transport.sent] == [2]


async def test_an_unexpected_error_in_the_drain_is_logged_without_its_message(
    caplog: pytest.LogCaptureFixture,
) -> None:
    publisher, transport = make()

    async def broken(message: dict[str, Any]) -> None:
        raise ValueError("token=segredo-ficticio")

    transport.send = broken  # type: ignore[method-assign]
    publisher.publish(state())
    await settle()
    # `aclose` consome a exceção da tarefa: sem o log do publicador, ela sumiria.
    await publisher.aclose()
    logged = [r for r in caplog.records if r.name.endswith("tv.state_publisher")]
    assert [r.levelname for r in logged] == ["ERROR"]
    assert "ValueError" in logged[0].getMessage()
    assert "segredo-ficticio" not in caplog.text


async def test_a_message_that_cannot_be_built_does_not_leave_a_stuck_state() -> None:
    boom = [True]

    def reports_mode() -> bool:
        if boom:
            boom.pop()
            raise ValueError("gancho quebrado")
        return True

    publisher, transport = make(reports_mode=reports_mode)
    publisher.publish(state(mode="off", connection="hibernating"))
    await settle()
    assert publisher._pending is None
    publisher.publish(state(volume=9))
    await settle()
    await publisher.aclose()
    assert [m["body"]["volume"] for m in transport.sent] == [9]


# --- encerramento ----------


async def test_aclose_twice_is_safe() -> None:
    publisher, _ = make()
    publisher.publish(state())
    await settle()
    await publisher.aclose()
    await publisher.aclose()


async def test_aclose_cancels_a_send_in_flight() -> None:
    publisher, transport = make()
    gate = Gate(transport)
    publisher.publish(state(volume=1))
    await wait_for_send(gate.entered)
    await publisher.aclose()
    assert transport.sent == []
    assert publisher._task is None


async def test_the_state_queued_behind_a_cancelled_send_can_still_be_published_later() -> None:
    publisher, transport = make()
    gate = Gate(transport)
    publisher.publish(state(volume=1))
    await wait_for_send(gate.entered)
    publisher.publish(state(volume=2))
    await publisher.aclose()
    gate.release.set()
    publisher.publish(state(volume=3))
    await settle()
    await publisher.aclose()
    assert [m["body"]["volume"] for m in transport.sent][-1] == 3
