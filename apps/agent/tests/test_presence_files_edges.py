"""Arquivos do serviço de presença: bordas (vazio, ausente, corrompido, falha, limites)."""

import asyncio
import json
import logging
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import presence_files
from uniover_agent.adapters.presence_files import (
    CONFIG_FILE,
    TOKEN_FILE,
    PresenceConfigError,
    TempHandoffStore,
    load_config,
    parse_config,
    read_token,
)
from uniover_agent.core.presence_service import PresenceTimings

AGENT_ID = "sala-pc"
TOKEN = "uo_prs_" + "b" * 43
BASE = {"api_url": "https://a.b", "agent_id": AGENT_ID}


# ---------------------------------------------------------------------------------------------
# default_data_dir
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", [None, ""])
def test_default_data_dir_falls_back_when_programdata_is_unset_or_empty(
    monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    if value is None:
        monkeypatch.delenv("PROGRAMDATA", raising=False)
    else:
        monkeypatch.setenv("PROGRAMDATA", value)
    assert presence_files.default_data_dir() == Path(r"C:\ProgramData") / "UniOver" / "presence"


# ---------------------------------------------------------------------------------------------
# parse_config
# ---------------------------------------------------------------------------------------------


def test_config_refuses_an_empty_mapping() -> None:
    with pytest.raises(PresenceConfigError, match="api_url"):
        parse_config({})


@pytest.mark.parametrize("api_url", [None, 5, ["https://a.b"], b"https://a.b", ""])
def test_config_refuses_an_api_url_that_is_not_a_usable_string(api_url: Any) -> None:
    with pytest.raises(PresenceConfigError):
        parse_config({"api_url": api_url, "agent_id": AGENT_ID})


@pytest.mark.parametrize("agent_id", [None, 7, ["sala"], "", "-sala", "Sala", "sala_pc", "sala pc"])
def test_config_refuses_an_agent_id_out_of_shape(agent_id: Any) -> None:
    with pytest.raises(PresenceConfigError, match="agent_id"):
        parse_config({"api_url": "https://a.b", "agent_id": agent_id})


@pytest.mark.parametrize("agent_id", ["a", "0", "a-", "a" * 64])
def test_config_accepts_the_agent_id_limits(agent_id: str) -> None:
    assert parse_config({**BASE, "agent_id": agent_id}).agent_id == agent_id


def test_config_strips_every_trailing_slash_from_the_api_url() -> None:
    assert parse_config({**BASE, "api_url": "https://a.b///"}).api_url == "https://a.b"


@pytest.mark.parametrize("api_url", ["https:///caminho", "https://:443", "https:a.b", "a.b"])
def test_config_refuses_an_api_url_without_scheme_or_host(api_url: str) -> None:
    with pytest.raises(PresenceConfigError, match="https"):
        parse_config({"api_url": api_url, "agent_id": AGENT_ID})


@pytest.mark.parametrize(
    "api_url",
    ["https://[::1", "https://marker:port", "https://marker:99999", "https://marker..b"],
)
def test_config_refuses_a_malformed_api_url_without_repeating_it(api_url: str) -> None:
    with pytest.raises(PresenceConfigError, match="api_url") as refused:
        parse_config({"api_url": api_url, "agent_id": AGENT_ID})
    assert "marker" not in str(refused.value)
    assert refused.value.__cause__ is None
    assert refused.value.__suppress_context__


@pytest.mark.parametrize("value", [1, 0, None, "true", "", []])
def test_config_allow_insecure_accepts_only_booleans(value: Any) -> None:
    with pytest.raises(PresenceConfigError, match="allow_insecure"):
        parse_config({**BASE, "allow_insecure": value})


@pytest.mark.parametrize(
    ("key", "low", "high"),
    [
        ("report_seconds", 5, 300),
        ("poll_seconds", 1, 60),
        ("rejected_seconds", 60, 86400),
        ("max_backoff_seconds", 5, 600),
    ],
)
def test_config_timings_accept_exactly_the_limits(key: str, low: int, high: int) -> None:
    assert getattr(parse_config({**BASE, key: low}).timings, key) == float(low)
    assert getattr(parse_config({**BASE, key: high}).timings, key) == float(high)
    assert getattr(parse_config({**BASE, key: float(low)}).timings, key) == float(low)


@pytest.mark.parametrize(
    ("key", "low", "high"),
    [
        ("report_seconds", 5, 300),
        ("poll_seconds", 1, 60),
        ("rejected_seconds", 60, 86400),
        ("max_backoff_seconds", 5, 600),
    ],
)
def test_config_timings_refuse_just_outside_the_limits(key: str, low: int, high: int) -> None:
    for value in (low - 0.001, high + 0.001, 0, -1):
        with pytest.raises(PresenceConfigError, match=key):
            parse_config({**BASE, key: value})


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), "5", [5], {}])
def test_config_timings_refuse_non_finite_and_non_numeric_values(value: Any) -> None:
    with pytest.raises(PresenceConfigError, match="report_seconds"):
        parse_config({**BASE, "report_seconds": value})


