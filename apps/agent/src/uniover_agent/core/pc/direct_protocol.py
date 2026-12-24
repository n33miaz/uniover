"""Validacao de tipos primitivos e custos dos pedidos do canal direto."""

import math
from datetime import UTC, datetime

from uniover_agent.core.pc.absolute import TAP_TYPE

MAX_KEY_REPEAT = 50
MAX_ERASE = 200


def iso(milliseconds: float) -> str:
    return (
        datetime.fromtimestamp(milliseconds / 1000.0, UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def as_int(value: object) -> int | None:
    """O inteiro de um campo do protocolo; `None` para o que nao e."""
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def as_millis(value: object) -> float | None:
    """O instante em ms do protocolo; `None` se nao e numero finito."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def text_of(value: object) -> str | None:
    """Um campo de texto da oferta (o esquema já o fixou); ausente, `None`."""
    return value if isinstance(value, str) else None


def scopes_of(value: object) -> list[str] | None:
    """Os escopos da oferta (o esquema já os fixou); sem o campo, `None`: só o PC, como sempre."""
    if not isinstance(value, list):
        return None
    return [item for item in value if isinstance(item, str)]


def is_release(message_type: str, body: dict[str, object]) -> bool:
    """Soltar um botao ou modificador: nunca expira e nunca disputa taxa."""
    return message_type in ("pc.click.v1", "pc.key.v2", TAP_TYPE) and body.get("action") == "UP"


def press_cost(message_type: str, body: dict[str, object]) -> int:
    """Quantas teclas um pedido aperta, incluindo repeticoes e apagados."""
    if message_type in ("pc.text.v2", "pc.text.v3"):
        erase = as_int(body.get("erase"))
        presses = (max(0, min(MAX_ERASE, erase)) if erase is not None else 0) + (
            1 if body.get("key") is not None else 0
        )
        text = body.get("text")
        if message_type == "pc.text.v3" and isinstance(text, str):
            presses += text.count("\n") + text.count("\t")
        return max(1, presses)
    if message_type != "pc.key.v2":
        return 1
    repeat = as_int(body.get("repeat"))
    return max(1, min(MAX_KEY_REPEAT, repeat)) if repeat is not None else 1


def bucket(value: float | None, edges: tuple[int, ...]) -> str:
    """Texto fixo por faixa para o resumo de diagnostico."""
    if value is None:
        return "sem medida"
    for edge in edges:
        if value < edge:
            return f"abaixo de {edge} ms"
    return f"{edges[-1]} ms ou mais"
