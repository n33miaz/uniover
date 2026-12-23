# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class PcFilesPutReadyV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    offset: Annotated[
        int,
        Field(
            description='Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.',
            ge=0,
            le=9007199254740991,
        ),
    ]
    missingBytes: Annotated[int | None, Field(ge=1, le=9007199254740991)] = None
    at: AwareDatetime


class PcFilesPutReadyV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.files.put.ready.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PcFilesPutReadyV1Body, Field(title='PcFilesPutReadyV1Body')]