def test_config_timing_null_keeps_the_default() -> None:
    config = parse_config({**BASE, "report_seconds": None, "poll_seconds": None})
    assert config.timings == PresenceTimings()


def test_config_ignores_unknown_keys() -> None:
    assert parse_config({**BASE, "extra": {"x": 1}}).agent_id == AGENT_ID


# ---------------------------------------------------------------------------------------------
# load_config
# ---------------------------------------------------------------------------------------------


def test_load_config_reports_a_missing_folder_as_not_configured(tmp_path: Path) -> None:
    with pytest.raises(PresenceConfigError, match="não está configurado"):
        load_config(tmp_path / "nao-existe")


@pytest.mark.parametrize("content", [b"", b"   \n", b"{", b'{"api_url": ', b"\xff\xfe\x00bad"])
def test_load_config_reports_an_empty_or_corrupt_file(tmp_path: Path, content: bytes) -> None:
    (tmp_path / CONFIG_FILE).write_bytes(content)
    with pytest.raises(PresenceConfigError, match="não consegui ler a configuração"):
        load_config(tmp_path)


@pytest.mark.parametrize("content", ["null", "42", '"texto"', "[]", "true"])
def test_load_config_refuses_json_that_is_not_an_object(tmp_path: Path, content: str) -> None:
    (tmp_path / CONFIG_FILE).write_text(content, encoding="utf-8")
    with pytest.raises(PresenceConfigError, match="fora do formato"):
        load_config(tmp_path)


def test_load_config_reports_a_directory_in_place_of_the_file(tmp_path: Path) -> None:
    (tmp_path / CONFIG_FILE).mkdir()
    with pytest.raises(PresenceConfigError, match="não consegui ler a configuração"):
        load_config(tmp_path)


def test_load_config_reports_an_unreadable_file_without_echoing_its_content(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / CONFIG_FILE).write_text("segredo-no-arquivo", encoding="utf-8")

    def denied(self: Path, encoding: str | None = None, errors: str | None = None) -> str:
        raise PermissionError(13, "acesso negado segredo-no-arquivo")

    monkeypatch.setattr(Path, "read_text", denied)
    with pytest.raises(PresenceConfigError) as caught:
        load_config(tmp_path)
    assert "PermissionError" in str(caught.value)
    assert "segredo" not in str(caught.value)
    assert caught.value.__cause__ is None


def test_load_config_propagates_the_validation_error_of_a_bad_object(tmp_path: Path) -> None:
    (tmp_path / CONFIG_FILE).write_text(json.dumps({"api_url": "http://a.b"}), encoding="utf-8")
    with pytest.raises(PresenceConfigError, match="https"):
        load_config(tmp_path)


# ---------------------------------------------------------------------------------------------
# read_token
# ---------------------------------------------------------------------------------------------


def _fake_unseal(monkeypatch: pytest.MonkeyPatch, seen: list[bytes] | None = None) -> None:
    def unseal(blob: bytes) -> str:
        if seen is not None:
            seen.append(blob)
        return blob.decode("ascii")

    monkeypatch.setattr(presence_files, "unseal", unseal)


def test_read_token_without_the_data_folder_is_absent(tmp_path: Path) -> None:
    assert read_token(tmp_path / "nao-existe") is None


def test_read_token_with_a_directory_in_place_of_the_file_is_absent(tmp_path: Path) -> None:
    (tmp_path / TOKEN_FILE).mkdir()
    assert read_token(tmp_path) is None


