"""A full disk: the update is postponed or undone and the agent keeps its pulse."""

import errno
import os
from contextlib import AbstractContextManager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import self_update as update_module
from uniover_agent.adapters.absence_diary import AbsenceDiary
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.update_status import record_status

NEW = "b" * 40
OLD = "a" * 40


def fixture_manifest(_: bytes, sha: str) -> update_module.SignedManifest:
    return update_module.SignedManifest("teste", sha, "0" * 64, update_module.archive_url(sha))


def installed(tmp_path: Path, sha: str = OLD) -> Path:
    source = tmp_path / "app"
    source.mkdir()
    (source / ".version").write_text(sha + "\n", encoding="utf-8")
    return source


def test_an_update_with_a_nearly_full_disk_does_not_download_and_says_why(tmp_path: Path) -> None:
    source = installed(tmp_path)
    downloads: list[str] = []

    def download(sha: str, destination: Path) -> None:
        downloads.append(sha)

    result = update_module.self_update(
        source,
        fetch_latest=lambda: NEW,
        download=download,
        free_bytes=lambda folder: 100 * 1024 * 1024,
    )
    assert downloads == []
    assert not result.updated and result.outcome == "failed" and result.latest == NEW
    assert "pouco espaço no disco" in result.message
    assert not list(tmp_path.glob("uniover-update-*"))


def test_with_space_again_the_same_update_goes_ahead(tmp_path: Path) -> None:
    source = installed(tmp_path)
    reached: list[str] = []

    def download(sha: str, destination: Path) -> None:
        reached.append(sha)
        raise update_module.SelfUpdateError("parou aqui de propósito")

    update_module.self_update(
        source,
        fetch_latest=lambda: NEW,
        download=download,
        free_bytes=lambda folder: 10 * 1024**3,
        fetch_signed_manifest=lambda: b"{}",
        parse_manifest=fixture_manifest,
        verify_signed_archive=lambda manifest, archive: None,
    )
    assert reached == [NEW]


def test_an_already_current_agent_is_not_reported_as_a_disk_problem(tmp_path: Path) -> None:
    source = installed(tmp_path, NEW)
    result = update_module.self_update(
        source, fetch_latest=lambda: NEW, free_bytes=lambda folder: 1024
    )
    assert result.outcome == "up_to_date"


def test_a_disk_that_fills_during_the_update_leaves_the_install_alone(tmp_path: Path) -> None:
    source = installed(tmp_path)

    def download(sha: str, destination: Path) -> None:
        destination.write_bytes(b"parcial")
        raise OSError(errno.ENOSPC, "No space left on device")

    result = update_module.self_update(
        source,
        fetch_latest=lambda: NEW,
        download=download,
        free_bytes=lambda folder: 10**10,
        fetch_signed_manifest=lambda: b"{}",
        parse_manifest=fixture_manifest,
        verify_signed_archive=lambda manifest, archive: None,
    )
    assert not result.updated and result.outcome == "failed"
    assert (source / ".version").read_text(encoding="utf-8").strip() == OLD
    assert not list(tmp_path.glob("uniover-update-*")) and not (tmp_path / "app.new").exists()


class Trickle(httpx.SyncByteStream):
    """Servidor que entrega um byte por vez (a leitura nunca estoura o prazo dela)."""

    def __init__(self, ticks: list[float]) -> None:
        self.ticks = ticks

    def __iter__(self) -> Any:
        for _ in range(1000):
            self.ticks.append(1.0)
            yield b"x"


def test_a_download_that_trickles_forever_hits_the_total_deadline(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    ticks: list[float] = []

    def stream(method: str, url: str, **kwargs: Any) -> AbstractContextManager[httpx.Response]:
        transport = httpx.MockTransport(lambda r: httpx.Response(200, stream=Trickle(ticks)))
        client = httpx.Client(transport=transport)
        return client.stream(method, url)

    monkeypatch.setattr(httpx, "stream", stream)
    clock = iter(float(n) for n in range(10_000))
    with pytest.raises(update_module.SelfUpdateError, match="passou de 5 s"):
        update_module.download_archive(
            NEW, tmp_path / "x.zip", deadline=5.0, monotonic=lambda: next(clock)
        )
    assert len(ticks) < 20


def test_the_update_status_survives_a_full_disk(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def full(src: Any, dst: Any) -> None:
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(os, "replace", full)
    record_status(tmp_path / "update-status.json", {"outcome": "failed"})  # não levanta


def test_the_agent_pulse_still_moves_the_file_date_when_the_disk_is_full(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "last-alive"
    path.write_text("1", encoding="ascii")
    os.utime(path, (1_000, 1_000))
    diary = AbsenceDiary(path, FakeClock(datetime(2026, 11, 5, tzinfo=UTC)))

    def full(self: Path, *args: Any, **kwargs: Any) -> int:
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(Path, "write_text", full)
    diary.beat()
    assert path.stat().st_mtime > 1_000


def test_a_pulse_file_that_never_existed_cannot_be_faked_on_a_full_disk(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Sem o arquivo e sem espaço nada se grava: é por isso que o supervisor o cria antes de o agente
    # subir (e o trata como mudo se ele continuar sem existir). O agente, ao menos, não quebra.
    path = tmp_path / "runtime" / "last-alive"
    diary = AbsenceDiary(path, FakeClock(datetime(2026, 11, 5, tzinfo=UTC)))

    def full(self: Path, *args: Any, **kwargs: Any) -> int:
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(Path, "write_text", full)
    diary.beat()
    assert not path.exists()
