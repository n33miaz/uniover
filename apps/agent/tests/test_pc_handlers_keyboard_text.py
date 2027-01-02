"""Handlers de teclas, texto e mídia."""

import pytest
from pydantic import ValidationError

from uniover_agent.contracts.registry import MESSAGE_MODELS
from uniover_agent.core import Command, ResultStatus

from .support_pc_handlers import build, run


async def test_key_v2_passes_the_repeat_and_the_action_to_the_input() -> None:
    handlers, pc, _, _ = build()
    await run(handlers["pc.key.v2"], {"key": "BACKSPACE", "repeat": 12})
    await run(handlers["pc.key.v2"], {"key": "ALT", "action": "DOWN"})
    await run(handlers["pc.key.v2"], {"key": "TAB", "modifiers": ["SHIFT"]})
    await run(handlers["pc.key.v2"], {"key": "ALT", "action": "UP"})
    await run(handlers["pc.key.v2"], {"key": "D0", "modifiers": ["CTRL"]})
    assert pc.calls == [
        ("key", "BACKSPACE", (), 12, "PRESS"),
        ("key", "ALT", (), 1, "DOWN"),
        ("key", "TAB", ("SHIFT",)),
        ("key", "ALT", (), 1, "UP"),
        ("key", "D0", ("CTRL",)),
    ]


async def test_key_v1_is_untouched_by_the_v2_and_ignores_nothing_it_never_had() -> None:
    # Compatibilidade: o handler antigo segue servido, com o mesmo corpo de antes.
    handlers, pc, _, _ = build()
    assert "pc.key.v1" in handlers
    await run(handlers["pc.key.v1"], {"key": "C", "modifiers": ["CTRL"]})
    assert pc.calls == [("key", "C", ("CTRL",))]


async def test_key_v2_refused_by_the_input_is_reported_not_raised() -> None:
    handlers, pc, _, _ = build()
    pc.error = ValueError("só um modificador pode ser segurado ou solto: A")
    result = await handlers["pc.key.v2"](Command("1", "pc.key.v2", {"key": "A", "action": "DOWN"}))
    assert (result.status, result.code) == (ResultStatus.REJECTED, "invalid_message")


async def test_key_text_and_media() -> None:
    handlers, pc, _, _ = build()
    await run(handlers["pc.key.v1"], {"key": "C", "modifiers": ["CTRL"]})
    await run(handlers["pc.key.v1"], {"key": "ENTER"})
    await run(handlers["pc.text.v1"], {"text": "olá"})
    await run(handlers["pc.media.v1"], {"action": "VOLUME_UP", "steps": 3})
    await run(handlers["pc.media.v1"], {"action": "MUTE"})
    assert pc.calls == [
        ("key", "C", ("CTRL",)),
        ("key", "ENTER", ()),
        ("text", "olá"),
        ("media", "VOLUME_UP", 3),
        ("media", "MUTE", 1),
    ]


async def test_typed_text_never_reaches_the_log(caplog: pytest.LogCaptureFixture) -> None:
    handlers, _, _, _ = build()
    with caplog.at_level("DEBUG"):
        await run(handlers["pc.text.v1"], {"text": "senha-secreta-123"})
    assert "senha-secreta-123" not in caplog.text


async def test_text_v2_erases_types_and_presses_the_key_in_one_call_to_the_input() -> None:
    handlers, pc, _, _ = build()
    await run(handlers["pc.text.v2"], {"erase": 3, "text": "olá", "key": "ENTER"})
    await run(handlers["pc.text.v2"], {"erase": 12})
    await run(handlers["pc.text.v2"], {"text": "abc"})
    await run(handlers["pc.text.v2"], {"key": "TAB"})
    assert pc.calls == [
        ("edit", 3, "olá", "ENTER"),
        ("edit", 12, "", None),
        ("edit", 0, "abc", None),
        ("edit", 0, "", "TAB"),
    ]


async def test_text_v1_is_untouched_by_the_v2() -> None:
    handlers, pc, _, _ = build()
    assert "pc.text.v1" in handlers
    await run(handlers["pc.text.v1"], {"text": "olá"})
    assert pc.calls == [("text", "olá")]


async def test_text_v2_never_reaches_the_log(caplog: pytest.LogCaptureFixture) -> None:
    handlers, pc, _, _ = build()
    pc.error = OSError("o Windows recusou")
    with caplog.at_level("DEBUG"):
        result = await handlers["pc.text.v2"](
            Command("1", "pc.text.v2", {"erase": 2, "text": "senha-secreta", "key": "ENTER"})
        )
    assert result.status is ResultStatus.FAILED
    assert "senha-secreta" not in caplog.text
    assert "senha-secreta" not in str(result)


async def test_text_v2_refused_by_the_input_is_reported_not_raised() -> None:
    handlers, pc, _, _ = build()
    pc.error = ValueError("texto com metade de um caractere (par substituto incompleto)")
    result = await handlers["pc.text.v2"](Command("1", "pc.text.v2", {"text": "x"}))
    assert (result.status, result.code) == (ResultStatus.REJECTED, "invalid_message")


# a segunda barreira (o modelo gerado) valida de verdade os limites da edição de texto


@pytest.mark.parametrize(
    "body",
    [
        {"erase": 0},
        {"erase": -5},
        {"erase": 201},
        {"text": ""},
        {"text": "a\nb"},
        {"key": "ESCAPE"},
        {"erase": 2, "extra": 1},
    ],
)
def test_the_typed_model_of_the_text_edit_refuses_what_the_contract_refuses(
    body: dict[str, object],
) -> None:
    envelope = {
        "v": 1,
        "id": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f",
        "type": "pc.text.v2",
        "source": "api",
        "target": "agent:pc-casa",
        "ts": "2026-11-09T14:00:00Z",
        "correlationId": None,
        "body": body,
    }
    with pytest.raises(ValidationError):
        MESSAGE_MODELS["pc.text.v2"].model_validate(envelope)
