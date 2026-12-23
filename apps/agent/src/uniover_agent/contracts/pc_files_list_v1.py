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


class PcFilesListV1BodyFolder(BaseModel):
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


class PcFilesListV1BodyItemsItemKind(RootModel[Literal['file', 'folder']]):
    root: Annotated[
        Literal['file', 'folder'], Field(title='PcFilesListV1BodyItemsItemKind')
    ]


class PcFilesListV1BodyItemsItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    name: Annotated[
        str,
        Field(
            description='Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).',
            max_length=255,
            min_length=1,
        ),
    ]
    kind: Annotated[
        PcFilesListV1BodyItemsItemKind, Field(title='PcFilesListV1BodyItemsItemKind')
    ]
    size: Annotated[
        int,
        Field(
            description='Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.',
            ge=0,
            le=9007199254740991,
        ),
    ]
    modifiedAt: AwareDatetime
    onPc: Annotated[
        bool,
        Field(
            description='Falso quando o item só está na nuvem: aparece na lista e não pode ser buscado.'
        ),
    ]


class PcFilesListV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    folder: Annotated[
        PcFilesListV1BodyFolder,
        Field(
            description='Uma pasta do PC: o identificador de uma raiz publicada em `pc.files.roots.v1` e os nomes das pastas abaixo dela (nenhum é a própria raiz). O caminho do sistema nunca viaja.',
            title='PcFilesListV1BodyFolder',
        ),
    ]
    items: Annotated[list[PcFilesListV1BodyItemsItem], Field(max_length=100)]
    cursor: Annotated[
        str | None,
        Field(
            description='Continuação opaca de `pc.files.list.v1`: volta como veio.',
            max_length=200,
            min_length=1,
        ),
    ] = None
    at: AwareDatetime


class PcFilesListV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.files.list.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PcFilesListV1Body, Field(title='PcFilesListV1Body')]
