"""TV Livre (núcleo): a ordem segura dos passos, com uma TV Android simulada.

O que importa aqui é a SEQUÊNCIA: o original é identificado sem troca antes de instalar, a home nova
só vale depois de verificada, o launcher de fábrica só é desativado depois disso, e nada é
desinstalado sem a volta confirmada. Cada falha injetada tem de terminar sem tela preta.
"""

import base64
import hashlib
import json
from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.tv.livre import (
    FILES_DIR,
    HOME_COMPONENT,
    PACKAGE,
    LivreError,
    LivreStateFile,
    PhotoStaging,
    TvLivre,
    is_protected_for_disable,
)
from uniover_agent.ports import AdbNotReady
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
    expect_error,
    installed,
    jpeg_bytes,
    make,
    noisy_jpeg,
)

CONFIG = json.dumps({"clock": {"size": "large"}, "apps": {"mode": "listed", "items": [NETFLIX]}})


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


# --- aplicar a configuração ------------------------------------------------------------------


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


@pytest.mark.parametrize(
    "query", ["query-activities", "default_input_method", "enabled_accessibility_services"]
)
async def test_nothing_is_disabled_when_what_the_tv_uses_cannot_be_read(
    tmp_path: Path, query: str
) -> None:
    livre, android, state, _ = await installed(tmp_path)
    android.fail.add(query)

    await expect_error(livre, {"action": "set-apps", "disable": [BLOAT]}, "livre_failed")

    assert not any(c.startswith("pm disable") for c in android.log)
    assert BLOAT not in state.load().get("disabled", [])


async def test_a_failed_second_disable_keeps_the_app_restorable(tmp_path: Path) -> None:
    livre, android, state, _ = await installed(tmp_path)
    await livre.run({"action": "set-apps", "disable": [BLOAT]})
    android.fail.add("pm disable-user")

    await expect_error(livre, {"action": "set-apps", "disable": [BLOAT]}, "disable_failed")

    assert state.load()["disabled"] == [BLOAT]
    android.fail.clear()
    await livre.run({"action": "restore"})
    assert BLOAT not in android.disabled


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
