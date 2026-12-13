"""TV Livre (núcleo): a ordem segura dos passos, com uma TV Android simulada.

O que importa aqui é a SEQUÊNCIA: o original é identificado sem troca antes de instalar, a home nova
só vale depois de verificada, o launcher de fábrica só é desativado depois disso, e nada é
desinstalado sem a volta confirmada. Cada falha injetada tem de terminar sem tela preta.
"""

import asyncio
import base64
import hashlib
import json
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
    FILES_DIR,
    HOME_COMPONENT,
    PACKAGE,
    TCL_TV_PACKAGE,
    LivreError,
    LivreStateFile,
    PhotoStaging,
    TvLivre,
    is_protected_for_disable,
)
from uniover_agent.core.tv.watchdog_events import WatchdogEvents
from uniover_agent.ports import AdbNotReady, AdbTimeout, TvUnreachable
from uniover_agent.ports.tv_livre import LauncherApkError, ShellResult

from .support_livre import (
    BLOAT,
    FACTORY,
    FACTORY_PACKAGE,
    IME,
    NETFLIX,
    YOUTUBE,
    FakeAndroid,
    FakeApkSource,
    jpeg_bytes,
    noisy_jpeg,
)

CONFIG = json.dumps({"clock": {"size": "large"}, "apps": {"mode": "listed", "items": [NETFLIX]}})


def state_of(manager: TvSessionManager) -> SessionState:
    # Função à parte: o mypy estreita `manager.state` depois de um `assert` e acusaria o próximo.
    return manager.state


def make(
    tmp_path: Path,
    android: FakeAndroid | None = None,
    error: LauncherApkError | None = None,
    *,
    extended: bool = False,
) -> tuple[TvLivre, FakeAndroid, LivreStateFile, FakeApkSource]:
    android = android or FakeAndroid()
    state = LivreStateFile(tmp_path / "state" / "tv-livre.json")
    apk = FakeApkSource(tmp_path, error)
    livre = TvLivre(
        android, apk, state, PhotoStaging(FakeClock()), FakeClock(), extended=lambda: extended
    )
    return livre, android, state, apk


async def expect_error(livre: TvLivre, body: dict[str, object], code: str) -> LivreError:
    with pytest.raises(LivreError) as raised:
        await livre.run(body)
    assert raised.value.code == code
    return raised.value


# --- suporte ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "android", [FakeAndroid(sdk=26), FakeAndroid(leanback=False)], ids=["android-8", "sem-leanback"]
)
async def test_unsupported_tv_reports_it_and_refuses_every_action(
    tmp_path: Path, android: FakeAndroid
) -> None:
    livre, android, _, apk = make(tmp_path, android)

    state = await livre.read_state()
    assert state.supported is False
    assert state.apps == ()

    for action in ("install", "set-home", "restore", "apply", "set-apps", "sleep"):
        error = await expect_error(livre, {"action": action}, "unsupported")
        assert error.rejected is True
    assert android.mutating() == []
    assert apk.fetches == 0


async def test_booting_tv_is_not_recorded_as_incompatible(tmp_path: Path) -> None:
    livre, android, _, apk = make(tmp_path)
    android.fail.add("pm list features")

    with pytest.raises(AdbNotReady):
        await livre.read_state()
    with pytest.raises(AdbNotReady):
        await livre.run({"action": "install"})

    assert android.mutating() == []
    assert apk.fetches == 0


async def test_status_reads_state_and_changes_nothing(tmp_path: Path) -> None:
    livre, android, _, _ = make(tmp_path)

    await livre.run({"action": "status"})
    state = await livre.read_state()

    assert (state.supported, state.installed, state.is_home) == (True, False, False)
    assert {app.package for app in state.apps} == {
        YOUTUBE,
        NETFLIX,
        BLOAT,
        "com.android.tv.settings",
    }
    by_package = {app.package: app for app in state.apps}
    # Atualizado pelo dono (APK em /data) não é "de fábrica"; o que ficou na partição do sistema é.
    assert by_package[YOUTUBE].factory is False
    assert by_package[BLOAT].factory is True
    assert android.mutating() == []


# --- instalar --------------------------------------------------------------------------------


