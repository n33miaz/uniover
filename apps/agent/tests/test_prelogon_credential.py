"""The credential of the sign-in access, asked before the administrator request (ADR 0046)."""

from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import secret_store_keyring
from uniover_agent.adapters.presence_http import HttpPrelogonCredentialApi
from uniover_agent.composition import prelogon_credential
from uniover_agent.ports.presence import PresenceApiError

CREDENTIAL = "uo_pre_" + "c" * 43
DEVICE = "device-token-of-the-test"
API = "https://api.example.test"
ROUTE = "/api/v1/devices/agents/prelogon-credential"


class Store:
    """The handoff: what was written and what is still there."""

    def __init__(self, failure: OSError | None = None) -> None:
        self.blobs: list[bytes] = []
        self.open: set[Path] = set()
        self._failure = failure

    def write(self, blob: bytes) -> Path:
        if self._failure is not None:
            raise self._failure
        self.blobs.append(blob)
        path = Path(f"handoff-{len(self.blobs)}")
        self.open.add(path)
        return path

    def discard(self, path: Path) -> None:
        self.open.discard(path)


class Sealer:
    def seal(self, token: str) -> bytes:
        return b"sealed:" + token[::-1].encode()


class Api(HttpPrelogonCredentialApi):
    def __init__(self, answer: str | Exception) -> None:
        super().__init__(API, "sala-pc")
        self._answer = answer

    async def issue(self, device_token: str) -> str:
        assert device_token == DEVICE
        if isinstance(self._answer, Exception):
            raise self._answer
        return self._answer


@pytest.fixture
def paired(monkeypatch: pytest.MonkeyPatch) -> None:
    class Vault:
        def get(self, _agent: str) -> str:
            return DEVICE

    monkeypatch.setattr(secret_store_keyring, "KeyringSecretStore", Vault)
    monkeypatch.setenv("UNIOVER_API_URL", API)
    monkeypatch.setenv("UNIOVER_AGENT_ID", "sala-pc")


@pytest.mark.usefixtures("paired")
async def test_the_credential_goes_sealed_by_the_handoff_and_never_in_the_values(
    capsys: pytest.CaptureFixture[str],
) -> None:
    store = Store()
    values = await prelogon_credential.request(store, api=Api(CREDENTIAL), sealer=Sealer())
    assert values == (
        *("-PrelogonHandoff", "handoff-1"),
        *("-PrelogonApi", API),
        *("-PrelogonAgent", "sala-pc"),
    )
    assert store.blobs == [Sealer().seal(CREDENTIAL)]
    said = capsys.readouterr()
    assert CREDENTIAL not in "".join((*values, said.out, said.err))
    prelogon_credential.discard(store, values)
    assert store.open == set()
    prelogon_credential.discard(store, ())


@pytest.mark.usefixtures("paired")
@pytest.mark.parametrize(
    ("answer", "failure", "words"),
    [
        (PresenceApiError("a API (HTTP 404)"), None, "HTTP 404"),
        (CREDENTIAL, OSError(5, "no pipe"), "passagem"),
    ],
)
async def test_without_a_credential_the_install_goes_on_and_says_why(
    answer: str | Exception,
    failure: OSError | None,
    words: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    store = Store(failure)
    assert await prelogon_credential.request(store, api=Api(answer), sealer=Sealer()) == ()
    said = capsys.readouterr()
    assert said.out == ""  # the installer reads the plan there
    assert words in said.err
    assert "segue desligado" in said.err
    assert CREDENTIAL not in said.err


@pytest.mark.usefixtures("paired")
async def test_a_credential_already_in_use_keeps_the_stored_one(
    capsys: pytest.CaptureFixture[str],
) -> None:
    store = Store()
    api = HttpPrelogonCredentialApi(
        API, "sala-pc", httpx.MockTransport(lambda _: httpx.Response(409, json={}))
    )
    assert await prelogon_credential.request(store, api=api, sealer=Sealer()) is None
    assert store.blobs == []
    said = capsys.readouterr()
    assert said.out == ""
    assert "vale a guardada" in said.err
    prelogon_credential.discard(store, None)


async def test_a_pc_that_is_not_paired_asks_nothing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("UNIOVER_AGENT_ID", raising=False)
    api = Api(AssertionError("asked"))
    assert await prelogon_credential.request(Store(), api=api, sealer=Sealer()) == ()
    assert "pareado" in capsys.readouterr().err


@pytest.mark.usefixtures("paired")
async def test_an_address_the_component_refuses_asks_nothing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", "http://127.0.0.1:5000")
    monkeypatch.setenv("UNIOVER_ALLOW_INSECURE", "true")  # the agent itself may use it
    api = Api(AssertionError("asked"))
    assert await prelogon_credential.request(Store(), api=api, sealer=Sealer()) == ()
    assert "exige um endereço https" in capsys.readouterr().err


@pytest.mark.usefixtures("paired")
@pytest.mark.parametrize(
    "url",
    [
        "https://[invalid",
        "https://private.test:port",
        "https://private.test/\x7f",  # only the HTTP client refuses this one and the next
        "https://xn--private.test",
    ],
)
async def test_an_invalid_address_does_not_stop_the_install(
    url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", url)
    store = Store()
    assert await prelogon_credential.request(store, sealer=Sealer()) == ()
    assert store.blobs == []
    said = capsys.readouterr()
    assert said.out == ""
    assert "segue desligado" in said.err
    assert "endereço" in said.err
    assert "private" not in said.err
    assert "invalid" not in said.err


@pytest.mark.usefixtures("paired")
async def test_a_locked_vault_does_not_stop_the_install(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class Locked:
        def get(self, _agent: str) -> str:
            raise secret_store_keyring.SecretStoreError("vault closed")

    monkeypatch.setattr(secret_store_keyring, "KeyringSecretStore", Locked)
    assert await prelogon_credential.request(Store(), sealer=Sealer()) == ()
    assert "vault closed" in capsys.readouterr().err


def _api(response: httpx.Response, seen: list[httpx.Request]) -> HttpPrelogonCredentialApi:
    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return response

    return HttpPrelogonCredentialApi("http://api.test/", "sala-pc", httpx.MockTransport(answer))


async def test_the_route_receives_the_token_of_the_agent_and_answers_once() -> None:
    seen: list[httpx.Request] = []
    api = _api(httpx.Response(200, json={"credential": CREDENTIAL}), seen)
    assert await api.issue(DEVICE) == CREDENTIAL
    (request,) = seen
    assert (request.method, request.url.path) == ("POST", ROUTE)
    assert request.headers["Authorization"] == f"Bearer {DEVICE}"


@pytest.mark.parametrize(
    ("status", "body", "words"),
    [
        (200, {"credential": "uo_prs_" + "c" * 43}, "fora do esperado"),
        (200, {"token": CREDENTIAL}, "fora do esperado"),
        (200, {"credential": None}, "fora do esperado"),
        (403, {}, "HTTP 403"),
        (404, {}, "HTTP 404"),
        (500, {}, "HTTP 500"),
    ],
)
async def test_any_other_answer_is_refused_without_repeating_it(
    status: int, body: dict[str, Any], words: str
) -> None:
    with pytest.raises(PresenceApiError, match=words) as refused:
        await _api(httpx.Response(status, json=body), []).issue(DEVICE)
    assert DEVICE not in str(refused.value)
    assert "c" * 43 not in str(refused.value)
