# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class TvAccessPutV1Body(BaseModel):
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
    sealed: Annotated[
        str,
        Field(
            description='Chave pública descartável (65 bytes), nonce (12 bytes), texto cifrado e etiqueta (16 bytes), nesta ordem, em base64 padrão com preenchimento. O README dá os parâmetros e contracts/tv/seal.v1.json, os vetores.',
            max_length=2048,
            min_length=128,
            pattern='^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=|[A-Za-z0-9+/][AQgw]==)$',
        ),
    ]


class TvAccessPutV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.access.put.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[TvAccessPutV1Body, Field(title='TvAccessPutV1Body')]
