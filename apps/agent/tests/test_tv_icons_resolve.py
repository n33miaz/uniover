"""Ícones dos apps: qual imagem do APK vira o ícone."""

import base64
import logging
from pathlib import Path

import pytest

from uniover_agent.core import AppEntry
from uniover_agent.core.tv.icon_badging import MAX_ICON_BYTES, PREFERRED_MAX_SIDE
from uniover_agent.ports import (
    AppIcon,
    CachedIcon,
    IconToolError,
)

from .support_icons import (
    RESOURCES_CINEVS_NO_LEGACY,
    RESOURCES_VECTOR_ONLY,
    XMLTREE_CINEVS,
    XMLTREE_VECTOR_ONLY,
    png_bytes,
    webp_bytes,
)
from .support_tv_icons import (
    BASE,
    CINEVS,
    CINEVS_FALLBACKS,
    CINEVS_ICON,
    ICON_BIG,
    PLAYER,
    PLAYER_BASE,
    PLAYER_CANDIDATES,
    Pub,
    Rig,
    icon_of,
)


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return Rig(tmp_path)


# --- resolução ----------------------------------------------------------------------------------


async def test_an_adaptive_only_app_uses_the_square_fallback_from_the_resource_table(
    rig: Rig,
) -> None:
    icon = await rig.resolver.resolve(CINEVS, 50)
    assert icon == AppIcon("image/webp", CINEVS_ICON)
    assert rig.source.pulled == [BASE]
    assert rig.cache.entries == {(CINEVS, 50): icon}
    # Só arquivos do recurso do XML foram lidos de dentro do APK: nem o banner, nem a camada.
    assert rig.inspector.read == CINEVS_FALLBACKS
    assert rig.inspector.resources_dumped == 1
    assert rig.scratch.leftovers() == []


async def test_the_banner_is_never_published_as_an_icon(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    # O APK só tem o banner 16:9 e o XML adaptativo, sem imagem legada: fica sem ícone.
    rig.inspector.resources.clear()
    with caplog.at_level(logging.INFO):
        assert await rig.resolver.resolve(CINEVS, 50) is None
    assert "res/Ec.png" not in rig.inspector.read
    assert rig.inspector.read == []
    assert rig.cache.entries == {(CINEVS, 50): None}
    assert (
        f"{CINEVS} ficou sem ícone: ícone adaptativo (XML) sem imagem PNG/WebP de reserva"
        " nem camada da frente em PNG/WebP"
    ) in caplog.text
    assert rig.scratch.leftovers() == []


async def test_an_adaptive_app_with_only_a_non_square_legacy_image_gets_it(rig: Rig) -> None:
    for key in rig.cinevs_members():
        if key[1] != "res/sK.webp":
            del rig.inspector.members[key]
    wide = webp_bytes(32, 18)
    rig.inspector.members[(b"apk-cinevs", "res/sK.webp")] = wide
    assert await rig.resolver.resolve(CINEVS, 50) == AppIcon("image/webp", wide)
    assert "res/Ec.png" not in rig.inspector.read


async def test_the_legacy_image_wins_and_the_foreground_layer_is_not_even_looked_up(
    rig: Rig,
) -> None:
    rig.inspector.xmltrees[(b"apk-cinevs", "res/BW.xml")] = XMLTREE_CINEVS
    assert await rig.resolver.resolve(CINEVS, 50) == AppIcon("image/webp", CINEVS_ICON)
    assert "res/5c.webp" not in rig.inspector.read


async def test_without_a_legacy_image_the_foreground_layer_of_the_adaptive_icon_is_used(
    rig: Rig,
) -> None:
    rig.inspector.resources = {b"apk-cinevs": RESOURCES_CINEVS_NO_LEGACY}
    rig.inspector.xmltrees[(b"apk-cinevs", "res/BW.xml")] = XMLTREE_CINEVS
    icon = await rig.resolver.resolve(CINEVS, 50)
    # A camada da frente (a do XML, nunca a de fundo), da maior densidade que existe no APK.
    assert icon == AppIcon("image/webp", webp_bytes(190))
    assert "res/bg.webp" not in rig.inspector.read
    assert rig.cache.entries == {(CINEVS, 50): icon}
    assert rig.scratch.leftovers() == []


async def test_a_vector_only_adaptive_icon_ends_without_an_icon_and_says_why(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.inspector.resources = {b"apk-cinevs": RESOURCES_VECTOR_ONLY}
    rig.inspector.xmltrees[(b"apk-cinevs", "res/BW.xml")] = XMLTREE_VECTOR_ONLY
    with caplog.at_level(logging.INFO):
        assert await rig.resolver.resolve(CINEVS, 50) is None
    assert "nem camada da frente em PNG/WebP" in caplog.text
    assert rig.cache.entries == {(CINEVS, 50): None}


async def test_an_unreadable_adaptive_xml_only_skips_the_foreground_layer(rig: Rig) -> None:
    rig.inspector.resources = {b"apk-cinevs": RESOURCES_CINEVS_NO_LEGACY}
    rig.inspector.xmltree_error = IconToolError("o aapt2 não conseguiu ler o APK")
    assert await rig.resolver.resolve(CINEVS, 50) is None
    assert rig.scratch.leftovers() == []


async def test_without_a_square_the_declared_icon_of_the_tv_app_is_still_published(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    wide = png_bytes(32, 18)
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])] = wide
    pub = Pub(rig)
    pub.publisher.request([AppEntry(PLAYER, "Player")])
    with caplog.at_level(logging.DEBUG):
        await pub.settle()
    assert [icon_of(message["body"]["apps"][0]) for message in pub.v2()] == [wide]
    assert rig.source.pulled == [PLAYER_BASE]
    assert f"ícone de {PLAYER}: {PLAYER_CANDIDATES[0]}, 32x18, {len(wide)} bytes" in caplog.text
    # A imagem em si nunca vai para o registro.
    assert base64.b64encode(wide).decode() not in caplog.text
    # Do cache em diante ela vale como qualquer ícone: o APK não é copiado de novo.
    assert rig.resolver.cached(PLAYER, 7) == CachedIcon(AppIcon("image/png", wide))


