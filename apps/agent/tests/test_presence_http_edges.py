"""Bordas do adaptador HTTP do token de presença que `test_presence_adapters.py` não cobre."""

import ssl
from collections.abc import Callable
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import presence_http
from uniover_agent.adapters.presence_http import HttpPresenceTokenApi
from uniover_agent.ports.presence import PresenceApiError

AGENT_ID = "agent-1"
DEVICE = "uo_dev_" + "a" * 43
TOKEN = "uo_prs_" + "A" * 43

Handler = Callable[[httpx.Request], httpx.Response]


def build(
    handler: Handler, api_url: str = "http://api.teste"
) -> tuple[HttpPresenceTokenApi, list[httpx.Request]]:
    """Cria o adaptador sobre um transporte simulado que registra os pedidos."""
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return HttpPresenceTokenApi(api_url, AGENT_ID, httpx.MockTransport(record)), seen


# ---------------------------------------------------------------------------------------------
# Montagem da URL e do pedido
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "api_url", ["http://api.teste", "http://api.teste/", "http://api.teste///"]
)
async def test_trailing_slashes_of_the_base_url_are_dropped(api_url: str) -> None:
    api, seen = build(lambda _: httpx.Response(204), api_url)
    await api.revoke(DEVICE)
    assert str(seen[0].url) == f"http://api.teste/api/v1/devices/agents/{AGENT_ID}/presence-token"


async def test_a_base_path_is_kept_before_the_route() -> None:
    api, seen = build(lambda _: httpx.Response(204), "http://api.teste/base/")
    await api.revoke(DEVICE)
    assert seen[0].url.path == f"/base/api/v1/devices/agents/{AGENT_ID}/presence-token"


async def test_requests_carry_user_agent_and_no_body_for_both_verbs() -> None:
    api, seen = build(
        lambda request: httpx.Response(
            204 if request.method == "DELETE" else 200, json={"token": TOKEN}
        )
    )
    await api.issue(DEVICE)
    await api.revoke(DEVICE)
    assert [r.method for r in seen] == ["POST", "DELETE"]
    for request in seen:
        assert request.headers["User-Agent"] == "uniover-agent"
        assert request.headers["Authorization"] == f"Bearer {DEVICE}"
        assert request.content == b""
        assert request.url.query == b""


# ---------------------------------------------------------------------------------------------
# Verificação TLS
# ---------------------------------------------------------------------------------------------


class _SslSpy:
    def __init__(self) -> None:
        self.calls = 0
        self.context = ssl.create_default_context()

    async def verified(self) -> ssl.SSLContext:
        self.calls += 1
        return self.context


async def test_https_asks_for_the_verified_context_and_http_does_not(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = _SslSpy()
    monkeypatch.setattr(presence_http, "ssl_contexts", spy)
    api, _ = build(lambda _: httpx.Response(204), "https://api.teste")
    await api.revoke(DEVICE)
    assert spy.calls == 1
    api, _ = build(lambda _: httpx.Response(204), "http://api.teste")
    await api.revoke(DEVICE)
    assert spy.calls == 1


# ---------------------------------------------------------------------------------------------
# issue(): corpo da resposta
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, json=[TOKEN]),
        httpx.Response(200, json=TOKEN),
        httpx.Response(200, json=42),
        httpx.Response(200, json=None),
        httpx.Response(200, json={}),
        httpx.Response(200, json={"token": 7}),
        httpx.Response(200, json={"token": [TOKEN]}),
        httpx.Response(200, json={"token": ""}),
        httpx.Response(200, json={"Token": TOKEN}),
        httpx.Response(200, json={"data": {"token": TOKEN}}),
        httpx.Response(200, content=b""),
        httpx.Response(200, content=b"\xff\xfe\x00"),
        httpx.Response(200, content=b"{"),
    ],
)
async def test_issue_refuses_bodies_that_are_not_an_object_with_a_token(
    response: httpx.Response,
) -> None:
    api, _ = build(lambda _: response)
    with pytest.raises(PresenceApiError, match="fora do esperado"):
        await api.issue(DEVICE)


@pytest.mark.parametrize(
    "token",
    [
        "uo_prs_" + "A" * 42,
        "uo_prs_" + "A" * 44,
        "uo_prs_" + "A" * 42 + "!",
        "uo_prs_" + "A" * 42 + " ",
        " uo_prs_" + "A" * 43,
        "UO_PRS_" + "A" * 43,
        "uo_prs_" + "á" * 43,
        "uo_prs_" + "A" * 43 + "x",
        "uo_prs_" + "A" * 21 + "\n" + "A" * 21,
        "uo_prs_",
    ],
)
async def test_issue_refuses_tokens_outside_the_documented_shape(token: str) -> None:
    api, _ = build(lambda _: httpx.Response(200, json={"token": token}))
    with pytest.raises(PresenceApiError, match="fora do esperado") as caught:
        await api.issue(DEVICE)
    assert token not in str(caught.value)


