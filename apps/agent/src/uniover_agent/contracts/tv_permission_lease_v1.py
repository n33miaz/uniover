# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class TvPermissionLeaseV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    leaseId: UUID
    seconds: Annotated[
        int,
        Field(
            description='Por quanto tempo vale a partir de agora; 0 encerra (a tela fechou ou foi para o fundo).',
            ge=0,
            le=120,
        ),
    ]


class TvPermissionLeaseV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.permission.lease.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[TvPermissionLeaseV1Body, Field(title='TvPermissionLeaseV1Body')]
