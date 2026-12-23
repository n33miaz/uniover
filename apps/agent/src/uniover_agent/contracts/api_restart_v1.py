# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class ApiRestartV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    serverInstance: Annotated[
        str,
        Field(
            description='Identificador opaco da instância que vai sair (a que manda o aviso). O agente o devolve em swapFrom, sem interpretar.',
            max_length=64,
            min_length=1,
        ),
    ]


class ApiRestartV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['api.restart.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: None
    body: Annotated[ApiRestartV1Body, Field(title='ApiRestartV1Body')]
