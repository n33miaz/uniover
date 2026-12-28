"""Chave do ADB: cópia por resumo, troca no meio da conexão, processos ao mesmo tempo e formatos."""

import threading
from collections.abc import Sequence
from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER, VERIFIED, key_fingerprint
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.ports import AdbUnauthorized, user_initiated_adb

from .support_adb import CONNECT, GET_STATE, FakeAdbRunner
from .test_tv_adb_permission import (
    DEVICE,
    FRESH,
    KEY,
    MAC,
    PAIRING,
    PUT_TIMEOUT,
    UNAUTHORIZED,
    Home,
    fake_key,
    instant,
    runner_with,
    watched,
)


@pytest.fixture
def home(tmp_path: Path) -> Home:
    house = Home(tmp_path)
    house.write_key()
    return house


# --- a chave: cópia por resumo, nunca trocada por outra, nunca meio gravada -----------------------


def test_each_key_is_backed_up_under_its_own_fingerprint(home: Home) -> None:
    home.verify()
    fingerprint = key_fingerprint(KEY)
    assert fingerprint is not None
    assert (home.backup / fingerprint / "adbkey").read_bytes() == KEY
    assert not (home.state / "adb-authorization.json").read_bytes().count(b"chave-de-teste")


def test_a_second_key_keeps_the_first_backup(home: Home) -> None:
    keys = home.keys()
    first = keys.fingerprint()
    assert first is not None and keys.back_up(first)
    home.write_key(fake_key("outra"))
    second = keys.fingerprint()
    assert second is not None and second != first and keys.back_up(second)
    assert set(keys.backups()) == {first, second}
    assert (home.backup / first / "adbkey").read_bytes() == KEY


def test_a_valid_but_different_key_is_never_overwritten_and_closes_the_door(home: Home) -> None:
    home.verify()
    home.write_key(fake_key("do-usuario"))
    authorization = home.authorization()
    assert authorization.keys.restore_if_missing(authorization.record.fingerprint) is False
    assert (home.android / "adbkey").read_bytes() == fake_key("do-usuario")
    assert not authorization.verified_for(MAC)


def test_a_truncated_key_is_set_aside_and_the_valid_backup_comes_back(home: Home) -> None:
    home.verify()
    (home.android / "adbkey").write_bytes(b"-----BEGIN PRIVATE KEY-----\nabc")  # sem o fim
    authorization = home.authorization()
    authorization.prepare()
    assert (home.android / "adbkey").read_bytes() == KEY
    assert (home.android / "adbkey.invalido").exists()


def test_a_tampered_backup_is_ignored_instead_of_restored(home: Home) -> None:
    home.verify()
    fingerprint = key_fingerprint(KEY)
    assert fingerprint is not None
    (home.backup / fingerprint / "adbkey").write_bytes(fake_key("adulterada"))
    (home.android / "adbkey").unlink()
    keys = home.keys()
    assert keys.backups() == []
    assert keys.restore_if_missing(fingerprint) is False
    assert not (home.android / "adbkey").exists()


def test_a_half_written_backup_is_never_taken_for_a_good_one(home: Home) -> None:
    fingerprint = key_fingerprint(KEY)
    assert fingerprint is not None
    broken = home.backup / fingerprint
    broken.mkdir(parents=True)
    (broken / "adbkey").write_bytes(KEY[:40])
    keys = home.keys()
    assert keys.backups() == []
    assert keys.back_up(fingerprint)  # a boa substitui a que não conferia
    assert keys.backups() == [fingerprint]


async def test_a_missing_key_comes_back_before_any_adb_call(home: Home) -> None:
    home.verify()
    (home.android / "adbkey").unlink()
    present: list[bool] = []

    class Watching(FakeAdbRunner):
        async def __call__(self, argv: Sequence[str], seconds: float) -> AdbOutput:
            present.append((home.android / "adbkey").exists())
            return await super().__call__(argv, seconds)

    runner = Watching({CONNECT: FRESH, GET_STATE: DEVICE})
    await home.adb(runner).connect()
    # Sem isto o `adb` geraria uma chave nova e a TV perguntaria tudo de novo.
    assert present == [True, True]
    assert (home.android / "adbkey").read_bytes() == KEY


