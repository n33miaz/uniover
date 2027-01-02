"""Self update: what is asked from GitHub, with a fake network."""

import io
import time
import zipfile
from collections.abc import Callable, Iterator
from pathlib import Path

import httpx
import pytest

from tests.support_self_update import NEW, patch_http
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import SelfUpdateError, download_archive, latest_commit
from uniover_agent.adapters.update_basics import DEFAULT_CHANNEL

RELEASE_FILES = [
    (module.fetch_manifest, module.MANIFEST_URL),
    (module.fetch_manifest_signature_pq, module.MANIFEST_SIGNATURE_PQ_URL),
]


@pytest.mark.parametrize(("fetch", "url"), RELEASE_FILES, ids=["manifest", "second signature"])
def test_a_release_file_is_read_through_the_redirect(
    monkeypatch: pytest.MonkeyPatch, fetch: Callable[[], bytes], url: str
) -> None:
    target = "https://objects.example.test/asset"

    def answer(request: httpx.Request) -> httpx.Response:
        if str(request.url) == url:
            return httpx.Response(302, headers={"Location": target})
        return httpx.Response(200, content=b"signed bytes")

    requests = patch_http(monkeypatch, answer)
    assert fetch() == b"signed bytes"
    assert [str(r.url) for r in requests] == [url, target]


@pytest.mark.parametrize("fetch", [fetch for fetch, _ in RELEASE_FILES])
def test_a_release_file_above_the_size_cap_is_refused(
    monkeypatch: pytest.MonkeyPatch, fetch: Callable[[], bytes]
) -> None:
    size = 64 * 1024
    patch_http(monkeypatch, lambda r: httpx.Response(200, content=b"x" * size))
    assert len(fetch()) == size
    patch_http(monkeypatch, lambda r: httpx.Response(200, content=b"x" * (size + 1)))
    with pytest.raises(SelfUpdateError, match="grande demais"):
        fetch()


@pytest.mark.parametrize("fetch", [fetch for fetch, _ in RELEASE_FILES])
def test_a_release_file_that_trickles_stops_at_the_deadline(
    monkeypatch: pytest.MonkeyPatch, fetch: Callable[[], bytes]
) -> None:
    now = [0.0]
    sent: list[int] = []

    def trickle() -> Iterator[bytes]:
        for _ in range(100):
            now[0] += 25.0
            sent.append(1)
            yield b"x"

    monkeypatch.setattr(time, "monotonic", lambda: now[0])
    patch_http(monkeypatch, lambda r: httpx.Response(200, content=trickle()))
    with pytest.raises(SelfUpdateError, match="passou de 60 s"):
        fetch()
    assert len(sent) == 3


def test_latest_commit_reads_the_sha_from_the_github_api(monkeypatch: pytest.MonkeyPatch) -> None:
    requests = patch_http(monkeypatch, lambda r: httpx.Response(200, json={"sha": NEW}))
    assert latest_commit() == NEW
    assert [str(r.url) for r in requests] == [
        module.PRODUCTION_REF_URL,
        module.COMMIT_URL.format(channel="develop"),
    ]


@pytest.mark.parametrize(
    ("status", "message"),
    [
        (503, "não consegui consultar as atualizações (HTTPStatusError)"),
        (200, "resposta das atualizações fora do esperado"),
    ],
)
def test_a_failed_commit_check_does_not_name_the_host(
    monkeypatch: pytest.MonkeyPatch, status: int, message: str
) -> None:
    patch_http(monkeypatch, lambda r: httpx.Response(status, json={"sha": "x"}))
    with pytest.raises(SelfUpdateError) as failure:
        latest_commit()
    assert str(failure.value) == message


def test_latest_commit_asks_for_the_branch_of_the_channel(monkeypatch: pytest.MonkeyPatch) -> None:
    requests = patch_http(monkeypatch, lambda r: httpx.Response(200, json={"sha": NEW}))
    assert latest_commit("main") == NEW
    assert str(requests[0].url) == module.PRODUCTION_REF_URL
    assert str(requests[1].url).endswith("/commits/develop")
    assert DEFAULT_CHANNEL == "develop"


def test_homolog_stays_an_explicit_test_channel(monkeypatch: pytest.MonkeyPatch) -> None:
    requests = patch_http(monkeypatch, lambda r: httpx.Response(200, json={"sha": NEW}))
    assert latest_commit("homolog") == NEW
    assert len(requests) == 1
    assert str(requests[0].url).endswith("/commits/homolog")


def test_legacy_production_channel_follows_the_configured_branch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "PRODUCTION_REF", "homolog")
    requests = patch_http(monkeypatch, lambda r: httpx.Response(200, json={"sha": NEW}))
    assert latest_commit("develop") == NEW
    assert str(requests[1].url).endswith("/commits/homolog")


def test_production_channel_uses_the_published_reference(monkeypatch: pytest.MonkeyPatch) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if str(request.url) == module.PRODUCTION_REF_URL:
            return httpx.Response(200, json={"production_ref": "main"})
        return httpx.Response(200, json={"sha": NEW})

    requests = patch_http(monkeypatch, answer)
    assert latest_commit("develop") == NEW
    assert str(requests[1].url).endswith("/commits/main")


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(403, json={"message": "rate limit"}),
        httpx.Response(200, json={"sha": "curto"}),
        httpx.Response(200, json=["lista"]),
        httpx.Response(200, content=b"nao e json"),
    ],
)
def test_latest_commit_turns_bad_answers_into_a_soft_error(
    monkeypatch: pytest.MonkeyPatch, response: httpx.Response
) -> None:
    patch_http(monkeypatch, lambda r: response)
    with pytest.raises(SelfUpdateError):
        latest_commit()


def test_latest_commit_without_network_is_a_soft_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def offline(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("sem rede")

    patch_http(monkeypatch, offline)
    with pytest.raises(SelfUpdateError, match="ConnectError"):
        latest_commit()


def test_download_follows_redirects_and_saves_the_zip(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        bundle.writestr("a", "b")

    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.host == "github.com":
            # O GitHub responde ao endereço do arquivo com um redirecionamento para o codeload.
            return httpx.Response(302, headers={"Location": "https://codeload.github.com/x.zip"})
        return httpx.Response(200, content=buffer.getvalue())

    requests = patch_http(monkeypatch, answer)
    destination = tmp_path / "main.zip"
    download_archive(NEW, destination)
    assert zipfile.is_zipfile(destination)
    assert [r.url.host for r in requests] == ["github.com", "codeload.github.com"]
    assert str(requests[0].url) == f"https://github.com/n33miaz/uniover/archive/{NEW}.zip"


def test_download_failure_is_a_soft_error(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    patch_http(monkeypatch, lambda r: httpx.Response(404))
    with pytest.raises(SelfUpdateError, match="baixar"):
        download_archive(NEW, tmp_path / "main.zip")
