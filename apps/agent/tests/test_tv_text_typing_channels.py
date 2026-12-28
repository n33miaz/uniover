"""Digitação tecla a tecla e a escolha do canal (teclas, ADB ou texto do controle)."""

from .test_tv_text_typing import Events, Rig


def key_events(*names: str) -> Events:
    return [("tecla", name) for name in names]


# --- por teclas ---------------------------------------------------------------------------------


async def test_keys_can_be_disabled() -> None:
    rig = Rig(keys=False)
    assert rig.editor.keys_enabled is False
    await rig.editor.set_text("mat")
    assert rig.events == [("texto", "mat")]


async def test_a_mappable_addition_is_typed_key_by_key_in_order_and_last_text_follows() -> None:
    rig = Rig(keys=True, adb=True)
    await rig.editor.set_text("mat")
    assert rig.events == key_events("TYPE_M", "TYPE_A", "TYPE_T")
    assert rig.editor.last_text == "mat"
    # Só o acréscimo; e o ADB, que estava pronto, não é usado.
    await rig.editor.set_text("matrix")
    assert rig.events[3:] == key_events("TYPE_R", "TYPE_I", "TYPE_X")
    assert rig.adb.typed == []
    assert rig.remote.texts == []
    assert rig.editor.last_text == "matrix"


async def test_changing_the_middle_deletes_then_types_on_the_same_key_stream() -> None:
    rig = Rig(keys=True)
    await rig.editor.set_text("matrix")
    rig.events.clear()
    await rig.editor.set_text("matte")
    assert rig.events == key_events("DEL", "DEL", "DEL", "TYPE_T", "TYPE_E")
    assert rig.editor.last_text == "matte"


async def test_digits_and_punctuation_are_typed_by_keys() -> None:
    rig = Rig(keys=True)
    await rig.editor.set_text("tv 4.5-b")
    assert rig.events == key_events(
        "TYPE_T", "TYPE_V", "TYPE_SPACE", "NUM_4", "TYPE_PERIOD", "NUM_5", "TYPE_MINUS", "TYPE_B"
    )


async def test_deleting_down_to_empty_is_only_del_keys_and_no_typing() -> None:
    rig = Rig(keys=True)
    await rig.editor.set_text("abc")
    rig.events.clear()
    await rig.editor.set_text("")
    assert rig.events == key_events("DEL", "DEL", "DEL")
    assert rig.editor.last_text == ""
    await rig.editor.set_text("d")
    assert rig.events[3:] == key_events("TYPE_D")


async def test_a_pause_goes_between_keys_and_never_before_the_first() -> None:
    rig = Rig(keys=True, key_pause=0.05)
    await rig.editor.set_text("abc")
    assert rig.clock.sleeps == [0.05, 0.05]


async def test_without_a_pause_no_sleep_happens_at_all() -> None:
    rig = Rig(keys=True)
    await rig.editor.set_text("abc")
    assert rig.clock.sleeps == []


# --- mistura com o canal de sempre --------------------------------------------------------------


async def test_a_text_with_one_unmapped_character_goes_whole_by_the_adb_never_split() -> None:
    rig = Rig(keys=True, adb=True)
    await rig.editor.set_text("Mat")
    assert rig.events == [("adb", "Mat")]
    assert rig.editor.last_text == "Mat"


async def test_a_text_with_an_accent_goes_whole_by_the_remote_text_never_split() -> None:
    rig = Rig(keys=True, adb=True)
    await rig.editor.set_text("ola ação")
    assert rig.events == [("texto", "ola ação")]


async def test_without_the_adb_an_unmapped_text_goes_by_the_remote_text() -> None:
    rig = Rig(keys=True)
    await rig.editor.set_text("Mat")
    assert rig.events == [("texto", "Mat")]


async def test_order_is_kept_across_messages_that_alternate_between_all_three_paths() -> None:
    rig = Rig(keys=True, adb=True)
    for text in ["ab", "abC", "abCd", "abCd ç", "abCd çe"]:
        await rig.editor.set_text(text)
    assert rig.events == [
        ("tecla", "TYPE_A"),
        ("tecla", "TYPE_B"),
        ("adb", "C"),
        ("tecla", "TYPE_D"),
        ("texto", " ç"),
        ("tecla", "TYPE_E"),
    ]
    assert rig.editor.last_text == "abCd çe"