def test_read_token_empty_file_never_reaches_the_cipher(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[bytes] = []
    _fake_unseal(monkeypatch, seen)
    (tmp_path / TOKEN_FILE).write_bytes(b"")
    assert read_token(tmp_path) is None
    assert seen == []


def test_read_token_size_limit_is_four_kib_inclusive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[bytes] = []
    _fake_unseal(monkeypatch, seen)
    (tmp_path / TOKEN_FILE).write_bytes(b"x" * 4096)
    assert read_token(tmp_path) is None
    assert len(seen) == 1  # no limite ainda vai à cifra; o formato é que recusa
    (tmp_path / TOKEN_FILE).write_bytes(b"x" * 4097)
    assert read_token(tmp_path) is None
    assert len(seen) == 1  # acima do limite nunca chega à cifra


def test_read_token_accepts_a_one_byte_blob_only_if_the_format_matches(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_unseal(monkeypatch)
    (tmp_path / TOKEN_FILE).write_bytes(b"u")
    assert read_token(tmp_path) is None


@pytest.mark.parametrize(
    "text",
    [
        "uo_prs_" + "b" * 42,
        "uo_prs_" + "b" * 44,
        "uo_dev_" + "b" * 43,
        "UO_PRS_" + "b" * 43,
        "uo_prs_" + "b" * 42 + "!",
        " " + TOKEN,
        TOKEN + " ",
        "x" + TOKEN,
        "",
    ],
)
def test_read_token_refuses_anything_off_the_token_format(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, text: str
) -> None:
    _fake_unseal(monkeypatch)
    (tmp_path / TOKEN_FILE).write_bytes(text.encode("ascii") or b"\x00")
    assert read_token(tmp_path) is None


@pytest.mark.parametrize("body", ["A" * 43, "_" * 43, "-" * 43, "0aZ_-" * 8 + "abc"])
def test_read_token_accepts_every_character_of_the_alphabet(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, body: str
) -> None:
    _fake_unseal(monkeypatch)
    token = "uo_prs_" + body
    (tmp_path / TOKEN_FILE).write_bytes(token.encode("ascii"))
    assert read_token(tmp_path) == token


def test_read_token_treats_a_non_ascii_plaintext_as_absent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(blob: bytes) -> str:
        return blob.decode("ascii")  # bytes fora de ASCII: UnicodeDecodeError

    monkeypatch.setattr(presence_files, "unseal", broken)
    (tmp_path / TOKEN_FILE).write_bytes(b"\xc3\xa9\xff")
    assert read_token(tmp_path) is None


def test_read_token_unreadable_file_is_absent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / TOKEN_FILE).write_bytes(TOKEN.encode())

    def denied(self: Path) -> bytes:
        raise PermissionError(13, "acesso negado")

    monkeypatch.setattr(Path, "read_bytes", denied)
    assert read_token(tmp_path) is None


def test_read_token_never_logs_the_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _fake_unseal(monkeypatch)
    (tmp_path / TOKEN_FILE).write_bytes(TOKEN.encode())
    with caplog.at_level(logging.DEBUG):
        assert read_token(tmp_path) == TOKEN
    assert TOKEN not in caplog.text


def test_cipher_refuses_to_run_outside_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(OSError, match="DPAPI"):
        presence_files.seal(TOKEN)
    with pytest.raises(OSError, match="DPAPI"):
        presence_files.unseal(b"qualquer")


def test_read_token_outside_windows_is_absent_not_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / TOKEN_FILE).write_bytes(b"blob")
    monkeypatch.setattr(sys, "platform", "linux")
    assert read_token(tmp_path) is None


@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI só existe no Windows")
def test_the_real_cipher_rejects_a_corrupt_blob_and_a_foreign_entropy(tmp_path: Path) -> None:
    (tmp_path / TOKEN_FILE).write_bytes(b"\x01\x02\x03 isto nao e um blob dpapi")
    assert read_token(tmp_path) is None
    blob = presence_files.seal(TOKEN)
    (tmp_path / TOKEN_FILE).write_bytes(blob[:-1])  # truncado
    assert read_token(tmp_path) is None
    (tmp_path / TOKEN_FILE).write_bytes(blob)
    assert read_token(tmp_path) == TOKEN


# ---------------------------------------------------------------------------------------------
# TempHandoffStore
# ---------------------------------------------------------------------------------------------


@pytest.fixture
def temp_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    return tmp_path


