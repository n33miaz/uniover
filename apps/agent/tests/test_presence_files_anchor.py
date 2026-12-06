from pathlib import Path

import pytest

from uniover_agent.adapters import presence_files
from uniover_agent.adapters.presence_files import (
    TOKEN_FILE,
    PresenceConfigError,
    TempHandoffStore,
    parse_config,
    read_token,
)

TOKEN = "uo_prs_" + "b" * 43


def test_parse_config_rejects_agent_id_with_trailing_newline() -> None:
    raw = {"api_url": "https://api.example.com", "agent_id": "sala"}
    assert parse_config(raw).agent_id == "sala"
    with pytest.raises(PresenceConfigError):
        parse_config({**raw, "agent_id": "sala\n"})


def test_read_token_rejects_token_with_trailing_newline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(presence_files, "unseal", lambda blob: blob.decode())
    (tmp_path / TOKEN_FILE).write_bytes(TOKEN.encode())
    assert read_token(tmp_path) == TOKEN
    (tmp_path / TOKEN_FILE).write_bytes((TOKEN + "\n").encode())
    assert read_token(tmp_path) is None


@pytest.mark.parametrize("attempts", [0, -1])
def test_temp_handoff_store_rejects_non_positive_unlink_attempts(attempts: int) -> None:
    with pytest.raises(ValueError, match="unlink_attempts"):
        TempHandoffStore(unlink_attempts=attempts)


def test_discard_removes_the_file_with_a_single_attempt(tmp_path: Path) -> None:
    folder = tmp_path / "handoff"
    folder.mkdir()
    path = folder / "handoff.bin"
    path.write_bytes(b"x")
    TempHandoffStore(unlink_attempts=1).discard(path)
    assert not path.exists()
    assert not folder.exists()
