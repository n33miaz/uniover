"""Leituras puras do que o Windows informa ao controle do PC: os monitores em pixels físicos e as
capacidades de energia. Quem chama a API do Windows é o `pc_windows.py`, que continua oferecendo
estes nomes."""

from collections.abc import Callable, Sequence
from typing import Final, Protocol

from uniover_agent.core.pc.absolute import MonitorArea

# `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2`: com ele a thread lê os retângulos em pixels físicos
# de cada monitor, como a tela ao vivo (que liga o mesmo modo no processo dela) os anuncia.
PER_MONITOR_AWARE_V2: Final = -4


class _MonitorLike(Protocol):
    @property
    def id(self) -> int: ...
    @property
    def left(self) -> int: ...
    @property
    def top(self) -> int: ...
    @property
    def width(self) -> int: ...
    @property
    def height(self) -> int: ...


def read_physical_layout(
    set_context: Callable[[int], int], enumerate_monitors: Callable[[], Sequence[_MonitorLike]]
) -> list[MonitorArea]:
    """Os monitores em pixels físicos: a enumeração roda com a thread no modo de DPI por monitor
    (o processo do agente não liga modo nenhum, e sem isso um monitor a 125 % ou 150 % viria em
    pixels lógicos) e o modo anterior volta no fim. A ordem e os números são os da tela ao vivo."""
    previous = set_context(PER_MONITOR_AWARE_V2)
    try:
        return [
            MonitorArea(item.id, item.left, item.top, item.width, item.height)
            for item in enumerate_monitors()
        ]
    finally:
        if previous:
            set_context(previous)


# Posição de `HiberFilePresent` em `SYSTEM_POWER_CAPABILITIES` (depois de oito BOOLEAN de um byte).
_HIBER_FILE_PRESENT = 8


def hiber_file_present(capabilities: bytes) -> bool:
    """O arquivo de hibernação existe (a hibernação está ligada), pela `SYSTEM_POWER_CAPABILITIES`
    que o Windows preencheu. Estrutura curta demais conta como desligada."""
    return len(capabilities) > _HIBER_FILE_PRESENT and bool(capabilities[_HIBER_FILE_PRESENT])


# Posição de `LidPresent` na mesma estrutura (depois dos botões de ligar e de suspender).
_LID_PRESENT = 2


def lid_present(capabilities: bytes) -> bool:
    """O PC tem tampa, pela mesma estrutura. Curta demais conta como sem tampa."""
    return len(capabilities) > _LID_PRESENT and bool(capabilities[_LID_PRESENT])
