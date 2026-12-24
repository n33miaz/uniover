"""As entradas da Android TV pelo ADB: as físicas que o sistema registra, e a troca para uma delas.

`dumpsys tv_input` traz, no `TvInputHardwareManager` (AOSP), o que o aparelho tem (`mHardwareList`:
tipo e porta HDMI) e o id de entrada de cada um (`mHardwareInputIdMap`). Só o que está nos dois
entra na lista. O dump não diz qual entrada está na tela nem o nome dela.
"""

import re
from abc import ABC, abstractmethod
from typing import Final
from urllib.parse import quote

from uniover_agent.adapters.tv_adb_parsing import (
    AdbOutput,
    am_start_succeeded,
    clean_lines,
    quote_for_device_shell,
)
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.ports import AdbCommandFailed
from uniover_agent.ports.tv_inputs import MAX_INPUTS, TvInput, TvInputs

INPUTS_COMMAND: Final = "dumpsys tv_input"
# `TvContract.buildChannelUriForPassthroughInput`; o id entra codificado, como no Android.
_PASSTHROUGH: Final = "content://android.media.tv/passthrough/"
# "On TV remotes, switches to viewing live TV" (`KeyEvent.KEYCODE_TV`): a sintonia não é passagem.
_LIVE_TV: Final = "input keyevent KEYCODE_TV"
_HARDWARE = re.compile(r"TvInputHardwareInfo \{id=(\d+), type=(\d+)\b(?:.*?\bhdmi_port=(\d+))?.*\}")
_INPUT_ID = re.compile(r"(\d+): ([A-Za-z0-9._:/$-]{1,255})")
_ID_MAP: Final = "mHardwareInputIdMap:"
# Tipos de `TvInputHardwareInfo`.
_TUNER, _COMPOSITE, _HDMI = 2, 3, 9
_OTHER_NAMES: Final = {
    4: "S-Video",
    5: "SCART",
    6: "Component",
    7: "VGA",
    8: "DVI",
    10: "DisplayPort",
}


def parse_inputs(dump: str) -> TvInputs:
    """As entradas do dump: HDMI pela porta, AV, as outras e uma só antena."""
    hardware: dict[int, tuple[int, int]] = {}
    ids: dict[int, str] = {}
    in_map = False
    for line in clean_lines(dump):
        if found := _HARDWARE.fullmatch(line):
            hardware[int(found[1])] = (int(found[2]), int(found[3] or 0))
        elif line.startswith("m") or not line[0].isdigit():
            in_map = line.startswith(_ID_MAP)
        elif in_map and (entry := _INPUT_ID.fullmatch(line)):
            ids[int(entry[1])] = entry[2]
    known = [
        (kind, port, ids[device]) for device, (kind, port) in hardware.items() if device in ids
    ]
    hdmi = sorted((port, input_id) for kind, port, input_id in known if kind == _HDMI and port)
    av = [input_id for kind, _, input_id in known if kind == _COMPOSITE]
    tuners = [input_id for kind, _, input_id in known if kind == _TUNER]
    items = [TvInput(input_id, "hdmi", port) for port, input_id in hdmi]
    items += [
        TvInput(input_id, "av", index if len(av) > 1 else None)
        for index, input_id in enumerate(av, start=1)
    ]
    items += [
        TvInput(input_id, "other", None, _OTHER_NAMES[kind])
        for kind, _, input_id in known
        if kind in _OTHER_NAMES
    ]
    items += [TvInput(input_id, "antenna") for input_id in tuners[:1]]
    return TvInputs(tuple(items[:MAX_INPUTS]))


class AdbInputs(ABC):
    """As operações sobre as entradas, sobre o canal de quem herda (`AdbTv`)."""

    _lock: PriorityLock

    @abstractmethod
    async def _ensure_connected_locked(self) -> None:
        """Garante a conexão; quem chama já segura a trava."""

    @abstractmethod
    async def _shell(self, command: str) -> AdbOutput:
        """Um comando fixo no shell da TV; quem chama já segura a trava."""

    async def list_inputs(self) -> TvInputs:
        async with self._lock:
            await self._ensure_connected_locked()
            return parse_inputs((await self._shell(INPUTS_COMMAND)).text)

    async def select_input(self, input_id: str) -> None:
        async with self._lock.urgent():
            await self._ensure_connected_locked()
            listed = parse_inputs((await self._shell(INPUTS_COMMAND)).text).items
            chosen = next((item for item in listed if item.id == input_id), None)
            if chosen is None:
                raise ValueError("a TV não tem essa entrada")
            if chosen.kind == "antenna":
                pressed = await self._shell(_LIVE_TV)
                done = not any(
                    line.startswith("Error") or "Exception" in line
                    for line in clean_lines(pressed.text)
                )
            else:
                uri = quote_for_device_shell(_PASSTHROUGH + quote(chosen.id, safe=""))
                started = await self._shell(f"am start -a android.intent.action.VIEW -d {uri}")
                done = am_start_succeeded(started.text)
            if not done:
                raise AdbCommandFailed("a TV não conseguiu trocar de entrada")
