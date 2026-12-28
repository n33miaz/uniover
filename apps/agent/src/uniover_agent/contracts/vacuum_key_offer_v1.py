# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class VacuumKeyOfferV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    publicKey: Annotated[
        str,
        Field(
            description='O ponto P-256 sem compressão (65 bytes, o primeiro é 04) em base64 padrão, com preenchimento.',
            max_length=88,
            min_length=88,
            pattern='^B[A-P][A-Za-z0-9+/]{84}[AEIMQUYcgkosw048]=$',
        ),
    ]


class VacuumKeyOfferV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['vacuum.key.offer.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[VacuumKeyOfferV1Body, Field(title='VacuumKeyOfferV1Body')]
