# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class PrelogonProofV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    sessionId: UUID
    proof: Annotated[
        str,
        Field(
            description='Prova de 99 bytes em hexadecimal minúsculo: versão (1), código (32), janela em segundos (u16 little-endian, de 1 a 120) e assinatura Ed25519 (64).',
            pattern='^01[0-9a-f]{196}$',
        ),
    ]


class PrelogonProofV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['prelogon.proof.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: None
    body: Annotated[PrelogonProofV1Body, Field(title='PrelogonProofV1Body')]
