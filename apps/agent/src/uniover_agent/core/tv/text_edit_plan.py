"""Plano de edição: o que digitar, por quais teclas e por qual canal."""

import string
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final

# Caractere -> tecla do controle (`KEYCODE_*` do Android, escolhido pelo adaptador). Só entram os
# caracteres que a tecla **sozinha** (sem SHIFT) produz em qualquer mapa de teclas do Android:
# a-z minúsculas, 0-9, espaço e `.` `,` `-` `/`. Ficam de fora, e seguem pelo canal de sempre:
#
# * maiúsculas e `_`: precisam de SHIFT. A biblioteca até aceita `SHIFT_LEFT` com `START_LONG` e
#   `END_LONG`, mas se o serviço da TV aplica o SHIFT na tecla seguinte ninguém mediu; não se
#   inventa (sairia minúscula, ou o SHIFT ficaria preso);
# * `@` e os demais símbolos: o caractere depende do mapa de teclas da TV, que não dá para conferir
#   daqui. Entram quando a medição na TV real provar.
TYPING_KEYS: Final[Mapping[str, str]] = {
    **{letter: f"TYPE_{letter.upper()}" for letter in string.ascii_lowercase},
    **{str(digit): f"NUM_{digit}" for digit in range(10)},
    " ": "TYPE_SPACE",
    ".": "TYPE_PERIOD",
    ",": "TYPE_COMMA",
    "-": "TYPE_MINUS",
    "/": "TYPE_SLASH",
}

CHANNEL_NONE: Final = "nenhum"
CHANNEL_KEYS: Final = "teclas"
CHANNEL_ADB: Final = "adb"
CHANNEL_REMOTE: Final = "remote"


@dataclass(frozen=True, slots=True)
class TextEdit:
    """O que fazer no campo: apagar `delete` caracteres do fim e digitar `insert`."""

    delete: int
    insert: str


def plan_edit(old: str, new: str) -> TextEdit:
    """Diferença mínima entre o que o agente digitou (`old`) e o que o dono quer (`new`)."""
    common = 0
    for before, after in zip(old, new, strict=False):
        if before != after:
            break
        common += 1
    return TextEdit(len(old) - common, new[common:])


def typing_keys(text: str) -> list[str] | None:
    """Uma tecla por caractere, ou `None` se algum não tem tecla segura (ou se o texto é vazio)."""
    if not text:
        return None
    keys: list[str] = []
    for char in text:
        key = TYPING_KEYS.get(char)
        if key is None:
            return None
        keys.append(key)
    return keys