async def test_install_captures_the_current_home_without_changing_it(
    tmp_path: Path,
) -> None:
    livre, android, state, _ = make(tmp_path)

    await livre.run({"action": "install"})

    resolved = android.index("cmd package resolve-activity")
    queried = android.index("cmd package query-activities")
    install = android.index("install")
    opened = android.index(f"am start -n {HOME_COMPONENT}")
    assert resolved < queried < install < opened
    assert not any(command.startswith("cmd package set-home-activity") for command in android.log)
    # O original ficou em disco, para a volta sobreviver a uma queda do agente.
    assert state.load()["factory"] == FACTORY
    # Instalar não torna a home nova o padrão.
    assert android.home == FACTORY
    assert (await livre.read_state()).installed is True
    assert (await livre.read_state()).is_home is False


async def test_install_without_a_current_home_changes_nothing(
    tmp_path: Path,
) -> None:
    android = FakeAndroid()
    android.homes.clear()
    livre, android, _, apk = make(tmp_path, android)

    await expect_error(livre, {"action": "install"}, "no_factory_launcher")

    assert android.installed is False
    assert apk.fetches == 0


async def test_install_does_not_switch_to_another_home_candidate(
    tmp_path: Path,
) -> None:
    other = "com.tcl.launcher/.Main"
    android = FakeAndroid(homes=(FACTORY, other), reject_set_home=frozenset({FACTORY}))
    livre, android, state, _ = make(tmp_path, android)

    await livre.run({"action": "install"})

    assert state.load()["factory"] == FACTORY
    assert android.home == FACTORY


async def test_install_with_a_bad_download_installs_nothing(tmp_path: Path) -> None:
    error = LauncherApkError("apk_hash_mismatch", "não confere")
    livre, android, _, _ = make(tmp_path, error=error)

    with pytest.raises(LauncherApkError) as raised:
        await livre.run({"action": "install"})

    assert raised.value.code == "apk_hash_mismatch"
    assert android.installed is False


