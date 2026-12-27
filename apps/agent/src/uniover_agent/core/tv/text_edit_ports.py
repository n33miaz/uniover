"""O que a digitação pede à sessão da TV e ao canal ADB (ver `text_edit`)."""

from collections.abc import Callable
from typing import Protocol


class TextControl(Protocol):
    """O que a digitação pede à sessão da TV (o `TvSessionManager` implementa)."""

    async def send_edit_key(
        self,
        key: str,
        *,
        validate: Callable[[], None],
        retry_uncertain: bool = True,
    ) -> None: ...

    async def send_text(self, text: str, *, validate: Callable[[], None] | None = None) -> None: ...

    async def wake(self) -> None: ...


class AdbTyping(Protocol):
    """O pedaço do canal ADB que digita (o adaptador implementa `TvAdb`).

    Se o adaptador também expõe `last_input_wait_seconds` (quanto o último `input_text` esperou a
    trava do ADB, que os comandos de apps compartilham), o valor entra no resumo do log.
    """

    async def input_text(
        self, text: str, *, before_send: Callable[[], None] | None = None
    ) -> None: ...