async def test_a_key_swapped_during_the_handshake_is_not_recorded_or_backed_up(home: Home) -> None:
    def swap() -> AdbOutput:
        home.write_key(fake_key("android-studio"))  # o Android Studio troca o `adbkey` no meio
        return FRESH

    runner = runner_with(connect=swap)
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert home.authorization().record.state == ""
    assert home.keys().backups() == []  # nem a nova nem a velha foram guardadas em nome errado
    assert PUT_TIMEOUT not in runner.calls


async def test_a_key_swapped_while_waiting_for_the_accept_is_not_recorded(home: Home) -> None:
    def swap_then_device() -> AdbOutput:
        home.write_key(fake_key("android-studio"))
        return DEVICE

    runner = runner_with(connect=FRESH, state=[UNAUTHORIZED, swap_then_device])
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    assert home.authorization().record.state != VERIFIED
    assert home.authorization().record.state == NEEDS_USER
    assert PUT_TIMEOUT not in runner.calls
    assert home.keys().backups() == []


# --- cópias da chave com vários processos ao mesmo tempo -----------------------------------------


def test_two_processes_backing_up_the_same_key_never_corrupt_or_delete_the_copy(
    home: Home,
) -> None:
    fingerprint = key_fingerprint(KEY)
    assert fingerprint is not None
    results: list[bool] = []
    errors: list[BaseException] = []

    def work() -> None:
        try:
            for _ in range(20):
                results.append(home.keys().back_up(fingerprint))
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=work) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    assert home.keys().backups() == [fingerprint]
    assert (home.backup / fingerprint / "adbkey").read_bytes() == KEY
    assert results.count(True) >= 1


def test_an_existing_valid_backup_is_never_replaced_or_deleted(home: Home) -> None:
    keys = home.keys()
    fingerprint = keys.fingerprint()
    assert fingerprint is not None and keys.back_up(fingerprint)
    inode_before = (home.backup / fingerprint / "adbkey").stat().st_mtime_ns
    assert keys.back_up(fingerprint) is False
    assert (home.backup / fingerprint / "adbkey").stat().st_mtime_ns == inode_before
    assert not [entry for entry in home.backup.iterdir() if entry.name.startswith(".novo")]


def test_a_broken_backup_is_moved_aside_not_deleted_when_a_good_one_takes_its_place(
    home: Home,
) -> None:
    fingerprint = key_fingerprint(KEY)
    assert fingerprint is not None
    broken = home.backup / fingerprint
    broken.mkdir(parents=True)
    (broken / "adbkey").write_bytes(KEY[:40])
    assert home.keys().back_up(fingerprint)
    assert home.keys().backups() == [fingerprint]
    assert [entry for entry in home.backup.iterdir() if entry.name.startswith(".ruim")]


# --- formatos de chave: só a truncada se troca; o resto é do usuário -----------------------------


def test_a_key_with_a_byte_order_mark_is_still_a_valid_key(home: Home) -> None:
    home.write_key(bytes([0xEF, 0xBB, 0xBF]) + KEY)
    assert home.keys().fingerprint() is not None
    authorization = home.authorization()
    authorization.prepare()
    assert (home.android / "adbkey").read_bytes().startswith(bytes([0xEF, 0xBB, 0xBF]))
    assert not (home.android / "adbkey.invalido").exists()


def test_a_key_in_an_unknown_format_is_left_alone_and_nothing_is_recorded(home: Home) -> None:
    home.verify()  # há cópia boa da chave antiga...
    home.write_key(b"ssh-rsa AAAAB3NzaC1yc2E formato-que-nao-e-nosso")
    authorization = home.authorization()
    authorization.prepare()  # ...mas a do usuário, de formato estranho, não é trocada
    assert (home.android / "adbkey").read_bytes().startswith(b"ssh-rsa")
    assert not (home.android / "adbkey.invalido").exists()
    assert authorization.snapshot_key() is None
    assert not authorization.mark_verified(None, MAC)
