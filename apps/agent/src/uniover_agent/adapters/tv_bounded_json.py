"""GET of a JSON object from a device on the local network, bounded in time and size."""

import asyncio
import json
from typing import Any

import httpx

from uniover_agent.adapters.ssl_contexts import ssl_contexts

HTTP_TIMEOUT_SECONDS = 2.0
# O timeout do httpx vale por etapa: um aparelho que goteja bytes passaria dele. O prazo total e o
# tamanho do corpo põem o teto da resposta de um endereço que pode ser de qualquer aparelho.
HTTP_TOTAL_SECONDS = 4.0
MAX_JSON_BYTES = 64 * 1024


async def get_json_bounded(
    url: str,
    *,
    step_seconds: float = HTTP_TIMEOUT_SECONDS,
    total_seconds: float = HTTP_TOTAL_SECONDS,
    max_bytes: int = MAX_JSON_BYTES,
    require_ok: bool = False,
) -> dict[str, Any] | None:
    """GET que devolve um objeto JSON, com prazo total e corpo limitado; qualquer falha é `None`.

    O corpo é lido aos poucos e a leitura para ao passar de `max_bytes`: um aparelho que não é a TV
    não pode fazer o agente guardar uma resposta enorme nem ficar esperando por ela."""
    try:
        async with asyncio.timeout(total_seconds):
            async with (
                httpx.AsyncClient(
                    timeout=step_seconds,
                    verify=await ssl_contexts.verified(),
                    trust_env=False,  # rede local: o proxy do PC não chega à TV
                ) as client,
                # Sem compressão: `aiter_bytes` descomprime cada pedaço inteiro antes de entregá-lo,
                # então o limite de `max_bytes` só valeria depois de a memória ser gasta.
                client.stream("GET", url, headers={"Accept-Encoding": "identity"}) as response,
            ):
                if require_ok:
                    response.raise_for_status()
                if response.headers.get("Content-Encoding", "identity").strip().lower() not in {
                    "",
                    "identity",
                }:
                    return None
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body += chunk
                    if len(body) > max_bytes:
                        return None
            data = json.loads(bytes(body))
    except httpx.HTTPError, ValueError, TypeError, TimeoutError:
        return None
    return data if isinstance(data, dict) else None
