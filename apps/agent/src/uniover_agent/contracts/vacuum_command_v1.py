# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class VacuumCommandV1BodyValue1(RootModel[str]):
    root: Annotated[
        str,
        Field(
            description='Uma palavra de `options`, ou verdadeiro ou falso. Ausente, nunca `null`, numa ação.',
            max_length=32,
            min_length=1,
            title='VacuumCommandV1BodyValue',
        ),
    ]


class VacuumCommandV1BodyValue(RootModel[bool | VacuumCommandV1BodyValue1]):
    root: Annotated[
        bool | VacuumCommandV1BodyValue1,
        Field(
            description='Uma palavra de `options`, ou verdadeiro ou falso. Ausente, nunca `null`, numa ação.',
            title='VacuumCommandV1BodyValue',
        ),
    ]


class VacuumCommandV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    robotId: UUID
    control: Annotated[
        str,
        Field(
            description='O `id` de um dos `controls` do robô.',
            max_length=32,
            min_length=1,
        ),
    ]
    value: Annotated[
        VacuumCommandV1BodyValue | None,
        Field(
            description='Uma palavra de `options`, ou verdadeiro ou falso. Ausente, nunca `null`, numa ação.',
            title='VacuumCommandV1BodyValue',
        ),
    ] = None


class VacuumCommandV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['vacuum.command.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    body: Annotated[VacuumCommandV1Body, Field(title='VacuumCommandV1Body')]
