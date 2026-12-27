"""Envia o acréscimo por ADB e por teclas do controle, e o que cada um prova (ver `text_edit`)."""

import asyncio
import unicodedata
from collections.abc import Awaitable, Callable

from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.core.tv.text_edit_ports import AdbTyping, TextControl
from uniover_agent.core.tv.text_edit_state import _FieldState
from uniover_agent.core.tv.text_edit_trace import _Trace
from uniover_agent.ports import AdbError, AdbNotReady, adb_text_groups


class _ChannelTyping:
    """Os envios do `TextReconciler`, que é o dono do estado e das validações declarados aqui."""

    _f: _FieldState
    _adb: AdbTyping | None
    _adb_group_chars: int
    _adb_confirmed: int
    _socket_keys: int
    _unconfirmed_text: str
    _resyncing: bool
    _key_pause: float
    _remote_at: float | None
    _remote_settle: float
    _monotonic: Callable[[], float]
    _sleep: Callable[[float], Awaitable[None]]
    _check: Callable[[], None]
    _check_effect: Callable[[], None]
    _effect: Callable[[], TextControl]
    _doubt: Callable[[str], None]
    _mark_key_run: Callable[[int], None]

    async def _type_adb(self, adb: AdbTyping, text: str, trace: _Trace) -> str:
        """Digita grupo a grupo pelo ADB; devolve o que sobrou para o Remote (`""` se tudo foi).

        Só um `AdbNotReady` levantado antes de o comando ir ao shell da TV (portão fechado, sem
        permissão, canal que não abriu: `may_have_executed` falso) passa o resto ao Remote v2, que
        digita o mesmo texto sem repetir efeito e depois do que o ADB já escreveu. Falha que pode
        ter digitado parte do grupo (tempo estourado, saída de erro, conexão caída no meio) deixa
        a base duvidosa (`_doubt`) e o erro sobe: nada é repetido às cegas.
        """
        pending = adb_text_groups(text, self._adb_group_chars)
        dispatched = False

        def before_send() -> None:
            nonlocal dispatched
            self._check_effect()
            dispatched = True

        for index, group in enumerate(pending):
            self._check()
            await self._settle_after_remote()
            self._check()
            self._f.echo = None
            dispatched = False
            try:
                await adb.input_text(group, before_send=before_send)
                self._check()
            except TvSessionError, asyncio.CancelledError:
                if dispatched:
                    self._unconfirmed_text = group
                raise
            except AdbError as exc:
                if isinstance(exc, AdbNotReady) and not exc.may_have_executed:
                    trace.adb_unavailable = exc.code
                    return "".join(pending[index:])
                if exc.may_have_executed:
                    if self._resyncing:
                        self._unconfirmed_text = group
                    else:
                        self._doubt(group)
                raise TvSessionError(exc.code, exc.message) from None
            finally:
                trace.adb_wait = getattr(adb, "last_input_wait_seconds", None)
            trace.groups += 1
            self._typed(group)
            self._adb_confirmed += len(group)
        return ""

    async def _settle_after_remote(self) -> None:
        """Dá ao último envio pelo Remote v2 o tempo de chegar antes de o ADB digitar por cima."""
        if self._remote_at is None or self._remote_settle <= 0:
            return
        remaining = self._remote_settle - (self._monotonic() - self._remote_at)
        if remaining > 0:
            await self._sleep(remaining)

    async def _type_keys(self, text: str, keys: list[str]) -> str:
        """Uma tecla por caractere, na ordem; `last_text` anda tecla a tecla, como no `DEL`.

        Devolve o que o ADB ainda deve digitar (`""`: tudo foi). Uma tecla que a TV não conhece
        (`ValueError`) não saiu, e o socket segue vivo e em ordem: o ADB digita o resto depois da
        pausa. Já o socket que caiu (`TvSessionError`) deixa incerto tudo o que saiu por ele neste
        comando: o `await` só prova que o pacote entrou no socket. O ADB só completa quando nada
        saiu por ele, ou quando o eco do campo (mesmo contador) prova o que foi; senão o prefixo
        digitado vira dúvida (`_doubt`, resolvida por eco ou pelo refazer do próximo texto) e o
        erro sobe, sem gravar um texto truncado como concluído.
        """
        for index, (char, key) in enumerate(zip(text, keys, strict=True)):
            if index and self._key_pause > 0:
                await self._sleep(self._key_pause)
            tv = self._effect()
            try:
                await tv.send_edit_key(key, validate=self._check_effect)
            except (ValueError, TvSessionError) as exc:
                if self._adb is None:
                    if isinstance(exc, TvSessionError):
                        raise
                    raise TvSessionError(
                        "text_key_unsupported", "a TV não aceita esta tecla de digitação"
                    ) from None
                if isinstance(exc, TvSessionError) and not self._proven(text[:index]):
                    raise
                if index:
                    self._remote_at = self._monotonic()
                return text[index:]
            self._socket_keys += 1
            self._typed(char)
        self._mark_key_run(len(keys))
        return ""

    def _proven(self, prefix: str) -> bool:
        """O que saiu pelo socket neste comando chegou ao campo? Sem prova, `prefix` vira dúvida.

        Nada saiu: provado. Se só `DEL` saíram, `_apply` registra a dúvida sobre as exclusões."""
        if self._socket_keys == 0:
            return True
        echo = None if self._resyncing else self._f.echo
        if echo is not None and unicodedata.normalize("NFC", echo.value) == self._f.last:
            return True
        if prefix:
            self._f.last = self._f.last[: len(self._f.last) - len(prefix)]
            self._doubt(prefix)
        return False

    def _typed(self, text: str) -> None:
        self._f.last += text
        self._f.last_at = self._monotonic()
