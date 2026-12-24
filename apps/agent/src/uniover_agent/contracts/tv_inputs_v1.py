# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class TvInputsV1BodyInputsItemKind(
    RootModel[Literal['hdmi', 'av', 'antenna', 'other']]
):
    root: Annotated[
        Literal['hdmi', 'av', 'antenna', 'other'],
        Field(title='TvInputsV1BodyInputsItemKind'),
    ]


class TvInputsV1BodyInputsItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    id: Annotated[str, Field(pattern='^[A-Za-z0-9._:/$-]{1,255}$')]
    kind: Annotated[
        TvInputsV1BodyInputsItemKind, Field(title='TvInputsV1BodyInputsItemKind')
    ]
    number: Annotated[int | None, Field(ge=1, le=99)]
    name: Annotated[str | None, Field(max_length=60, min_length=1)]


class TvInputsV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    requestId: UUID
    inputs: Annotated[list[TvInputsV1BodyInputsItem], Field(max_length=32)]
    current: Annotated[str | None, Field(pattern='^[A-Za-z0-9._:/$-]{1,255}$')]
    at: AwareDatetime


class TvInputsV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['tv.inputs.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[TvInputsV1Body, Field(title='TvInputsV1Body')]
