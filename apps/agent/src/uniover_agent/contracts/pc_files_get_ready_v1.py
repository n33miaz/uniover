# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class PcFilesGetReadyV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    size: Annotated[
        int,
        Field(
            description='Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.',
            ge=0,
            le=9007199254740991,
        ),
    ]
    offset: Annotated[
        int,
        Field(
            description='Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.',
            ge=0,
            le=9007199254740991,
        ),
    ]
    at: AwareDatetime


class PcFilesGetReadyV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.files.get.ready.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PcFilesGetReadyV1Body, Field(title='PcFilesGetReadyV1Body')]
