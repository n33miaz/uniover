# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PrelogonResultV1BodyReason(
    RootModel[Literal['not_ready', 'busy', 'proof', 'failed']]
):
    root: Annotated[
        Literal['not_ready', 'busy', 'proof', 'failed'],
        Field(
            description='Só na recusa. `not_ready`: o modo está fechado. `busy`: já há uma conexão em andamento. `proof`: a prova não vale. `failed`: a conexão não pôde ser montada.',
            title='PrelogonResultV1BodyReason',
        ),
    ]


class PrelogonResultV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    sessionId: UUID
    accepted: Annotated[
        bool, Field(description='Verdadeiro só quando o ajudante aceitou a prova.')
    ]
    reason: Annotated[
        PrelogonResultV1BodyReason | None,
        Field(
            description='Só na recusa. `not_ready`: o modo está fechado. `busy`: já há uma conexão em andamento. `proof`: a prova não vale. `failed`: a conexão não pôde ser montada.',
            title='PrelogonResultV1BodyReason',
        ),
    ] = None


class PrelogonResultV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['prelogon.result.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PrelogonResultV1Body, Field(title='PrelogonResultV1Body')]
