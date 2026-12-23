# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PrelogonStateV1BodyState(RootModel[Literal['ready', 'connected', 'closed']]):
    root: Annotated[
        Literal['ready', 'connected', 'closed'],
        Field(
            description='`ready`: ninguém entrou no Windows e uma conexão pode ser pedida. `connected`: há uma conexão em andamento. `closed`: nenhuma conexão é aceita, e `reason` diz por quê.',
            title='PrelogonStateV1BodyState',
        ),
    ]


class PrelogonStateV1BodyReason(
    RootModel[Literal['off', 'lock_invalid', 'signed_in', 'unknown', 'unavailable']]
):
    root: Annotated[
        Literal['off', 'lock_invalid', 'signed_in', 'unknown', 'unavailable'],
        Field(
            description='Só com `closed`. `off`: o modo está desligado no PC. `lock_invalid`: a trava do PC falta ou não vale. `signed_in`: alguém entrou no Windows, mesmo com a sessão desconectada. `unknown`: não deu para saber se alguém entrou, e na dúvida o modo fica fechado. `unavailable`: a tela de entrada não pode ser atendida agora.',
            title='PrelogonStateV1BodyReason',
        ),
    ]


class PrelogonStateV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    state: Annotated[
        PrelogonStateV1BodyState,
        Field(
            description='`ready`: ninguém entrou no Windows e uma conexão pode ser pedida. `connected`: há uma conexão em andamento. `closed`: nenhuma conexão é aceita, e `reason` diz por quê.',
            title='PrelogonStateV1BodyState',
        ),
    ]
    reason: Annotated[
        PrelogonStateV1BodyReason | None,
        Field(
            description='Só com `closed`. `off`: o modo está desligado no PC. `lock_invalid`: a trava do PC falta ou não vale. `signed_in`: alguém entrou no Windows, mesmo com a sessão desconectada. `unknown`: não deu para saber se alguém entrou, e na dúvida o modo fica fechado. `unavailable`: a tela de entrada não pode ser atendida agora.',
            title='PrelogonStateV1BodyReason',
        ),
    ] = None
    serviceVersion: Annotated[
        str,
        Field(
            description='Versão do serviço da tela de entrada, no formato da `serviceVersion` de `presence.state.v1`.',
            max_length=64,
            min_length=1,
            pattern='^[0-9A-Za-z.+-]+$',
        ),
    ]


class PrelogonStateV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['prelogon.state.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: None
    body: Annotated[PrelogonStateV1Body, Field(title='PrelogonStateV1Body')]
