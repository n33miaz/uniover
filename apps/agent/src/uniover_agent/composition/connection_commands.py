"""Os comandos que chegam antes de esta execução ser a dona do PC ou de a TV estar preparada."""

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable

from uniover_agent.core import EnvelopeFactory
from uniover_agent.ports import Transport

# Comando que chega antes de esta execução ser a dona (a TV e o PC ainda são da antiga): é recusado
# com este código, para quem o mandou saber já.
AGENT_STARTING = "agent_starting"
_STARTING_MESSAGE = "o agente está assumindo o PC; tente de novo em instantes"
_KEEPALIVE_TYPE = "api.keepalive.v1"


def _command_to_refuse(raw: str | bytes) -> tuple[str, str] | None:
    """O `id` e o tipo do comando da API que espera resposta; `None` para o que não espera (o
    batimento)."""
    try:
        message = json.loads(raw)
    except ValueError:
        return None
    if (
        not isinstance(message, dict)
        or message.get("source") != "api"
        or message.get("type") == _KEEPALIVE_TYPE
    ):
        return None
    identifier = message.get("id")
    if not isinstance(identifier, str):
        return None
    try:
        return str(uuid.UUID(identifier)), str(message.get("type", ""))
    except ValueError:
        return None


class OwnerCommands:
    """Leva cada mensagem ao `process` quando esta execução já responde por ela; senão, recusa.

    `owner` abre com a posse da instalação e `tv_ready` com a TV preparada."""

    def __init__(
        self,
        process: Callable[[str | bytes], Awaitable[None]],
        transport: Transport,
        envelopes: EnvelopeFactory,
        *,
        owner: asyncio.Event,
        tv_ready: asyncio.Event,
    ) -> None:
        self._process = process
        self._transport = transport
        self._envelopes = envelopes
        self._owner = owner
        self._tv_ready = tv_ready

    async def __call__(self, raw: str | bytes) -> None:
        if self._owner.is_set() and self._tv_ready.is_set():
            await self._process(raw)
            return
        refusal = _command_to_refuse(raw)
        if self._owner.is_set() and (refusal is None or not refusal[1].startswith("tv.")):
            # Dona do PC, com a TV ainda sendo preparada: só os comandos da TV esperam.
            await self._process(raw)
            return
        # A TV (e, antes da posse, o PC) ainda são da antiga ou estão sendo preparados: o comando é
        # recusado na hora, sem prender a leitura do canal (que precisa seguir para ver a
        # confirmação da API, o fechamento e os batimentos).
        if refusal is not None:
            await self._transport.send(
                self._envelopes.result(
                    refusal[0], ok=False, code=AGENT_STARTING, message=_STARTING_MESSAGE
                )
            )
