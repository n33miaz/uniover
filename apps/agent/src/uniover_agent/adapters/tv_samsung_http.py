"""Leitura HTTP limitada das respostas da TV Samsung.

Quem responde no endereço da TV pode não ser a TV: o corpo é lido aos poucos e sem compressão, e a
leitura para ao passar do limite. O prazo total é de quem chama.
"""

import httpx


class ResponseRefused(httpx.HTTPError):
    """A resposta veio comprimida ou grande demais: vale como falha do pedido."""


async def request_bounded(  # noqa: PLR0913 - os dados do pedido e o limite
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    max_bytes: int,
    content: str | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[httpx.Response, bytes]:
    """Faz o pedido e devolve a resposta e o corpo; sem sucesso no estado, o corpo nem é lido."""
    # Sem compressão: `aiter_bytes` descomprime cada pedaço inteiro antes de entregá-lo, então o
    # limite só valeria depois de a memória ser gasta.
    sent = {**(headers or {}), "Accept-Encoding": "identity"}
    async with client.stream(method, url, content=content, headers=sent) as response:
        body = bytearray()
        if not response.is_success:
            return response, bytes(body)
        if response.headers.get("Content-Encoding", "identity").strip().lower() not in {
            "",
            "identity",
        }:
            raise ResponseRefused("resposta comprimida")
        async for chunk in response.aiter_bytes():
            body += chunk
            if len(body) > max_bytes:
                raise ResponseRefused("resposta grande demais")
        return response, bytes(body)
