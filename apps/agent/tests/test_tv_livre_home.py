"""TV Livre: trocar a tela inicial e voltar à original, sem deixar a TV em tela preta."""

import asyncio
from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvRemote
from uniover_agent.core import (
    EnvelopeFactory,
    EnvelopeGate,
    SessionState,
    TvSessionManager,
    TvWatchdog,
)
from uniover_agent.core.tv.livre import (
    HOME_COMPONENT,
    PACKAGE,
    LivreStateFile,
    PhotoStaging,
    TvLivre,
)
from uniover_agent.core.tv.watchdog_events import WatchdogEvents
from uniover_agent.ports import AdbTimeout, TvUnreachable
from uniover_agent.ports.tv_livre import ShellResult

from .support_livre import (
    BLOAT,
    FACTORY,
    FACTORY_PACKAGE,
    FakeAndroid,
    FakeApkSource,
    expect_error,
    installed,
)


def state_of(manager: TvSessionManager) -> SessionState:
    # Função à parte: o mypy estreita `manager.state` depois de um `assert` e acusaria o próximo.
    return manager.state


# --- definir como padrão ---------------------------------------------------------------------


async def test_set_home_verifies_before_anything_else_and_keeps_the_factory_launcher(
    tmp_path: Path,
) -> None:
    livre, android, _, _ = await installed(tmp_path)

    await livre.run({"action": "set-home"})

    assert android.home == HOME_COMPONENT
    assert not any(c.startswith("pm disable") for c in android.log)
    assert android.black_screen is False


async def test_set_home_retries_with_the_user_flag_when_the_system_asks_for_it(
    tmp_path: Path,
) -> None:
    livre, android, _, _ = await installed(tmp_path, FakeAndroid(needs_user_flag=True))

    await livre.run({"action": "set-home"})

    assert android.home == HOME_COMPONENT
    assert f"cmd package set-home-activity --user 0 {HOME_COMPONENT}" in android.log


