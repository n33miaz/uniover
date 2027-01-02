# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class TvAppLaunchV1BodyTargetKind(RootModel[Literal['package', 'link']]):
    root: Annotated[
        Literal['package', 'link'], Field(title='TvAppLaunchV1BodyTargetKind')
    ]


class TvAppLaunchV1BodyTarget(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    kind: Annotated[
        TvAppLaunchV1BodyTargetKind, Field(title='TvAppLaunchV1BodyTargetKind')
    ]
    value: Annotated[
        str, Field(max_length=2048, min_length=1, pattern='^[^\x00- \x7f-\x9f]+$')
    ]


class TvAppLaunchV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    target: Annotated[TvAppLaunchV1BodyTarget, Field(title='TvAppLaunchV1BodyTarget')]


class TvAppLaunchV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.app.launch.v1']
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
    body: Annotated[TvAppLaunchV1Body, Field(title='TvAppLaunchV1Body')]
