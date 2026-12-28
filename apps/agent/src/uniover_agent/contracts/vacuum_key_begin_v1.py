# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class VacuumKeyBeginV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    robotId: UUID
    name: Annotated[
        str,
        Field(
            description='O nome que a pessoa deu ao robô, só para a janela do PC.',
            max_length=60,
            min_length=1,
        ),
    ]


class VacuumKeyBeginV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['vacuum.key.begin.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[VacuumKeyBeginV1Body, Field(title='VacuumKeyBeginV1Body')]
