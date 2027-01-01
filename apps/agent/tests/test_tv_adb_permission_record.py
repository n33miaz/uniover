"""O registro da permissão do ADB: o arquivo de estado, a cópia da chave e o MAC anotado.

Cobre o arquivo corrompido, a gravação que falha, a escrita de outro processo e o que uma permissão
nova herda da anterior. As peças de mentira vêm de `test_tv_adb_permission.py`.
"""

import os
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.adb_authorization import (
    MAX_TIMEOUT_ATTEMPTS,
    NEEDS_USER,
    VERIFIED,
    key_fingerprint,
)

from .test_tv_adb_permission import (
    KEY,
    MAC,
    OTHER_MAC,
    SERIAL,
    Home,
)


@pytest.fixture
def home(tmp_path: Path) -> Home:
    house = Home(tmp_path)
    house.write_key()
    return house


def test_the_record_survives_a_restart(home: Home) -> None:
    first = home.verify()
    first.mark_timeout_disabled()
    again = home.authorization()
    assert again.verified_for(MAC)
    assert again.record.timeout_disabled
    assert not again.timeout_step_pending()


def test_a_grant_after_a_reset_does_not_inherit_the_timeout_done_before_it(home: Home) -> None:
    first = home.verify()
    first.mark_timeout_disabled()
    first.note_timeout_attempt()
    first.mark_needs_permission()  # reset de fábrica: a TV voltou ao padrão de 7 dias
    again = home.authorization()
    assert again.record.timeout_disabled  # o registro velho ainda diz "desligado"...
    assert again.mark_granted(again.snapshot_key(), MAC)
    record = home.authorization().record
    assert not record.timeout_disabled  # ...mas a permissão nova começa do zero
    assert record.timeout_attempts == 0
    assert home.authorization().timeout_step_pending()


def test_granted_to_verified_keeps_the_timeout_done_for_the_same_grant(home: Home) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    authorization.mark_timeout_disabled()
    assert authorization.mark_verified(authorization.snapshot_key(), MAC)
    assert home.authorization().record.timeout_disabled


@pytest.mark.parametrize(
    "text",
    [
        '{"state": "verified", "timeout_attempts": 1e400}',
        '{"state": "verified", "timeout_attempts": Infinity}',
        '{"state": "verified", "granted_at": 1e999, "last_handshake_at": NaN}',
        '{"state": "verified", "timeout_attempts": "muitas"}',
        "[1, 2, 3]",
        "isto não é json",
    ],
)
def test_a_corrupted_state_file_starts_clean_instead_of_stopping_the_agent(
    home: Home, text: str
) -> None:
    home.state.mkdir(parents=True)
    (home.state / "adb-authorization.json").write_text(text, encoding="utf-8")
    authorization = home.authorization()  # não levanta
    assert authorization.record.timeout_attempts <= MAX_TIMEOUT_ATTEMPTS
    assert not authorization.verified_for(MAC) or authorization.record.state == VERIFIED


def test_each_save_uses_its_own_temporary_file(home: Home) -> None:
    authorization = home.authorization()
    for _ in range(5):
        authorization.note_timeout_attempt()
    assert [p.name for p in home.state.iterdir()] == ["adb-authorization.json"]


def test_a_restored_key_without_a_public_part_does_not_keep_the_old_one(home: Home) -> None:
    home.verify()
    fingerprint = key_fingerprint(KEY)
    assert fingerprint is not None
    (home.backup / fingerprint / "adbkey.pub").unlink()  # cópia sem o `.pub`
    (home.android / "adbkey").unlink()
    (home.android / "adbkey.pub").write_bytes(b"pub de outra chave\n")
    assert home.keys().restore_if_missing(fingerprint)
    assert (home.android / "adbkey").read_bytes() == KEY
    assert not (home.android / "adbkey.pub").exists()


def test_a_record_written_by_another_process_is_reloaded_before_use(home: Home) -> None:
    agent = home.verify(settled=True)
    assert agent.verified_for(MAC)
    other = home.authorization()  # o `tv-volume`: outra cópia em memória do mesmo arquivo
    other.mark_needs_permission()
    assert not agent.verified_for(MAC)  # o agente relê e não segue conectando sozinho
    assert not agent.keeps_channel(MAC)
    assert agent.record.state == NEEDS_USER


