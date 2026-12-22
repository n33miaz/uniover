# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class Proof(RootModel[str]):
    root: Annotated[str, Field(pattern='^[0-9a-f]{198}$')]


class PcUnlockProofsV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    requestId: UUID
    proofs: Annotated[
        list[Proof],
        Field(
            description='Provas de 99 bytes em hexadecimal minúsculo.',
            max_length=4,
            min_length=1,
        ),
    ]


class PcUnlockProofsV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.unlock.proofs.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[PcUnlockProofsV1Body, Field(title='PcUnlockProofsV1Body')]
