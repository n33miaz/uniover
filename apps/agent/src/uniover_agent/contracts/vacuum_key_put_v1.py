# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class VacuumKeyPutV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    robotId: UUID
    sealed: Annotated[
        str,
        Field(
            description='Chave pública descartável (65 bytes), nonce (12 bytes), texto cifrado e etiqueta (16 bytes), nesta ordem, em base64 padrão com preenchimento. O README dá os parâmetros e contracts/vacuum/seal.v1.json, os vetores.',
            max_length=2048,
            min_length=128,
            pattern='^[A-Za-z0-9+/]+={0,2}$',
        ),
    ]


class VacuumKeyPutV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['vacuum.key.put.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[VacuumKeyPutV1Body, Field(title='VacuumKeyPutV1Body')]
