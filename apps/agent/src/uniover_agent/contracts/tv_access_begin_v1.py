# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class TvAccessBeginV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    tvId: Annotated[
        str,
        Field(
            description='O id opaco da TV em tv.discovery.v1. Se o PC controla outra, a resposta é tv_not_selected.',
            pattern='^[A-Za-z0-9_-]{8,64}$',
        ),
    ]
    name: Annotated[
        str,
        Field(
            description='O nome da TV, só para a janela do PC.',
            max_length=60,
            min_length=1,
        ),
    ]


class TvAccessBeginV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.access.begin.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[TvAccessBeginV1Body, Field(title='TvAccessBeginV1Body')]
