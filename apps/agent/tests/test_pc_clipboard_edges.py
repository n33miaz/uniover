"""Bordas e erros da área de transferência do PC que `test_pc_replies` ainda não cobre.

Nenhum teste toca a área de verdade: `_user32` e `_kernel32` são trocados por dublês e a memória
do "sistema" é um buffer do próprio teste.
"""

import ctypes
import sys
import time
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_clipboard
from uniover_agent.adapters.pc_clipboard import WindowsPcClipboard
from uniover_agent.ports.pc_media import MAX_CLIPBOARD_TEXT

win32_only = pytest.mark.skipif(sys.platform != "win32", reason="adaptador Win32")


def deny(log: list[object], value: object = None) -> bool:
    """Registra a chamada e recusa: o sistema respondendo "não"."""
    log.append(value)
    return False


def accept(log: list[object], value: object = None) -> bool:
    """Registra a chamada e aceita."""
    log.append(value)
    return True


class Api:
    """API de mentira: devolve o texto dado ou levanta o erro dado."""

    def __init__(self, text: str | None = "", error: Exception | None = None) -> None:
        self.text = text
        self.error = error
        self.written: list[str] = []

    def read_text(self) -> str | None:
        if self.error is not None:
            raise self.error
        return self.text

    def write_text(self, text: str) -> None:
        if self.error is not None:
            raise self.error
        self.written.append(text)


# ---- a fachada WindowsPcClipboard ---------------------------------------------------------------


def test_reading_exactly_at_the_limit_keeps_every_character() -> None:
    text = "y" * MAX_CLIPBOARD_TEXT
    assert WindowsPcClipboard(lambda: Api(text)).read() == text


def test_reading_an_empty_string_gives_an_empty_string() -> None:
    assert WindowsPcClipboard(lambda: Api("")).read() == ""


def test_writing_exactly_at_the_limit_is_accepted() -> None:
    api = Api()
    text = "z" * MAX_CLIPBOARD_TEXT
    WindowsPcClipboard(lambda: api).write(text)
    assert api.written == [text]


def test_writing_an_empty_text_is_passed_on_to_clear_the_clipboard() -> None:
    api = Api()
    WindowsPcClipboard(lambda: api).write("")
    assert api.written == [""]


def test_mixed_line_endings_cross_the_clipboard_unchanged_both_ways() -> None:
    text = "one\r\ntwo\nthree\rfour\n\rfive\r\r\n\nsix\r\n"
    api = Api()
    clipboard = WindowsPcClipboard(lambda: api)
    clipboard.write(text)
    assert api.written == [text]

    api.text = text
    assert clipboard.read() == text


def test_a_text_too_big_is_refused_before_the_system_is_even_asked() -> None:
    calls: list[int] = []

    def factory() -> Api:
        calls.append(1)
        return Api()

    with pytest.raises(ValueError, match="grande demais"):
        WindowsPcClipboard(factory).write("x" * (MAX_CLIPBOARD_TEXT + 1))
    assert calls == []


def test_the_limit_counts_characters_not_bytes() -> None:
    api = Api()
    text = "é" * MAX_CLIPBOARD_TEXT  # 2 bytes cada em UTF-8, mas 1 caractere
    WindowsPcClipboard(lambda: api).write(text)
    assert api.written == [text]


def test_a_failure_of_the_system_reaches_the_caller_unchanged() -> None:
    boom = OSError("em uso")
    with pytest.raises(OSError, match="em uso"):
        WindowsPcClipboard(lambda: Api(error=boom)).read()
    with pytest.raises(OSError, match="em uso"):
        WindowsPcClipboard(lambda: Api(error=boom)).write("x")


def test_each_call_asks_for_a_fresh_api() -> None:
    made: list[Api] = []

    def factory() -> Api:
        made.append(Api("a"))
        return made[-1]

    clipboard = WindowsPcClipboard(factory)
    clipboard.read()
    clipboard.write("b")
    assert len(made) == 2


# ---- o adaptador Win32 (com o sistema trocado por dublês) ---------------------------------------


def install(
    monkeypatch: pytest.MonkeyPatch,
    user32: dict[str, Any],
    kernel32: dict[str, Any],
) -> None:
    monkeypatch.setattr(pc_clipboard, "_user32", SimpleNamespace(**user32))
    monkeypatch.setattr(pc_clipboard, "_kernel32", SimpleNamespace(**kernel32))
    monkeypatch.setattr(time, "sleep", lambda seconds: None)