async def test_a_square_image_wins_over_a_non_square_one_listed_before_it(rig: Rig) -> None:
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])] = png_bytes(320, 180)
    square = png_bytes(96, 96)
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[1])] = square
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", square)


async def test_the_resource_table_is_not_dumped_when_the_badging_already_gives_a_square(
    rig: Rig,
) -> None:
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", ICON_BIG)
    assert rig.inspector.resources_dumped == 0


async def test_the_largest_square_up_to_the_preferred_side_wins(rig: Rig) -> None:
    sizes = [PREFERRED_MAX_SIDE + 128, PREFERRED_MAX_SIDE + 48, PREFERRED_MAX_SIDE, 160]
    for name, side in zip(PLAYER_CANDIDATES, sizes, strict=True):
        rig.inspector.members[(b"apk-player", name)] = png_bytes(side, side)
    chosen = await rig.resolver.resolve(PLAYER, 7)
    assert chosen == AppIcon("image/png", png_bytes(PREFERRED_MAX_SIDE, PREFERRED_MAX_SIDE))
    assert rig.inspector.read == PLAYER_CANDIDATES


async def test_when_every_square_is_above_the_preferred_side_the_smallest_one_wins(
    rig: Rig,
) -> None:
    for name, side in zip(PLAYER_CANDIDATES, [512, 320, 256, 400], strict=True):
        rig.inspector.members[(b"apk-player", name)] = png_bytes(side, side)
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", png_bytes(256, 256))


async def test_a_tie_in_size_keeps_the_higher_density_candidate(rig: Rig) -> None:
    first, second = png_bytes(96, 96, pad_to=300), png_bytes(96, 96, pad_to=400)
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])] = first
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[1])] = second
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", first)


async def test_a_too_big_image_is_skipped_and_the_next_one_is_used(rig: Rig) -> None:
    huge = png_bytes(180, 180, pad_to=MAX_ICON_BYTES + 100)
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])] = huge
    # O `read_member` do dublê já recusa o que passa do limite, como o adaptador real.
    medium = png_bytes(6, 6)
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[1])] = medium
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", medium)


async def test_when_nothing_fits_the_size_limit_the_app_has_no_icon_and_says_why(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    for name in PLAYER_CANDIDATES:
        rig.inspector.members[(b"apk-player", name)] = png_bytes(
            180, 180, pad_to=MAX_ICON_BYTES + 1
        )
    with caplog.at_level(logging.INFO):
        assert await rig.resolver.resolve(PLAYER, 7) is None
    assert "as imagens de ícone não estão no APK ou passam do limite de tamanho" in caplog.text


async def test_files_that_are_not_images_are_reported_as_unreadable(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    for name in PLAYER_CANDIDATES:
        rig.inspector.members[(b"apk-player", name)] = b"<vector/>"
    with caplog.at_level(logging.INFO):
        assert await rig.resolver.resolve(PLAYER, 7) is None
    assert "nenhuma imagem de ícone legível" in caplog.text


async def test_an_apk_that_declares_no_icon_image_at_all_is_reported(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.inspector.badging[b"apk-player"] = "package: name='com.exemplo.player' versionCode='7'\n"
    with caplog.at_level(logging.INFO):
        assert await rig.resolver.resolve(PLAYER, 7) is None
    assert "o APK não declara imagem PNG/WebP de ícone" in caplog.text
    assert rig.inspector.resources_dumped == 0


async def test_the_chosen_file_and_size_go_to_the_debug_log_without_the_image(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        await rig.resolver.resolve(CINEVS, 50)
    assert f"ícone de {CINEVS}: res/sK.webp, 192x192, {len(CINEVS_ICON)} bytes" in caplog.text
    assert base64.b64encode(CINEVS_ICON).decode() not in caplog.text
