# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class KeyId(RootModel[str]):
    root: Annotated[str, Field(pattern='^[0-9a-f]{16}$')]


class PrelogonChallengeV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    sessionId: UUID
    windowsSession: Annotated[
        int,
        Field(
            description='Sessão do Windows em que o ajudante roda; entra na assinatura.',
            ge=0,
            le=4294967295,
        ),
    ]
    keyIds: Annotated[
        list[KeyId],
        Field(
            description='As chaves públicas fixadas no PC: os 16 primeiros caracteres do SHA-256 da chave crua de 32 bytes, em hexadecimal, como em pc.unlock.codes.v1.',
            max_length=4,
            min_length=1,
        ),
    ]
    code: Annotated[
        str,
        Field(
            description='Código de 32 bytes em hexadecimal minúsculo.',
            pattern='^[0-9a-f]{64}$',
        ),
    ]


class PrelogonChallengeV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['prelogon.challenge.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PrelogonChallengeV1Body, Field(title='PrelogonChallengeV1Body')]