def read_kernel(
    buffer: Any, size: int, locked: bool = True, log: list[str] | None = None
) -> dict[str, Any]:
    notes = log if log is not None else []
    return {
        "GlobalLock": lambda handle: ctypes.addressof(buffer) if locked else None,
        "GlobalUnlock": lambda handle: notes.append("unlock"),
        "GlobalSize": lambda handle: size,
    }


@win32_only
def test_open_retries_until_the_clipboard_is_free(monkeypatch: pytest.MonkeyPatch) -> None:
    answers = iter([False, False, True])
    attempts: list[object] = []

    def open_clipboard(owner: object) -> bool:
        attempts.append(owner)
        return next(answers)

    install(monkeypatch, {"OpenClipboard": open_clipboard}, {})
    pc_clipboard._open()
    assert attempts == [None, None, None]


@win32_only
def test_open_gives_up_after_the_attempts_and_says_it_is_in_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempts: list[object] = []
    pauses: list[float] = []
    install(
        monkeypatch,
        {"OpenClipboard": lambda owner: deny(attempts, owner)},
        {},
    )
    monkeypatch.setattr(time, "sleep", pauses.append)
    with pytest.raises(OSError, match="em uso"):
        pc_clipboard._open()
    assert len(attempts) == pc_clipboard._OPEN_ATTEMPTS
    assert len(pauses) == pc_clipboard._OPEN_ATTEMPTS


