# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PresenceStateV1BodySession(RootModel[Literal['none', 'open', 'locked']]):
    root: Annotated[
        Literal['none', 'open', 'locked'],
        Field(
            description='A sessão do usuário no PC. `none`: ninguém entrou no Windows. `open`: há uma sessão ativa e desbloqueada. `locked`: há sessão, mas bloqueada ou desconectada (troca de usuário, RDP desconectado).',
            title='PresenceStateV1BodySession',
        ),
    ]


class PresenceStateV1BodyAgent(RootModel[Literal['running', 'stopped', 'unknown']]):
    root: Annotated[
        Literal['running', 'stopped', 'unknown'],
        Field(
            description='O agente da sessão. `running`: o agente pareado está no ar numa sessão. `stopped`: não está. `unknown`: o serviço não conseguiu saber.',
            title='PresenceStateV1BodyAgent',
        ),
    ]


class PresenceStateV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    uptimeSeconds: Annotated[
        int,
        Field(
            description='Segundos inteiros desde que o Windows ligou (`GetTickCount64`), como o `uptimeSeconds` do `agent.hello.v1`. A API calcula "ligado desde" com o próprio relógio e guarda só em memória.',
            ge=0,
            le=315360000,
        ),
    ]
    session: Annotated[
        PresenceStateV1BodySession,
        Field(
            description='A sessão do usuário no PC. `none`: ninguém entrou no Windows. `open`: há uma sessão ativa e desbloqueada. `locked`: há sessão, mas bloqueada ou desconectada (troca de usuário, RDP desconectado).',
            title='PresenceStateV1BodySession',
        ),
    ]
    agent: Annotated[
        PresenceStateV1BodyAgent,
        Field(
            description='O agente da sessão. `running`: o agente pareado está no ar numa sessão. `stopped`: não está. `unknown`: o serviço não conseguiu saber.',
            title='PresenceStateV1BodyAgent',
        ),
    ]
    serviceVersion: Annotated[
        str,
        Field(
            description='Versão do serviço de presença (o pacote e, depois do mais, o commit), para a manutenção: a atualização automática do agente não troca o serviço.',
            max_length=64,
            min_length=1,
            pattern='^[0-9A-Za-z.+-]+$',
        ),
    ]


class PresenceStateV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['presence.state.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: None
    body: Annotated[PresenceStateV1Body, Field(title='PresenceStateV1Body')]
