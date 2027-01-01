"""Pedido e retirada do token de presença (httpx), com o token de dispositivo do agente.

O token de dispositivo vai só no cabeçalho `Authorization`; o de presença volta no corpo e nunca
vai para log nem para mensagem de erro.
"""

import re
from http import HTTPStatus
from typing import Final

import httpx

from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.ports.presence import PresenceApiError

# A API grátis dorme: a primeira chamada pode levar minutos.
_TIMEOUT: Final = httpx.Timeout(connect=30.0, read=300.0, write=30.0, pool=30.0)
_TOKEN: Final = re.compile(r"uo_prs_[A-Za-z0-9_-]{43}")
_CREDENTIAL: Final = re.compile(r"uo_pre_[A-Za-z0-9_-]{43}")


class _IssuedSecretApi:
    """Um segredo que a API entrega uma vez ao token do agente, em `/api/v1/devices/agents/...`."""

    _field = "token"
    _format = _TOKEN
    _service = "de presença"

    def __init__(
        self, api_url: str, route: str, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._url = f"{api_url.rstrip('/')}/api/v1/devices/agents/{route}"
        self._transport = transport

    async def _send(self, method: str, device_token: str) -> httpx.Response:
        headers = {"Authorization": f"Bearer {device_token}", "User-Agent": "uniover-agent"}
        verify = await ssl_contexts.verified() if self._url.startswith("https:") else True
        try:
            async with httpx.AsyncClient(
                timeout=_TIMEOUT, verify=verify, transport=self._transport
            ) as client:
                return await client.request(method, self._url, headers=headers)
        except httpx.HTTPError as exc:
            raise PresenceApiError(f"a API não respondeu ({type(exc).__name__})") from None

    async def issue(self, device_token: str) -> str:
        response = await self._send("POST", device_token)
        self._raise_for_status(response, HTTPStatus.OK)
        try:
            token = response.json().get(self._field)
        except ValueError, AttributeError:
            token = None
        if not isinstance(token, str) or not self._format.fullmatch(token):
            raise PresenceApiError("resposta da API fora do esperado")
        return token

    def _raise_for_status(self, response: httpx.Response, expected: HTTPStatus) -> None:
        status = response.status_code
        if status == expected:
            return
        if status in {HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN}:
            raise PresenceApiError(f"a API recusou a credencial deste PC (HTTP {status})")
        if status == HTTPStatus.NOT_FOUND:
            raise PresenceApiError(f"a API ainda não tem o serviço {self._service} (HTTP 404)")
        raise PresenceApiError(f"a API recusou o pedido (HTTP {status})")


class HttpPresenceTokenApi(_IssuedSecretApi):
    """Implementa `PresenceTokenApi` em `<agentId>/presence-token`."""

    def __init__(
        self, api_url: str, agent_id: str, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        super().__init__(api_url, f"{agent_id}/presence-token", transport)

    async def revoke(self, device_token: str) -> None:
        response = await self._send("DELETE", device_token)
        self._raise_for_status(response, HTTPStatus.NO_CONTENT)


class HttpPrelogonCredentialApi(_IssuedSecretApi):
    """A credencial do acesso antes do logon (ADR 0046), em `prelogon-credential`. A API a recusa
    com 404 enquanto a opção está desligada nela."""

    _field = "credential"
    _format = _CREDENTIAL
    _service = "da tela de entrada"

    def __init__(self, api_url: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        super().__init__(api_url, "prelogon-credential", transport)
