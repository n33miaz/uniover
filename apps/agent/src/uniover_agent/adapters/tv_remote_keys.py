"""Códigos de tecla da Android TV usados pelo adaptador do Remote v2."""

from collections.abc import Mapping
from typing import Final

DIRECTIONS: Final = frozenset({"SHORT", "START_LONG", "END_LONG"})

# Tecla do contrato -> código do Android (`KEYCODE_*`). `POWER` é um interruptor (desliga e, na
# segunda vez, liga): o agente a envia como as demais, mas o gerenciador de sessão não a repete
# logo em seguida (ver `POWER_REPEAT_SECONDS`).
KEY_CODES: Final[Mapping[str, str]] = {
    "POWER": "KEYCODE_POWER",
    "HOME": "KEYCODE_HOME",
    "BACK": "KEYCODE_BACK",
    "UP": "KEYCODE_DPAD_UP",
    "DOWN": "KEYCODE_DPAD_DOWN",
    "LEFT": "KEYCODE_DPAD_LEFT",
    "RIGHT": "KEYCODE_DPAD_RIGHT",
    "OK": "KEYCODE_DPAD_CENTER",
    "VOLUME_UP": "KEYCODE_VOLUME_UP",
    "VOLUME_DOWN": "KEYCODE_VOLUME_DOWN",
    "MUTE": "KEYCODE_VOLUME_MUTE",
    "CHANNEL_UP": "KEYCODE_CHANNEL_UP",
    "CHANNEL_DOWN": "KEYCODE_CHANNEL_DOWN",
    "PLAY_PAUSE": "KEYCODE_MEDIA_PLAY_PAUSE",
    "MENU": "KEYCODE_MENU",
    "MEDIA_NEXT": "KEYCODE_MEDIA_NEXT",
    "MEDIA_PREVIOUS": "KEYCODE_MEDIA_PREVIOUS",
    "INPUT": "KEYCODE_TV_INPUT",
    **{f"NUM_{digit}": f"KEYCODE_{digit}" for digit in range(10)},
}

# Teclas além das básicas que o app pode oferecer como botões extras (a Samsung tem mais).
ANDROID_OPTIONAL_KEYS: Final[tuple[str, ...]] = ("INPUT",)

# Teclas de digitação (`TYPE_*`): letras minúsculas, espaço e pontuação simples, para o agente
# digitar sem passar pelo ADB. Os dígitos usam as teclas `NUM_*` do contrato. São só as teclas
# **sem SHIFT**: a biblioteca aceita `SHIFT_LEFT` com `START_LONG` e `END_LONG`, mas ninguém mediu
# se o serviço da TV aplica o SHIFT à tecla seguinte, então maiúsculas ficam de fora (ver
# `core/tv/text_edit.py`, que decide quais caracteres usam estas teclas).
TYPING_KEY_CODES: Final[Mapping[str, str]] = {
    **{f"TYPE_{letter}": f"KEYCODE_{letter}" for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"},
    "TYPE_SPACE": "KEYCODE_SPACE",
    "TYPE_PERIOD": "KEYCODE_PERIOD",
    "TYPE_COMMA": "KEYCODE_COMMA",
    "TYPE_MINUS": "KEYCODE_MINUS",
    "TYPE_SLASH": "KEYCODE_SLASH",
}

# Teclas de edição de texto: não fazem parte do contrato de teclas (a API não as envia); só o
# agente as usa, para apagar e digitar o que o dono escreve.
EDIT_KEY_CODES: Final[Mapping[str, str]] = {"DEL": "KEYCODE_DEL", **TYPING_KEY_CODES}

# Dormir de verdade (standby), fora do contrato: só o desligamento com leitura a usa, depois de um
# `POWER` que a TV não confirmou. Ao contrário de `POWER`, `KEYCODE_SLEEP` não é interruptor: com a
# TV já dormindo não faz nada, então nunca a liga.
STANDBY_KEY: Final = "STANDBY"
AGENT_KEY_CODES: Final[Mapping[str, str]] = {**EDIT_KEY_CODES, STANDBY_KEY: "KEYCODE_SLEEP"}
