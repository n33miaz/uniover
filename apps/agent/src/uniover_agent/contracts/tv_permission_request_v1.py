# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class TvPermissionRequestV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    tvId: Annotated[str | None, Field(pattern='^[0-9a-f]{16}$')] = None


class TvPermissionRequestV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.permission.request.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[TvPermissionRequestV1Body, Field(title='TvPermissionRequestV1Body')]
