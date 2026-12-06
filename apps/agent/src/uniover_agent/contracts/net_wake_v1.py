# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class NetWakeV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    mac: Annotated[
        str,
        Field(
            description='MAC do aparelho a acordar, seis pares hexadecimais separados por dois-pontos.',
            pattern='^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$',
        ),
    ]


class NetWakeV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['net.wake.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[NetWakeV1Body, Field(title='NetWakeV1Body')]
