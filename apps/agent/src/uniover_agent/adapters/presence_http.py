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


class HttpPresenceTokenApi:
    """Implementa `PresenceTokenApi` em `/api/v1/devices/agents/<agentId>/presence-token`."""

    def __init__(
        self, api_url: str, agent_id: str, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._url = f"{api_url.rstrip('/')}/api/v1/devices/agents/{agent_id}/presence-token"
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
        _raise_for_status(response, HTTPStatus.OK)
        try:
            token = response.json().get("token")
        except ValueError, AttributeError:
            token = None
        if not isinstance(token, str) or not _TOKEN.fullmatch(token):
            raise PresenceApiError("resposta da API fora do esperado")
        return token

    async def revoke(self, device_token: str) -> None:
        response = await self._send("DELETE", device_token)
        _raise_for_status(response, HTTPStatus.NO_CONTENT)


def _raise_for_status(response: httpx.Response, expected: HTTPStatus) -> None:
    status = response.status_code
    if status == expected:
        return
    if status in {HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN}:
        raise PresenceApiError(f"a API recusou a credencial deste PC (HTTP {status})")
    if status == HTTPStatus.NOT_FOUND:
        raise PresenceApiError("a API ainda não tem o serviço de presença (HTTP 404)")
    raise PresenceApiError(f"a API recusou o pedido (HTTP {status})")