@pytest.fixture
def sleeps(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    calls: list[float] = []
    monkeypatch.setattr(time, "sleep", calls.append)
    return calls


def test_handoff_write_keeps_an_empty_blob(temp_root: Path) -> None:
    store = TempHandoffStore()
    path = store.write(b"")
    try:
        assert path.name == "handoff.bin"
        assert path.read_bytes() == b""
    finally:
        store.discard(path)
    assert list(temp_root.iterdir()) == []


def test_handoff_write_keeps_a_large_blob_intact(temp_root: Path) -> None:
    store = TempHandoffStore()
    blob = bytes(range(256)) * 64
    path = store.write(blob)
    try:
        assert path.read_bytes() == blob
    finally:
        store.discard(path)


def test_handoff_write_cleans_up_when_interrupted(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def partial(self: Path, data: bytes) -> int:
        with self.open("wb") as handle:
            handle.write(data[:1])
        raise KeyboardInterrupt

    monkeypatch.setattr(Path, "write_bytes", partial)
    with pytest.raises(KeyboardInterrupt):
        TempHandoffStore().write(b"sealed-blob")
    assert list(temp_root.iterdir()) == []


def test_handoff_write_failure_with_a_locked_cleanup_still_raises_the_original_error(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    def full(self: Path, data: bytes) -> int:
        raise OSError("disco cheio")

    def locked(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError(13, "em uso")

    monkeypatch.setattr(Path, "write_bytes", full)
    monkeypatch.setattr(Path, "unlink", locked)
    with pytest.raises(OSError, match="disco cheio"):
        TempHandoffStore().write(b"blob")


def test_handoff_write_fails_cleanly_when_the_folder_cannot_be_created(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse() -> Path:
        raise PermissionError(13, "sem permissão no TEMP")

    monkeypatch.setattr(presence_files, "_private_folder", refuse)
    with pytest.raises(PermissionError):
        TempHandoffStore().write(b"blob")


def test_discard_of_a_missing_file_is_silent_and_removes_the_empty_folder(temp_root: Path) -> None:
    store = TempHandoffStore()
    path = store.write(b"blob")
    path.unlink()
    store.discard(path)
    assert not path.parent.exists()
    store.discard(path)  # de novo, com a pasta também ausente: continua sem levantar


def test_discard_keeps_the_folder_when_it_cannot_be_removed(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = TempHandoffStore()
    path = store.write(b"blob")

    def busy(self: Path) -> None:
        raise PermissionError(13, "pasta em uso")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "rmdir", busy)
        store.discard(path)  # não levanta
    assert not path.exists()
    assert path.parent.exists()
    path.parent.rmdir()


def test_discard_pauses_longer_after_each_locked_attempt(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    store = TempHandoffStore(unlink_attempts=4, unlink_pause_seconds=0.5)
    path = store.write(b"blob")
    attempts = 0

    def locked(self: Path, missing_ok: bool = False) -> None:
        nonlocal attempts
        attempts += 1
        raise PermissionError(13, "em uso")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", locked)
        store.discard(path)
    assert attempts == 4
    assert sleeps == [0.5, 1.0, 1.5]  # sem pausa depois da última tentativa
    store.discard(path)


def test_discard_with_a_single_attempt_never_sleeps(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    store = TempHandoffStore(unlink_attempts=1)
    path = store.write(b"blob")
    attempts = 0

    def locked(self: Path, missing_ok: bool = False) -> None:
        nonlocal attempts
        attempts += 1
        raise PermissionError(13, "em uso")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", locked)
        store.discard(path)
    assert attempts == 1
    assert sleeps == []
    store.discard(path)


def test_discard_gives_up_at_once_on_an_error_that_is_not_a_lock(
    temp_root: Path,
    monkeypatch: pytest.MonkeyPatch,
    sleeps: list[float],
    caplog: pytest.LogCaptureFixture,
) -> None:
    store = TempHandoffStore()
    path = store.write(b"blob")
    attempts = 0

    def broken(self: Path, missing_ok: bool = False) -> None:
        nonlocal attempts
        attempts += 1
        raise OSError(5, "erro de E/S")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", broken)
        with caplog.at_level(logging.WARNING):
            store.discard(path)
    assert attempts == 1
    assert sleeps == []
    assert "OSError" in caplog.text
    assert path.exists()
    store.discard(path)


def test_discard_recovers_on_the_last_attempt(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    store = TempHandoffStore(unlink_attempts=3, unlink_pause_seconds=1.0)
    path = store.write(b"blob")
    unlink = Path.unlink
    locks = [PermissionError(13, "em uso")] * 2

    def flaky(self: Path, missing_ok: bool = False) -> None:
        if locks:
            raise locks.pop()
        unlink(self, missing_ok=missing_ok)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", flaky)
        store.discard(path)
    assert sleeps == [1.0, 2.0]
    assert not path.parent.exists()


@pytest.mark.parametrize("attempts", [0, -1])
def test_zero_unlink_attempts_is_refused(attempts: int) -> None:
    with pytest.raises(ValueError, match="unlink_attempts precisa ser pelo menos 1"):
        TempHandoffStore(unlink_attempts=attempts)


async def test_discard_inside_the_event_loop_retries_without_sleeping(
    temp_root: Path, monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    assert asyncio.get_running_loop() is not None
    store = TempHandoffStore(unlink_attempts=3, unlink_pause_seconds=5.0)
    path = store.write(b"blob")
    unlink = Path.unlink
    locks = [PermissionError(13, "em uso")] * 2

    def flaky(self: Path, missing_ok: bool = False) -> None:
        if locks:
            raise locks.pop()
        unlink(self, missing_ok=missing_ok)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", flaky)
        store.discard(path)
    assert sleeps == []
    assert not path.parent.exists()


def test_two_handoffs_never_share_a_folder_even_after_one_is_discarded(temp_root: Path) -> None:
    store = TempHandoffStore()
    folders = set()
    for _ in range(5):
        path = store.write(b"blob")
        folders.add(path.parent)
        store.discard(path)
    assert len(folders) == 5
    assert list(temp_root.iterdir()) == []
