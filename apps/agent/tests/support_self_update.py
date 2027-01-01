"""Shared setup of the self update tests."""

import zipfile
from collections.abc import Callable
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import SignedManifest, self_update
from uniover_agent.adapters.update_basics import UpdateResult

OLD = "a" * 40
NEW = "b" * 40


def make_zip(path: Path, files: dict[str, str], comment: str = NEW) -> None:
    """Zip no formato do GitHub: o commit vem gravado no comentário (a atualização o confere)."""
    with zipfile.ZipFile(path, "w") as bundle:
        bundle.comment = comment.encode("ascii")
        for name, content in files.items():
            bundle.writestr(name, content)


def repo_files(marker: str) -> dict[str, str]:
    return {
        f"uniover-{NEW}/README.md": "raiz do repositório",
        f"uniover-{NEW}/apps/web/package.json": "{}",
        f"uniover-{NEW}/apps/agent/pyproject.toml": f"# versão {marker}",
        f"uniover-{NEW}/apps/agent/src/uniover_agent/marca.py": f"MARCA = {marker!r}",
    }


class Installation:
    """`agent-src` falsa, ao lado de onde a nova é montada."""

    def __init__(self, base: Path, version: str | None = OLD) -> None:
        self.base = base
        self.source = base / "agent-src"
        self.source.mkdir(parents=True)
        (self.source / "pyproject.toml").write_text("# versão antiga", encoding="utf-8")
        if version:
            (self.source / ".version").write_text(version + "\n", encoding="utf-8")
        self.downloads: list[str] = []
        self.synced: list[Path] = []
        self.checked: list[Path] = []

    def download(self, sha: str, destination: Path) -> None:
        self.downloads.append(sha)
        make_zip(destination, repo_files("nova"))

    def run_sync(self, source: Path) -> None:
        self.synced.append(source)

    def run_check(self, source: Path) -> None:
        self.checked.append(source)

    def update(self, latest: str, **kwargs: object) -> UpdateResult:
        def fixture_manifest(_: bytes, sha: str) -> SignedManifest:
            return SignedManifest("teste", sha, "0" * 64, module.archive_url(sha))

        return self_update(
            self.source,
            fetch_latest=lambda: latest,
            download=kwargs.pop("download", self.download),  # type: ignore[arg-type]
            run_sync=kwargs.pop("run_sync", self.run_sync),  # type: ignore[arg-type]
            run_check=kwargs.pop("run_check", self.run_check),  # type: ignore[arg-type]
            fetch_signed_manifest=kwargs.pop("fetch_signed_manifest", lambda: b"{}"),  # type: ignore[arg-type]
            parse_manifest=kwargs.pop("parse_manifest", fixture_manifest),  # type: ignore[arg-type]
            verify_signed_archive=kwargs.pop(
                "verify_signed_archive", lambda manifest, archive: None
            ),  # type: ignore[arg-type]
            verify_files=kwargs.pop("verify_files", lambda archive, sha: True),  # type: ignore[arg-type]
            **kwargs,  # type: ignore[arg-type]
        )

    def leftovers(self) -> list[str]:
        return sorted(p.name for p in self.base.iterdir() if p.name not in {"agent-src", "runtime"})


Handler = Callable[[httpx.Request], httpx.Response]


def patch_http(monkeypatch: pytest.MonkeyPatch, handler: Handler) -> list[httpx.Request]:
    """Troca a rede do `httpx` por um servidor de mentira e devolve os pedidos recebidos."""
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return handler(request)

    transport = httpx.MockTransport(respond)

    def get(url: str, **kwargs: Any) -> httpx.Response:
        with httpx.Client(transport=transport) as client:
            return client.get(url, headers=kwargs.get("headers"))

    def stream(method: str, url: str, **kwargs: Any) -> AbstractContextManager[httpx.Response]:
        client = httpx.Client(transport=transport, follow_redirects=kwargs["follow_redirects"])
        return client.stream(method, url, headers=kwargs.get("headers"))

    monkeypatch.setattr(httpx, "get", get)
    monkeypatch.setattr(httpx, "stream", stream)
    return requests
