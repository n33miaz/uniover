# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class PrelogonOfferV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    sessionId: UUID
    sdp: Annotated[
        str, Field(description='A oferta SDP do app.', max_length=16384, min_length=1)
    ]
    token: Annotated[
        str,
        Field(
            description='Token de uso único que a primeira mensagem do canal precisa apresentar.',
            pattern='^[A-Za-z0-9_-]{32,86}$',
        ),
    ]
    tokenTtlSeconds: Annotated[
        int,
        Field(
            description='A vida do token, contada pelo serviço a partir do recebimento.',
            ge=5,
            le=120,
        ),
    ]
    maxLifetimeSeconds: Annotated[
        int,
        Field(
            description='O teto da vida do canal, que nunca passa da sessão do app que o autorizou. A janela da prova, de no máximo 120 s, continua valendo dentro dele.',
            ge=30,
            le=3600,
        ),
    ]


class PrelogonOfferV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['prelogon.offer.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: None
    body: Annotated[PrelogonOfferV1Body, Field(title='PrelogonOfferV1Body')]
