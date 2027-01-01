# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class TvAccessDropV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    tvId: Annotated[
        str,
        Field(
            description='O id opaco da TV em tv.discovery.v1. Vale também para uma TV que o PC não controla agora.',
            pattern='^[A-Za-z0-9_-]{8,64}$',
        ),
    ]


class TvAccessDropV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.access.drop.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[TvAccessDropV1Body, Field(title='TvAccessDropV1Body')]
