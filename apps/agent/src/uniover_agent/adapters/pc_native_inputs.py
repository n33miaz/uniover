"""As estruturas do `SendInput` e a conversão de um evento para o formato do Windows.

Só importável no Windows; quem envia é o `pc_windows.py`, que continua oferecendo estes nomes.
"""

import ctypes
from ctypes import wintypes

from uniover_agent.adapters.pc_inputs import RawInput


class _MouseInput(ctypes.Structure):
    _fields_ = (
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    )


class _KeyboardInput(ctypes.Structure):
    _fields_ = (
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    )


class _InputUnion(ctypes.Union):
    # `mi` define o tamanho da união (é a maior): sem ela o `sizeof(INPUT)` sai errado.
    _fields_ = (("mi", _MouseInput), ("ki", _KeyboardInput))


class _Input(ctypes.Structure):
    _fields_ = (("type", wintypes.DWORD), ("union", _InputUnion))


_INPUT_MOUSE = 0
_INPUT_KEYBOARD = 1


def to_native(raw: RawInput) -> _Input:
    """Um evento no formato do Windows (separado do envio, para ser conferido sem enviar)."""
    if raw.kind == "mouse":
        mouse = _MouseInput(raw.dx, raw.dy, raw.data & 0xFFFFFFFF, raw.flags, 0, 0)
        return _Input(_INPUT_MOUSE, _InputUnion(mi=mouse))
    keyboard = _KeyboardInput(raw.vk, raw.scan, raw.flags, 0, 0)
    return _Input(_INPUT_KEYBOARD, _InputUnion(ki=keyboard))


def native_size() -> int:
    return ctypes.sizeof(_Input)
