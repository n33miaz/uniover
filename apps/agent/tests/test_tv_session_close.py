"""O que chega à sessão da TV enquanto `aclose` fecha os canais."""

import asyncio
import ssl

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvChannel, FakeTvRemote
from uniover_agent.core import (
    TV_UNREACHABLE,
    SessionState,
    TvSessionError,
    TvSessionManager,
    TvState,
)
from uniover_agent.core.tv.session import PowerOffResult


class GatedCloseRemote(FakeTvRemote):
    """Segura o fechamento em um evento, para o teste agir com o canal ainda fechando."""

    def __init__(self) -> None:
        super().__init__()
        self.closing = asyncio.Event()
        self.release = asyncio.Event()

    async def disconnect(self) -> None:
        self.disconnects += 1
        self.closing.set()
        await self.release.wait()
        self._connected = False


class FailingCloseChannel(FakeTvChannel):
    def __init__(self, error: Exception) -> None:
        super().__init__()
        self.error = error

    async def disconnect(self) -> None:
        await super().disconnect()
        raise self.error


class Closing:
    """Uma sessão aberta cujo `aclose` está parado no fechamento do controle."""

    def __init__(self) -> None:
        self.remote = GatedCloseRemote()
        self.manager = TvSessionManager(FakeClock(), self.remote)
        self.states: list[TvState] = []

    async def start(self) -> asyncio.Task[None]:
        await self.manager.wake()
        self.manager.subscribe(self.states.append)
        task = asyncio.create_task(self.manager.aclose())
        await self.remote.closing.wait()
        return task

    async def finish(self, task: asyncio.Task[None]) -> None:
        self.remote.release.set()
        await task
        await self.manager.settle()


async def test_a_channel_that_drops_while_closing_does_not_reopen_the_session() -> None:
    rig = Closing()
    closing = await rig.start()
    rig.remote.drop()
    await rig.finish(closing)

    assert rig.remote.connects == 1
    assert not rig.remote.connected
    assert rig.manager.state is SessionState.HIBERNATING
    assert [state.connection for state in rig.states] == ["hibernating"]


@pytest.mark.parametrize("dropped", [False, True])
async def test_a_command_while_closing_is_refused_and_a_later_one_reopens(dropped: bool) -> None:
    rig = Closing()
    closing = await rig.start()
    nudges: list[None] = []
    rig.manager.on_wanted_unreachable(lambda: nudges.append(None))
    if dropped:
        rig.remote.drop()
    command = asyncio.create_task(rig.manager.send_key("HOME"))
    # Cede a vez só para o comando chegar à sessão antes de o fechamento terminar.
    await asyncio.sleep(0)
    await rig.finish(closing)

    with pytest.raises(TvSessionError) as refused:
        await command
    assert refused.value.code == TV_UNREACHABLE
    assert not refused.value.may_have_sent
    assert rig.remote.keys == []
    assert rig.remote.connects == 1
    assert nudges == []  # a TV não deixou de responder: ninguém precisa procurá-la

    await rig.manager.send_key("BACK")
    assert rig.remote.keys == ["BACK"]
    assert rig.remote.connects == 2


async def test_power_off_while_closing_sends_nothing_and_does_not_claim_offline() -> None:
    rig = Closing()
    closing = await rig.start()
    rig.remote.push_power(True)
    power_off = asyncio.create_task(rig.manager.power_off())
    await asyncio.sleep(0)
    await rig.finish(closing)

    assert await power_off is PowerOffResult.UNCERTAIN
    assert rig.remote.keys == []
    assert rig.remote.connects == 1


async def test_repairing_marked_while_closing_is_kept() -> None:
    rig = Closing()
    closing = await rig.start()
    rig.manager.mark_repairing()
    rig.remote.drop()
    await rig.finish(closing)

    assert rig.manager.state is SessionState.REPAIRING
    assert rig.manager.snapshot().connection == "disconnected"
    assert rig.remote.connects == 1


