"""Porta das entradas da TV (HDMI, AV, antena): só as que a própria TV diz ter."""

from dataclasses import dataclass
from typing import Final, Literal, Protocol

TvInputKind = Literal["hdmi", "av", "antenna", "other"]

# Limites do contrato de `tv.inputs.v1`.
MAX_INPUTS: Final = 32
INPUT_NAME_MAX: Final = 60


@dataclass(frozen=True, slots=True)
class TvInput:
    """Uma entrada: `id` estável, tipo, número e o nome que a TV dá (nunca vai para o registro)."""

    id: str
    kind: TvInputKind
    number: int | None = None
    name: str | None = None


@dataclass(frozen=True, slots=True)
class TvInputs:
    """O que a TV listou (vazio se não lista) e o `id` na tela, ou `None` se ela não diz."""

    items: tuple[TvInput, ...] = ()
    current: str | None = None


class TvInputDriver(Protocol):
    async def list_inputs(self) -> TvInputs:
        """Lê as entradas na TV. Levanta `TvChannelError` se ela não respondeu."""
        ...

    async def select_input(self, input_id: str) -> None:
        """Troca para uma entrada da lista de agora; `ValueError`, sem envio, para outra."""
        ...
