"""Gravações do `agent.toml` de threads diferentes (a faixa da TV e o laço principal)."""

import os
import threading
import tomllib
from pathlib import Path
from unittest.mock import Mock

import pytest

from uniover_agent.adapters import local_config
from uniover_agent.adapters.local_config import update_config

ROUNDS = 60


def test_concurrent_updates_keep_every_key_and_never_fail(tmp_path: Path) -> None:
    path = tmp_path / "agent.toml"
    update_config(path, {"tv_cleanup_keep": ["a", "b"]})
    start = threading.Barrier(2)
    errors: list[BaseException] = []

    def writer(key: str) -> None:
        start.wait()
        try:
            for round_number in range(ROUNDS):
                update_config(path, {key: f"{key}-{round_number}"})
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=writer, args=(key,)) for key in ("tv_mac", "tv_host")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)

    assert errors == []
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    assert data == {
        "tv_cleanup_keep": ["a", "b"],
        "tv_mac": f"tv_mac-{ROUNDS - 1}",
        "tv_host": f"tv_host-{ROUNDS - 1}",
    }


def test_update_retries_when_replace_is_temporarily_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "agent.toml"
    path.write_bytes(b"pc_control = true\n")
    replace = os.replace
    attempts = 0

    def deny_once(source: Path, target: Path) -> None:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise PermissionError("arquivo em uso")
        replace(source, target)

    monkeypatch.setattr(local_config, "monotonic", lambda: 0.0)
    monkeypatch.setattr(local_config, "sleep", Mock())
    monkeypatch.setattr(os, "replace", deny_once)
    update_config(path, {"tv_host": "tv.local"})

    assert attempts == 2
    assert tomllib.loads(path.read_text(encoding="utf-8")) == {
        "pc_control": True,
        "tv_host": "tv.local",
    }


@pytest.mark.parametrize(("elapsed_after_sleep", "expected_attempts"), [(0.0, 6), (1.0, 1)])
def test_persistent_replace_failure_keeps_previous_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    elapsed_after_sleep: float,
    expected_attempts: int,
) -> None:
    path = tmp_path / "agent.toml"
    previous = b"# configuracao anterior\npc_control = true\n"
    path.write_bytes(previous)
    denied = PermissionError("arquivo em uso")
    replace = Mock(side_effect=denied)
    sleep = Mock()
    monkeypatch.setattr(local_config, "sleep", sleep)
    monkeypatch.setattr(local_config, "monotonic", lambda: sleep.call_count * elapsed_after_sleep)
    monkeypatch.setattr(os, "replace", replace)

    with pytest.raises(PermissionError) as failure:
        update_config(path, {"tv_host": "tv.local"})

    assert failure.value is denied
    assert replace.call_count == expected_attempts
    assert path.read_bytes() == previous
    assert list(tmp_path.iterdir()) == [path]
