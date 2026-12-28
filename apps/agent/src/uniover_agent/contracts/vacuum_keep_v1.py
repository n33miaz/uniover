# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class VacuumKeepV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    robotIds: Annotated[
        list[UUID], Field(description='Vazia: este PC não guarda nenhum.', max_length=8)
    ]


class VacuumKeepV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['vacuum.keep.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[VacuumKeepV1Body, Field(title='VacuumKeepV1Body')]
