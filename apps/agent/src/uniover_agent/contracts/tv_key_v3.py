# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class TvKeyV3BodyKey(
    RootModel[Literal['POWER', 'HOME', 'BACK', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'OK', 'VOLUME_UP', 'VOLUME_DOWN', 'MUTE', 'CHANNEL_UP', 'CHANNEL_DOWN', 'PLAY_PAUSE', 'MENU', 'NUM_0', 'NUM_1', 'NUM_2', 'NUM_3', 'NUM_4', 'NUM_5', 'NUM_6', 'NUM_7', 'NUM_8', 'NUM_9', 'MEDIA_NEXT', 'MEDIA_PREVIOUS', 'INPUT', 'INFO', 'GUIDE', 'TOOLS', 'CHANNEL_LIST', 'PREVIOUS_CHANNEL', 'EXIT', 'PLAY', 'PAUSE', 'STOP', 'REWIND', 'FAST_FORWARD', 'RED', 'GREEN', 'YELLOW', 'BLUE', 'SUBTITLE', 'ASPECT', 'SLEEP', 'E_MANUAL']]
):
    root: Annotated[
        Literal['POWER', 'HOME', 'BACK', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'OK', 'VOLUME_UP', 'VOLUME_DOWN', 'MUTE', 'CHANNEL_UP', 'CHANNEL_DOWN', 'PLAY_PAUSE', 'MENU', 'NUM_0', 'NUM_1', 'NUM_2', 'NUM_3', 'NUM_4', 'NUM_5', 'NUM_6', 'NUM_7', 'NUM_8', 'NUM_9', 'MEDIA_NEXT', 'MEDIA_PREVIOUS', 'INPUT', 'INFO', 'GUIDE', 'TOOLS', 'CHANNEL_LIST', 'PREVIOUS_CHANNEL', 'EXIT', 'PLAY', 'PAUSE', 'STOP', 'REWIND', 'FAST_FORWARD', 'RED', 'GREEN', 'YELLOW', 'BLUE', 'SUBTITLE', 'ASPECT', 'SLEEP', 'E_MANUAL'],
        Field(title='TvKeyV3BodyKey'),
    ]


class TvKeyV3BodyDirection(RootModel[Literal['SHORT', 'START_LONG', 'END_LONG']]):
    root: Annotated[
        Literal['SHORT', 'START_LONG', 'END_LONG'], Field(title='TvKeyV3BodyDirection')
    ] = 'SHORT'


class TvKeyV3Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    key: Annotated[TvKeyV3BodyKey, Field(title='TvKeyV3BodyKey')]
    direction: Annotated[
        TvKeyV3BodyDirection | None,
        Field(title='TvKeyV3BodyDirection', validate_default=True),
    ] = TvKeyV3BodyDirection('SHORT')


class TvKeyV3Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.key.v3']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    operationId: Annotated[
        str | None,
        Field(
            description='Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.',
            pattern='^[A-Za-z0-9_-]{8,40}$',
        ),
    ] = None
    body: Annotated[TvKeyV3Body, Field(title='TvKeyV3Body')]