async def test_install_over_another_signature_has_a_stable_code(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.fail.add("mismatch")
    livre, android, _, _ = make(tmp_path, android)

    await expect_error(livre, {"action": "install"}, "signature_mismatch")


async def test_install_failure_has_a_stable_code(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.fail.add("install")
    livre, android, _, _ = make(tmp_path, android)

    await expect_error(livre, {"action": "install"}, "install_failed")


async def test_update_as_the_home_needs_no_factory_launcher(tmp_path: Path) -> None:
    # Sem o original guardado (agente reinstalado, outro PC), a Home atual é o próprio TV Livre.
    android = FakeAndroid()
    android.installed = True
    android.home = HOME_COMPONENT
    livre, android, _, apk = make(tmp_path, android)

    await livre.run({"action": "install"})

    assert apk.fetches == 1
    assert "install" in android.log
    assert not any(command.startswith("cmd package query-activities") for command in android.log)
    assert android.home == HOME_COMPONENT


async def test_failed_update_as_the_home_reports_the_real_cause(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.installed = True
    android.home = HOME_COMPONENT
    android.fail.add("install")
    livre, android, _, _ = make(tmp_path, android)

    await expect_error(livre, {"action": "install"}, "install_failed")


async def test_update_as_the_home_does_not_ask_the_tv_whether_it_is_installed(
    tmp_path: Path,
) -> None:
    # Quem diz se há original a capturar é a Home lida da TV, e não a pergunta "está instalado?":
    # essa leitura pode falhar na TV, e a atualização não para no erro do launcher de fábrica.
    android = FakeAndroid()
    android.installed = True
    android.home = HOME_COMPONENT
    android.fail.add("pm path")
    livre, android, _, apk = make(tmp_path, android)

    await livre.run({"action": "install"})

    assert apk.fetches == 1
    assert "install" in android.log
    assert not any(command.startswith("pm path ") for command in android.log)
    assert not any(command.startswith("cmd package query-activities") for command in android.log)
    assert android.home == HOME_COMPONENT


async def test_update_as_the_home_reports_a_bad_download(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.installed = True
    android.home = HOME_COMPONENT
    error = LauncherApkError("apk_unavailable", "o computador não tem o arquivo da instalação")
    livre, android, _, _ = make(tmp_path, android, error=error)

    with pytest.raises(LauncherApkError) as raised:
        await livre.run({"action": "install"})

    assert raised.value.code == "apk_unavailable"
    assert not any(command.startswith("cmd package query-activities") for command in android.log)
    assert android.home == HOME_COMPONENT


async def test_update_as_the_home_reports_a_connection_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    android = FakeAndroid()
    android.installed = True
    android.home = HOME_COMPONENT
    livre, android, _, _ = make(tmp_path, android)

    async def no_answer(_apk: Path) -> ShellResult:
        raise AdbTimeout("a TV demorou demais para responder ao ADB")

    monkeypatch.setattr(android, "install", no_answer)

    with pytest.raises(AdbTimeout):
        await livre.run({"action": "install"})

    assert not any(command.startswith("cmd package query-activities") for command in android.log)
    assert android.home == HOME_COMPONENT


# --- pacote de TV ao vivo da TCL -------------------------------------------------------------


def tcl_android(*, present: bool) -> FakeAndroid:
    android = FakeAndroid()
    android.manufacturer, android.brand = "TCL", "TCL"
    android.tcl_tv_installed = present
    return android


async def test_install_on_tcl_with_the_tv_package_present_does_nothing_more(
    tmp_path: Path,
) -> None:
    livre, android, _, _ = make(tmp_path, tcl_android(present=True))

    await livre.run({"action": "install"})

    assert not any("install-existing" in command for command in android.log)
    assert livre.take_notice() is None


async def test_install_on_tcl_restores_the_missing_tv_package_and_warns(tmp_path: Path) -> None:
    livre, android, _, _ = make(tmp_path, tcl_android(present=False))

    await livre.run({"action": "install"})

    assert f"cmd package install-existing {TCL_TV_PACKAGE}" in android.log
    assert android.tcl_tv_installed is True
    notice = livre.take_notice()
    assert notice is not None
    assert TCL_TV_PACKAGE in notice
    assert livre.take_notice() is None  # o aviso é lido uma vez


async def test_install_on_tcl_survives_a_failed_restore_and_warns(tmp_path: Path) -> None:
    android = tcl_android(present=False)
    android.fail.add("install-existing")
    livre, android, _, _ = make(tmp_path, android)

    await livre.run({"action": "install"})  # não levanta: o TV Livre já foi instalado

    assert android.installed is True
    notice = livre.take_notice()
    assert notice is not None
    assert "não consegui restaurá-lo" in notice


async def test_install_on_other_brands_never_touches_the_tcl_package(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.tcl_tv_installed = False
    livre, android, _, _ = make(tmp_path, android)

    await livre.run({"action": "install"})

    assert not any(TCL_TV_PACKAGE in command for command in android.log)
    assert livre.take_notice() is None


# --- aplicar a configuração ------------------------------------------------------------------


async def installed(
    tmp_path: Path, android: FakeAndroid | None = None, *, extended: bool = False
) -> tuple[TvLivre, FakeAndroid, LivreStateFile, FakeApkSource]:
    livre, android, state, apk = make(tmp_path, android, extended=extended)
    await livre.run({"action": "install"})
    android.log.clear()
    return livre, android, state, apk


async def test_apply_pushes_a_temporary_file_then_renames_it(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)

    await livre.run({"action": "apply", "revision": 7, "configJson": CONFIG})

    tmp_push = android.index(f"push {FILES_DIR}/config.json.tmp")
    rename = android.index(f"mv -f {FILES_DIR}/config.json.tmp {FILES_DIR}/config.json")
    assert tmp_push < rename
    written = json.loads(android.files[f"{FILES_DIR}/config.json"])
    assert written["schema"] == 1
    assert written["revision"] == 7
    assert written["apps"] == {"mode": "listed", "items": [NETFLIX]}
    # A pré-visualização: o app é aberto para redesenhar com a configuração nova.
    assert f"am start -n {HOME_COMPONENT}" in android.log[-2:]


async def test_apply_keeps_the_movie_when_another_app_is_in_front(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path, extended=True)
    android.foreground = NETFLIX

    await livre.run({"action": "apply", "revision": 7, "configJson": CONFIG})

    assert f"{FILES_DIR}/config.json" in android.files
    assert f"am start -n {HOME_COMPONENT}" not in android.log
    assert livre.take_apply_deferred() is True
    assert livre.take_apply_deferred() is False


@pytest.mark.parametrize("foreground", [None, PACKAGE, FACTORY_PACKAGE])
async def test_apply_opens_the_home_when_it_is_in_front_or_nobody_knows(
    tmp_path: Path, foreground: str | None
) -> None:
    livre, android, _, _ = await installed(tmp_path, extended=True)
    android.foreground = foreground

    await livre.run({"action": "apply", "revision": 7, "configJson": CONFIG})

    assert f"am start -n {HOME_COMPONENT}" in android.log[-2:]
    assert livre.take_apply_deferred() is False


async def test_apply_never_reads_the_front_app_for_an_api_that_does_not_know_it(
    tmp_path: Path,
) -> None:
    livre, android, _, _ = await installed(tmp_path, extended=False)
    android.foreground = NETFLIX

    await livre.run({"action": "apply", "revision": 7, "configJson": CONFIG})

    assert f"am start -n {HOME_COMPONENT}" in android.log[-2:]
    assert not any(command.startswith("dumpsys activity") for command in android.log)


async def test_apply_rejects_an_invalid_config_before_touching_the_tv(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)

    bad = json.dumps({"apps": {"items": ["rm -rf /"]}})
    await expect_error(
        livre, {"action": "apply", "revision": 1, "configJson": bad}, "invalid_config"
    )
    await expect_error(
        livre, {"action": "apply", "revision": 1, "configJson": "{"}, "invalid_config"
    )

    assert android.mutating() == []


async def test_apply_requires_the_launcher_to_be_installed(tmp_path: Path) -> None:
    livre, android, _, _ = make(tmp_path)

    await expect_error(
        livre, {"action": "apply", "revision": 1, "configJson": CONFIG}, "not_installed"
    )

    assert android.mutating() == []


async def test_apply_sends_the_staged_photo_before_the_config(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    photo = jpeg_bytes()
    await stage(livre, "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1", photo)
    config = json.dumps({"wallpaper": {"type": "photo", "colors": ["#112233"]}})

    await livre.run(
        {
            "action": "apply",
            "revision": 2,
            "configJson": config,
            "photoId": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1",
        }
    )

    assert android.index(f"push {FILES_DIR}/wallpaper.jpg.tmp") < android.index(
        f"push {FILES_DIR}/config.json.tmp"
    )
    assert android.files[f"{FILES_DIR}/wallpaper.jpg"] == photo
    assert (
        json.loads(android.files[f"{FILES_DIR}/config.json"])["wallpaper"]["photo"]
        == "wallpaper.jpg"
    )


async def test_apply_with_an_unknown_photo_id_asks_for_it_again(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)

    error = await expect_error(
        livre,
        {
            "action": "apply",
            "revision": 1,
            "configJson": CONFIG,
            "photoId": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1",
        },
        "photo_missing",
    )

    assert error.rejected is True
    assert android.mutating() == []


async def test_apply_falls_back_to_the_broadcast_when_the_app_folder_is_missing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    livre, android, _, _ = await installed(tmp_path)
    android.files_dir = False

    original = android.shell

    async def shell(command: str) -> ShellResult:
        result = await original(command)
        android.files_dir = False
        return result

    monkeypatch.setattr(android, "shell", shell)

    await livre.run({"action": "apply", "revision": 3, "configJson": CONFIG})

    assert any(
        c.startswith("am broadcast -n br.uniover.launcher/.ConfigReceiver") for c in android.log
    )
    assert not any(c.startswith("push") for c in android.log)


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


# --- desativar e reativar apps ---------------------------------------------------------------


async def test_disable_records_the_package_before_disabling_and_enable_forgets_it(
    tmp_path: Path,
) -> None:
    livre, android, state, _ = await installed(tmp_path)

    await livre.run({"action": "set-apps", "disable": [BLOAT]})
    assert BLOAT in android.disabled
    assert state.load()["disabled"] == [BLOAT]
    assert (await livre.read_state()).disabled_packages == (BLOAT,)

    await livre.run({"action": "set-apps", "enable": [BLOAT]})
    assert BLOAT not in android.disabled
    assert state.load()["disabled"] == []


@pytest.mark.parametrize(
    "package",
    [
        PACKAGE,  # a nossa home
        FACTORY_PACKAGE,  # o launcher de fábrica (só sai pelo caminho verificado)
        IME,  # o teclado em uso
        "com.google.android.tv.remote.service",
        "com.android.tv.settings",
        "com.google.android.gms",
        "com.android.providers.media",
        "com.android.bluetooth",
        "com.example.remote.app",
    ],
)
async def test_protected_packages_are_never_disabled(tmp_path: Path, package: str) -> None:
    livre, android, _, _ = await installed(tmp_path)

    error = await expect_error(
        livre, {"action": "set-apps", "disable": [package]}, "protected_package"
    )

    assert error.rejected is True
    assert not any(c.startswith("pm disable") for c in android.log)


async def test_a_vendor_app_that_the_cleanup_would_keep_can_still_be_disabled(
    tmp_path: Path,
) -> None:
    # `is_protected` do fechamento de apps protege tudo que não é "app de uso": aqui não vale.
    assert is_protected_for_disable(BLOAT, frozenset()) is False
    assert is_protected_for_disable("com.tcl.suspension", frozenset()) is False


async def test_set_apps_rejects_an_invalid_package_name(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)

    await expect_error(livre, {"action": "set-apps", "disable": ["x; reboot"]}, "invalid_package")

    assert android.mutating() == []


async def test_a_failed_disable_is_forgotten(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.fail.add("pm disable-user")

    await expect_error(livre, {"action": "set-apps", "disable": [BLOAT]}, "disable_failed")

    assert state.load()["disabled"] == []


# --- nível do launcher e atualização ---------------------------------------------------------


@pytest.mark.parametrize(("answer", "expected"), [(2, 2), (7, 7), (None, 1)])
async def test_the_state_tells_the_launcher_level_and_an_old_launcher_is_level_one(
    tmp_path: Path, answer: int | None, expected: int
) -> None:
    android = FakeAndroid()
    android.level = answer
    livre, android, _, _ = await installed(tmp_path, android)

    assert (await livre.read_state()).launcher_level == expected


async def test_there_is_no_level_without_the_launcher_or_when_the_adb_fails(
    tmp_path: Path,
) -> None:
    livre, _, _, _ = make(tmp_path)
    assert (await livre.read_state()).launcher_level is None

    android = FakeAndroid()
    livre, android, _, _ = await installed(tmp_path / "other", android)
    android.fail.add("action.QUERY")
    assert (await livre.read_state()).launcher_level is None


async def test_updating_keeps_the_launcher_as_the_home(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)
    await livre.run({"action": "set-home"})
    assert android.home == HOME_COMPONENT

    # O sistema solta o papel ao trocar o app por cima.
    original_install = android.install

    async def install_and_lose_home(apk: Path) -> ShellResult:
        result = await original_install(apk)
        android.home = FACTORY
        return result

    android.install = install_and_lose_home  # type: ignore[method-assign]
    await livre.run({"action": "install"})

    assert android.home == HOME_COMPONENT


# --- Modo Dormir -----------------------------------------------------------------------------


async def test_sleep_opens_the_sleep_activity(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)

    await livre.run({"action": "sleep"})

    assert android.log[-1] == f"am start -n {PACKAGE}/.SleepActivity"


async def test_sleep_carries_the_time_in_the_request(tmp_path: Path) -> None:
    livre, android, _, _ = await installed(tmp_path)

    await livre.run({"action": "sleep", "minutes": 45})
    assert (
        android.log[-1]
        == f"am start -n {PACKAGE}/.SleepActivity --ei {PACKAGE}.extra.MAX_MINUTES 45"
    )

    await livre.run({"action": "sleep", "minutes": 0})
    assert android.log[-1].endswith("--ei br.uniover.launcher.extra.MAX_MINUTES 0")


@pytest.mark.parametrize("minutes", [-1, 721, 1.5, "30", True])
async def test_sleep_refuses_a_time_outside_the_contract(tmp_path: Path, minutes: object) -> None:
    livre, android, _, _ = await installed(tmp_path)

    error = await expect_error(livre, {"action": "sleep", "minutes": minutes}, "invalid_minutes")

    assert error.rejected is True
    assert not any(command.startswith("am start") for command in android.log)


async def test_sleep_without_the_launcher_installs_it_and_then_sleeps(tmp_path: Path) -> None:
    # O Modo Dormir nunca some: sem o launcher na TV (um PC novo, uma TV restaurada), o próprio
    # pedido instala o TV Livre (sem trocar a tela inicial) e abre a tela preta.
    livre, android, state, apk = make(tmp_path)

    await livre.run({"action": "sleep", "minutes": 30})

    assert apk.fetches == 1
    assert android.installed is True
    assert android.index("install") < android.index(f"am start -n {PACKAGE}/.SleepActivity")
    assert android.log[-1] == (
        f"am start -n {PACKAGE}/.SleepActivity --ei {PACKAGE}.extra.MAX_MINUTES 30"
    )
    # Instalar para dormir não troca a tela inicial, e a volta ao original fica guardada.
    assert android.home == FACTORY
    assert state.load()["factory"] == FACTORY


async def test_sleep_with_the_launcher_does_not_download_it_again(tmp_path: Path) -> None:
    livre, _, _, apk = await installed(tmp_path)
    fetches = apk.fetches

    await livre.run({"action": "sleep"})

    assert apk.fetches == fetches


async def test_sleep_that_cannot_install_reports_why_and_opens_nothing(tmp_path: Path) -> None:
    error = LauncherApkError("apk_unavailable", "sem publicação")
    livre, android, _, _ = make(tmp_path, error=error)

    with pytest.raises(LauncherApkError) as raised:
        await livre.run({"action": "sleep"})

    assert raised.value.code == "apk_unavailable"
    assert android.installed is False
    assert not any(command.startswith("am start") for command in android.log)


async def test_sleep_arms_the_remote_guard_only_when_it_installs(tmp_path: Path) -> None:
    class Guard:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def expect_remote_drop(self) -> None:
            self.calls.append("expect")

        def settle_remote_drop(self) -> None:
            self.calls.append("settle")

    guard = Guard()
    livre = TvLivre(
        FakeAndroid(),
        FakeApkSource(tmp_path, None),
        LivreStateFile(tmp_path / "state" / "tv-livre.json"),
        PhotoStaging(FakeClock()),
        FakeClock(),
        remote_guard=guard,
    )
    await livre.run({"action": "sleep"})
    assert guard.calls == ["expect", "settle"]
    await livre.run({"action": "sleep"})
    assert guard.calls == ["expect", "settle"]  # já instalado: só abre a tela preta


async def test_unknown_action_is_rejected(tmp_path: Path) -> None:
    livre, _, _, _ = make(tmp_path)

    await expect_error(livre, {"action": "format"}, "unknown_action")


# --- auditoria -------------------------------------------------------------------------------


async def test_audit_keeps_the_latest_entries_in_the_state_file(tmp_path: Path) -> None:
    livre, _, state, _ = make(tmp_path)

    for _ in range(60):
        livre.audit("status", "ok")
    livre.audit("restore", "verify_failed")

    audit = state.load()["audit"]
    assert len(audit) == 50
    assert audit[-1]["action"] == "restore"
    assert audit[-1]["result"] == "verify_failed"


# --- foto ------------------------------------------------------------------------------------


async def stage(livre: TvLivre, photo_id: str, photo: bytes, chunk: int = 60) -> None:

    digest = hashlib.sha256(photo).hexdigest()
    parts = [photo[i : i + chunk] for i in range(0, len(photo), chunk)]
    for index, part in enumerate(parts):
        await livre._photos.add(
            photo_id, index, len(parts), digest, base64.b64encode(part).decode()
        )


async def test_photo_pieces_are_joined_in_any_order_and_checked(tmp_path: Path) -> None:

    clock = FakeClock()
    staging = PhotoStaging(clock)
    photo = jpeg_bytes(64, 48)
    digest = hashlib.sha256(photo).hexdigest()
    pieces = [photo[:100], photo[100:]]

    await staging.add("p", 1, 2, digest, base64.b64encode(pieces[1]).decode())
    assert staging.take("p") is None
    await staging.add("p", 0, 2, digest, base64.b64encode(pieces[0]).decode())

    assert staging.take("p") == photo
    assert staging.take("outra") is None
    clock.advance(601)
    assert staging.take("p") is None


@pytest.mark.parametrize(
    "mutate",
    ["hash", "not-jpeg", "base64", "too-big"],
)
async def test_a_bad_photo_is_refused(mutate: str) -> None:

    staging = PhotoStaging(FakeClock())
    photo = jpeg_bytes()
    digest = hashlib.sha256(photo).hexdigest()
    data = base64.b64encode(photo).decode()
    if mutate == "hash":
        digest = "0" * 64
    elif mutate == "not-jpeg":
        photo = b"GIF89a" + b"y" * 50
        digest = hashlib.sha256(photo).hexdigest()
        data = base64.b64encode(photo).decode()
    elif mutate == "base64":
        data = "@@@@"
    else:
        photo = noisy_jpeg()
        digest = hashlib.sha256(photo).hexdigest()
        data = base64.b64encode(photo).decode()

    with pytest.raises(LivreError) as raised:
        await staging.add("p", 0, 1, digest, data)

    assert raised.value.code == "invalid_photo"
    assert staging.take("p") is None


async def test_a_new_photo_replaces_the_old_one() -> None:

    staging = PhotoStaging(FakeClock())
    first = jpeg_bytes(8, 8)
    second = jpeg_bytes(16, 16)
    for photo_id, photo in (("one", first), ("two", second)):
        await staging.add(
            photo_id, 0, 1, hashlib.sha256(photo).hexdigest(), base64.b64encode(photo).decode()
        )

    assert staging.take("one") is None
    assert staging.take("two") == second


# --- estado em disco -------------------------------------------------------------------------


def test_state_file_survives_a_corrupt_file(tmp_path: Path) -> None:
    path = tmp_path / "s.json"
    path.write_text("{ não é json", encoding="utf-8")
    state = LivreStateFile(path)

    assert state.load() == {}
    state.save({"factory": FACTORY})
    assert state.load() == {"factory": FACTORY}
    state.delete()
    assert state.load() == {}


# --- a TV que imprime ruído antes de cada resposta -------------------------------------------


async def test_the_whole_flow_works_with_noise_before_every_answer(tmp_path: Path) -> None:
    livre, android, state, _ = make(tmp_path, FakeAndroid(noise=True))

    assert (await livre.read_state()).supported is True
    await livre.run({"action": "install"})
    await livre.run({"action": "set-home", "disableFactory": True})
    await expect_error(livre, {"action": "set-apps", "disable": [IME]}, "protected_package")
    await livre.run({"action": "restore"})

    assert state.load() == {}
    assert android.home == FACTORY
    assert android.black_screen is False


# --- a home nova precisa abrir de verdade ----------------------------------------------------


async def test_install_reports_a_launcher_that_installs_but_does_not_open(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.dead.add(PACKAGE)
    livre, android, _, _ = make(tmp_path, android)

    await expect_error(livre, {"action": "install"}, "launcher_not_running")

    assert android.home == FACTORY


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


@pytest.mark.parametrize(
    "broken",
    ["truncated", "garbage-after-header", "huge-side"],
)
async def test_a_jpeg_that_does_not_decode_is_refused(broken: str) -> None:
    photo = jpeg_bytes(64, 48)
    if broken == "truncated":
        photo = photo[: len(photo) // 2]
    elif broken == "garbage-after-header":
        photo = photo[:20] + bytes(len(photo) - 20)
    else:
        photo = jpeg_bytes(4097, 8)
    staging = PhotoStaging(FakeClock())

    with pytest.raises(LivreError) as raised:
        await staging.add(
            "p", 0, 1, hashlib.sha256(photo).hexdigest(), base64.b64encode(photo).decode()
        )

    assert raised.value.code == "invalid_photo"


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


async def test_a_livre_action_that_fails_still_settles_the_remote_guard(tmp_path: Path) -> None:
    class Guard:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def expect_remote_drop(self) -> None:
            self.calls.append("expect")

        def settle_remote_drop(self) -> None:
            self.calls.append("settle")

    guard = Guard()
    android = FakeAndroid(sdk=26)
    livre = TvLivre(
        android,
        FakeApkSource(tmp_path, None),
        LivreStateFile(tmp_path / "state" / "tv-livre.json"),
        PhotoStaging(FakeClock()),
        FakeClock(),
        remote_guard=guard,
    )
    await expect_error(livre, {"action": "install"}, "unsupported")
    await livre.run({"action": "status"})
    assert guard.calls == ["expect", "settle"]  # `status` só lê o suporte: não arma nada


async def test_tcl_package_is_checked_before_the_launcher_install(tmp_path: Path) -> None:
    android = tcl_android(present=False)
    livre, android, _, _ = make(tmp_path, android)

    await livre.run({"action": "install"})

    restore = android.log.index(f"cmd package install-existing {TCL_TV_PACKAGE}")
    assert "install" not in android.log[:restore]
    assert android.log.index("install") > restore


async def test_tcl_package_failure_does_not_block_the_launcher_install(tmp_path: Path) -> None:
    android = tcl_android(present=False)
    android.fail.add("install-existing")
    livre, android, _, _ = make(tmp_path, android)

    await livre.run({"action": "install"})

    assert android.installed is True


def test_the_tcl_tv_package_is_never_disabled() -> None:
    assert is_protected_for_disable(TCL_TV_PACKAGE, frozenset()) is True
