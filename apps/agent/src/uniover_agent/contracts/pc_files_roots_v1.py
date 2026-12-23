# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class PcFilesRootsV1BodyRootsItem(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    id: Annotated[
        str,
        Field(
            description='Identificador de uma raiz; `inbox` é sempre a pasta dos arquivos recebidos.',
            max_length=40,
            min_length=1,
        ),
    ]
    label: Annotated[
        str,
        Field(
            description='Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).',
            max_length=255,
            min_length=1,
        ),
    ]


class PcFilesRootsV1Body(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    roots: Annotated[list[PcFilesRootsV1BodyRootsItem], Field(max_length=24)]
    at: AwareDatetime


class PcFilesRootsV1Message(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
    )
    v: Literal[1]
    id: UUID
    type: Literal['pc.files.roots.v1']
    source: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    target: Annotated[str, Field(pattern='^(api|agent:[a-z0-9][a-z0-9-]*)$')]
    ts: AwareDatetime
    correlationId: UUID
    body: Annotated[PcFilesRootsV1Body, Field(title='PcFilesRootsV1Body')]
