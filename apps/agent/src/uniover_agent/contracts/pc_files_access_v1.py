# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PcFilesAccessV1BodyState(RootModel[Literal['on', 'off']]):
    root: Annotated[Literal['on', 'off'], Field(title='PcFilesAccessV1BodyState')]


class PcFilesAccessV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    state: Annotated[PcFilesAccessV1BodyState, Field(title='PcFilesAccessV1BodyState')]
    since: AwareDatetime | None = None
    at: AwareDatetime


class PcFilesAccessV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.files.access.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PcFilesAccessV1Body, Field(title='PcFilesAccessV1Body')]
