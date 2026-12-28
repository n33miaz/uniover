# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class VacuumStateV1BodyControlsItemKind(
    RootModel[Literal['switch', 'choice', 'info', 'action']]
):
    root: Annotated[
        Literal['switch', 'choice', 'info', 'action'],
        Field(title='VacuumStateV1BodyControlsItemKind'),
    ]


class VacuumStateV1BodyControlsItemPlace(RootModel[Literal['main', 'comfort', 'info']]):
    root: Annotated[
        Literal['main', 'comfort', 'info'],
        Field(
            description='Onde o app o desenha.',
            title='VacuumStateV1BodyControlsItemPlace',
        ),
    ]


class VacuumStateV1BodyControlsItemValue1(RootModel[int]):
    root: Annotated[
        int,
        Field(
            description='Ausente só em `action`. `null`: o robô não disse, ou disse algo que a tabela não tem.',
            ge=0,
            title='VacuumStateV1BodyControlsItemValue',
        ),
    ]


class VacuumStateV1BodyControlsItemValue2(RootModel[str]):
    root: Annotated[
        str,
        Field(
            description='Ausente só em `action`. `null`: o robô não disse, ou disse algo que a tabela não tem.',
            max_length=32,
            min_length=1,
            title='VacuumStateV1BodyControlsItemValue',
        ),
    ]


class VacuumStateV1BodyControlsItemValue(
    RootModel[
        bool
        | VacuumStateV1BodyControlsItemValue1
        | VacuumStateV1BodyControlsItemValue2
        | None
    ]
):
    root: Annotated[
        bool | VacuumStateV1BodyControlsItemValue1 | VacuumStateV1BodyControlsItemValue2 | None,
        Field(
            description='Ausente só em `action`. `null`: o robô não disse, ou disse algo que a tabela não tem.',
            title='VacuumStateV1BodyControlsItemValue',
        ),
    ]


class VacuumStateV1BodyControlsItemOptionsItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    id: Annotated[str, Field(max_length=32, min_length=1)]
    label: Annotated[str, Field(max_length=60, min_length=1)]


class VacuumStateV1BodyControlsItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    id: Annotated[
        str,
        Field(
            description='O nome que `vacuum.command.v1` repete em `control`.',
            max_length=32,
            min_length=1,
        ),
    ]
    kind: Annotated[
        VacuumStateV1BodyControlsItemKind,
        Field(title='VacuumStateV1BodyControlsItemKind'),
    ]
    place: Annotated[
        VacuumStateV1BodyControlsItemPlace,
        Field(
            description='Onde o app o desenha.',
            title='VacuumStateV1BodyControlsItemPlace',
        ),
    ]
    label: Annotated[str, Field(max_length=60, min_length=1)]
    value: Annotated[
        VacuumStateV1BodyControlsItemValue | None,
        Field(
            description='Ausente só em `action`. `null`: o robô não disse, ou disse algo que a tabela não tem.',
            title='VacuumStateV1BodyControlsItemValue',
        ),
    ] = None
    options: Annotated[
        list[VacuumStateV1BodyControlsItemOptionsItem] | None,
        Field(
            description='As palavras que `value` pode ser, na ordem da tabela. Ausente quando ele não é uma palavra.',
            max_length=32,
            min_length=1,
        ),
    ] = None
    unit: Annotated[
        str | None,
        Field(
            description='Ausente quando não há unidade; nunca `null`.',
            max_length=8,
            min_length=1,
        ),
    ] = None


class VacuumStateV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    robotId: UUID
    controls: Annotated[
        list[VacuumStateV1BodyControlsItem],
        Field(
            description='Um de cada `id`, na ordem da tabela.',
            max_length=32,
            min_length=1,
        ),
    ]


class VacuumStateV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['vacuum.state.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[VacuumStateV1Body, Field(title='VacuumStateV1Body')]
