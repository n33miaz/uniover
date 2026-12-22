# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class KeyId(RootModel[str]):
    root: Annotated[str, Field(pattern='^[0-9a-f]{16}$')]


class Code(RootModel[str]):
    root: Annotated[str, Field(pattern='^[0-9a-f]{64}$')]


class PcUnlockCodesV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    requestId: UUID
    session: Annotated[
        int,
        Field(
            description='Sessão do Windows em que o ajudante roda.', ge=0, le=4294967295
        ),
    ]
    keyIds: Annotated[
        list[KeyId],
        Field(
            description='As chaves públicas fixadas no PC (`keys` do unlock.json): os 16 primeiros caracteres do SHA-256 da chave crua de 32 bytes, em hexadecimal. A API assina com a chave atual se ela estiver aqui, ou com a anterior durante uma troca.',
            max_length=4,
            min_length=1,
        ),
    ]
    codes: Annotated[
        list[Code],
        Field(
            description='Códigos de 32 bytes em hexadecimal minúsculo, sem repetição.',
            max_length=4,
            min_length=1,
        ),
    ]


class PcUnlockCodesV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.unlock.codes.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PcUnlockCodesV1Body, Field(title='PcUnlockCodesV1Body')]
