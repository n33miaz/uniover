"""Refazer de uma edição sem confirmação: o texto pedido volta ao campo e o do dono fica."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

import pytest

from uniover_agent.core import TextReconciler, TvSessionError
from uniover_agent.core.tv.text_edit import MAX_DELETIONS
from uniover_agent.core.tv.text_edit_recovery import RESYNC_ABANDONED, RESYNC_INCOMPLETE
from uniover_agent.ports import TextFieldStatus

# Texto que já estava no campo antes de o agente digitar.
OWNER = "dono:"
UNREACHABLE = "tv_unreachable"


@dataclass
class Fault:
    """Falha única numa operação; `delivered` diz se o efeito chegou à TV mesmo assim."""

    operation: str
    delivered: bool = False
    cancel: bool = False
    after: int = 0
    before: Callable[[], None] | None = None


class ScreenTv:
    """TV falsa com o campo à vista: `DEL` come o último caractere, o texto entra no fim."""

    def __init__(self, screen: str = OWNER) -> None:
        self.screen = screen
        self.fault: Fault | None = None
        self.effects: list[str] = []

    def fail(self, operation: str, **options: object) -> None:
        self.fault = Fault(operation, **options)  # type: ignore[arg-type]

    def _run(self, operation: str, effect: Callable[[], None]) -> None:
        fault = self.fault
        if fault is not None and fault.operation == operation:
            if fault.after:
                fault.after -= 1
            else:
                self.fault = None
                if fault.before is not None:
                    fault.before()
                else:
                    if fault.delivered:
                        effect()
                    if fault.cancel:
                        raise asyncio.CancelledError
                    raise TvSessionError(UNREACHABLE, "queda", may_have_sent=fault.delivered)
        effect()

    async def wake(self) -> None:
        self._run("wake", lambda: None)

    async def send_edit_key(
        self, key: str, *, validate: Callable[[], None], retry_uncertain: bool = True
    ) -> None:
        validate()

        def delete() -> None:
            self.effects.append(key)
            self.screen = self.screen[:-1]

        self._run("delete", delete)

    async def send_text(self, text: str, *, validate: Callable[[], None] | None = None) -> None:
        if validate is not None:
            validate()

        def insert() -> None:
            self.effects.append(text)
            self.screen += text

        self._run("text", insert)


def status(value: str, counter: int = 1) -> TextFieldStatus:
    return TextFieldStatus(value, len(value), len(value), "busca", counter)


async def interrupted_edit(
    *, delivered: bool, owned: bool = False
) -> tuple[ScreenTv, TextReconciler]:
    """Troca "abc" por "abXY" e derruba o envio do trecho novo, depois do `DEL`."""
    tv = ScreenTv("" if owned else OWNER)
    editor = TextReconciler(tv, monotonic=lambda: 0.0)
    if owned:
        editor.observe_field(status(""))
    await editor.set_text("abc")
    tv.fail("text", delivered=delivered)
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("abXY")
    assert caught.value.code == UNREACHABLE
    tv.effects.clear()
    return tv, editor


def assert_recovered(tv: ScreenTv, editor: TextReconciler, target: str) -> None:
    """Sem posse pode sobrar texto do agente, mas nunca faltar o do dono nem o pedido."""
    assert tv.screen.startswith(OWNER)
    assert tv.screen.endswith(target)
    assert editor.last_text == target


@pytest.mark.parametrize("delivered", [False, True])
async def test_next_command_restores_the_text_after_a_failed_edit(delivered: bool) -> None:
    tv, editor = await interrupted_edit(delivered=delivered)
    await editor.set_text("abXY")
    assert_recovered(tv, editor, "abXY")


@pytest.mark.parametrize("delivered", [False, True])
async def test_owned_field_is_left_exactly_with_the_requested_text(delivered: bool) -> None:
    tv, editor = await interrupted_edit(delivered=delivered, owned=True)
    await editor.set_text("abXY")
    assert tv.screen == editor.last_text == "abXY"


async def test_empty_target_only_erases_and_keeps_the_owner_text() -> None:
    tv, editor = await interrupted_edit(delivered=False)
    await editor.set_text("")
    assert tv.screen == OWNER
    assert editor.last_text == ""


@pytest.mark.parametrize("cancel", [False, True])
@pytest.mark.parametrize("delivered", [False, True])
@pytest.mark.parametrize(("operation", "after"), [("wake", 0), ("delete", 1), ("text", 0)])
async def test_interrupted_recovery_is_finished_by_the_next_command(
    operation: str, after: int, delivered: bool, cancel: bool
) -> None:
    tv, editor = await interrupted_edit(delivered=False)
    tv.fail(operation, after=after, delivered=delivered, cancel=cancel)
    with pytest.raises(asyncio.CancelledError if cancel else TvSessionError):
        await editor.set_text("abXY")
    assert tv.fault is None
    assert tv.screen.startswith(OWNER)

    await editor.set_text("abXY")
    assert_recovered(tv, editor, "abXY")


@pytest.mark.parametrize("operation", ["wake", "delete", "text"])
async def test_field_change_during_recovery_leaves_the_new_field_alone(operation: str) -> None:
    tv, editor = await interrupted_edit(delivered=False, owned=True)
    other = "outro campo"

    def switch_field() -> None:
        tv.screen = other
        tv.effects.clear()
        editor.observe_field(status(other, counter=2))

    tv.fail(operation, before=switch_field)
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("abXY")
    assert caught.value.code == RESYNC_ABANDONED
    # Só o efeito que já estava saindo quando o campo mudou chega a ele.
    assert len(tv.effects) == (0 if operation == "wake" else 1)
    assert editor.last_text == other

    tv.screen = other
    tv.effects.clear()
    await editor.set_text(other + "!")
    assert tv.effects == ["!"]


async def test_app_change_during_recovery_sends_nothing_to_the_new_app() -> None:
    tv, editor = await interrupted_edit(delivered=False)
    editor.observe_app("video")

    def switch_app() -> None:
        tv.screen = "outro app"
        editor.observe_app("navegador")

    tv.fail("wake", before=switch_app)
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("abXY")
    assert caught.value.code == RESYNC_ABANDONED
    assert tv.effects == []
    assert tv.screen == "outro app"
    assert editor.last_text == ""


async def test_revoked_channel_stops_the_retype_and_the_text_is_restored_later() -> None:
    tv, editor = await interrupted_edit(delivered=False)
    revoked = False

    def validate() -> None:
        if revoked:
            raise TvSessionError("revoked", "canal fechado")

    def revoke() -> None:
        nonlocal revoked
        revoked = True

    # O último `DEL` do refazer sai e, em seguida, o canal fecha.
    tv.fail("delete", after=1, before=revoke)
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("abXY", validate=validate)
    assert caught.value.code == "revoked"
    assert tv.screen == OWNER

    await editor.set_text("abXY")
    assert_recovered(tv, editor, "abXY")


async def test_oversized_recovery_reports_incomplete_and_continues_on_the_next_command() -> None:
    long_text = "a" * (MAX_DELETIONS + 50)
    tv = ScreenTv("")
    editor = TextReconciler(tv, monotonic=lambda: 0.0)
    editor.observe_field(status(""))
    await editor.set_text(long_text)
    tv.fail("delete")
    with pytest.raises(TvSessionError):
        await editor.set_text("novo")
    tv.effects.clear()

    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("novo")
    assert caught.value.code == RESYNC_INCOMPLETE
    assert tv.effects == ["DEL"] * MAX_DELETIONS  # nada é redigitado sobre o resto antigo

    await editor.set_text("novo")
    assert tv.screen == editor.last_text == "novo"