@win32_only
def test_open_passes_the_owner_window(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[object] = []
    install(monkeypatch, {"OpenClipboard": lambda owner: accept(seen, owner)}, {})
    pc_clipboard._open(77)
    assert seen == [77]


@win32_only
def test_read_without_text_format_gives_none_and_closes(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    install(
        monkeypatch,
        {
            "OpenClipboard": lambda owner: True,
            "IsClipboardFormatAvailable": lambda fmt: False,
            "CloseClipboard": lambda: log.append("close"),
        },
        {},
    )
    assert pc_clipboard._WindowsClipboardApi().read_text() is None
    assert log == ["close"]


@win32_only
def test_read_with_a_null_handle_gives_none_and_closes(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    install(
        monkeypatch,
        {
            "OpenClipboard": lambda owner: True,
            "IsClipboardFormatAvailable": lambda fmt: True,
            "GetClipboardData": lambda fmt: None,
            "CloseClipboard": lambda: log.append("close"),
        },
        {},
    )
    assert pc_clipboard._WindowsClipboardApi().read_text() is None
    assert log == ["close"]


@win32_only
def test_read_fails_and_closes_when_the_block_cannot_be_locked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    buffer = ctypes.create_unicode_buffer(4)
    install(
        monkeypatch,
        {
            "OpenClipboard": lambda owner: True,
            "IsClipboardFormatAvailable": lambda fmt: True,
            "GetClipboardData": lambda fmt: 5,
            "CloseClipboard": lambda: log.append("close"),
        },
        read_kernel(buffer, 8, locked=False, log=log),
    )
    with pytest.raises(OSError, match="não deixou ler"):
        pc_clipboard._WindowsClipboardApi().read_text()
    assert log == ["close"]


@win32_only
def test_read_stops_at_the_null_and_unlocks_the_block(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    buffer = ctypes.create_unicode_buffer("olá\x00lixo", 16)
    install(
        monkeypatch,
        {
            "OpenClipboard": lambda owner: True,
            "IsClipboardFormatAvailable": lambda fmt: True,
            "GetClipboardData": lambda fmt: 5,
            "CloseClipboard": lambda: log.append("close"),
        },
        read_kernel(buffer, ctypes.sizeof(buffer), log=log),
    )
    assert pc_clipboard._WindowsClipboardApi().read_text() == "olá"
    assert log == ["unlock", "close"]


@win32_only
def test_read_never_goes_past_the_size_of_the_block(monkeypatch: pytest.MonkeyPatch) -> None:
    # Sem nulo dentro do bloco: só os 3 caracteres que o tamanho permite.
    buffer = ctypes.create_unicode_buffer("abcdefgh", 9)
    install(
        monkeypatch,
        {
            "OpenClipboard": lambda owner: True,
            "IsClipboardFormatAvailable": lambda fmt: True,
            "GetClipboardData": lambda fmt: 5,
            "CloseClipboard": lambda: None,
        },
        read_kernel(buffer, 3 * ctypes.sizeof(ctypes.c_wchar)),
    )
    assert pc_clipboard._WindowsClipboardApi().read_text() == "abc"


@win32_only
def test_read_does_not_touch_the_clipboard_when_it_cannot_be_opened(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed: list[str] = []
    install(
        monkeypatch,
        {"OpenClipboard": lambda owner: False, "CloseClipboard": lambda: closed.append("close")},
        {},
    )
    with pytest.raises(OSError, match="em uso"):
        pc_clipboard._WindowsClipboardApi().read_text()
    assert closed == []


def write_system(
    buffer: Any,
    log: list[str],
    broken: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """O sistema de escrita; `broken` nomeia o passo que falha: alloc, lock, window, open, empty
    ou set."""
    user32 = {
        "CreateWindowExW": lambda *args: None if broken == "window" else 42,
        "OpenClipboard": lambda owner: broken != "open",
        "EmptyClipboard": lambda: broken != "empty",
        "SetClipboardData": lambda fmt, block: None if broken == "set" else 1,
        "CloseClipboard": lambda: log.append("close"),
        "DestroyWindow": lambda handle: log.append("destroy"),
    }
    kernel32 = {
        "GlobalAlloc": lambda flags, size: None if broken == "alloc" else 99,
        "GlobalLock": lambda block: ctypes.addressof(buffer) if broken != "lock" else None,
        "GlobalUnlock": lambda block: log.append("unlock"),
        "GlobalFree": lambda block: log.append("free"),
    }
    return user32, kernel32


@win32_only
def test_write_without_memory_fails_with_nothing_to_free(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    install(monkeypatch, *write_system(ctypes.create_string_buffer(8), log, broken="alloc"))
    with pytest.raises(OSError, match="sem memória"):
        pc_clipboard._WindowsClipboardApi().write_text("x")
    assert log == []


@win32_only
def test_write_frees_the_block_when_it_cannot_be_locked(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    install(monkeypatch, *write_system(ctypes.create_string_buffer(8), log, broken="lock"))
    with pytest.raises(OSError, match="não deixou escrever"):
        pc_clipboard._WindowsClipboardApi().write_text("x")
    assert log == ["free"]


@win32_only
def test_write_frees_the_block_when_the_owner_window_is_not_created(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    install(monkeypatch, *write_system(ctypes.create_string_buffer(8), log, broken="window"))
    with pytest.raises(OSError, match="criou a janela"):
        pc_clipboard._WindowsClipboardApi().write_text("x")
    assert log == ["unlock", "free"]


@win32_only
def test_write_destroys_the_window_and_frees_when_the_clipboard_is_in_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    install(monkeypatch, *write_system(ctypes.create_string_buffer(8), log, broken="open"))
    with pytest.raises(OSError, match="em uso"):
        pc_clipboard._WindowsClipboardApi().write_text("x")
    # Não abriu, então não fecha a área; mas a janela some e o bloco volta ao sistema.
    assert log == ["unlock", "destroy", "free"]


@win32_only
def test_write_closes_destroys_and_frees_when_the_clipboard_cannot_be_emptied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    install(monkeypatch, *write_system(ctypes.create_string_buffer(8), log, broken="empty"))
    with pytest.raises(OSError, match="limpar"):
        pc_clipboard._WindowsClipboardApi().write_text("x")
    assert log == ["unlock", "close", "destroy", "free"]


@win32_only
def test_write_frees_the_block_when_the_system_refuses_the_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    install(monkeypatch, *write_system(ctypes.create_string_buffer(8), log, broken="set"))
    with pytest.raises(OSError, match="não aceitou"):
        pc_clipboard._WindowsClipboardApi().write_text("x")
    assert log == ["unlock", "close", "destroy", "free"]


@win32_only
def test_write_hands_the_block_to_the_system_and_does_not_free_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    buffer = ctypes.create_string_buffer(32)
    install(monkeypatch, *write_system(buffer, log))
    pc_clipboard._WindowsClipboardApi().write_text("ab")
    assert log == ["unlock", "close", "destroy"]
    assert buffer.raw[:6] == "ab\x00".encode("utf-16-le")


@win32_only
def test_write_keeps_characters_outside_the_bmp_as_surrogate_pairs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    buffer = ctypes.create_string_buffer(32)
    install(monkeypatch, *write_system(buffer, []))
    pc_clipboard._WindowsClipboardApi().write_text("\U0001f600")
    assert buffer.raw[:6] == b"\x3d\xd8\x00\xde\x00\x00"
