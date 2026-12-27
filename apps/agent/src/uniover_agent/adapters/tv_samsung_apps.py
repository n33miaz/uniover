"""Apps da TV Samsung pelo REST dela: lista, estado, abrir e fechar.

Nada aqui abre o canal do controle, então nada daqui faz a TV mostrar o aviso "Permitir".
"""

import asyncio
import json
from typing import Any
from urllib.parse import quote

import httpx

from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.adapters.tv_discovery import MAX_JSON_BYTES
from uniover_agent.adapters.tv_samsung_http import request_bounded
from uniover_agent.core.tv.samsung_maintenance import SamsungAppStatus

SAMSUNG_REST_PORT = 8001
SAMSUNG_APP_PROBE_CONCURRENCY = 8


class SamsungRestApps:
    """A parte REST do driver Samsung; o endereço, o catálogo e os limites vêm dele."""

    _host: str
    _app_ids: tuple[str, ...]
    _rest_transport: httpx.AsyncBaseTransport | None
    _app_timeout_seconds: float
    _app_list_timeout_seconds: float

    async def _rest_app_list(self) -> list[dict[str, Any]]:
        async with await self._rest_client() as client:
            semaphore = asyncio.Semaphore(SAMSUNG_APP_PROBE_CONCURRENCY)
            tasks = [
                asyncio.create_task(self._probe_app(client, semaphore, app_id))
                for app_id in self._app_ids
            ]
            done, pending = await asyncio.wait(tasks, timeout=self._app_list_timeout_seconds)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            results = [task.result() for task in tasks if task in done]
        return [result for result in results if result is not None]

    async def app_statuses(self) -> list[SamsungAppStatus]:
        """Estado (`running`, `visible`) dos apps conhecidos, só pelo REST da TV.

        Nunca abre o canal do controle: o aviso "Permitir" só aparece quando alguém o abre. Apps
        que não responderam (ou não estão instalados) ficam de fora da lista.
        """
        async with await self._rest_client() as client:
            semaphore = asyncio.Semaphore(SAMSUNG_APP_PROBE_CONCURRENCY)
            results = await asyncio.gather(
                *(self._fetch_status(client, semaphore, app_id) for app_id in self._app_ids)
            )
        return [status for status in results if status is not None]

    async def app_status(self, app_id: str) -> SamsungAppStatus | None:
        """O estado de um app agora, pelo REST; `None` se a TV não respondeu."""
        async with await self._rest_client() as client:
            return await self._fetch_status(client, asyncio.Semaphore(1), app_id)

    async def close_app(self, app_id: str) -> bool:
        """Fecha um app pelo REST (`DELETE`); `True` só se a TV respondeu com sucesso."""
        return await self._command_app("DELETE", app_id)

    async def _fetch_status(
        self, client: httpx.AsyncClient, semaphore: asyncio.Semaphore, app_id: str
    ) -> SamsungAppStatus | None:
        async with semaphore:
            try:
                response, body = await asyncio.wait_for(
                    self._read_app(client, app_id), timeout=self._app_timeout_seconds
                )
            except httpx.HTTPError, TimeoutError:
                return None
        if response.status_code != httpx.codes.OK:
            return None
        try:
            data = json.loads(body)
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return SamsungAppStatus(app_id, None, None)
        # Só booleano de verdade é prova; texto como "true" ou número valem como "não sei".
        running, visible = data.get("running"), data.get("visible")
        return SamsungAppStatus(
            app_id,
            running if isinstance(running, bool) else None,
            visible if isinstance(visible, bool) else None,
        )

    async def _probe_app(
        self, client: httpx.AsyncClient, semaphore: asyncio.Semaphore, app_id: str
    ) -> dict[str, str] | None:
        async with semaphore:
            try:
                response, body = await asyncio.wait_for(
                    self._read_app(client, app_id), timeout=self._app_timeout_seconds
                )
            except httpx.HTTPError, TimeoutError:
                return None
        if response.status_code != httpx.codes.OK:
            return None
        try:
            data = json.loads(body)
        except ValueError:
            return None
        name = data.get("name") if isinstance(data, dict) else None
        return {"appId": app_id, "name": name} if isinstance(name, str) and name else None

    async def _read_app(
        self, client: httpx.AsyncClient, app_id: str, method: str = "GET"
    ) -> tuple[httpx.Response, bytes]:
        url = self._application_url(app_id)
        return await request_bounded(client, method, url, max_bytes=MAX_JSON_BYTES)

    async def _launch_app_rest(self, app_id: str) -> bool:
        return await self._command_app("POST", app_id)

    async def _command_app(self, method: str, app_id: str) -> bool:
        """Só o estado da resposta importa: o corpo é lido até o limite e descartado."""
        try:
            async with await self._rest_client() as client:
                response, _ = await asyncio.wait_for(
                    self._read_app(client, app_id, method), timeout=self._app_timeout_seconds
                )
        except httpx.HTTPError, TimeoutError:
            return False
        return response.is_success

    async def _rest_client(self) -> httpx.AsyncClient:
        if self._rest_transport is not None:
            return httpx.AsyncClient(transport=self._rest_transport)
        # Rede local: um proxy configurado no PC não chega à TV.
        return httpx.AsyncClient(verify=await ssl_contexts.verified(), trust_env=False)

    def _application_url(self, app_id: str) -> str:
        app = quote(app_id, safe="")
        return f"http://{self._host}:{SAMSUNG_REST_PORT}/api/v2/applications/{app}"