def test_a_pending_needs_user_wins_over_a_verified_another_process_wrote(
    home: Home, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    agent = home.verify(settled=True)

    def broken(*args: Any, **kwargs: Any) -> None:
        raise OSError("sem disco")

    with monkeypatch.context() as patch:
        patch.setattr("uniover_agent.adapters.adb_authorization.os.replace", broken)
        agent.mark_needs_permission()  # a TV pediu o aviso de novo; só na memória do agente
    assert agent.record.state == NEEDS_USER
    other = home.authorization()  # o `tv-volume` parte do `verified` que estava em disco
    other.note_serial(SERIAL)
    with caplog.at_level("WARNING"):
        assert agent.record.state == NEEDS_USER  # a mais restritiva vence
    assert not agent.verified_for(MAC)
    assert any("reaplicada" in r.getMessage() for r in caplog.records)
    assert home.authorization().record.state == NEEDS_USER  # e agora também está no disco


def test_any_other_pending_change_is_discarded_with_a_warning(
    home: Home, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    agent = home.verify()

    def broken(*args: Any, **kwargs: Any) -> None:
        raise OSError("sem disco")

    with monkeypatch.context() as patch:
        patch.setattr("uniover_agent.adapters.adb_authorization.os.replace", broken)
        agent.note_serial("SO-NA-MEMORIA")
    home.authorization().mark_timeout_disabled()  # outro processo grava
    with caplog.at_level("WARNING"):
        assert agent.record.serial == ""  # a releitura vale
    assert any("descartada" in r.getMessage() for r in caplog.records)


def test_a_failed_swap_leaves_no_tmp_file_behind(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = home.verify()

    def broken(*args: Any, **kwargs: Any) -> None:
        raise OSError("sem disco")

    monkeypatch.setattr("uniover_agent.adapters.adb_authorization.os.replace", broken)
    agent.note_serial(SERIAL)
    assert list(home.state.glob("*.tmp")) == []


async def test_the_swap_retries_inside_the_event_loop_without_sleeping(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = home.verify()
    real = os.replace
    failures = [PermissionError("em uso"), PermissionError("em uso")]

    def flaky(source: Any, target: Any) -> None:
        if failures:
            raise failures.pop()
        real(source, target)

    def no_sleep(seconds: float) -> None:
        raise AssertionError("dormiu dentro do laço de eventos")

    monkeypatch.setattr("uniover_agent.adapters.adb_authorization.os.replace", flaky)
    monkeypatch.setattr("uniover_agent.adapters.adb_authorization.time.sleep", no_sleep)
    agent.note_serial(SERIAL)
    assert home.authorization().record.serial == SERIAL


def test_a_transient_permission_error_on_the_swap_is_retried(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = home.verify()
    real = os.replace
    failures = [PermissionError("arquivo em uso")]

    def flaky(source: Any, target: Any) -> None:
        if failures:
            raise failures.pop()
        real(source, target)

    monkeypatch.setattr("uniover_agent.adapters.adb_authorization.os.replace", flaky)
    agent.note_serial(SERIAL)
    assert home.authorization().record.serial == SERIAL  # chegou ao disco na segunda tentativa


def test_a_stale_copy_never_overwrites_what_another_process_wrote(home: Home) -> None:
    agent = home.verify()
    other = home.authorization()
    other.mark_needs_permission()
    agent.note_serial(SERIAL)  # grava a partir do registro recarregado, não da cópia velha
    assert home.authorization().record.state == NEEDS_USER
    assert home.authorization().record.serial == SERIAL


def test_an_unknown_mac_is_never_another_tv_but_two_read_macs_that_differ_are(home: Home) -> None:
    authorization = home.verify()
    assert authorization.proven_for("")  # desconhecido não invalida
    assert authorization.proven_for(MAC)
    assert not authorization.proven_for(OTHER_MAC)  # dois MACs lidos e diferentes: outra TV
    assert not authorization.verified_for("")  # conexão automática segue exigindo o MAC


def test_a_record_without_a_mac_learns_it_keeping_the_setup(home: Home) -> None:
    first = home.verify(mac="")
    first.mark_timeout_disabled()
    again = home.authorization()
    assert not again.proven_for(MAC)  # pede a prova uma vez, para aprender o MAC
    assert again.mark_verified(again.snapshot_key(), MAC)
    record = home.authorization().record
    assert record.mac == MAC and record.timeout_disabled
