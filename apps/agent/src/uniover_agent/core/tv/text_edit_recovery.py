"""Ressincroniza um campo depois de uma edição que a TV não confirmou."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Final

from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.core.tv.text_edit_ports import TextControl
from uniover_agent.core.tv.text_edit_records import _ErasePlan, _TextDoubt
from uniover_agent.core.tv.text_edit_state import _FieldState
from uniover_agent.core.tv.text_edit_trace import _Trace

RESYNC_INCOMPLETE: Final = "text_resync_incomplete"
RESYNC_ABANDONED: Final = "text_resync_abandoned"


class _TextResync:
    """Ressincroniza a edição incerta; o reconciliador fornece estado e efeitos."""

    _f: _FieldState
    _link: int
    _focus_generation: int
    _edit_counter: int | None
    _resyncing: bool
    _validate: Callable[[], None] | None
    _monotonic: Callable[[], float]
    _focus_changed: Callable[[int | None, int], bool]
    _effect: Callable[[], TextControl]
    _type: Callable[[str, _Trace], Awaitable[None]]
    _resume_erase: Callable[[_ErasePlan], _ErasePlan]
    _erase_resync: Callable[[_ErasePlan, Callable[[], None]], Awaitable[None]]
    _clear_doubt: Callable[[], None]
    _doubt_retype: Callable[..., None]

    async def _resync(self, target: str, doubt: _TextDoubt, trace: _Trace) -> None:
        """Sem eco que prove o campo: usa o limite seguro para a posse e redigita tudo."""
        link, counter, generation = self._link, self._edit_counter, self._focus_generation
        upstream = self._validate
        owned = self._f.doubt_owns_field

        def focus_moved() -> bool:
            return self._focus_changed(counter, generation)

        def validate_focus() -> None:
            if focus_moved() or self._link != link:
                raise TvSessionError(RESYNC_ABANDONED, "o campo da TV mudou no refazer")
            if upstream is not None:
                upstream()

        def validate_erase() -> None:
            if self._f.uncertain is None:
                raise TvSessionError(RESYNC_ABANDONED, "o campo da TV mudou no refazer")
            validate_focus()

        self._f.echo = None
        started = self._monotonic()
        await self._effect().wake()
        trace.wake = self._monotonic() - started
        if self._f.erase_report is not None:
            link = self._link
        validate_erase()
        plan = self._f.erase
        if plan is None:
            plan = _ErasePlan(doubt.ceiling if owned else doubt.floor, doubt.ceiling, self._link)
        elif plan.link != self._link:
            plan = self._resume_erase(plan)
        self._f.erase = plan
        trace.previous, trace.delete, trace.insert = len(self._f.last), plan.floor, len(target)
        started = self._monotonic()
        try:
            await self._erase_resync(plan, validate_erase)
        finally:
            trace.erase = self._monotonic() - started
        if plan.floor > 0:
            raise TvSessionError(RESYNC_INCOMPLETE, "o campo da TV é grande demais para refazer")
        self._f.last = ""
        self._f.owns_field = owned
        self._clear_doubt()
        self._f.last_at = self._monotonic()
        if target:
            await self._retype_resync(
                target,
                trace,
                plan=plan,
                owned=owned,
                validate=validate_focus,
                focus_moved=focus_moved,
            )
        self._f.last_at = self._monotonic()

    async def _retype_resync(  # noqa: PLR0913 - a limpeza e as verificações do campo que a originou
        self,
        target: str,
        trace: _Trace,
        *,
        plan: _ErasePlan,
        owned: bool,
        validate: Callable[[], None],
        focus_moved: Callable[[], bool],
    ) -> None:
        started = self._monotonic()
        upstream, self._validate = self._validate, validate
        self._f.echo = None
        self._resyncing = True
        try:
            await self._type(target, trace)
            validate()
        except TvSessionError, asyncio.CancelledError:
            if focus_moved():
                raise
            self._doubt_retype(plan.ceiling, owned=owned)
            raise
        finally:
            self._validate = upstream
            self._resyncing = False
            self._f.echo = None
            trace.typing = self._monotonic() - started