async def test_set_home_that_does_not_stick_goes_back_to_the_original(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    android.ours_resolves = False

    await expect_error(livre, {"action": "set-home", "disableFactory": True}, "verify_failed")

    # A TV aceita o papel HOME mas não o aplica nem após desativar a Home de fábrica.
    # O agente reativa o original antes de encerrar a tentativa.
    assert f"pm disable-user --user 0 {FACTORY_PACKAGE}" in android.log
    assert f"pm enable --user 0 {FACTORY_PACKAGE}" in android.log
    assert android.home == FACTORY
    assert f"am start -n {FACTORY}" in android.log
    assert android.black_screen is False


async def test_factory_priority_requires_explicit_disable(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.factory_takes_priority = True

    await expect_error(livre, {"action": "set-home"}, "factory_priority")

    assert android.home == FACTORY
    assert state.load()["disabled"] == []
    assert not any(c.startswith("pm disable") for c in android.log)


async def test_factory_priority_switches_after_verified_disable(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.factory_takes_priority = True

    await livre.run({"action": "set-home", "disableFactory": True})

    set_home = android.index(f"cmd package set-home-activity {HOME_COMPONENT}")
    role = android.index("dumpsys role", set_home)
    disable = android.index(f"pm disable-user --user 0 {FACTORY_PACKAGE}")
    verify = android.index("cmd package resolve-activity", disable)
    assert set_home < role < disable < verify
    assert state.load()["disabled"] == [FACTORY_PACKAGE]
    assert android._current_home() == HOME_COMPONENT
    assert android.black_screen is False


async def test_timeout_after_setting_home_restores_the_factory(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.factory_takes_priority = True
    android.timeout_after_set_home_once = True

    with pytest.raises(AdbTimeout):
        await livre.run({"action": "set-home", "disableFactory": True})

    assert android.home == FACTORY
    assert FACTORY_PACKAGE not in android.disabled
    assert state.load()["disabled"] == []
    assert android.black_screen is False


async def test_timeout_after_factory_disable_reenables_it(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.factory_takes_priority = True
    android.timeout_during_disable_once = True

    with pytest.raises(AdbTimeout):
        await livre.run({"action": "set-home", "disableFactory": True})

    assert android.home == FACTORY
    assert FACTORY_PACKAGE not in android.disabled
    assert state.load()["disabled"] == []
    assert android.black_screen is False


async def test_next_state_read_repairs_a_partial_home_role(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.factory_takes_priority = True
    android.home = HOME_COMPONENT

    current = await livre.read_state()

    assert current.is_home is False
    assert android.home == FACTORY
    assert state.load()["disabled"] == []


async def test_factory_priority_does_not_disable_when_home_role_did_not_change(
    tmp_path: Path,
) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.factory_takes_priority = True
    android.role_sticks = False

    await expect_error(livre, {"action": "set-home", "disableFactory": True}, "verify_failed")

    assert not any(c.startswith("pm disable") for c in android.log)
    assert state.load()["disabled"] == []
    assert android.home == FACTORY


async def test_state_read_repairs_an_interrupted_home_change(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    saved = state.load()
    saved["disabled"] = [FACTORY_PACKAGE]
    state.save(saved)
    android.disabled.add(FACTORY_PACKAGE)
    android.log.clear()

    current = await livre.read_state()

    assert current.is_home is False
    assert FACTORY_PACKAGE not in android.disabled
    assert state.load()["disabled"] == []
    assert f"pm enable --user 0 {FACTORY_PACKAGE}" in android.log
    assert android.home == FACTORY


async def test_set_home_rejected_by_the_system_changes_nothing(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(
        tmp_path, FakeAndroid(reject_set_home=frozenset({HOME_COMPONENT}))
    )

    await expect_error(livre, {"action": "set-home"}, "set_home_failed")

    assert android.home == FACTORY


async def test_set_home_can_disable_the_factory_launcher_only_after_verifying(
    tmp_path: Path,
) -> None:
    livre, android, state, _ = await installed(tmp_path)

    await livre.run({"action": "set-home", "disableFactory": True})

    set_home = android.index(f"cmd package set-home-activity {HOME_COMPONENT}")
    verify = android.index("cmd package resolve-activity", set_home)
    disable = android.index(f"pm disable-user --user 0 {FACTORY_PACKAGE}")
    assert set_home < verify < disable
    assert state.load()["disabled"] == [FACTORY_PACKAGE]
    assert android.black_screen is False


async def test_a_failed_disable_leaves_the_factory_launcher_enabled(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.fail.add("pm disable-user")

    await expect_error(livre, {"action": "set-home", "disableFactory": True}, "disable_failed")

    assert state.load()["disabled"] == []
    assert FACTORY_PACKAGE not in android.disabled


# --- voltar ao original ----------------------------------------------------------------------


async def test_restore_enables_sets_verifies_and_only_then_uninstalls(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    await livre.run({"action": "set-home", "disableFactory": True})
    await livre.run({"action": "set-apps", "disable": [BLOAT]})
    android.log.clear()

    await livre.run({"action": "restore"})

    enable = android.index(f"pm enable --user 0 {FACTORY_PACKAGE}")
    set_home = android.index(f"cmd package set-home-activity {FACTORY}")
    verify = android.index("cmd package resolve-activity", set_home)
    uninstall = android.index(f"pm uninstall {PACKAGE}")
    assert enable < set_home < verify < uninstall
    assert android.home == FACTORY
    assert android.installed is False
    assert BLOAT not in android.disabled  # o que foi desativado pelo app volta
    assert android.black_screen is False
    assert state.load() == {}


async def test_restore_that_cannot_be_verified_uninstalls_nothing(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    await livre.run({"action": "set-home", "disableFactory": True})
    android.log.clear()
    android.reject_set_home = frozenset({FACTORY})

    await expect_error(livre, {"action": "restore"}, "verify_failed")

    assert not any(c.startswith("pm uninstall") for c in android.log)
    assert android.installed is True
    assert android.black_screen is False


async def test_restore_without_uninstalling_keeps_the_app(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    await livre.run({"action": "set-home"})

    await livre.run({"action": "restore", "uninstall": False})

    assert android.installed is True
    assert android.home == FACTORY


async def test_restore_without_the_stored_original_falls_back_to_the_other_handlers(
    tmp_path: Path,
) -> None:
    livre, android, state, _ = await installed(tmp_path)
    await livre.run({"action": "set-home"})
    state.delete()  # arquivo perdido

    await livre.run({"action": "restore"})

    assert android.home == FACTORY
    assert android.installed is False


# --- a home nova precisa abrir de verdade ----------------------------------------------------


async def test_set_home_refuses_a_launcher_that_does_not_stay_running(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    android.dead.add(PACKAGE)

    await expect_error(
        livre, {"action": "set-home", "disableFactory": True}, "launcher_not_running"
    )

    # Nada foi tocado na tela inicial nem no launcher de fábrica.
    assert not any(c.startswith("cmd package set-home-activity") for c in android.log)
    assert not any(c.startswith("pm disable") for c in android.log)
    assert android.home == FACTORY


async def test_a_home_that_does_not_open_after_set_home_goes_back_to_the_original(
    tmp_path: Path,
) -> None:
    livre, android, _, _ = await installed(tmp_path)
    android.fail_open_when_current_home.add(HOME_COMPONENT)

    await expect_error(
        livre, {"action": "set-home", "disableFactory": True}, "launcher_not_running"
    )

    assert android.home == FACTORY
    assert not any(c.startswith("pm disable") for c in android.log)
    assert f"am start -n {FACTORY}" in android.log
    assert android.black_screen is False


async def test_a_home_that_dies_after_disabling_the_factory_reenables_it(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.die_after_disable = True

    await expect_error(livre, {"action": "set-home", "disableFactory": True}, "verify_failed")

    assert FACTORY_PACKAGE not in android.disabled
    assert android.home == FACTORY
    assert state.load()["disabled"] == []
    assert android.black_screen is False


async def test_restore_does_not_uninstall_when_the_original_does_not_open(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    await livre.run({"action": "set-home"})
    android.dead.add(FACTORY_PACKAGE)
    android.log.clear()

    await expect_error(livre, {"action": "restore"}, "verify_failed")

    assert not any(c.startswith("pm uninstall") for c in android.log)
    assert android.installed is True


async def test_restore_reopens_the_previous_home_when_the_original_activity_fails(
    tmp_path: Path,
) -> None:
    livre, android, _, _ = await installed(tmp_path)
    await livre.run({"action": "set-home"})
    android.fail_open_when_current_home.add(FACTORY)
    android.log.clear()

    await expect_error(livre, {"action": "restore"}, "verify_failed")

    assert not any(c.startswith("pm uninstall") for c in android.log)
    assert android.home == HOME_COMPONENT
    assert (
        f"am start -n {HOME_COMPONENT}"
        in android.log[android.log.index(f"am start -n {FACTORY}") :]
    )
    assert android.installed is True


# --- queda do controle remoto durante a operação ---------------------------------------------


class DroppingAndroid(FakeAndroid):
    """A TV derruba o serviço do controle remoto no meio da troca da Home (como no incidente)."""

    def __init__(self, remote: FakeTvRemote) -> None:
        super().__init__()
        self.remote = remote
        self.dropped = False

    async def shell(self, command: str) -> ShellResult:
        if command.startswith("cmd package set-home-activity") and not self.dropped:
            self.dropped = True
            self.remote.connect_errors = [TvUnreachable("sem resposta")] * 6
            self.remote.drop()
        return await super().shell(command)


async def test_a_remote_service_dropped_during_set_home_is_repaired_without_a_command(
    tmp_path: Path,
) -> None:
    clock = FakeClock()
    remote = FakeTvRemote()
    manager = TvSessionManager(clock, remote)
    ports = [False, True]
    restarts = 0

    async def ports_open() -> bool | None:
        return ports.pop(0) if len(ports) > 1 else ports[0]

    async def restart() -> None:
        nonlocal restarts
        restarts += 1
        remote.connect_errors = []

    transport = FakeTransport()
    envelopes = EnvelopeFactory("pc-casa", EnvelopeGate("pc-casa"), clock)
    watchdog = TvWatchdog(
        clock, manager, ports_open, restart, WatchdogEvents(transport, envelopes, clock)
    )
    android = DroppingAndroid(remote)
    livre = TvLivre(
        android,
        FakeApkSource(tmp_path, None),
        LivreStateFile(tmp_path / "state" / "tv-livre.json"),
        PhotoStaging(clock),
        clock,
        remote_guard=manager,
    )
    await livre.run({"action": "install"})
    await manager.wake()
    assert state_of(manager) is SessionState.HOT

    runner = asyncio.create_task(watchdog.run())
    # O resultado da operação não depende da queda: o `set-home` termina como sempre.
    await livre.run({"action": "set-home"})
    await manager.settle()
    for _ in range(50):
        await asyncio.sleep(0)
        if state_of(manager) is SessionState.HOT and restarts:
            break
    runner.cancel()

    assert android.dropped
    assert restarts == 1
    assert state_of(manager) is SessionState.HOT
    assert remote.keys == []
    assert android._current_home() == HOME_COMPONENT
