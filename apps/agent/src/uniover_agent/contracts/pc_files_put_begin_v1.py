# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, RootModel


class PathItem(RootModel[str]):
    root: Annotated[
        str,
        Field(
            description='Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).',
            max_length=255,
            min_length=1,
        ),
    ]


class PcFilesPutBeginV1BodyFolder(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    root: Annotated[
        str,
        Field(
            description='Identificador de uma raiz; `inbox` é sempre a pasta dos arquivos recebidos.',
            max_length=40,
            min_length=1,
        ),
    ]
    path: Annotated[list[PathItem], Field(max_length=120)]


class PcFilesPutBeginV1BodyConflict(RootModel[Literal['rename', 'replace', 'refuse']]):
    root: Annotated[
        Literal['rename', 'replace', 'refuse'],
        Field(
            description='O que fazer se o nome já existe no destino: `rename` (padrão, o novo vira `nome (2).ext`), `replace` (só depois de a pessoa responder que quer substituir) ou `refuse` (não muda nada e responde o erro `exists`, para o app perguntar).',
            title='PcFilesPutBeginV1BodyConflict',
        ),
    ]


class PcFilesPutBeginV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    transferId: UUID
    folder: Annotated[
        PcFilesPutBeginV1BodyFolder,
        Field(
            description='Uma pasta do PC: o identificador de uma raiz publicada em `pc.files.roots.v1` e os nomes das pastas abaixo dela (nenhum é a própria raiz). O caminho do sistema nunca viaja.',
            title='PcFilesPutBeginV1BodyFolder',
        ),
    ]
    name: Annotated[
        str,
        Field(
            description='Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).',
            max_length=255,
            min_length=1,
        ),
    ]
    size: Annotated[
        int,
        Field(
            description='Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.',
            ge=0,
            le=9007199254740991,
        ),
    ]
    conflict: Annotated[
        PcFilesPutBeginV1BodyConflict | None,
        Field(
            description='O que fazer se o nome já existe no destino: `rename` (padrão, o novo vira `nome (2).ext`), `replace` (só depois de a pessoa responder que quer substituir) ou `refuse` (não muda nada e responde o erro `exists`, para o app perguntar).',
            title='PcFilesPutBeginV1BodyConflict',
        ),
    ] = None


class PcFilesPutBeginV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.files.put.begin.v1']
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
    body: Annotated[PcFilesPutBeginV1Body, Field(title='PcFilesPutBeginV1Body')]
