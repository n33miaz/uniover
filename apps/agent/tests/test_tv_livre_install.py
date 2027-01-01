"""TV Livre: instalar e atualizar o launcher sem trocar a tela inicial por engano.

Inclui o pacote de TV ao vivo da TCL, conferido em volta da instalação.
"""

from pathlib import Path

import pytest

from uniover_agent.core.tv.livre import (
    HOME_COMPONENT,
    PACKAGE,
    TCL_TV_PACKAGE,
    is_protected_for_disable,
)
from uniover_agent.ports import AdbTimeout
from uniover_agent.ports.tv_livre import LauncherApkError, ShellResult

from .support_livre import (
    FACTORY,
    FakeAndroid,
    expect_error,
    make,
)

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


# --- a home nova precisa abrir de verdade ----------------------------------------------------


async def test_install_reports_a_launcher_that_installs_but_does_not_open(tmp_path: Path) -> None:
    android = FakeAndroid()
    android.dead.add(PACKAGE)
    livre, android, _, _ = make(tmp_path, android)

    await expect_error(livre, {"action": "install"}, "launcher_not_running")

    assert android.home == FACTORY


# --- pacote da TCL em volta da instalação ----------------------------------------------------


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