async def test_issue_accepts_the_whole_url_safe_alphabet() -> None:
    token = "uo_prs_" + ("abcXYZ019_-" * 4)[:43]
    api, _ = build(lambda _: httpx.Response(200, json={"token": token}))
    assert await api.issue(DEVICE) == token


@pytest.mark.parametrize("status", [201, 202, 204])
async def test_issue_expects_exactly_200(status: int) -> None:
    api, _ = build(lambda _: httpx.Response(status, json={"token": TOKEN}))
    with pytest.raises(PresenceApiError, match=f"HTTP {status}"):
        await api.issue(DEVICE)


@pytest.mark.xfail(
    strict=True,
    reason="a regex com `$` aceita uma quebra de linha final; `fullmatch` fecharia a borda",
)
async def test_issue_refuses_a_token_with_a_trailing_newline() -> None:
    api, _ = build(lambda _: httpx.Response(200, json={"token": TOKEN + "\n"}))
    with pytest.raises(PresenceApiError, match="fora do esperado"):
        await api.issue(DEVICE)


# ---------------------------------------------------------------------------------------------
# Mensagens por status
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("verb", ["issue", "revoke"])
@pytest.mark.parametrize(
    ("status", "fragment"),
    [
        (401, "recusou a credencial deste PC (HTTP 401)"),
        (403, "recusou a credencial deste PC (HTTP 403)"),
        (404, "ainda não tem o serviço de presença (HTTP 404)"),
        (400, "recusou o pedido (HTTP 400)"),
        (409, "recusou o pedido (HTTP 409)"),
        (429, "recusou o pedido (HTTP 429)"),
        (500, "recusou o pedido (HTTP 500)"),
        (503, "recusou o pedido (HTTP 503)"),
        (302, "recusou o pedido (HTTP 302)"),
    ],
)
async def test_each_status_gets_its_own_message_on_both_verbs(
    verb: str, status: int, fragment: str
) -> None:
    api, _ = build(lambda _: httpx.Response(status))
    with pytest.raises(
        PresenceApiError, match=r"^a API .*" + fragment.replace("(", r"\(").replace(")", r"\)")
    ):
        await getattr(api, verb)(DEVICE)


async def test_a_redirect_is_not_followed_and_never_replays_the_credential() -> None:
    api, seen = build(lambda _: httpx.Response(307, headers={"Location": "http://outro.teste/x"}))
    with pytest.raises(PresenceApiError, match="HTTP 307"):
        await api.issue(DEVICE)
    assert len(seen) == 1


@pytest.mark.parametrize("status", [200, 201, 202])
async def test_revoke_expects_exactly_204(status: int) -> None:
    api, _ = build(lambda _: httpx.Response(status))
    with pytest.raises(PresenceApiError, match=f"HTTP {status}"):
        await api.revoke(DEVICE)


async def test_error_bodies_with_secrets_are_never_echoed() -> None:
    body = f"{DEVICE} {TOKEN}"
    api, _ = build(lambda _: httpx.Response(500, text=body))
    for call in (api.issue, api.revoke):
        with pytest.raises(PresenceApiError) as caught:
            await call(DEVICE)
        message = str(caught.value)
        assert DEVICE not in message
        assert TOKEN not in message


# ---------------------------------------------------------------------------------------------
# Falhas de transporte
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectTimeout("lento"),
        httpx.ReadTimeout("lento"),
        httpx.WriteTimeout("lento"),
        httpx.PoolTimeout("lento"),
        httpx.ReadError("cortou"),
        httpx.RemoteProtocolError("quebrado"),
        httpx.UnsupportedProtocol("esquema"),
    ],
)
@pytest.mark.parametrize("verb", ["issue", "revoke"])
async def test_every_httpx_error_becomes_api_error_naming_only_its_class(
    verb: str, error: httpx.HTTPError
) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise error

    api, _ = build(fail)
    with pytest.raises(PresenceApiError) as caught:
        await getattr(api, verb)(DEVICE)
    assert str(caught.value) == f"a API não respondeu ({type(error).__name__})"


async def test_the_network_error_hides_its_cause_and_the_credential() -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"falhou com {DEVICE} em {request.url}", request=request)

    api, _ = build(fail)
    with pytest.raises(PresenceApiError) as caught:
        await api.issue(DEVICE)
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__ is True
    assert DEVICE not in str(caught.value)
    assert "api.teste" not in str(caught.value)


async def test_errors_that_are_not_from_httpx_are_not_swallowed() -> None:
    def broken(request: httpx.Request) -> httpx.Response:
        raise RuntimeError("bug")

    api, _ = build(broken)
    with pytest.raises(RuntimeError, match="bug"):
        await api.issue(DEVICE)


async def test_a_new_call_after_a_failure_works() -> None:
    answers: list[Any] = [httpx.ConnectError("x"), httpx.Response(200, json={"token": TOKEN})]

    def flaky(request: httpx.Request) -> httpx.Response:
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer  # type: ignore[no-any-return]

    api, _ = build(flaky)
    with pytest.raises(PresenceApiError):
        await api.issue(DEVICE)
    assert await api.issue(DEVICE) == TOKEN