async def test_cancelling_the_close_propagates_and_leaves_no_hot_session() -> None:
    rig = Closing()
    adb = FakeTvChannel()
    rig.manager.add_channel(adb)
    closing = await rig.start()
    closing.cancel()
    with pytest.raises(asyncio.CancelledError):
        await closing

    assert rig.manager.state is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "hibernating"
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.remote.connects == 1

    # Fechar de novo termina o que o cancelamento interrompeu.
    assert adb.connected
    rig.remote.release.set()
    await rig.manager.aclose()
    assert not adb.connected


@pytest.mark.parametrize(
    "error", [ConnectionResetError(10054, "reset"), OSError("socket"), ssl.SSLError("tls")]
)
async def test_an_os_error_while_closing_still_closes_the_other_channels(
    error: Exception, caplog: pytest.LogCaptureFixture
) -> None:
    remote = FakeTvRemote()
    manager = TvSessionManager(FakeClock(), remote)
    adb = FakeTvChannel()
    manager.add_channel(FailingCloseChannel(error))
    manager.add_channel(adb)
    await manager.wake()
    assert adb.connected

    await manager.aclose()

    assert not adb.connected
    assert manager.state is SessionState.HIBERNATING
    assert f"falha ao fechar canal da TV: {type(error).__name__}" in caplog.messages


class WhileClosed:
    """Uma sessão aberta cujo `while_closed` está parado no fechamento do controle."""

    def __init__(self, *extra: FakeTvChannel) -> None:
        self.remote = GatedCloseRemote()
        self.manager = TvSessionManager(FakeClock(), self.remote)
        for channel in extra:
            self.manager.add_channel(channel)
        self.in_action = asyncio.Event()
        self.end_action = asyncio.Event()

    async def action(self) -> None:
        self.in_action.set()
        await self.end_action.wait()

    async def start(self) -> asyncio.Task[None]:
        await self.manager.wake()
        task = asyncio.create_task(self.manager.while_closed(self.action))
        await self.remote.closing.wait()
        return task

    async def finish(self, task: asyncio.Task[None]) -> None:
        self.remote.release.set()
        self.end_action.set()
        await task
        await self.manager.settle()


async def test_a_drop_while_closing_for_an_action_does_not_reopen_by_itself() -> None:
    rig = WhileClosed()
    running = await rig.start()
    rig.remote.drop()
    await rig.finish(running)

    assert rig.remote.connects == 1
    assert rig.manager.state is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "hibernating"


async def test_a_command_while_closing_for_an_action_waits_and_then_reopens() -> None:
    rig = WhileClosed()
    running = await rig.start()
    command = asyncio.create_task(rig.manager.send_key("HOME"))
    # Cede a vez só para o comando chegar à sessão com o canal ainda fechando.
    await asyncio.sleep(0)
    assert rig.remote.keys == []

    rig.remote.release.set()
    await rig.in_action.wait()
    assert not command.done()
    await rig.finish(running)
    await command

    assert rig.remote.keys == ["HOME"]
    assert rig.remote.connects == 2


async def test_cancelling_while_closing_for_an_action_leaves_no_hot_session() -> None:
    adb = FakeTvChannel()
    rig = WhileClosed(adb)
    running = await rig.start()
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running

    assert not rig.in_action.is_set()
    assert rig.manager.state is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "hibernating"
    rig.remote.drop()
    await rig.manager.settle()
    assert rig.remote.connects == 1


async def test_an_unexpected_error_while_closing_for_an_action_leaves_no_hot_session() -> None:
    remote = FakeTvRemote()
    manager = TvSessionManager(FakeClock(), remote)
    manager.add_channel(FailingCloseChannel(RuntimeError("unexpected")))
    await manager.wake()
    ran: list[None] = []

    async def action() -> None:
        ran.append(None)

    with pytest.raises(RuntimeError):
        await manager.while_closed(action)

    assert ran == []
    assert manager.state is SessionState.HIBERNATING
    assert manager.snapshot().connection == "hibernating"


async def test_repairing_marked_while_closing_for_an_action_is_kept() -> None:
    rig = WhileClosed()
    running = await rig.start()
    rig.manager.mark_repairing()
    rig.remote.drop()
    await rig.finish(running)

    assert rig.manager.state is SessionState.REPAIRING
    assert rig.manager.snapshot().connection == "disconnected"
    assert rig.remote.connects == 1
