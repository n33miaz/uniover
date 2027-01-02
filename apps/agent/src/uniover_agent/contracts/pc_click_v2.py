# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PcClickV2BodyButton(RootModel[Literal['LEFT', 'RIGHT', 'MIDDLE']]):
    root: Annotated[
        Literal['LEFT', 'RIGHT', 'MIDDLE'], Field(title='PcClickV2BodyButton')
    ]


class PcClickV2BodyAction(RootModel[Literal['CLICK', 'DOUBLE']]):
    root: Annotated[Literal['CLICK', 'DOUBLE'], Field(title='PcClickV2BodyAction')] = (
        'CLICK'
    )


class PcClickV2BodyModifiersItem(RootModel[Literal['CTRL', 'ALT', 'SHIFT']]):
    root: Annotated[
        Literal['CTRL', 'ALT', 'SHIFT'], Field(title='PcClickV2BodyModifiersItem')
    ]


class PcClickV2Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    button: Annotated[PcClickV2BodyButton, Field(title='PcClickV2BodyButton')]
    action: Annotated[
        PcClickV2BodyAction | None,
        Field(title='PcClickV2BodyAction', validate_default=True),
    ] = PcClickV2BodyAction('CLICK')
    modifiers: Annotated[
        list[PcClickV2BodyModifiersItem] | None, Field(max_length=3)
    ] = None
    gapMs: Annotated[int | None, Field(ge=0, le=400)] = None
    seq: Annotated[int | None, Field(ge=0, le=2147483647)] = None
    epoch: Annotated[str | None, Field(pattern='^[0-9a-f]{16}$')] = None
    owner: Annotated[
        Literal[True] | None,
        Field(
            description='Só vai como `true`, e só a quem declara `pc.owner.v1`: o comando é da conta que pareou este PC. Sem o campo, o agente o trata como de outra conta (quem recebeu o PC, mesmo o administrador). Só vale o que vem da API: o canal direto recusa o campo num comando do celular.'
        ),
    ] = None


class PcClickV2Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.click.v2']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID | None
    operationId: Annotated[
        str | None,
        Field(
            description='Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.',
            pattern='^[A-Za-z0-9_-]{8,40}$',
        ),
    ] = None
    deviceId: Annotated[
        str | None,
        Field(
            description='O aparelho do app que originou o comando do PC (opcional): um código estável da sessão (a família da sessão do app). Vem junto com `deviceName`, o nome para mostrar ao dono na pergunta "Permitir que <nome> controle este PC?". Só vai a um agente que declarou a capacidade `pc.device.v1` (a aprovação de aparelho novo no PC) e vale também para a oferta do canal direto: o canal herda o aparelho da oferta.',
            pattern='^[A-Za-z0-9_-]{8,64}$',
        ),
    ] = None
    deviceName: Annotated[
        str | None,
        Field(
            description='O nome do aparelho para a pergunta de aprovação no PC (ver `deviceId`): até 60 caracteres, sem texto de controle.',
            max_length=60,
            min_length=1,
        ),
    ] = None
    body: Annotated[PcClickV2Body, Field(title='PcClickV2Body')]
