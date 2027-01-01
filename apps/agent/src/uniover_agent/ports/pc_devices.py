"""Portas da aprovação de aparelho novo no PC: onde as decisões ficam e como o dono é perguntado."""

from dataclasses import dataclass
from enum import StrEnum
from typing import Final, Protocol, runtime_checkable


class ApprovalScope(StrEnum):
    CONTROL = "control"
    SCREEN = "screen"
    POWER = "power"


# Where an approval came from: the grant the owner gave once for the files (`grant`), or an answer
# of its own (`asked`: the window on the PC, or the permission of the installation for the control).
ORIGIN_ASKED: Final = "asked"
ORIGIN_GRANT: Final = "grant"


@dataclass(frozen=True, slots=True)
class DeviceRecord:
    """A decisão do dono sobre um aparelho: `approved` ou `denied`, o nome que ele viu e quando.

    `retired`: a device whose records were dropped to make room, and that the owner had refused or
    that had proved a key. It has no decision, but it is not a new device."""

    state: str
    name: str
    at: float
    origin: str = ORIGIN_ASKED


class OwnerGrant(Protocol):
    """The permission the owner gave once, for every device of the account."""

    def allows(self, device: str) -> bool:
        """Whether it holds now for this new device (the summary of its id)."""
        ...

    def approved(self, device: str, name: str) -> None:
        """A new device was just approved by it."""
        ...

    def distrust(self) -> None:
        """Past decisions were lost: who is new can no longer be known."""
        ...

    def loss_saved(self) -> bool:
        """Whether that loss is on disk, so what showed it may be written over."""
        ...


class DeviceStore(Protocol):
    """As decisões guardadas neste PC (sobrevivem ao reinício do agente)."""

    def load(self) -> dict[str, DeviceRecord]: ...

    def save(self, records: dict[str, DeviceRecord]) -> None: ...

    def api_seen(self) -> bool:
        """A API já listou `pc.device.v1` alguma vez (então "não listou" depois é suspeito)."""
        ...

    def mark_api_seen(self) -> None: ...


@runtime_checkable
class CheckedDeviceStore(DeviceStore, Protocol):
    """A store that can tell a list with nothing from one that it could not read."""

    def intact(self) -> bool:
        """Whether the last `load` read every decision there was (no file yet counts as all)."""
        ...


class ApprovalPrompt(Protocol):
    """Pergunta ao dono, NO PC, se o aparelho pode controlá-lo."""

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        """`True` permitiu, `False` recusou, `None` não deu para perguntar (sem janela). `code` é o
        código curto da sessão, mostrado junto do nome."""
        ...

    async def aclose(self) -> None:
        """Fecha a janela que estiver aberta (o agente está encerrando) e espera ela terminar."""
        ...
