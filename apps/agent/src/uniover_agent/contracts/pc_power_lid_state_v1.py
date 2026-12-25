# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PcPowerLidStateV1BodyAction(
    RootModel[Literal['nothing', 'sleep', 'hibernate', 'shutdown']]
):
    root: Annotated[
        Literal['nothing', 'sleep', 'hibernate', 'shutdown'],
        Field(title='PcPowerLidStateV1BodyAction'),
    ]


class PcPowerLidStateV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    ac: Annotated[
        PcPowerLidStateV1BodyAction, Field(title='PcPowerLidStateV1BodyAction')
    ]
    dc: Annotated[
        PcPowerLidStateV1BodyAction, Field(title='PcPowerLidStateV1BodyAction')
    ]
    at: AwareDatetime


class PcPowerLidStateV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.power.lid.state.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[PcPowerLidStateV1Body, Field(title='PcPowerLidStateV1Body')]
