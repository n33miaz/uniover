"""Digitação na TV Samsung: o canal remoto troca o campo inteiro, não insere letras.

Por isso não há diferença a calcular nem `DEL` a enviar: cada texto do app vai completo, e repetir o
mesmo texto não duplica nada. Só chega ao teclado da própria TV (a busca da Samsung, o navegador,
os apps que o usam); quem desenha a própria grade de letras, como a Netflix, não o recebe.
"""

from collections.abc import Callable
from typing import Final

from uniover_agent.core.tv.text_edit import TextControl

# O agente digita nesta TV Samsung. Sem ela o app não mostra a tecla do teclado numa Samsung.
TEXT_CAPABILITY: Final = "tv.text.v1"
# O teclado da TV está fechado: nada foi enviado.
TEXT_FIELD_CLOSED: Final = "text_field_closed"
# O texto foi enviado, mas a TV não deu sinal de que havia um campo para recebê-lo.
TEXT_UNCONFIRMED: Final = "text_unconfirmed"


class WholeFieldText:
    """Manda o texto completo do campo, inclusive vazio, pela sessão da TV."""

    def __init__(self, tv: TextControl) -> None:
        self._tv = tv

    async def set_text(
        self, text: str, *, queued: float = 0.0, validate: Callable[[], None] | None = None
    ) -> None:
        del queued
        await self._tv.send_text(text, validate=validate)
